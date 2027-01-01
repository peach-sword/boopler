import { v3PairingPath } from "./adding/messages.ts";
import type { DeviceSettings, DeviceStatus, Show } from "./adding/steps.ts";
import type { MonotonicClock } from "./clock.ts";
import { pressTimes, type Press } from "./press.ts";
import { isLowBattery, puckLightOf, type PuckLight } from "./puck-light.ts";
import {
  decodeSpeakerFrame,
  encodeMicFrame,
  parseV3ServerMessage,
  v3Limits,
  v3ProtocolVersion,
  v3SessionPath,
  type ClientCloseReason,
  type ConversationMetrics,
  type EndReason,
  type MemoryState,
  type V3ClientMessage,
  type V3ServerMessage,
} from "./v3-protocol.ts";

// The client half of protocol/puck-protocol-v3.md, without any screen or sound card: the phone, the
// desktop simulator and the regression run all use it.
export type ClientSocket = {
  readonly send: (message: string | Uint8Array) => void;
  readonly close: () => void;
};
export type SocketEvents = {
  readonly open: () => void;
  readonly message: (message: string | Uint8Array) => void;
  readonly closed: (reason?: string) => void;
};

export type AudioEvents = {
  // One 20 ms microphone frame of 640 bytes.
  readonly heard: (pcm16: Uint8Array) => void;
  // The speaker has played this frame.
  readonly played: (sequence: number) => void;
  readonly lost: (reason: "microphone-lost" | "audio-fault") => void;
};
// Microphone and speaker of one tap, both at once. It exists before either of them runs, so a tap can
// close it while the phone still switches its sound on.
export type AudioLink = {
  // Resolves once both run, and rejects when they can't. Nothing is played before.
  readonly ready: Promise<void>;
  readonly play: (sequence: number, pcm16: Uint8Array) => void;
  // Silences the speaker and forgets every frame it got so far. None of them is reported afterwards.
  readonly clear: () => void;
  // At any time, and for good: a microphone that doesn't run yet never starts.
  readonly close: () => void;
};

export type ClientProblem =
  | "microphone-denied"
  | "microphone-lost"
  | "audio-fault"
  | "no-companion"
  | "unreachable"
  | "unauthorized"
  | "busy"
  | "update-companion"
  | "update-app"
  | "unsupported"
  | "connection-lost"
  | "superseded"
  | "account"
  | "usage"
  | "content-filtered"
  | "provider"
  | "interrupted";

export type ClientView = {
  // Peach from the tap on. Green from the first microphone frame the companion accepted in this open
  // conversation until the microphone closes, except while he's thinking.
  readonly light: PuckLight;
  // Open together with the green light.
  readonly phase: "off" | "connecting" | "open" | "closing";
  // Whether the companion has opened the conversation, with or without a microphone yet.
  readonly opened: boolean;
  readonly problem?: ClientProblem;
};

export type ClientTrace =
  | "tap"
  | "hello"
  | "ready"
  | "start"
  | "open"
  | "microphone"
  | "light"
  | "listening"
  | "first-sent"
  | "first-voice"
  | "cleared"
  | "interrupted"
  | "warning"
  | "warning-reset"
  | "closing"
  | "ended"
  | "retired"
  | "pressed"
  | "press-answered";

export type ClientSummary = {
  readonly generation: number;
  readonly conversationId?: string;
  readonly outcome: "ended" | "failed" | "cancelled";
  readonly reason: EndReason | ClientCloseReason | "connection-lost" | "timeout";
  readonly problem?: ClientProblem;
  readonly tapToCaptureMs?: number;
  // The first visible light, which is peach.
  readonly tapToLightMs?: number;
  readonly tapToOpenMs?: number;
  readonly tapToFirstFrameMs?: number;
  // The first accepted frame, which turns the light green.
  readonly tapToListeningMs?: number;
  readonly openForMs?: number;
  readonly firstVoiceMs?: number;
  readonly sentFrames: number;
  // Without the frames that were thrown away.
  readonly playedFrames: number;
  // How often somebody talked over an answer, as the companion recognised it. One that doesn't report
  // that sends no count, so this is then how often the speaker was cleared, and the next two are left
  // out. An older companion would refuse them in the phone's log anyway.
  readonly interruptions: number;
  readonly clears?: number;
  readonly clearedFrames?: number;
  readonly warnings: number;
};

