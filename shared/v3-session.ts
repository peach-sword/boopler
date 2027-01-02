import type { DeviceSettings, DeviceStatus, Show } from "./adding/steps.ts";
import { aboveAudibleFloor } from "./pcm.ts";
import { hostClock, type MonotonicClock } from "./clock.ts";
import { isLowBattery } from "./puck-light.ts";
import { closeKind, quietLog, type V2Log, type V2LogFields } from "./v2-diagnostics.ts";
import {
  ConversationError,
  type ConversationEngine,
  type ConversationEvents,
  type VoiceConversation,
} from "./v3-engine.ts";
import { createInactivityTimer, type InactivityTimer, type SpeechSource } from "./v3-inactivity.ts";
import {
  decodeMicFrame,
  encodeSpeakerFrame,
  failureCodes,
  inactivityLimits,
  parseV3ClientMessage,
  v3Limits,
  v3ProtocolVersion,
  type EndReason,
  type FailureCode,
  type ProtocolErrorCode,
  type V3ClientMessage,
  type V3ServerMessage,
} from "./v3-protocol.ts";
import { pressTimes, type Press, type PressCount } from "./press.ts";
import { createThinking, type Thinking } from "./v3-thinking.ts";

export type V3Transport = {
  readonly json: (message: V3ServerMessage) => boolean;
  readonly binary: (frame: Uint8Array) => boolean;
  readonly close: (code: number, reason: string) => void;
};

export type V3SessionOptions = {
  readonly deviceId: string;
  readonly credential?: string;
  readonly engine: ConversationEngine;
  readonly transport: V3Transport;
  readonly log?: V2Log;
  readonly socket?: number;
  readonly revision?: string;
  readonly clock?: MonotonicClock;
  // The device's replaced connection, which has to finish its own cleanup before a new start.
  readonly previous?: Promise<unknown>;
  // What this device is told once it's connected, and whenever tellSettings() is called.
  readonly settings?: () => DeviceSettings | undefined;
  readonly onStatus?: (status: DeviceStatus) => void;
  // His ring turns in its second colour, or is back in the first one.
  readonly onThinking?: (isThinking: boolean) => void;
  // Does what the person has put on this press. With a sentence, the device starts a conversation for it.
  readonly onPress?: (press: Press) => Promise<PressOutcome>;
  // What his ring counts while it isn't clear yet what somebody presses, as far as a companion can know it. Then nothing any more.
  readonly onCount?: (count: PressCount | undefined) => void;
};

export type PressOutcome = "done" | "failed" | { readonly asks: string };

const frameMs = 20;
// Silence between two stretches of speech goes out for this long. Right before the next one only a short
// lead-in goes out: every frame of it delays the answer by as much, beyond the 40 ms a client buffers.
const longSilenceFrames = 1_000 / frameMs;
const leadInFrames = 60 / frameMs;
// Wi-Fi often holds sound back for a few hundred milliseconds, and a voice that speaks at normal speed
// can't make up for that. So a stretch of speech starts with this much silence, and its own pauses get
// longer until the client has enough in advance. A shorter quiet moment is part of a word.
const startReserveFrames = 200 / frameMs;
const reserveFrames = 500 / frameMs;
const pauseFrames = 80 / frameMs;
const silence = new Uint8Array(v3Limits.frameBytes);
// A press comes again only by mistake, and right away.
const knownPresses = 8;

// Added silence has no source: it belongs to no answer and counts for no timer.
type Queued = {
  readonly pcm16: Uint8Array;
  readonly source?: SpeechSource;
  readonly audible?: boolean;
  readonly place: number;
};
type Sent = Queued & { readonly sequence: number };
type Conversation = {
  readonly generation: number;
  readonly id: string;
  readonly seconds: number;
  readonly startedAt: number;
  state: "opening" | "open" | "closing" | "retiring";
  openedAt?: number;
  voice?: VoiceConversation;
  readonly sure?: PromiseWithResolvers<void>;
  isSure: boolean;
  timer?: InactivityTimer;
  readonly thinking: Thinking;
  readonly cancels: Set<() => void>;
  input: {
    received: number;
    late: number;
    bytes: number;
    queue: Uint8Array[];
    pumping: boolean;
    cancelStall?: () => void;
  };
  output: {
    places: number;
    sent: number;
    played: number;
    cleared: number;
    clearsSent: number;
    acked: number;
    queue: Queued[];
    inFlight: Sent[];
    // Up to which frame the client was told to throw everything away, and hasn't answered yet.
    clears: number[];
    sounded: boolean;
    quiet: number;
    lead: Uint8Array[];
    lastSource: SpeechSource;
    cancelStall?: () => void;
    wake?: () => void;
  };
};