export type ConversationClientDeps<Companion> = {
  readonly clock: MonotonicClock;
  readonly companion: () => Companion | undefined;
  readonly connect: (companion: Companion, events: SocketEvents) => ClientSocket;
  // The HTTP status of a plain request to the v3 path, asked only after a refused connection. See whyRefused.
  readonly probe?: (companion: Companion) => Promise<number>;
  // Permission and audio settings, before anything is captured.
  readonly prepare?: () => Promise<"ready" | "microphone-denied" | "audio-fault">;
  readonly openAudio: (events: AudioEvents) => AudioLink;
  // Nothing means that the companion decides.
  readonly inactivitySeconds?: () => number | undefined;
  readonly captions?: boolean;
  readonly onView: (view: ClientView) => void;
  readonly sound: (kind: "warning" | "failure") => void;
  readonly caption?: (role: "user" | "assistant", text: string) => void;
  readonly trace?: (event: ClientTrace, facts?: Readonly<Record<string, number | string>>) => void;
  readonly onSummary?: (summary: ClientSummary) => void;
  readonly onRetired?: (result: {
    readonly unresolvedWork: boolean;
    readonly metrics: ConversationMetrics;
  }) => void;
  // The companion answered and accepts this device.
  readonly onReady?: (companion: { readonly takesPresses: boolean }) => void;
  // What the companion has decided for this device. With show, somebody is looking at its ring right now.
  readonly onSettings?: (settings: Partial<DeviceSettings>, show?: Show) => void;
  // What this device tells about itself, for a companion that wants to hear it.
  readonly status?: () => DeviceStatus;
  // A conversation just ended with battery <= 5% and not charging, right after the ring went off.
  readonly onLowBatteryBlink?: () => void;
  // What came of two presses, three, or a long one. It only shows on the ring, because somebody may be asleep.
  readonly onPressed?: (result: "done" | "failed") => void;
  // The companion doesn't know this device any more. True when the caller goes on from here, such as
  // by looking for a new home, so the tap doesn't end as a failure. With isGoodbye, its person has removed it there,
  // so it forgets everything, the Wi-Fi as well.
  readonly refused?: (isTapped: boolean, isGoodbye: boolean) => boolean;
};

// Why a companion refuses this device. It answers 401 to everybody it doesn't know, and only this question tells more: 410 means that
// somebody has removed the device there. An older companion doesn't know the question, and then the 401 counts.
export const whyRefused = async (ask: (path: string) => Promise<number>) => {
  const status = await ask(v3SessionPath);
  if (status !== 401) return status;
  const reason = await ask(v3PairingPath);
  return reason === 410 || reason === 503 ? reason : status;
};

export const clientTimes = { connectMs: 10_000, microphoneMs: 3_000 } as const;

// Microphone and speaker of one tap. They start as soon as the permission is there, mostly before
// the conversation is open.
type TapSound = {
  readonly tappedAt: number;
  isClosed: boolean;
  // Somebody may press again. Until that's clear, nothing of it goes out.
  isWaiting: boolean;
  link?: AudioLink;
  canPlay: boolean;
  // Sound that came before the speaker was ready.
  early: { readonly sequence: number; readonly pcm16: Uint8Array }[];
  // Captured frames that still wait for an open conversation or for room in the window.
  ring: Uint8Array[];
  capturedAt?: number;
  lightAt?: number;
  cancelWatch?: () => void;
};