const failureOf = (error: unknown): FailureCode => {
  const code = error instanceof ConversationError ? error.code : undefined;
  return failureCodes.find((known) => known === code) ?? "internal";
};

const text = (chunk: string) => {
  const points = [...chunk];
  return Array.from({ length: Math.ceil(points.length / v3Limits.captionChars) }, (_, index) =>
    points.slice(index * v3Limits.captionChars, (index + 1) * v3Limits.captionChars).join(""),
  );
};

export const createConversationSession = ({
  deviceId,
  credential,
  engine,
  transport,
  log = quietLog,
  socket = 0,
  revision,
  clock = hostClock,
  previous = Promise.resolve(),
  settings,
  onStatus,
  onThinking,
  onPress,
  onCount,
}: V3SessionOptions) => {
  const connectionId = crypto.randomUUID();
  const slog = (event: string, fields: V2LogFields = {}) =>
    log(event, { socket, connection: connectionId.slice(0, 8), ...fields });
  let closed = false;
  let ready = false;
  let captions = false;
  let lastGeneration = 0;
  let lastStatus: DeviceStatus | undefined;
  let current: Conversation | undefined;
  let connection: ReturnType<ConversationEngine> | undefined;
  let cleanup: Promise<void> = Promise.resolve();
  let settled: Promise<void> | undefined;
  let lastPress = 0;
  const pressed = new Map<number, Promise<PressOutcome>>();
  // What he has been told to start a conversation for.
  let asking: { readonly press: number; readonly asks: string } | undefined;

  const send = (message: V3ServerMessage) => {
    if (closed) return;
    if (!transport.json(message)) void close(1013, "backpressure");
  };

  const tellSettings = (show: Show | false = false) => {
    const told = ready ? settings?.() : undefined;
    if (told) send({ type: "device.settings", settings: told, ...(show ? { show } : {}) });
  };

  let cancelHello = clock.schedule(v3Limits.helloMs, () => void close(1008, "hello-timeout"));
  let cancelIdle: (() => void) | undefined;
  const watchIdle = () => {
    cancelIdle?.();
    cancelIdle = clock.schedule(v3Limits.idleConnectionMs, () => void close(1000, "expired"));
  };

  const refuse = (code: ProtocolErrorCode) => {
    send({
      type: "error",
      code,
      ...(code === "version-unsupported" ? { supportedVersions: [v3ProtocolVersion] } : {}),
    });
    void close(1008, code);
  };

  const later = (conversation: Conversation, ms: number, run: () => void) => {
    const cancel = clock.schedule(ms, () => {
      conversation.cancels.delete(cancel);
      run();
    });
    conversation.cancels.add(cancel);
    return () => {
      conversation.cancels.delete(cancel);
      cancel();
    };
  };

  const isLive = (conversation: Conversation) =>
    current === conversation && conversation.state !== "retiring";

  const watchInput = (conversation: Conversation) => {
    conversation.input.cancelStall?.();
    conversation.input.cancelStall = later(conversation, v3Limits.inputStallMs, () =>
      fail(conversation, "input-stalled"),
    );
  };

  const watchPlayback = (conversation: Conversation) => {
    const { output } = conversation;
    output.cancelStall?.();
    output.cancelStall = output.inFlight.length
      ? later(conversation, v3Limits.playbackStallMs, () => fail(conversation, "playback-stalled"))
      : undefined;
  };

  const drained = ({ output }: Conversation) =>
    output.queue.length === 0 && output.inFlight.length === 0;

  // What still plays before the next frame, without what a clear takes away.
  const ahead = ({ output }: Conversation) =>
    output.queue.length + output.sent - Math.max(output.acked, output.clears.at(-1) ?? 0);

  const addSilence = ({ output }: Conversation, frames: number) => {
    for (let frame = 0; frame < frames; frame += 1) output.queue.push({ pcm16: silence, place: 0 });
  };

  const pumpOutput = (conversation: Conversation) => {
    const { output, generation } = conversation;
    while (
      isLive(conversation) &&
      output.queue.length > 0 &&
      output.inFlight.length < v3Limits.speakerWindowFrames
    ) {
      const frame = output.queue.shift()!;
      output.sent += 1;
      output.inFlight.push({ ...frame, sequence: output.sent });
      if (output.inFlight.length === 1) watchPlayback(conversation);
      if (!transport.binary(encodeSpeakerFrame(generation, output.sent, frame.pcm16)))
        return void close(1013, "backpressure");
    }
    if (drained(conversation)) output.wake?.();
  };

  const enqueue = (
    conversation: Conversation,
    pcm16: Uint8Array,
    source: SpeechSource,
    audible: boolean,
  ) => {
    const { output, timer } = conversation;
    if ((output.queue.length + 1) * v3Limits.frameBytes > v3Limits.outputQueueBytes) {
      fail(conversation, "output-overflow");
      return 0;
    }
    output.places += 1;
    output.queue.push({ pcm16, source, audible, place: output.places });
    timer?.speaking(source, audible);
    return output.places;
  };

  const speak = (conversation: Conversation, pcm16: Uint8Array, source: SpeechSource) => {
    const { output } = conversation;
    let place = 0;
    if (aboveAudibleFloor(pcm16)) {
      const isNew =
        source.kind !== output.lastSource.kind ||
        (source.kind === "answer" &&
          output.lastSource.kind === "answer" &&
          source.utterance !== output.lastSource.utterance);
      if (!output.sounded || output.quiet > longSilenceFrames || isNew)
        slog("v3-speech", {
          generation: conversation.generation,
          source: source.kind,
          ...(source.kind === "answer" ? { utterance: source.utterance } : {}),
          atMs: Math.round(clock.now() - (conversation.openedAt ?? clock.now())),
        });
      if (!conversation.voice?.isAhead && (ahead(conversation) === 0 || output.quiet > pauseFrames))
        addSilence(conversation, startReserveFrames - ahead(conversation) - output.lead.length);
      for (const frame of output.lead.splice(0)) enqueue(conversation, frame, source, true);
      output.sounded = true;
      output.quiet = 0;
      output.lastSource = source;
      conversation.thinking.speaks();
      place = enqueue(conversation, pcm16, source, true);
    } else {
      output.quiet += 1;
      if (output.sounded && output.quiet <= longSilenceFrames) {
        place = enqueue(conversation, pcm16, output.lastSource, false);
        if (
          conversation.state === "open" &&
          output.quiet > pauseFrames &&
          ahead(conversation) < reserveFrames
        )
          addSilence(conversation, 1);
      } else {
        output.lead.push(pcm16);
        if (output.lead.length > leadInFrames) output.lead.shift();
      }
    }
    pumpOutput(conversation);
    return place;
  };

  const settleFrames = (
    conversation: Conversation,
    frames: readonly Queued[],
    cleared: boolean,
  ) => {
    for (const { source, audible, place } of frames) {
      conversation.output[cleared ? "cleared" : "played"] += 1;
      if (!source) continue;
      conversation.timer?.played(source, 1, audible !== false);
      conversation.voice?.played(place, cleared);
    }
  };

  const interrupt = (conversation: Conversation) => {
    const { output, generation } = conversation;
    const waiting = output.queue.splice(0);
    const throughSequence = output.sent;
    slog("v3-interrupted", {
      generation,
      waitingFrames: waiting.length,
      sentFrames: output.inFlight.length,
    });
    output.lead = [];
    settleFrames(conversation, waiting, true);
    if (output.inFlight.length === 0 || output.clears.at(-1) === throughSequence) return;
    output.clears.push(throughSequence);
    output.clearsSent += 1;
    send({ type: "output.clear", generation, throughSequence });
  };

  const pumpInput = async (conversation: Conversation) => {
    const { input, voice } = conversation;
    if (input.pumping || !voice) return;
    input.pumping = true;
    try {
      while (conversation.state === "open" && input.queue.length > 0) {
        const frame = input.queue.shift()!;
        input.bytes -= frame.byteLength;
        await voice.appendAudio(frame);
      }
    } catch (error) {
      fail(conversation, error instanceof ConversationError ? error.code : "provider-error");
    } finally {
      input.pumping = false;
    }
  };

  const retire = (conversation: Conversation, tellClient: boolean) => {
    const { generation, input, output, voice, startedAt, openedAt } = conversation;
    const endedAt = clock.now();
    const metrics = {
      openMs: Math.round((openedAt ?? endedAt) - startedAt),
      durationMs: Math.round(endedAt - startedAt),
      inputFrames: input.received,
      outputFrames: output.sent,
      playedFrames: output.played,
      clearedFrames: output.cleared,
      clears: output.clearsSent,
    };
    const work = (async () => {
      const cut = Promise.withResolvers<undefined>();
      const cancelCut = clock.schedule(v3Limits.cleanupMs, () => cut.resolve(undefined));
      const receipt = await Promise.race([
        (voice?.close() ?? Promise.resolve({ confirmed: true, unresolvedWork: false })).catch(
          () => ({ confirmed: false, unresolvedWork: true }),
        ),
        cut.promise,
      ]);
      cancelCut();
      slog("v3-retired", {
        generation,
        confirmed: receipt?.confirmed ?? false,
        unresolvedWork: receipt?.unresolvedWork ?? true,
        lateFrames: input.late,
        ...metrics,
      });
      if (current === conversation) current = undefined;
      if (closed || !tellClient) return;
      if (!receipt) return void close(1011, "cleanup-timeout");
      send({
        type: "conversation.retired",
        generation,
        unresolvedWork: receipt.unresolvedWork,
        metrics,
      });
      watchIdle();
    })();
    cleanup = work;
  };

  // Section 8 of the protocol. The first reason wins; whatever comes later changes nothing.
  const finish = (
    conversation: Conversation,
    reason: EndReason,
    error?: FailureCode,
    tellClient = true,
  ) => {
    if (!isLive(conversation)) return;
    conversation.state = "retiring";
    if (!conversation.isSure) {
      // It was the first press of several, or it has become a long one.
      const isLong = clock.now() - conversation.startedAt >= pressTimes.heldMs;
      count(reason === "tap" ? (isLong ? "hold" : 2) : undefined);
    }
    conversation.timer?.stop();
    conversation.thinking.stop();
    conversation.voice?.cancelWork();
    for (const cancel of conversation.cancels) cancel();
    conversation.cancels.clear();
    const lowBattery =
      conversation.openedAt !== undefined &&
      isLowBattery({ percent: lastStatus?.battery, isCharging: lastStatus?.isCharging });
    slog("v3-ended", {
      generation: conversation.generation,
      reason,
      ...(error === undefined ? {} : { error }),
      ...(lowBattery ? { lowBattery: true } : {}),
    });
    if (tellClient)
      send({
        type: "conversation.ended",
        generation: conversation.generation,
        reason,
        ...(error === undefined ? {} : { error }),
        ...(lowBattery ? { lowBattery: true } : {}),
      });
    conversation.input.queue = [];
    conversation.input.bytes = 0;
    conversation.output.cleared +=
      conversation.output.queue.length + conversation.output.inFlight.length;
    conversation.output.queue = [];
    conversation.output.inFlight = [];
    conversation.output.wake?.();
    retire(conversation, tellClient);
  };

  const fail = (conversation: Conversation, code: FailureCode) =>
    finish(conversation, "failed", code);

  const sayGoodbye = async (conversation: Conversation) => {
    const { voice, output, generation } = conversation;
    if (conversation.state !== "open" || !voice) return;
    conversation.state = "closing";
    conversation.timer?.stop();
    conversation.thinking.stop();
    voice.cancelWork();
    conversation.input.queue = [];
    conversation.input.bytes = 0;
    slog("v3-closing", { generation });
    send({ type: "conversation.closing", generation, reason: "voice" });
    later(conversation, v3Limits.farewellMs, () => finish(conversation, "voice"));
    await voice.farewell().catch(() => undefined);
    if (conversation.state !== "closing") return;
    if (!drained(conversation))
      await new Promise<void>((resolve) => {
        output.wake = resolve;
      });
    finish(conversation, "voice");
  };

  const watchLength = (conversation: Conversation) => {
    const check = () => {
      const age = clock.now() - (conversation.openedAt ?? clock.now());
      if (conversation.timer?.idle() || age >= v3Limits.conversationMaxMs)
        finish(conversation, "limit");
      else later(conversation, 1_000, check);
    };
    later(conversation, v3Limits.conversationMs, check);
  };

  const eventsOf = (conversation: Conversation): ConversationEvents => {
    const { generation } = conversation;
    const isOpen = () => current === conversation && conversation.state === "open";
    const whenOpen = (run: () => void) => {
      if (isOpen()) run();
    };
    return {
      heard: (began = false) =>
        whenOpen(() => {
          conversation.timer?.heard();
          conversation.thinking.heard(began);
        }),
      audio: (pcm16, source) =>
        isOpen() || (current === conversation && conversation.state === "closing")
          ? speak(conversation, pcm16, source)
          : 0,
      interrupted: () => whenOpen(() => interrupt(conversation)),
      work: (id, running) =>
        whenOpen(() => {
          slog("v3-work", { generation, running });
          conversation.timer?.work(id, running);
          conversation.thinking.work(id, running);
        }),
      goodbye: () => void sayGoodbye(conversation),
      thanks: () =>
        whenOpen(() => {
          slog("v3-thanks", { generation });
          conversation.timer?.thanks();
        }),
      caption: (role, chunk) => {
        if (!captions || !isLive(conversation)) return;
        for (const part of text(chunk)) send({ type: "caption", generation, role, text: part });
      },
      memoryCleared: () => finish(conversation, "memory-cleared"),
      failed: (code) => fail(conversation, code),
    };
  };

  let cancelCount: (() => void) | undefined;
  const count = (now: PressCount | undefined) => {
    cancelCount?.();
    // Two presses can also be nothing at all, and then nobody says any more about them.
    const isOver = () => onCount?.(undefined);
    cancelCount =
      now === undefined || now === 1
        ? undefined
        : clock.schedule(pressTimes.heldMs + pressTimes.nextMs, isOver);
    onCount?.(now);
  };

  // Each number runs once. In a conversation, a press only ends it, so nothing runs then either.
  const receivePress = async (number: number, press: Press) => {
    cancelCount?.();
    if (!current) watchIdle();
    if (number > lastPress) {
      lastPress = number;
      const isTalking = current !== undefined && isLive(current);
      const late = Promise.withResolvers<PressOutcome>();
      const cancelLate = clock.schedule(pressTimes.runMs + 1_000, () => late.resolve("failed"));
      const outcome = isTalking
        ? Promise.resolve<PressOutcome>("failed")
        : Promise.race([onPress!(press), late.promise]).catch(() => "failed" as const);
      pressed.set(number, outcome);
      pressed.delete(number - knownPresses);
      void outcome.then(cancelLate);
    }
    const outcome = (await pressed.get(number)) ?? "failed";
    const result = typeof outcome === "string" ? outcome : "talk";
    if (typeof outcome !== "string") asking = { press: number, asks: outcome.asks };
    slog("v3-press", { press, result });
    send({ type: "button.answered", number, result });
  };

  const start = async (
    message: Extract<V3ClientMessage, { readonly type: "conversation.start" }>,
    asks: string | undefined,
  ) => {
    cancelIdle?.();
    lastGeneration = message.generation;
    const conversation: Conversation = {
      generation: message.generation,
      id: crypto.randomUUID(),
      seconds:
        message.inactivitySeconds ??
        settings?.()?.offAfterSeconds ??
        inactivityLimits.defaultSeconds,
      startedAt: clock.now(),
      ...(message.waits ? { sure: Promise.withResolvers<void>() } : {}),
      isSure: message.waits !== true,
      state: "opening",
      thinking: createThinking({
        clock,
        onChange: (isThinking) => {
          if (!isLive(conversation)) return;
          const { generation } = conversation;
          slog("v3-thinking", { generation, isThinking });
          send({ type: "conversation.thinking", generation, thinking: isThinking });
          onThinking?.(isThinking);
        },
      }),
      cancels: new Set(),
      input: {
        received: 0,
        late: 0,
        bytes: 0,
        queue: [],
        pumping: false,
      },
      output: {
        places: 0,
        sent: 0,
        played: 0,
        cleared: 0,
        clearsSent: 0,
        acked: 0,
        queue: [],
        inFlight: [],
        clears: [],
        sounded: false,
        quiet: 0,
        lead: [],
        lastSource: { kind: "other" },
      },
    };
    current = conversation;
    count(conversation.isSure ? undefined : 1);
    slog("v3-start", {
      generation: conversation.generation,
      conversationId: conversation.id,
      seconds: conversation.seconds,
    });
    later(conversation, v3Limits.openMs, () => fail(conversation, "open-timeout"));
    try {
      await previous.catch(() => undefined);
      if (!isLive(conversation) || !connection) return;
      const voice = connection.open(
        {
          conversationId: conversation.id,
          generation: conversation.generation,
          ...(asks === undefined ? {} : { asks }),
          ...(conversation.sure ? { sure: conversation.sure.promise } : {}),
        },
        eventsOf(conversation),
      );
      conversation.voice = voice;
      void voice.opened.catch(() => undefined);
      const { memory } = await voice.opened;
      if (!isLive(conversation)) return;
      for (const cancel of conversation.cancels) cancel();
      conversation.cancels.clear();
      conversation.state = "open";
      conversation.openedAt = clock.now();
      send({
        type: "conversation.open",
        generation: conversation.generation,
        conversationId: conversation.id,
        inactivitySeconds: conversation.seconds,
        memory,
      });
      slog("v3-open", {
        generation: conversation.generation,
        memory,
        openMs: Math.round(conversation.openedAt - conversation.startedAt),
      });
      conversation.timer = createInactivityTimer({
        clock,
        seconds: conversation.seconds,
        warn: (warningId, remainingMs) => {
          slog("v3-warning", { generation: conversation.generation, warningId });
          send({
            type: "inactivity.warning",
            generation: conversation.generation,
            warningId,
            remainingMs,
          });
        },
        reset: (warningId) =>
          send({ type: "inactivity.reset", generation: conversation.generation, warningId }),
        end: () => finish(conversation, "inactivity"),
      });
      watchInput(conversation);
      watchLength(conversation);
    } catch (error) {
      fail(conversation, failureOf(error));
    }
  };

  const receiveAck = (generation: number, sequence: number) => {
    if (generation > lastGeneration) return refuse("ack-order");
    const conversation = current;
    if (!conversation || conversation.generation !== generation || !isLive(conversation)) return;
    const { output } = conversation;
    const frame = output.inFlight[0];
    if (!frame || frame.sequence !== sequence) return refuse("ack-order");
    output.inFlight.shift();
    output.acked = sequence;
    watchPlayback(conversation);
    settleFrames(conversation, [frame], false);
    pumpOutput(conversation);
  };

  const receiveCleared = ({
    generation,
    throughSequence,
    playedSequence,
  }: Extract<V3ClientMessage, { readonly type: "output.cleared" }>) => {
    if (generation > lastGeneration) return refuse("ack-order");
    const conversation = current;
    if (!conversation || conversation.generation !== generation || !isLive(conversation)) return;
    const { output } = conversation;
    if (output.clears[0] !== throughSequence || playedSequence < output.acked)
      return refuse("ack-order");
    output.clears.shift();
    const gone = output.inFlight.filter(({ sequence }) => sequence <= throughSequence);
    output.inFlight = output.inFlight.slice(gone.length);
    output.acked = throughSequence;
    watchPlayback(conversation);
    const played = gone.filter(({ sequence }) => sequence <= playedSequence);
    settleFrames(conversation, played, false);
    settleFrames(conversation, gone.slice(played.length), true);
    pumpOutput(conversation);
  };

  const receiveMessage = (raw: string) => {
    const message = parseV3ClientMessage(raw);
    if (!message) return refuse("bad-message");
    if (message.type === "unsupported-version") return refuse("version-unsupported");
    if (message.type === "session.hello") {
      if (ready) return refuse("hello-order");
      ready = true;
      captions = message.captions === true;
      cancelHello();
      connection = engine({
        deviceId,
        connectionId,
        ...(credential === undefined ? {} : { credential }),
      });
      slog("v3-hello", { device: deviceId, captions });
      send({
        type: "session.ready",
        protocolVersion: v3ProtocolVersion,
        connectionId,
        ...(revision === undefined ? {} : { revision }),
        ...(onStatus === undefined ? {} : { takesStatus: true }),
        ...(onPress === undefined ? {} : { takesPresses: true }),
        inactivity: inactivityLimits,
      });
      tellSettings();
      watchIdle();
      return;
    }
    if (!ready) return refuse("hello-order");
    if (message.type === "device.status") {
      lastStatus = message.status;
      return onStatus?.(message.status);
    }
    if (message.type === "button.pressed") {
      if (!onPress) return refuse("bad-message");
      void receivePress(message.number, message.press);
      return;
    }
    if (message.type === "conversation.start") {
      const its = asking;
      asking = undefined;
      const isStrange = message.press !== undefined && message.press !== its?.press;
      if (current || isStrange || message.generation !== lastGeneration + 1)
        return refuse("conversation-order");
      void start(message, message.press === undefined ? undefined : its?.asks);
      return;
    }
    if (message.type === "conversation.sure") {
      if (message.generation > lastGeneration) return refuse("conversation-order");
      if (current?.generation !== message.generation || current.isSure) return;
      current.isSure = true;
      count(undefined);
      current.sure?.resolve();
      return;
    }
    if (message.type === "conversation.close") {
      if (message.generation > lastGeneration) return refuse("conversation-order");
      if (current?.generation === message.generation)
        finish(current, message.reason === "tap" ? "tap" : "client-stopped");
      return;
    }
    if (message.type === "output.ack") return receiveAck(message.generation, message.sequence);
    receiveCleared(message);
  };

  const receiveFrame = (raw: Uint8Array) => {
    if (!ready) return refuse("hello-order");
    const frame = decodeMicFrame(raw);
    if (!frame) return refuse("bad-message");
    if (frame.generation > lastGeneration) return refuse("audio-order");
    const conversation = current;
    if (!conversation || frame.generation !== conversation.generation) return;
    const { input } = conversation;
    if (conversation.state === "retiring") {
      input.late += 1;
      return;
    }
    if (conversation.state === "opening" || frame.sequence !== input.received + 1)
      return refuse("audio-order");
    input.received += 1;
    watchInput(conversation);
    if (conversation.state === "open") {
      if (input.bytes + frame.pcm16.byteLength > v3Limits.inputQueueBytes)
        return fail(conversation, "input-backlog");
      input.queue.push(frame.pcm16.slice());
      input.bytes += frame.pcm16.byteLength;
      if (input.received === 1)
        slog("v3-listening", {
          generation: conversation.generation,
          startToListeningMs: Math.round(clock.now() - conversation.startedAt),
        });
    }
    send({
      type: "input.ack",
      generation: conversation.generation,
      sequence: frame.sequence,
    });
    if (conversation.state === "open") void pumpInput(conversation);
  };

  // Resolves once everything this connection started has been cleaned up.
  const close = (code: number, reason: string): Promise<void> => {
    if (settled) return settled;
    slog("v3-close", { reason, kind: closeKind(reason) });
    cancelHello();
    cancelIdle?.();
    if (current) finish(current, "failed", undefined, false);
    closed = true;
    settled = cleanup.then(() => connection?.close()).catch(() => undefined);
    transport.close(code, reason);
    return settled;
  };

  return {
    receive: (raw: string | Uint8Array) => {
      if (closed) return;
      if (typeof raw === "string") receiveMessage(raw);
      else receiveFrame(raw);
    },
    tellSettings,
    close,
  };
};

export type ConversationSession = ReturnType<typeof createConversationSession>;