type Talk = {
  readonly generation: number;
  readonly sound: TapSound;
  state: "opening" | "open" | "closing";
  conversationId?: string;
  openedAt?: number;
  firstSentAt?: number;
  listeningAt?: number;
  isThinking: boolean;
  sent: number;
  acknowledged: number;
  received: number;
  played: number;
  firstVoiceAt?: number;
  // Whether the companion reports interruptions itself.
  readonly isCounted: boolean;
  readonly interruptions: Set<number>;
  clears: number;
  clearedFrames: number;
  warnings: number;
  cancelTimer?: () => void;
};

// Somebody has pressed twice, three times or for long. Missing `press`: it isn't clear yet which one it is.
type Pressing = { readonly press?: Press; number?: number; cancel?: () => void };

type Link<Companion> = {
  readonly companion: Companion;
  // Somebody wants to know whether the companion still accepts this device, also without a tap.
  readonly isAsked: boolean;
  socket?: ClientSocket;
  opened: boolean;
  ready: boolean;
  countsInterruptions: boolean;
  takesStatus: boolean;
  takesPresses: boolean;
  generation: number;
  presses: number;
  retiring?: { readonly generation: number; readonly cancel: () => void };
  cancelConnect?: () => void;
};

const problemOf = (code: string | undefined): ClientProblem => {
  if (code === "account-changed") return "account";
  if (code === "usage-stopped") return "usage";
  if (code === "activity-unsupported") return "unsupported";
  if (code === "content-filtered") return "content-filtered";
  if (code === "open-timeout" || code === "provider-unavailable") return "provider";
  return "interrupted";
};

const windowBytes = v3Limits.phoneRingBytes;

const closeSound = (sound: TapSound) => {
  if (sound.isClosed) return;
  sound.isClosed = true;
  sound.cancelWatch?.();
  sound.link?.close();
  sound.ring = [];
  sound.early = [];
};

export const createConversationClient = <Companion>(deps: ConversationClientDeps<Companion>) => {
  const { clock } = deps;
  let link: Link<Companion> | undefined;
  let talk: Talk | undefined;
  // One tap that waits for the connection, the permission or the previous conversation's cleanup.
  let wanted:
    | {
        readonly sound: TapSound;
        prepared: boolean;
        // The press that it's for. Only the connection that has answered it knows what to say.
        readonly press?: { readonly number: number; readonly link: Link<Companion> };
      }
    | undefined;
  let pressing: Pressing | undefined;
  // Another press may follow the last tap. Until that's clear, he makes no sound, also if something has gone wrong.
  let first: { hasFailed: boolean } | undefined;
  // The refused connection whose reason is being looked up. Whatever comes after it ends the lookup.
  let refused: Link<Companion> | undefined;
  let lastTapAt = Number.NEGATIVE_INFINITY;
  let problem: ClientProblem | undefined;
  let shown = "";
  let disposed = false;

  const show = () => {
    const sound = talk?.sound ?? wanted?.sound;
    const isHeard = talk?.listeningAt !== undefined;
    const light = puckLightOf({
      mode: "live",
      isActive: sound !== undefined || pressing !== undefined,
      isHeard,
      isThinking: talk?.state === "open" && talk.isThinking,
    });
    const view: ClientView = {
      light,
      phase:
        talk?.state === "closing" ? "closing" : isHeard ? "open" : sound ? "connecting" : "off",
      opened: talk !== undefined && talk.state !== "opening",
      ...(problem ? { problem } : {}),
    };
    const key = JSON.stringify(view);
    if (key === shown) return;
    shown = key;
    deps.onView(view);
    if (!sound || sound.lightAt !== undefined) return;
    sound.lightAt = clock.now();
    deps.trace?.("light");
  };

  const dropWanted = () => {
    if (wanted) closeSound(wanted.sound);
    wanted = undefined;
  };

  // Silent, also when it went wrong.
  const endPress = (result?: "done" | "failed", kind?: ClientProblem) => {
    if (!pressing) return;
    pressing.cancel?.();
    pressing = undefined;
    problem = kind;
    if (result) deps.trace?.("press-answered", { result });
    show();
    if (result) deps.onPressed?.(result);
  };

  const trouble = (kind: ClientProblem) => {
    if (pressing?.press) return endPress("failed", kind);
    problem = kind;
    dropWanted();
    if (first) first.hasFailed = true;
    else deps.sound("failure");
    show();
  };

  const send = (message: V3ClientMessage | Uint8Array) => {
    const to = link;
    try {
      to?.socket?.send(message instanceof Uint8Array ? message : JSON.stringify(message));
      return true;
    } catch {
      if (to) lose(to, "connection-lost");
      return false;
    }
  };

  // Microphone first, then the light, then whatever is left to play. Returns whether the device should
  // play the brief 3x red low-battery blink right after the light goes off.
  const stopTalk = (
    current: Talk,
    outcome: ClientSummary["outcome"],
    reason: ClientSummary["reason"],
    kind?: ClientProblem,
    serverLowBattery = false,
  ): boolean => {
    if (talk !== current) return false;
    talk = undefined;
    current.cancelTimer?.();
    closeSound(current.sound);
    const { openedAt, firstVoiceAt, firstSentAt, listeningAt } = current;
    const { tappedAt, capturedAt, lightAt } = current.sound;
    const now = clock.now();
    const sinceTap = (at: number | undefined, name: string) =>
      at === undefined ? {} : { [name]: Math.round(at - tappedAt) };
    deps.trace?.("ended", { reason });
    deps.onSummary?.({
      generation: current.generation,
      ...(current.conversationId ? { conversationId: current.conversationId } : {}),
      outcome,
      reason,
      ...(kind ? { problem: kind } : {}),
      ...sinceTap(capturedAt, "tapToCaptureMs"),
      ...sinceTap(lightAt, "tapToLightMs"),
      ...sinceTap(openedAt, "tapToOpenMs"),
      ...sinceTap(firstSentAt, "tapToFirstFrameMs"),
      ...sinceTap(listeningAt, "tapToListeningMs"),
      ...(openedAt === undefined ? {} : { openForMs: Math.round(now - openedAt) }),
      ...(openedAt === undefined || firstVoiceAt === undefined
        ? {}
        : { firstVoiceMs: Math.round(firstVoiceAt - openedAt) }),
      sentFrames: current.sent,
      playedFrames: current.played - current.clearedFrames,
      ...(current.isCounted
        ? {
            interruptions: current.interruptions.size,
            clears: current.clears,
            clearedFrames: current.clearedFrames,
          }
        : { interruptions: current.clears }),
      warnings: current.warnings,
    });
    if (
      openedAt === undefined ||
      current.sound.isWaiting ||
      reason === "background" ||
      reason === "locked" ||
      reason === "settings"
    )
      return false;
    const deviceStatus = deps.status?.();
    return (
      serverLowBattery ||
      isLowBattery({ percent: deviceStatus?.battery, isCharging: deviceStatus?.isCharging })
    );
  };

  const drop = (to: Link<Companion>) => {
    if (link === to) link = undefined;
    to.cancelConnect?.();
    to.retiring?.cancel();
    const { socket } = to;
    to.socket = undefined;
    socket?.close();
  };

  const lose = (to: Link<Companion>, kind: ClientProblem) => {
    if (link !== to) return;
    // A removed pairing, another client or a needed update ends the waiting tap as well.
    const again = kind === "connection-lost" && wanted !== undefined && to.retiring !== undefined;
    drop(to);
    if (talk) {
      const shouldBlink = stopTalk(talk, "failed", "connection-lost", kind);
      trouble(kind);
      if (shouldBlink) deps.onLowBatteryBlink?.();
      return;
    }
    // A tap that waited for the old conversation's cleanup moves to a new connection.
    if (again) return connect();
    if (wanted || pressing?.press) return trouble(kind);
    if (kind === "update-app" || kind === "superseded") return trouble(kind);
    show();
  };

  const explain = async (to: Link<Companion>) => {
    if (link !== to) return;
    drop(to);
    const isTapped = wanted !== undefined || pressing?.press !== undefined;
    dropWanted();
    refused = isTapped || to.isAsked ? to : undefined;
    show();
    if (!refused) return;
    const status = await (
      deps.probe?.(to.companion) ?? Promise.reject(new Error("no probe"))
    ).catch(() => undefined);
    if (refused !== to) return;
    refused = undefined;
    const isGoodbye = status === 410;
    if ((status === 401 || isGoodbye) && deps.refused?.(isTapped, isGoodbye))
      return endPress("failed");
    if (!isTapped) return;
    if (status === undefined || status === 426) return trouble("unreachable");
    if (status === 401 || isGoodbye) return trouble("unauthorized");
    if (status === 503) return trouble("busy");
    // The computer answered over trusted TLS, but doesn't know continuous conversations.
    trouble("update-companion");
  };

  const retire = (to: Link<Companion>, generation: number) => {
    if (to.retiring) return;
    to.retiring = {
      generation,
      cancel: clock.schedule(v3Limits.clientRetiredMs, () => lose(to, "connection-lost")),
    };
  };

  const closeTalk = (reason: ClientCloseReason, kind?: ClientProblem) => {
    const current = talk;
    const to = link;
    if (!current || !to) return;
    const shouldBlink = stopTalk(
      current,
      kind ? "failed" : current.openedAt === undefined ? "cancelled" : "ended",
      reason,
      kind,
    );
    retire(to, current.generation);
    send({ type: "conversation.close", generation: current.generation, reason });
    if (kind) trouble(kind);
    else show();
    if (shouldBlink) deps.onLowBatteryBlink?.();
  };

  const pumpInput = (current: Talk) => {
    const { ring } = current.sound;
    const isMine = () => talk === current;
    while (
      isMine() &&
      current.openedAt !== undefined &&
      !current.sound.isWaiting &&
      ring.length > 0 &&
      current.sent - current.acknowledged < v3Limits.windowFrames
    ) {
      const pcm16 = ring.shift()!;
      current.sent += 1;
      if (!send(encodeMicFrame(current.generation, current.sent, pcm16))) return;
      if (current.firstSentAt === undefined) {
        current.firstSentAt = clock.now();
        deps.trace?.("first-sent");
      }
    }
  };

  const loseSound = (sound: TapSound, reason: "microphone-lost" | "audio-fault") => {
    if (sound.isClosed) return;
    if (talk?.sound === sound) closeTalk(reason, reason);
    else trouble(reason);
  };

  // The tap's beginning would be lost, so it ends as a whole.
  const overflow = (sound: TapSound) => {
    if (talk?.sound !== sound) return trouble(link?.ready ? "connection-lost" : "unreachable");
    if (link) lose(link, talk.state === "opening" ? "provider" : "connection-lost");
  };

  const watchMicrophone = (sound: TapSound) => {
    sound.cancelWatch?.();
    sound.cancelWatch = clock.schedule(clientTimes.microphoneMs, () =>
      loseSound(sound, "microphone-lost"),
    );
  };

  const audioEvents = (sound: TapSound): AudioEvents => ({
    heard: (pcm16) => {
      if (sound.isClosed) return;
      if (pcm16.byteLength !== v3Limits.frameBytes) return loseSound(sound, "audio-fault");
      watchMicrophone(sound);
      if ((sound.ring.length + 1) * v3Limits.frameBytes > windowBytes) return overflow(sound);
      sound.ring.push(pcm16);
      if (sound.capturedAt === undefined) {
        sound.capturedAt = clock.now();
        deps.trace?.("microphone");
      }
      if (talk?.sound === sound) pumpInput(talk);
    },
    played: (sequence) => {
      const current = talk;
      // Late reports of cleared or older frames count for nothing.
      if (current?.sound !== sound || sequence !== current.played + 1) return;
      current.played = sequence;
      send({ type: "output.ack", generation: current.generation, sequence });
    },
    lost: (reason) => loseSound(sound, reason),
  });

  const openSound = (sound: TapSound) => {
    watchMicrophone(sound);
    const audio = deps.openAudio(audioEvents(sound));
    if (sound.isClosed) return audio.close();
    sound.link = audio;
    audio.ready.then(
      () => {
        if (sound.isClosed) return;
        sound.canPlay = true;
        for (const { sequence, pcm16 } of sound.early.splice(0)) audio.play(sequence, pcm16);
      },
      () => loseSound(sound, "audio-fault"),
    );
  };

  const start = (to: Link<Companion>) => {
    if (!wanted?.prepared || !to.ready || to.retiring || talk) return;
    const { press, sound } = wanted;
    if (press && press.link !== to) return trouble("connection-lost");
    wanted = undefined;
    problem = undefined;
    to.generation += 1;
    const current: Talk = {
      generation: to.generation,
      sound,
      state: "opening",
      isThinking: false,
      sent: 0,
      acknowledged: 0,
      received: 0,
      played: 0,
      isCounted: to.countsInterruptions,
      interruptions: new Set(),
      clears: 0,
      clearedFrames: 0,
      warnings: 0,
    };
    talk = current;
    current.cancelTimer = clock.schedule(v3Limits.clientOpenMs, () => {
      if (link === to) lose(to, "provider");
    });
    const seconds = deps.inactivitySeconds?.();
    deps.trace?.("start");
    send({
      type: "conversation.start",
      generation: current.generation,
      ...(seconds === undefined ? {} : { inactivitySeconds: seconds }),
      ...(press ? { press: press.number } : {}),
      ...(sound.isWaiting && to.takesPresses ? { waits: true } : {}),
    });
    show();
  };

  const sendPress = (to: Link<Companion>) => {
    if (!pressing?.press || !to.ready || pressing.number !== undefined) return;
    if (!to.takesPresses) return trouble("update-companion");
    to.presses += 1;
    pressing.number = to.presses;
    pressing.cancel?.();
    pressing.cancel = clock.schedule(pressTimes.answerMs, () => endPress("failed"));
    send({ type: "button.pressed", number: to.presses, press: pressing.press });
  };

  const broken = (to: Link<Companion>) => lose(to, "interrupted");

  const tellStatus = () => {
    if (!link?.ready || !link.takesStatus || !deps.status) return;
    send({ type: "device.status", status: deps.status() });
  };

  const receive = (to: Link<Companion>, message: V3ServerMessage) => {
    if (message.type === "session.ready") {
      if (to.ready) return broken(to);
      to.ready = true;
      to.countsInterruptions = message.countsInterruptions === true;
      to.takesStatus = message.takesStatus === true;
      to.takesPresses = message.takesPresses === true;
      to.cancelConnect?.();
      deps.trace?.("ready");
      deps.onReady?.({ takesPresses: to.takesPresses });
      tellStatus();
      sendPress(to);
      return start(to);
    }
    if (message.type === "button.answered") {
      // Somebody has pressed him again meanwhile, so nobody waits for this any more.
      if (!pressing || pressing.number !== message.number) return;
      if (message.result !== "talk") return endPress(message.result);
      deps.trace?.("press-answered", { result: message.result });
      pressing.cancel?.();
      pressing = undefined;
      return void want({ press: { number: message.number, link: to } });
    }
    if (message.type === "device.settings")
      return deps.onSettings?.(message.settings, message.show);
    if (message.type === "error")
      return lose(
        to,
        message.code === "version-unsupported"
          ? "update-companion"
          : message.code === "update-required"
            ? "update-app"
            : "interrupted",
      );
    if (!to.ready || message.generation > to.generation) return broken(to);
    if (message.type === "conversation.retired") {
      if (to.retiring?.generation !== message.generation) return;
      to.retiring.cancel();
      to.retiring = undefined;
      deps.trace?.("retired");
      deps.onRetired?.({ unresolvedWork: message.unresolvedWork, metrics: message.metrics });
      start(to);
      return show();
    }
    const current = talk;
    // What still arrives for a conversation this side has closed changes nothing.
    if (!current || current.generation !== message.generation) return;
    switch (message.type) {
      case "conversation.open": {
        if (current.state !== "opening") return broken(to);
        current.state = "open";
        current.conversationId = message.conversationId;
        current.openedAt = clock.now();
        current.cancelTimer?.();
        deps.trace?.("open", { memory: message.memory satisfies MemoryState });
        show();
        return pumpInput(current);
      }
      case "input.ack":
        if (message.sequence !== current.acknowledged + 1 || message.sequence > current.sent)
          return broken(to);
        current.acknowledged = message.sequence;
        if (current.listeningAt === undefined) {
          current.listeningAt = clock.now();
          deps.trace?.("listening");
          show();
        }
        return pumpInput(current);
      case "output.clear": {
        const { throughSequence } = message;
        if (throughSequence !== current.received) return broken(to);
        if (current.sound.canPlay) current.sound.link?.clear();
        current.sound.early = [];
        const playedSequence = current.played;
        current.played = throughSequence;
        current.clears += 1;
        current.clearedFrames += throughSequence - playedSequence;
        deps.trace?.("cleared");
        send({
          type: "output.cleared",
          generation: current.generation,
          throughSequence,
          playedSequence,
        });
        return;
      }
      case "conversation.thinking":
        current.isThinking = message.thinking;
        return show();
      case "conversation.interrupted":
        if (current.interruptions.has(message.utterance)) return;
        current.interruptions.add(message.utterance);
        return deps.trace?.("interrupted");
      case "inactivity.warning":
        current.warnings += 1;
        deps.trace?.("warning");
        return deps.sound("warning");
      case "inactivity.reset":
        return deps.trace?.("warning-reset");
      case "conversation.closing":
        current.state = "closing";
        deps.trace?.("closing");
        return show();
      case "conversation.ended": {
        const kind = message.reason === "failed" ? problemOf(message.error) : undefined;
        const shouldBlink = stopTalk(
          current,
          kind ? "failed" : "ended",
          message.reason,
          kind,
          message.lowBattery === true,
        );
        retire(to, current.generation);
        if (kind) trouble(kind);
        else show();
        if (shouldBlink) deps.onLowBatteryBlink?.();
        return;
      }
      case "caption":
        return deps.caption?.(message.role, message.text);
    }
  };

  const receiveSound = (to: Link<Companion>, raw: Uint8Array) => {
    const frame = decodeSpeakerFrame(raw);
    if (!frame || frame.generation > to.generation) return broken(to);
    const current = talk;
    if (!current || current.generation !== frame.generation) return;
    if (current.state === "opening" || frame.sequence !== current.received + 1) return broken(to);
    current.received = frame.sequence;
    if (current.firstVoiceAt === undefined) {
      current.firstVoiceAt = clock.now();
      deps.trace?.("first-voice");
    }
    if (current.sound.canPlay) current.sound.link?.play(frame.sequence, frame.pcm16);
    else current.sound.early.push({ sequence: frame.sequence, pcm16: frame.pcm16 });
  };

  const connect = (isAsked = false) => {
    const companion = deps.companion();
    if (!companion) return isAsked ? undefined : trouble("no-companion");
    const to: Link<Companion> = {
      companion,
      isAsked,
      opened: false,
      ready: false,
      countsInterruptions: false,
      takesStatus: false,
      takesPresses: false,
      generation: 0,
      presses: 0,
    };
    link = to;
    to.cancelConnect = clock.schedule(clientTimes.connectMs, () => lose(to, "unreachable"));
    const isMine = () => link === to;
    try {
      to.socket = deps.connect(companion, {
        open: () => {
          if (!isMine()) return;
          to.opened = true;
          deps.trace?.("hello");
          send({
            type: "session.hello",
            protocolVersion: v3ProtocolVersion,
            ...(deps.captions ? { captions: true } : {}),
          });
        },
        message: (raw) => {
          if (!isMine()) return;
          if (typeof raw !== "string") return receiveSound(to, raw);
          const message = parseV3ServerMessage(raw);
          if (message === undefined) return broken(to);
          if (message !== "unknown") receive(to, message);
        },
        closed: (reason) => {
          if (!isMine()) return;
          if (!to.opened) return void explain(to);
          if (reason === "update-required") return lose(to, "update-app");
          if (reason === "pairing-revoked") {
            lose(to, "unauthorized");
            // The companion says the same when it can't read its list. Only its answer to a new
            // connection tells whether this device was really removed.
            if (deps.refused && !link) connect(true);
            return;
          }
          lose(to, reason === "superseded" ? "superseded" : "connection-lost");
        },
      });
    } catch {
      lose(to, "unreachable");
    }
    show();
  };

  const want = async ({
    isWaiting = false,
    press,
  }: {
    readonly isWaiting?: boolean;
    readonly press?: NonNullable<typeof wanted>["press"];
  } = {}) => {
    const sound: TapSound = {
      tappedAt: clock.now(),
      isClosed: false,
      isWaiting,
      canPlay: false,
      early: [],
      ring: [],
    };
    const mine = { sound, prepared: false, ...(press ? { press } : {}) };
    wanted = mine;
    refused = undefined;
    problem = undefined;
    show();
    const ready = await (deps.prepare?.() ?? Promise.resolve("ready" as const)).catch(
      () => "audio-fault" as const,
    );
    if (wanted !== mine) return;
    if (ready !== "ready") return trouble(ready);
    const to = link;
    if (!to) return;
    mine.prepared = true;
    openSound(sound);
    start(to);
  };

  // It was the first press of several, so nobody wanted to talk.
  const takeBack = () => {
    first = undefined;
    pressing ??= {};
    dropWanted();
    if (talk) closeTalk("tap");
    show();
  };

  return {
    // One finger lift, key press or screen reader activation. It opens or closes, never both. With
    // isFirst, more presses may follow, and its sound stays here until settle().
    tap: (isFirst = false) => {
      const now = clock.now();
      if (disposed || now - lastTapAt < v3Limits.tapDebounceMs) return;
      lastTapAt = now;
      deps.trace?.("tap");
      endPress();
      first = undefined;
      if (talk) return closeTalk("tap");
      if (wanted) {
        dropWanted();
        return show();
      }
      if (isFirst) first = { hasFailed: false };
      void want({ isWaiting: isFirst });
      if (!link) connect();
    },
    settle: () => {
      if (pressing && !pressing.press) endPress();
      if (first?.hasFailed) deps.sound("failure");
      first = undefined;
      const sound = talk?.sound ?? wanted?.sound;
      if (!sound) return;
      const { isWaiting } = sound;
      sound.isWaiting = false;
      if (!talk) return;
      if (isWaiting && link?.takesPresses)
        send({ type: "conversation.sure", generation: talk.generation });
      if (talk) pumpInput(talk);
    },
    takeBack,
    // Two presses, three, or a long one. The companion knows what it's for. Only this connection hears of it, and never later.
    press: (press: Press) => {
      if (disposed) return;
      deps.trace?.("pressed", { press });
      takeBack();
      pressing?.cancel?.();
      problem = undefined;
      refused = undefined;
      pressing = {
        press,
        cancel: clock.schedule(clientTimes.connectMs, () => trouble("unreachable")),
      };
      show();
      if (!link) connect();
      else sendPress(link);
    },
    // Without a conversation: the microphone stays off until somebody taps. A failure stays silent.
    connect: () => {
      if (!disposed && !link) connect(true);
    },
    isConnected: () => link?.ready === true,
    tellStatus,
    // The app was locked or left, or its settings changed. Coming back opens nothing.
    interrupt: (reason: Exclude<ClientCloseReason, "tap">) => {
      endPress();
      dropWanted();
      refused = undefined;
      problem = undefined;
      if (talk) closeTalk(reason);
      if (link) drop(link);
      show();
    },
    // Whether a conversation runs, opens or is about to.
    busy: () => talk !== undefined || wanted !== undefined,
    dispose: () => {
      disposed = true;
      endPress();
      dropWanted();
      refused = undefined;
      if (talk) closeTalk("background");
      if (link) drop(link);
      show();
    },
  };
};

export type ConversationClient = ReturnType<typeof createConversationClient>;
