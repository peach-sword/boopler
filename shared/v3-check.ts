import assert from "node:assert/strict";

import { createConversationLight } from "./conversation-light.ts";
import type { DeviceStatus } from "./adding/steps.ts";
import { createManualClock } from "./manual-clock.ts";
import { aboveAudibleFloor, int16ToBytes } from "./pcm.ts";
import { createPresses, type Press, type PressCount } from "./press.ts";
import { countedLights, type PuckLight } from "./puck-light.ts";
import { repeatsButler } from "./v3-echo.ts";
import {
  createConversationClient,
  type AudioEvents,
  type ClientProblem,
  type ClientSummary,
  type ClientView,
  type SocketEvents,
} from "./v3-client.ts";
import {
  ConversationError,
  type CloseReceipt,
  type ConversationEngine,
  type ConversationEvents,
} from "./v3-engine.ts";
import type { SpeechSource } from "./v3-inactivity.ts";
import {
  encodeMicFrame,
  parseV3ClientMessage,
  parseV3ServerMessage,
  v3Limits,
  type ConversationMetrics,
} from "./v3-protocol.ts";
import { hasSpokenWords, isGoodbye, isThanks } from "./v3-goodbye.ts";
import type { ToolAnswer, ToolCall, ToolHub } from "./tool-hub.ts";
import { createConversationCore } from "./v3-conversation.ts";
import { createConversationSession, type PressOutcome } from "./v3-session.ts";

// Runs both halves of the v3 protocol against each other: the client that the phone uses and the
// companion's gateway, with a stand-in for the voice provider. Time is controlled, so minutes of
// conversation take a moment and every deadline is exact. No network, sound card or account.
const frameMs = 20;
const on = (count: PressCount, lights?: number) =>
  countedLights(count, lights).flatMap((isOn, at) => (isOn ? [at] : []));
const loud = int16ToBytes(
  Int16Array.from({ length: 320 }, (_, index) =>
    Math.round(6_000 * Math.sin((2 * Math.PI * 300 * index) / 16_000)),
  ),
);
const quiet = new Uint8Array(640);
// Speech whose first sample tells which frame since the start it is.
const numbered = (number: number) => {
  const frame = loud.slice();
  new DataView(frame.buffer).setInt16(0, number, true);
  return frame;
};
const numberOf = (pcm16: Uint8Array) =>
  new DataView(pcm16.buffer, pcm16.byteOffset).getInt16(0, true);
const upTo = (count: number) => Array.from({ length: count }, (_, index) => index + 1);

const settle = async () => {
  for (let turn = 0; turn < 12; turn += 1) await Promise.resolve();
};

const nothing = () => undefined;
const aMoment = () => Bun.sleep(1_100);

type RoomOptions = {
  readonly seconds?: number;
  readonly permission?: "ready" | "microphone-denied";
  readonly status?: number;
  readonly refusedAfterMs?: number;
  readonly probe?: () => Promise<number>;
  readonly companion?: false;
  // How long the phone takes to switch its microphone and speaker on.
  readonly soundOn?: () => Promise<void>;
  readonly opens?: () => Promise<{ readonly memory: "fresh" }>;
  readonly close?: () => Promise<CloseReceipt>;
  readonly farewell?: (
    say: (ms: number, source?: SpeechSource) => void,
    wait: (ms: number) => Promise<void>,
  ) => Promise<void>;
  readonly deviceStatus?: () => DeviceStatus;
  readonly onLowBatteryBlink?: () => void;
  // What the software does for a press. Without it, it's an older one.
  readonly onPress?: (press: Press) => Promise<PressOutcome>;
  readonly inUse?: readonly Press[];
};

const createRoom = (options: RoomOptions = {}) => {
  const { clock, advance } = createManualClock();
  const log: { event: string; at: number; fields: Record<string, unknown> }[] = [];
  const views: ClientView[] = [];
  // What the desktop window shows from the same companion's log.
  const windowLights: PuckLight[] = [];
  const windowLight = createConversationLight((light) => windowLights.push(light));
  const sounds: string[] = [];
  const summaries: ClientSummary[] = [];
  const wire: { from: "client" | "companion"; at: number; message: Record<string, unknown> }[] = [];
  const retired: boolean[] = [];
  const receipts: ConversationMetrics[] = [];
  let events: ConversationEvents | undefined;
  let heardByProvider = 0;
  const wordsHeard: number[] = [];
  let takesSound = true;
  const canTake = () => takesSound;
  let workCancelled = 0;
  let opened = 0;
  let closes = 0;
  const asked: (string | undefined)[] = [];
  const seenCounts: (PressCount | undefined)[] = [];
  const pressed: string[] = [];
  let providerSpeech: { source: SpeechSource; frames: number }[] = [];
  let utterance = 0;

  // The phone's sound card: one frame in and one frame out every 20 ms.
  let audio: AudioEvents | undefined;
  let lastAudio: AudioEvents | undefined;
  let captured = 0;
  let numbers = false;
  let playing: { readonly sequence: number; readonly audible: boolean }[] = [];
  let playedSound = 0;
  // What the speaker did in each 20 ms: "s" for sound, "q" for a quiet frame, "-" with nothing to play.
  let speaker = "";
  let audioCloses = 0;
  let isLoud = false;
  let microphoneWorks = true;
  let online = true;
  const isOnline = () => online;
  const flushes: (() => void)[] = [];

  const say = (ms: number, source?: SpeechSource) => {
    providerSpeech.push({
      source: source ?? { kind: "answer", utterance },
      frames: Math.round(ms / frameMs),
    });
  };

  const engine: ConversationEngine = () => ({
    open: ({ asks }, given) => {
      events = given;
      opened += 1;
      asked.push(asks);
      return {
        opened: options.opens?.() ?? Promise.resolve({ memory: "fresh" as const }),
        appendAudio: async (pcm16) => {
          while (!canTake()) await new Promise<void>((resolve) => clock.schedule(100, resolve));
          heardByProvider += 1;
          wordsHeard.push(numberOf(pcm16));
        },
        played: () => undefined,
        cancelWork: () => {
          workCancelled += 1;
        },
        farewell: () =>
          options.farewell?.(
            say,
            (ms) => new Promise<void>((resolve) => clock.schedule(ms, resolve)),
          ) ?? Promise.resolve(),
        close: () => {
          closes += 1;
          return options.close?.() ?? Promise.resolve({ confirmed: true, unresolvedWork: false });
        },
      };
    },
    close: async () => undefined,
  });

  const sockets: {
    readonly cut: (code?: string) => void;
    readonly inject: (raw: string | Uint8Array) => void;
  }[] = [];
  const connect = (_companion: string, client: SocketEvents) => {
    if (options.status !== undefined) {
      if (options.refusedAfterMs === undefined) queueMicrotask(() => client.closed());
      else clock.schedule(options.refusedAfterMs, () => client.closed());
      return { send: () => undefined, close: () => undefined };
    }
    let live = true;
    const waiting: (() => void)[] = [];
    const flush = () => {
      while (isOnline() && waiting.length > 0) waiting.shift()!();
    };
    flushes.push(flush);
    const pass = (run: () => void) => {
      waiting.push(run);
      queueMicrotask(flush);
    };
    const note = (from: "client" | "companion", raw: string | Uint8Array) => {
      if (typeof raw !== "string") return;
      const message = JSON.parse(raw) as Record<string, unknown>;
      if (message.type !== "input.ack" && message.type !== "output.ack")
        wire.push({ from, at: clock.now(), message });
    };
    const session = createConversationSession({
      deviceId: "check-phone",
      engine,
      clock,
      ...(options.deviceStatus ? { onStatus: () => undefined } : {}),
      ...(options.onPress ? { onPress: options.onPress } : {}),
      onCount: (count) => seenCounts.push(count),
      log: (event, fields) => {
        log.push({ event, at: clock.now(), fields: { ...fields } });
        windowLight.observe({ event, ...fields });
      },
      transport: {
        json: (message) => {
          const raw = JSON.stringify(message);
          note("companion", raw);
          pass(() => live && client.message(raw));
          return true;
        },
        binary: (frame) => {
          pass(() => live && client.message(frame));
          return true;
        },
        close: (_code, reason) => {
          pass(() => {
            if (!live) return;
            live = false;
            client.closed(reason);
          });
        },
      },
    });
    const receive = (raw: string | Uint8Array) => {
      note("client", raw);
      session.receive(raw);
    };
    pass(() => live && client.open());
    sockets.push({
      cut: (reason = "network") => {
        live = false;
        client.closed(reason);
        void session.close(1006, "network");
      },
      inject: receive,
    });
    return {
      send: (raw: string | Uint8Array) => pass(() => receive(raw)),
      close: () => {
        if (!live) return;
        live = false;
        void session.close(1000, "closed");
      },
    };
  };

  const client = createConversationClient<string>({
    clock,
    companion: () => (options.companion === false ? undefined : "companion"),
    connect,
    probe: () => options.probe?.() ?? Promise.resolve(options.status ?? 426),
    prepare: async () => options.permission ?? "ready",
    openAudio: (given) => {
      let isClosed = false;
      playing = [];
      const ready = (options.soundOn?.() ?? Promise.resolve()).then(() => {
        if (isClosed) throw new Error("closed before the sound was on");
        audio = given;
        lastAudio = given;
      });
      return {
        ready,
        play: (sequence, pcm16) => playing.push({ sequence, audible: aboveAudibleFloor(pcm16) }),
        clear: () => {
          playing = [];
        },
        close: () => {
          isClosed = true;
          audioCloses += 1;
          audio = undefined;
          playing = [];
        },
      };
    },
    ...(options.seconds === undefined ? {} : { inactivitySeconds: () => options.seconds! }),
    ...(options.deviceStatus ? { status: options.deviceStatus } : {}),
    ...(options.onLowBatteryBlink ? { onLowBatteryBlink: options.onLowBatteryBlink } : {}),
    onPressed: (result) => pressed.push(result),
    onView: (view) => views.push(view),
    sound: (kind) => sounds.push(kind),
    onSummary: (summary) => summaries.push(summary),
    onRetired: ({ unresolvedWork, metrics }) => {
      retired.push(unresolvedWork);
      receipts.push(metrics);
    },
  });

  // The room as time goes by. A microphone frame every 20 ms, and one played frame.
  const pass = async (ms: number) => {
    for (let spent = 0; spent < ms; spent += frameMs) {
      const speech = providerSpeech[0];
      if (speech) {
        events?.audio(loud, speech.source);
        speech.frames -= 1;
        if (speech.frames <= 0) providerSpeech.shift();
      } else events?.audio(quiet, { kind: "other" });
      const next = playing.shift();
      speaker += next === undefined ? "-" : next.audible ? "s" : "q";
      if (next !== undefined) {
        if (next.audible) playedSound += 1;
        audio?.played(next.sequence);
      }
      if (microphoneWorks && audio) {
        captured += 1;
        audio.heard(numbers ? numbered(captured) : isLoud ? loud : quiet);
      }
      await settle();
      advance(frameMs);
      await settle();
    }
  };

  // What the ring counts, and what the companion knows of it, each with its time.
  const counts: (readonly [PressCount | undefined, number])[] = [];
  const finger = createPresses({
    clock,
    inUse: () => options.inUse ?? [],
    onCount: (count) => counts.push([count, clock.now()]),
    talks: client,
  });
  // Each number is how long the finger stays down, or how long it's away, by turns.
  const presses = async (...times: readonly number[]) => {
    for (const [index, ms] of times.entries()) {
      if (index % 2 === 0) finger.down();
      await pass(ms);
      if (index % 2 === 0) finger.up();
      await settle();
    }
  };

  const messages = (type: string) =>
    wire.filter(({ from, message }) => from === "companion" && message.type === type);

  return {
    client,
    clock,
    asked,
    pressed,
    presses,
    counts,
    afterCount: finger.afterCount,
    seenCounts,
    pass,
    say,
    settle,
    wire,
    log,
    views,
    windowLights,
    sounds,
    summaries,
    retired,
    receipts,
    messages,
    sockets,
    tap: async () => {
      client.tap();
      await settle();
    },
    open: async () => {
      client.tap();
      await settle();
      assert.equal(views.at(-1)?.light, "connecting", "peach before any microphone frame");
      await pass(frameMs);
      assert.deepEqual(
        views.at(-1),
        { light: "listening", phase: "open", opened: true },
        "green once the companion accepted the microphone's first frame",
      );
    },
    // From now on each microphone frame is speech and carries its number, or is quiet again.
    count: (value = true) => {
      numbers = value;
    },
    captured: () => captured,
    wordsHeard,
    lastAudio: () => lastAudio!,
    // Someone talks for so long, and pieces of the words arrive all the while.
    talk: async (ms: number) => {
      utterance += 1;
      isLoud = true;
      for (let spent = 0; spent < ms; spent += 500) {
        events!.heard(spent === 0);
        await pass(Math.min(500, ms - spent));
      }
      isLoud = false;
      return utterance;
    },
    events: () => events!,
    hush: () => {
      providerSpeech = [];
    },
    light: () => views.at(-1)?.light ?? "off",
    problem: () => views.at(-1)?.problem,
    capturing: () => audio !== undefined,
    audioCloses: () => audioCloses,
    heardByProvider: () => heardByProvider,
    playedSound: () => playedSound,
    speaker: () => speaker,
    speakerQueue: () => playing.length,
    workCancelled: () => workCancelled,
    opened: () => opened,
    closes: () => closes,
    takesSound: (value: boolean) => {
      takesSound = value;
    },
    microphoneWorks: (value: boolean) => {
      microphoneWorks = value;
    },
    online: (value: boolean) => {
      online = value;
      for (const flush of flushes) flush();
    },
    lose: (reason: "microphone-lost" | "audio-fault") => audio?.lost(reason),
    end: () => messages("conversation.ended").at(-1)?.message,
  };
};

type Room = ReturnType<typeof createRoom>;

const endedAfter = (room: Room) => {
  const open = room.messages("conversation.open").at(-1)!;
  const end = room.messages("conversation.ended").at(-1);
  return end ? end.at - open.at : undefined;
};
// Each light once, in the order it was shown.
const lightsOf = (views: readonly ClientView[]) =>
  views.map(({ light }) => light).filter((light, index, all) => light !== all[index - 1]);
const near = (actual: number | undefined, expected: number, what: string, slack = 60) =>
  assert.ok(
    actual !== undefined && Math.abs(actual - expected) <= slack,
    `${what}: expected about ${expected} ms, got ${actual}`,
  );

const playAll = async (room: Room, ms: number) => {
  const before = room.playedSound();
  const frames = Math.round(ms / frameMs);
  room.say(ms);
  for (let step = 0; step < frames + 200 && room.playedSound() - before < frames; step += 1)
    await room.pass(frameMs);
  return room.clock.now();
};

const startCoreSession = async (seconds = 30) => {
  const { clock, advance } = createManualClock();
  let core: ReturnType<typeof createConversationCore> | undefined;
  let speechFrames = 0;
  const sent: Record<string, unknown>[] = [];
  let playing: { readonly sequence: number; readonly audible: boolean }[] = [];
  let playedAudible = 0;
  let audio: AudioEvents | undefined;
  const views: ClientView[] = [];
  const sounds: string[] = [];

  const engine: ConversationEngine = () => ({
    open: ({ conversationId, generation }, given) => {
      core = createConversationCore({
        route: "official",
        name: "official",
        deviceId: "check-phone",
        conversationId,
        generation,
        events: given,
        log: nothing,
        provider: { say: nothing, stopWork: nothing },
      });
      core.begin();
      return {
        opened: Promise.resolve({ memory: "fresh" as const }),
        appendAudio: async () => undefined,
        played: (place, cleared) => core?.played(place, cleared),
        cancelWork: () => core?.cancelWork(),
        farewell: () => core?.farewell(() => false) ?? Promise.resolve(),
        close: async () => {
          core?.cancelWork();
          core?.dispose();
          return { confirmed: true, unresolvedWork: false };
        },
      };
    },
    close: async () => undefined,
  });

  const client = createConversationClient<string>({
    clock,
    companion: () => "companion",
    connect: (_c, sock) => {
      let live = true;
      const session = createConversationSession({
        deviceId: "check-phone",
        engine,
        clock,
        transport: {
          json: (message) => {
            const raw = JSON.stringify(message);
            sent.push(JSON.parse(raw) as Record<string, unknown>);
            queueMicrotask(() => live && sock.message(raw));
            return true;
          },
          binary: (frame) => {
            queueMicrotask(() => live && sock.message(frame));
            return true;
          },
          close: (_code, reason) => {
            queueMicrotask(() => {
              if (!live) return;
              live = false;
              sock.closed(reason);
            });
          },
        },
      });
      queueMicrotask(() => live && sock.open());
      return {
        send: (raw) => queueMicrotask(() => session.receive(raw)),
        close: () => {
          if (!live) return;
          live = false;
          void session.close(1000, "closed");
        },
      };
    },
    openAudio: (given) => {
      audio = given;
      return {
        ready: Promise.resolve(),
        play: (sequence, pcm16) => playing.push({ sequence, audible: aboveAudibleFloor(pcm16) }),
        clear: () => {
          playing = [];
        },
        close: () => {
          audio = undefined;
          playing = [];
        },
      };
    },
    inactivitySeconds: () => seconds,
    onView: (view) => views.push(view),
    sound: (kind) => sounds.push(kind),
  });

  const pass = async (ms: number) => {
    for (let spent = 0; spent < ms; spent += frameMs) {
      if (speechFrames > 0) {
        core?.hearProvider(loud);
        speechFrames -= 1;
      } else {
        core?.hearProvider(quiet);
      }
      const next = playing.shift();
      if (next !== undefined) {
        if (next.audible) playedAudible += 1;
        audio?.played(next.sequence);
      }
      audio?.heard(quiet);
      await settle();
      advance(frameMs);
      await settle();
    }
  };

  client.tap();
  await settle();
  await pass(frameMs);
  assert.equal(views.at(-1)?.light, "listening");

  return {
    core: () => core!,
    pass,
    reply: async (text: string, ms = 400) => {
      const before = playedAudible;
      const frames = Math.round(ms / frameMs);
      core!.hear("assistant", text, false);
      speechFrames += frames;
      for (let step = 0; step < frames + 200; step += 1) {
        if (playedAudible - before >= frames) break;
        await pass(frameMs);
      }
      core!.hear("assistant", "", true);
    },
    light: () => views.at(-1)?.light ?? "off",
    sounds,
    end: () => sent.findLast(({ type }) => type === "conversation.ended"),
    warnings: () => sent.filter(({ type }) => type === "inactivity.warning"),
    dispose: () => client.dispose(),
  };
};

// A new tap that already captures while the previous conversation is still cleaned up.
const tapDuringCleanup = async () => {
  const closes = [new Promise<never>(() => undefined)];
  const room = createRoom({
    close: () => closes.shift() ?? Promise.resolve({ confirmed: true, unresolvedWork: false }),
  });
  await room.open();
  await room.pass(200);
  await room.tap();
  await room.pass(200);
  const [before, heard] = [room.captured(), room.heardByProvider()];
  room.count();
  await room.tap();
  await room.pass(400);
  assert.deepEqual(room.views.at(-1), { light: "connecting", phase: "connecting", opened: false });
  return { room, before, heard };
};

const saved = async () => ({ saved: true }) as const;
const why = { en: "I may not know that any more.", de: "Das darf ich nicht mehr wissen." };
/** A conversation that knows something from earlier, until that may not be used any more. */
const beginKnowing = async () => {
  let [goodbyes, place] = [0, 0];
  const says: string[] = [];
  const stopped: string[] = [];
  let isTaken = false;
  const retirement = new AbortController();
  const tool = Promise.withResolvers<ToolAnswer>();
  const core = createConversationCore({
    route: "official",
    name: "official",
    deviceId: "b-00000001",
    credential: "c",
    conversationId: "c",
    generation: 1,
    events: {
      heard: nothing,
      audio: () => (place += 1),
      interrupted: nothing,
      work: nothing,
      goodbye: () => (goodbyes += 1),
      caption: nothing,
      memoryCleared: () => assert.fail("he isn't cut off"),
      failed: () => assert.fail("nothing has failed"),
    },
    memory: {
      check: async () => undefined,
      open: async () => ({
        state: "continued",
        retired: retirement.signal,
        whyOutdated: why,
        look: () => {
          if (isTaken) retirement.abort("outdated");
        },
        save: saved,
        interrupt: saved,
        end: nothing,
        release: nothing,
      }),
    },
    toolHub: {
      definitions: () => [{ name: "search", effect: "read" }],
      knowsTool: () => true,
      openConversation: () => ({ call: () => tool.promise, close: nothing }),
    } as unknown as ToolHub,
    log: nothing,
    provider: {
      say: (words) => says.push(words),
      stopWork: (id, instead) => {
        stopped.push(id);
        if (instead) says.push(instead);
      },
    },
  });
  await core.openMemory("a");
  core.openDesk("a", () => false);
  core.begin();
  await Bun.sleep(50);
  return {
    core,
    says,
    stopped,
    endsTool: () => tool.resolve({ kind: "done", results: [{}], speak: "" }),
    // Another Boopler has noticed it, and this one only knows once he looks.
    take: () => (isTaken = true),
    outdate: () => retirement.abort("outdated"),
    speaks: () => {
      core.hearProvider(loud);
      core.played(place, false);
    },
    isOverAfter: async (ms: number) => {
      await Bun.sleep(ms);
      return goodbyes > 0;
    },
  };
};

/** When the start, the open conversation and the first word come after one press. */
const firstWordsWith = async (inUse: readonly Press[]) => {
  const room = createRoom({ inUse, onPress: async () => "done" });
  room.count();
  await room.presses(60);
  const at = room.clock.now();
  assert.equal(room.light(), "connecting");
  await room.pass(1_000);
  const first = (type: string) => room.wire.find(({ message }) => message.type === type)!.at - at;
  const heardAt = room.log.find(({ event }) => event === "v3-listening")!.at - at;
  const { length } = room.wordsHeard;
  assert.deepEqual(room.wordsHeard, upTo(length), "every word, in order");
  room.client.dispose();
  return [first("conversation.start"), first("conversation.open"), heardAt];
};

// A conversation that counts which pieces of his voice go through, and how often somebody silences him.
const countedTalk = (stopsByItself = true) => {
  let [passed, interruptions] = [0, 0];
  const core = createConversationCore({
    route: "official",
    name: "official",
    deviceId: "b-00000001",
    conversationId: "c",
    generation: 1,
    events: {
      heard: nothing,
      audio: () => (passed += 1),
      interrupted: () => (interruptions += 1),
      work: nothing,
      goodbye: nothing,
      caption: nothing,
      memoryCleared: nothing,
      failed: nothing,
    },
    log: nothing,
    provider: { ...(stopsByItself ? { stopsByItself } : {}), say: nothing, stopWork: nothing },
  });
  return {
    core,
    // He talks for so long, by the clock, so a slow computer changes nothing.
    speaks: async (ms: number) => {
      const until = performance.now() + ms;
      while (performance.now() < until) {
        core.hearProvider(loud);
        await Bun.sleep(20);
      }
    },
    counts: () => ({ passed, interruptions }),
  };
};

const asksForACapital = ({ core }: ReturnType<typeof countedTalk>) => {
  core.hear("user", "Wie heisst die Hauptstadt", false);
  // 0.9 s without another piece.
  core.hear("user", "", true);
};

const checks: readonly (readonly [name: string, run: () => Promise<void>])[] = [
  [
    "one tap keeps one session open through three exchanges and long pauses",
    async () => {
      const room = createRoom();
      await room.open();
      for (let exchange = 1; exchange <= 3; exchange += 1) {
        await room.talk(1_500);
        // A thinking pause far beyond the old 1.2 s rule.
        await room.pass(4_000);
        await room.talk(500);
        const before = room.playedSound();
        room.say(3_000);
        await room.pass(280);
        assert.ok(room.playedSound() > before, "the answer plays from its first frames");
        await room.pass(5_000);
        assert.equal(room.playedSound() - before, 150, "the whole answer was played");
      }
      assert.equal(room.opened(), 1);
      assert.equal(room.messages("conversation.open").length, 1);
      assert.equal(room.messages("conversation.ended").length, 0);
      assert.deepEqual([room.capturing(), room.light()], [true, "listening"]);
      const types = new Set(room.wire.map(({ message }) => String(message.type)));
      for (const type of types) assert.doesNotMatch(type, /^turn|^cue|commit/);
      await room.tap();
      assert.equal(room.light(), "off");
      assert.equal(room.capturing(), false);
      assert.equal(room.end()?.reason, "tap");
      const lights = ["connecting", "listening", "off"];
      assert.deepEqual(lightsOf(room.views), lights, "green through every pause and answer");
      assert.deepEqual(room.windowLights, lights, "the desktop window shows the same");
    },
  ],
  [
    "the window turns green only for the current conversation's own sound, and thinks for older turns",
    async () => {
      const lights: PuckLight[] = [];
      const window = createConversationLight((light) => lights.push(light));
      const say = (event: string, fields: Record<string, unknown> = {}) =>
        window.observe({ event, socket: 1, ...fields });
      say("v3-start", { generation: 1 });
      say("v3-open", { generation: 1 });
      say("v3-ended", { generation: 1 });
      say("v3-start", { generation: 2 });
      say("v3-listening", { generation: 1 });
      say("v3-ended", { generation: 1 });
      say("v3-listening", { generation: 2, socket: 9 });
      assert.deepEqual(lights.splice(0), ["connecting", "off", "connecting"]);
      say("v3-listening", { generation: 2 });
      say("v3-interrupted", { generation: 2 });
      say("v3-closing", { generation: 2 });
      say("v3-close");
      say("v3-listening", { generation: 2 });
      assert.deepEqual(lights.splice(0), ["listening", "off"]);

      for (const [begin, end] of [
        ["v1-turn-start", "v1-turn-done"],
        ["v2-turn-commit", "v2-turn-reply"],
        ["v2-turn-commit", "v2-turn-done"],
        ["v2-turn-commit", "v2-socket-closed"],
      ] as const) {
        say(begin, { turn: 4 });
        say(end, { turn: 4 });
        assert.deepEqual(lights.splice(0), ["thinking", "off"], end);
      }
      say("v2-turn-start", { turn: 5 });
      assert.deepEqual(lights, [], "somebody still asks");
      say("v2-turn-commit", { turn: 5 });
      window.clear();
      assert.deepEqual(lights, ["thinking", "off"], "a stopped companion leaves no light");
    },
  ],
  [
    "what waited for the start or the Wi-Fi goes out at once, and all of it",
    async () => {
      const start = Promise.withResolvers<{ readonly memory: "fresh" }>();
      const room = createRoom({ opens: () => start.promise });
      // No time passes here. The phone sends eight frames and waits for their confirmation, again and again.
      const rightAway = async () => {
        for (let round = 0; round < 20; round += 1) await room.settle();
      };
      // The phone records from the tap on, and somebody talks at once.
      await room.tap();
      room.count();
      await room.pass(900);
      assert.deepEqual(room.wordsHeard, []);
      start.resolve({ memory: "fresh" });
      await rightAway();
      assert.deepEqual(room.wordsHeard, upTo(45), "every word from the tap on");
      // The Wi-Fi hangs in the middle of a sentence.
      await room.pass(400);
      room.online(false);
      await room.pass(500);
      assert.deepEqual(room.wordsHeard, upTo(65));
      room.online(true);
      await rightAway();
      assert.deepEqual(room.wordsHeard, upTo(90), "every word that the Wi-Fi held back");
      // His pauses are part of what somebody says, so silence isn't left out either.
      room.count(false);
      await room.pass(2_000);
      assert.equal(room.heardByProvider(), room.captured());
    },
  ],
  [
    "one question and one answer longer than every old limit",
    async () => {
      const room = createRoom();
      await room.open();
      await room.talk(45_000);
      // 45 s of speech is 1.44 MB, over three times the old 400,000 bytes.
      assert.ok(room.heardByProvider() >= 2_240);
      const warnings = room.messages("inactivity.warning").length;
      room.say(90_000);
      await room.pass(91_000);
      assert.equal(room.playedSound(), 4_500);
      assert.equal(
        room.messages("inactivity.warning").length,
        warnings,
        "it speaks, so no warning",
      );
      assert.equal(room.light(), "listening");
    },
  ],
  [
    "without anyone talking to Boopler it warns at 25 s and closes at 30 s",
    async () => {
      const room = createRoom();
      await room.open();
      await room.pass(31_000);
      const [warning] = room.messages("inactivity.warning");
      const open = room.messages("conversation.open")[0]!;
      near(warning!.at - open.at, 25_000, "warning");
      near(endedAfter(room), 30_000, "end");
      assert.equal(room.end()?.reason, "inactivity");
      assert.deepEqual(room.sounds, ["warning"]);
      assert.equal(room.light(), "off");
      assert.equal(room.problem(), undefined, "an ordinary end is no failure");
      assert.deepEqual(room.retired, [false]);
    },
  ],
  [
    "the inactivity setting applies from 10 to 120 seconds, and nothing else is accepted",
    async () => {
      for (const seconds of [10, 120]) {
        const room = createRoom({ seconds });
        await room.open();
        await room.pass(seconds * 1_000 + 500);
        near(endedAfter(room), seconds * 1_000, `${seconds} s`);
      }
      for (const seconds of [9, 121, 30.5, "30", null])
        assert.equal(
          parseV3ClientMessage(
            JSON.stringify({
              type: "conversation.start",
              generation: 1,
              inactivitySeconds: seconds,
            }),
          ),
          undefined,
        );
    },
  ],
  [
    "talk that Boopler doesn't answer keeps it open for 30 seconds more at most",
    async () => {
      const room = createRoom();
      await room.open();
      await room.talk(3_000);
      room.say(4_000);
      await room.pass(4_400);
      const answerOver = room.clock.now();
      for (let line = 0; line < 30; line += 1) {
        await room.talk(2_000);
        await room.pass(500);
      }
      const end = room.messages("conversation.ended").at(-1);
      assert.equal(end?.message.reason, "inactivity");
      near(end!.at - answerOver, 60_000, "closed", 1_500);
      assert.equal(room.messages("output.clear").length, 0);
    },
  ],
  [
    "listening sounds long after the answer only pause the countdown",
    async () => {
      const room = createRoom({ seconds: 10 });
      await room.open();
      const asked = await room.talk(400);
      room.say(500);
      await room.pass(7_200);
      // Nobody spoke since, so the provider's adapter still names the last utterance.
      room.say(200, { kind: "answer", utterance: asked });
      await room.pass(6_500);
      room.say(200, { kind: "answer", utterance: asked });
      await room.pass(12_000);
      assert.equal(room.end()?.reason, "inactivity");
      // Without them it would close at 12.4 s. Each one stops the countdown until 2 s of quiet
      // follow, and only the first one adds time for a whole warning.
      near(endedAfter(room), 17_000, "closed", 300);
    },
  ],
  [
    "a listening sound during a question doesn't take the hold from its answer",
    async () => {
      const room = createRoom({ seconds: 10 });
      await room.open();
      const asked = await room.talk(1_000);
      room.say(200, { kind: "answer", utterance: asked });
      await room.talk(5_000);
      room.say(20_000, { kind: "answer", utterance: asked });
      await room.pass(29_500);
      assert.equal(room.light(), "listening", "the full time starts after the answer");
      await room.pass(2_000);
      assert.equal(room.end()?.reason, "inactivity");
    },
  ],
  [
    "closing while the phone still switches its sound on leaves the microphone off for good",
    async () => {
      const leave: readonly (readonly [string, (room: Room) => Promise<void>])[] = [
        ["tap", (room) => room.tap()],
        ["background", async (room) => room.client.interrupt("background")],
        ["connection-lost", async (room) => room.sockets.at(-1)!.cut()],
      ];
      for (const [reason, away] of leave) {
        const sound = Promise.withResolvers<void>();
        const room = createRoom({ soundOn: () => sound.promise });
        await room.tap();
        await room.pass(400);
        assert.deepEqual(
          room.views.at(-1),
          { light: "connecting", phase: "connecting", opened: true },
          `${reason}: an open conversation alone is no reason to light up`,
        );
        await away(room);
        await room.settle();
        assert.equal(room.audioCloses(), 1, `${reason}: closed before the sound was on`);
        assert.equal(room.light(), "off", reason);
        sound.resolve();
        await room.pass(400);
        assert.equal(room.capturing(), false, `${reason}: the microphone never started`);
        assert.equal(room.summaries.at(-1)?.reason, reason);
      }
    },
  ],
  [
    "speech from the first captured frame arrives once and in order, also before the provider is open",
    async () => {
      const provider = Promise.withResolvers<{ memory: "fresh" }>();
      const room = createRoom({ opens: () => provider.promise });
      room.count();
      await room.tap();
      assert.deepEqual(room.views.at(-1), {
        light: "connecting",
        phase: "connecting",
        opened: false,
      });
      await room.pass(frameMs);
      assert.deepEqual(room.views.at(-1), {
        light: "connecting",
        phase: "connecting",
        opened: false,
      });
      await room.pass(4_000 - frameMs);
      assert.equal(room.heardByProvider(), 0);
      provider.resolve({ memory: "fresh" });
      await room.pass(1_000);
      assert.equal(room.captured(), 250);
      assert.deepEqual(room.wordsHeard, upTo(250));
      await room.tap();
      const summary = room.summaries[0]!;
      assert.deepEqual(
        [
          summary.tapToLightMs,
          summary.tapToCaptureMs,
          summary.tapToOpenMs,
          summary.tapToFirstFrameMs,
          summary.tapToListeningMs,
          summary.sentFrames,
        ],
        [0, 0, 4_000, 4_000, 4_000, 250],
      );
    },
  ],
  [
    "a slow microphone keeps Connecting while the conversation is open, then nothing of it is lost",
    async () => {
      const sound = Promise.withResolvers<void>();
      const room = createRoom({ soundOn: () => sound.promise });
      room.count();
      await room.tap();
      await room.pass(800);
      assert.ok(
        room.views.every(({ light, phase }) => light === "connecting" && phase === "connecting"),
      );
      sound.resolve();
      await room.settle();
      assert.equal(room.light(), "connecting", "a started recorder alone is no captured sound");
      await room.pass(500);
      assert.deepEqual(room.views.at(-1), { light: "listening", phase: "open", opened: true });
      assert.deepEqual(room.wordsHeard, upTo(25));
      await room.tap();
      const summary = room.summaries[0]!;
      assert.deepEqual(
        [
          summary.tapToLightMs,
          summary.tapToOpenMs,
          summary.tapToCaptureMs,
          summary.tapToFirstFrameMs,
          summary.tapToListeningMs,
        ],
        [0, 0, 800, 800, 800],
      );
    },
  ],
  [
    "a microphone that never captures ends the tap without a green light",
    async () => {
      const room = createRoom();
      room.microphoneWorks(false);
      await room.tap();
      await room.pass(3_100);
      assert.equal(room.problem(), "microphone-lost");
      assert.ok(room.views.every(({ light }) => light !== "listening"));
      assert.equal(room.capturing(), false);
      assert.equal(room.summaries[0]?.tapToListeningMs, undefined);
    },
  ],
  [
    "whatever ends a tap before the provider is open closes the microphone, and late sound changes nothing",
    async () => {
      const leave: readonly (readonly [
        ClientProblem | undefined,
        (room: Room) => void | Promise<void>,
      ])[] = [
        [undefined, (room) => room.tap()],
        [undefined, (room) => room.client.interrupt("background")],
        [undefined, (room) => room.client.interrupt("locked")],
        [undefined, (room) => room.client.interrupt("settings")],
        ["connection-lost", (room) => room.sockets.at(-1)!.cut()],
        ["unauthorized", (room) => room.sockets.at(-1)!.cut("pairing-revoked")],
        ["microphone-lost", (room) => room.lose("microphone-lost")],
        ["audio-fault", (room) => room.lose("audio-fault")],
        ["account", (room) => room.events().failed("account-changed")],
      ];
      for (const [problem, cause] of leave) {
        const opens = [new Promise<never>(() => undefined), Promise.resolve({ memory: "fresh" })];
        const room = createRoom({
          opens: () => opens.shift() as Promise<{ readonly memory: "fresh" }>,
        });
        await room.tap();
        await room.pass(400);
        assert.equal(room.light(), "connecting");
        await cause(room);
        await room.settle();
        const views = room.views.length;
        room.lastAudio().heard(loud);
        room.lastAudio().lost("audio-fault");
        await room.pass(400);
        assert.equal(room.views.length, views, `${problem}: late sound shows nothing`);
        assert.deepEqual(room.views.at(-1), {
          light: "off",
          phase: "off",
          opened: false,
          ...(problem ? { problem } : {}),
        });
        assert.deepEqual([room.capturing(), room.audioCloses()], [false, 1]);
        assert.equal(room.heardByProvider(), 0);
        room.count();
        const before = room.captured();
        await room.open();
        await room.pass(200);
        assert.deepEqual(
          room.wordsHeard,
          upTo(11).map((frame) => before + frame),
          "the next tap sends only its own sound",
        );
        room.client.dispose();
        assert.equal(room.capturing(), false);
      }
    },
  ],
  [
    "a refused or missing connection leaves no microphone open",
    async () => {
      for (const [status, problem] of [
        [401, "unauthorized"],
        [404, "update-companion"],
      ] as const) {
        const room = createRoom({ status });
        await room.tap();
        await room.pass(200);
        assert.equal(room.problem(), problem);
        assert.deepEqual([room.capturing(), room.light()], [false, "off"]);
      }
      const offline = createRoom();
      offline.online(false);
      await offline.tap();
      await offline.pass(9_900);
      assert.equal(offline.light(), "connecting");
      await offline.pass(200);
      assert.equal(offline.capturing(), false);
      assert.equal(offline.problem(), "unreachable");
      const missing = createRoom({ companion: false });
      await missing.tap();
      await missing.pass(200);
      assert.deepEqual([missing.problem(), missing.capturing()], ["no-companion", false]);
    },
  ],
  [
    "a refused tap is off at once, and its late reason never reaches the next tap",
    async () => {
      const reasons: ((status: number) => void)[] = [];
      const room = createRoom({
        status: 401,
        refusedAfterMs: 400,
        probe: () => new Promise((resolve) => reasons.push(resolve)),
      });
      const off = { light: "off", phase: "off", opened: false };
      const refused = async (count: number) => {
        await room.tap();
        await room.pass(380);
        assert.deepEqual([room.light(), room.capturing()], ["connecting", true]);
        await room.pass(40);
        assert.equal(reasons.length, count, "the reason is still being looked up");
        assert.deepEqual(room.views.at(-1), off);
        assert.deepEqual([room.capturing(), room.client.busy()], [false, false]);
      };

      await refused(1);
      await refused(2);
      reasons[0]!(401);
      await room.pass(frameMs);
      assert.deepEqual(room.views.at(-1), off, "the first tap's reason comes too late");
      reasons[1]!(503);
      await room.pass(frameMs);
      assert.equal(room.problem(), "busy");
      assert.deepEqual(room.sounds, ["failure"]);

      await room.tap();
      await room.pass(200);
      await room.tap();
      await room.pass(400);
      assert.equal(reasons.length, 2, "a tap that was taken back needs no reason");
      assert.deepEqual(room.views.at(-1), off);

      await refused(3);
      room.client.interrupt("background");
      reasons[2]!(401);
      await room.pass(frameMs);
      assert.deepEqual(room.views.at(-1), off, "leaving the app ends the lookup too");
      assert.deepEqual(room.sounds, ["failure"]);
    },
  ],
  [
    "a full buffer before the provider is open ends the tap instead of losing its beginning",
    async () => {
      const room = createRoom({ opens: () => new Promise(() => undefined) });
      await room.tap();
      await room.pass(10_000);
      assert.equal(room.light(), "connecting", "ten seconds fit");
      await room.pass(frameMs);
      assert.equal(room.problem(), "provider");
      assert.deepEqual([room.light(), room.capturing()], ["off", false]);
      assert.deepEqual([room.heardByProvider(), room.closes()], [0, 1]);
    },
  ],
  [
    "speech while the previous conversation is cleaned up goes to the new one only",
    async () => {
      let finish: (() => void) | undefined;
      const room = createRoom({
        close: () =>
          new Promise((resolve) => {
            finish = () => resolve({ confirmed: true, unresolvedWork: false });
          }),
      });
      await room.open();
      await room.pass(200);
      await room.tap();
      const [before, heard] = [room.captured(), room.heardByProvider()];
      room.count();
      await room.pass(200);
      assert.equal(room.captured(), before, "nothing is captured between two taps");
      await room.tap();
      await room.pass(1_000);
      assert.deepEqual(room.views.at(-1), {
        light: "connecting",
        phase: "connecting",
        opened: false,
      });
      assert.equal(room.heardByProvider(), heard);
      finish?.();
      await room.pass(400);
      assert.deepEqual(
        room.wordsHeard.slice(heard),
        upTo(70).map((frame) => before + frame),
      );
      assert.equal(room.messages("conversation.open").at(-1)?.message.generation, 2);
    },
  ],
  [
    "a tap that waits for the cleanup ends when the pairing or the place is lost, and survives a network loss",
    async () => {
      for (const [reason, problem] of [
        ["pairing-revoked", "unauthorized"],
        ["superseded", "superseded"],
        ["update-required", "update-app"],
      ] as const) {
        const { room, heard } = await tapDuringCleanup();
        room.sockets.at(-1)!.cut(reason);
        assert.deepEqual(
          room.views.at(-1),
          { light: "off", phase: "off", opened: false, problem },
          reason,
        );
        assert.deepEqual([room.capturing(), room.audioCloses()], [false, 2], reason);
        await room.pass(400);
        assert.equal(room.sockets.length, 1, `${reason}: nothing connects again by itself`);
        assert.equal(room.heardByProvider(), heard, `${reason}: its sound is thrown away`);
        assert.deepEqual(room.sounds, ["failure"], reason);
      }
      const { room, before, heard } = await tapDuringCleanup();
      room.sockets.at(-1)!.cut();
      await room.pass(400);
      assert.equal(room.sockets.length, 2);
      assert.deepEqual(room.views.at(-1), { light: "listening", phase: "open", opened: true });
      assert.deepEqual(
        room.wordsHeard.slice(heard),
        upTo(40).map((frame) => before + frame),
        "the new connection gets the tap's sound from its first frame",
      );
    },
  ],
  [
    "disposing the client leaves no light, whether it connects, opens or listens",
    async () => {
      const stages: readonly (readonly [string, () => Promise<Room>])[] = [
        [
          "connecting",
          async () => {
            const room = createRoom();
            room.online(false);
            await room.tap();
            return room;
          },
        ],
        [
          "opening",
          async () => {
            const room = createRoom({ opens: () => new Promise(() => undefined) });
            await room.tap();
            return room;
          },
        ],
        [
          "open",
          async () => {
            const room = createRoom();
            await room.open();
            return room;
          },
        ],
      ];
      for (const [stage, reach] of stages) {
        const room = await reach();
        await room.pass(frameMs);
        assert.equal(room.light(), stage === "open" ? "listening" : "connecting", stage);
        room.client.dispose();
        assert.deepEqual(
          room.views.at(-1),
          { light: "off", phase: "off", opened: false },
          `${stage}: the last view`,
        );
        assert.deepEqual([room.capturing(), room.client.busy()], [false, false], stage);
        const views = room.views.length;
        room.online(true);
        room.lastAudio().heard(loud);
        await room.pass(400);
        assert.equal(room.views.length, views, `${stage}: nothing late shows up`);
      }
    },
  ],
  [
    "an interruption silences the answer at once, is counted, and the microphone stays open",
    async () => {
      const room = createRoom();
      await room.open();
      await room.talk(1_000);
      // The provider is faster than the speaker, so a long tail waits on the desktop.
      for (let frame = 0; frame < 500; frame += 1)
        room.events().audio(loud, { kind: "answer", utterance: 1 });
      await room.pass(2_000);
      const before = room.playedSound();
      room.events().heard();
      room.events().interrupted();
      await room.settle();
      assert.equal(room.speakerQueue(), 0, "the speaker is silent before the next frame");
      await room.pass(1_000);
      assert.ok(room.playedSound() - before <= 1, "nothing of the old answer comes back");
      const cleared = room.wire.find(({ message }) => message.type === "output.cleared")!.message;
      const gone = Number(cleared.throughSequence) - Number(cleared.playedSequence);
      assert.ok(gone > 0);
      assert.deepEqual([room.capturing(), room.light()], [true, "listening"]);
      room.say(1_000);
      await room.pass(1_500);
      assert.equal(room.playedSound() - before, 50, "the new answer plays whole");
      await room.tap();
      assert.equal(room.summaries.at(-1)!.interruptions, 1);
      const receipt = room.receipts.at(-1)!;
      assert.equal(receipt.clears, 1);
      assert.ok(receipt.clearedFrames > gone, "the desktop also threw away what still waited");
    },
  ],
  [
    "Wi-Fi that holds Boopler's voice back leaves no gap in its words",
    async () => {
      const room = createRoom();
      await room.open();
      await room.talk(400);
      const holdBack = async (ms: number) => {
        room.online(false);
        await room.pass(ms);
        room.online(true);
      };
      // The first words have only the silence before them in advance.
      room.say(2_000);
      await room.pass(600);
      await holdBack(180);
      await room.pass(1_220);
      // Every pause adds to it.
      await room.pass(240);
      room.say(4_000);
      await room.pass(1_000);
      await holdBack(300);
      await room.pass(700);
      await holdBack(300);
      await room.pass(4_000);
      assert.equal(room.playedSound(), 300, "every frame is heard");
      assert.doesNotMatch(room.speaker(), /s-+s/, "no gap");
      // A short quiet moment belongs to a word, so nothing is added there.
      const from = room.speaker().length;
      const word = [loud, loud, quiet, quiet, quiet, loud, loud];
      for (const pcm16 of word) room.events().audio(pcm16, { kind: "answer", utterance: 1 });
      await room.pass(1_000);
      assert.match(room.speaker().slice(from), /ssqqqss/);
      // However fast the voice is, the phone never gets more than it has room for.
      for (let frame = 0; frame < 500; frame += 1)
        room.events().audio(loud, { kind: "answer", utterance: 1 });
      await room.pass(200);
      assert.ok(room.speakerQueue() <= v3Limits.speakerWindowFrames);
    },
  ],
  [
    "the phone reads the numbers of an older and of a newer companion",
    async () => {
      const retired = { type: "conversation.retired", generation: 1, unresolvedWork: false };
      const older = {
        openMs: 1,
        durationMs: 2,
        inputFrames: 3,
        outputFrames: 4,
        playedFrames: 4,
        clearedFrames: 0,
      };
      const read = (metrics: Record<string, unknown>) =>
        parseV3ServerMessage(JSON.stringify({ ...retired, metrics }));
      assert.deepEqual(read(older), { ...retired, metrics: older });
      const newer = { ...older, interruptions: 1, clears: 0 };
      assert.deepEqual(read({ ...newer, somethingNew: 1 }), { ...retired, metrics: newer });
    },
  ],
  [
    "a slow tool holds the time, then it starts again",
    async () => {
      const room = createRoom();
      await room.open();
      await room.talk(1_000);
      room.events().work("tool", true);
      await room.pass(45_000);
      room.say(800, { kind: "work" });
      await room.pass(5_000);
      room.events().work("tool", false);
      const from = room.clock.now();
      assert.equal(room.messages("inactivity.warning").length, 0);
      await room.pass(31_000);
      near(room.messages("conversation.ended")[0]!.at - from, 30_000, "after the work");
    },
  ],
  [
    "he's thinking from the handover until he begins to answer, whatever he says in between",
    async () => {
      const room = createRoom();
      await room.open();
      await room.talk(1_000);
      room.events().work("tool", true);
      await room.pass(800);
      assert.equal(room.light(), "thinking");
      room.say(700, { kind: "work" });
      await room.pass(1_900);
      room.events().work("tool", false);
      await room.pass(1_400);
      room.say(1_500);
      await room.pass(4_000);
      const [begins, ends] = room.messages("conversation.thinking");
      assert.deepEqual([begins?.message.thinking, ends?.message.thinking], [true, false]);
      near(ends!.at - begins!.at, 4_100, "until the answer");
      const once = ["connecting", "listening", "thinking", "listening"];
      assert.deepEqual(lightsOf(room.views), once, "he doesn't flicker");
      assert.equal(room.heardByProvider(), room.captured(), "he hears everything meanwhile");

      const quick = createRoom();
      await quick.open();
      await quick.talk(1_000);
      quick.events().work("tool", true);
      await quick.pass(300);
      quick.say(1_000, { kind: "work" });
      await quick.pass(200);
      quick.events().work("tool", false);
      await quick.pass(1_800);
      assert.equal(quick.light(), "thinking", "the end of what he was saying is no answer");
      quick.say(1_000);
      await quick.pass(200);
      assert.equal(quick.light(), "listening");
      assert.deepEqual(lightsOf(quick.views), once);
    },
  ],
  [
    "whoever talks to him while he's thinking gets the green light at once, and nothing lasts",
    async () => {
      const room = createRoom();
      await room.open();
      await room.talk(1_000);
      room.events().work("tool", true);
      room.events().heard(false);
      await room.pass(500);
      room.events().heard(true);
      await room.pass(2_000);
      assert.equal(room.light(), "thinking", "late words of the request change nothing");
      await room.talk(1_000);
      assert.equal(room.light(), "listening");
      room.say(2_500);
      await room.pass(3_000);
      assert.equal(room.light(), "listening", "he answers them in green, too");
      await room.pass(1_000);
      assert.equal(room.light(), "thinking", "nobody says anything any more, and he's still at it");
      await room.talk(500);
      assert.equal(room.light(), "listening");
      room.events().work("another", true);
      await room.settle();
      assert.equal(room.light(), "thinking", "they wanted something else, and he's on it");
      room.events().work("another", false);
      room.events().work("tool", false);
      const from = room.clock.now();
      await room.pass(6_000);
      assert.equal(room.light(), "listening", "no answer came");
      near(room.messages("conversation.thinking").at(-1)!.at - from, 4_000, "without an answer");

      const leaving = createRoom({ farewell: async (say) => say(500) });
      await leaving.open();
      await leaving.talk(1_000);
      leaving.events().work("tool", true);
      await leaving.pass(500);
      leaving.events().goodbye();
      await leaving.pass(200);
      assert.deepEqual(leaving.views.at(-1), {
        light: "listening",
        phase: "closing",
        opened: true,
      });

      const over = createRoom();
      await over.open();
      await over.talk(1_000);
      over.events().work("tool", true);
      await over.pass(500);
      await over.tap();
      await over.pass(500);
      assert.equal(over.light(), "off");
      assert.equal(over.messages("conversation.thinking").length, 1, "nothing after the end");
    },
  ],
  [
    "words in the last seconds get the time for an answer, and an answer renews the whole time",
    async () => {
      const room = createRoom();
      await room.open();
      await room.pass(28_800);
      assert.equal(room.messages("inactivity.warning").length, 1);
      await room.talk(1_800);
      assert.equal(room.messages("inactivity.reset").length, 1, "talking takes the warning back");
      await room.pass(2_000);
      room.say(1_000);
      await room.pass(25_000);
      assert.equal(room.light(), "listening", "the answer came 2 s after the words");
      assert.equal(room.messages("inactivity.warning").length, 1);

      const alone = createRoom();
      await alone.open();
      await alone.pass(29_000);
      await alone.talk(500);
      await alone.pass(9_000);
      assert.equal(alone.end()?.reason, "inactivity");
      near(endedAfter(alone), 37_000, "without an answer it closes 8 s after the words");
    },
  ],
  [
    "somebody who dictates gets no warning, and talk that is never answered doesn't stay open for good",
    async () => {
      const dictating = createRoom();
      await dictating.open();
      await dictating.pass(5_000);
      await dictating.talk(35_000);
      dictating.say(1_000);
      await dictating.pass(5_000);
      assert.equal(dictating.light(), "listening");
      assert.equal(dictating.messages("inactivity.warning").length, 0);

      const unanswered = createRoom();
      await unanswered.open();
      await unanswered.talk(62_000);
      assert.equal(unanswered.end()?.reason, "inactivity");
      near(endedAfter(unanswered), 60_000, "30 s longer than without any talk");
      const { at } = unanswered.messages("inactivity.warning")[0]!;
      near(unanswered.messages("conversation.ended")[0]!.at - at, 5_000, "from warning to end");
    },
  ],
  [
    "a goodbye is recognized, plain thanks, a quote and a question about the word aren't",
    async () => {
      for (const words of [
        "Danke, das war's.",
        "Nein danke, das war's.",
        "Alles klar, tschüss!",
        "Danke schön, gute Nacht!",
        "That's it, thanks.",
        "Alright, bye!",
        ...["Boopler", "Buttler", "Butler"].map((name) => `Tschüss, ${name}.`),
      ])
        assert.ok(isGoodbye(words), words);
      for (const words of [
        "Danke.",
        "Easy, danke.",
        "Okay.",
        "Stopp.",
        "Wie sagt man tschüss auf Italienisch?",
        "Er sagte: Das war's, und ging.",
        "Das war's, aber eine Frage noch.",
        "Mach das Licht aus und gute Nacht.",
        "He told her: that's it, bye.",
        "No wait, one more thing.",
        "",
      ])
        assert.ok(!isGoodbye(words), words);
    },
  ],
  [
    "standalone thanks are recognized, follow-up requests, goodbyes and noise aren't",
    async () => {
      for (const words of [
        "Danke",
        "Danke.",
        "Danke!",
        "Vielen Dank!",
        "Danke dir.",
        "Danke schön!",
        "Dankeschön",
        "Super, danke!",
        "Alles klar, danke dir.",
        "Easy, danke.",
        "Danke, Boopler.",
        "Thanks",
        "Thanks!",
        "Thank you.",
        "Thank you very much!",
        "Thanks a lot.",
        "Great, thanks!",
        "Merci!",
        "Merci vielmal!",
        "Merci dir.",
      ]) {
        assert.ok(isThanks(words), words);
        assert.ok(!isGoodbye(words), words);
      }
      for (const words of [
        "Danke, und wie wird das Wetter?",
        "Thanks, and what about tomorrow?",
        "Danke, kannst du noch das Licht ausmachen?",
        "Thanks, one more thing.",
        "Wie sagt man danke auf Japanisch?",
        "Er sagte: Danke, und ging.",
        "Danke, das weiss ich.",
        "Okay.",
        "Super.",
        "Stopp.",
        "",
        "Danke, das war's.",
        "That's it, thanks.",
        "Tschüss!",
        "Bye!",
      ])
        assert.ok(!isThanks(words), words);
      for (const noise of [
        "",
        "   ",
        "...",
        "♪",
        "[Musik]",
        "[BLANK_AUDIO]",
        "(Husten)",
        "*cough*",
      ])
        assert.ok(!hasSpokenWords(noise), noise);
      for (const speech of ["Danke.", "Wie wird das Wetter?", "2", "[Musik] Hallo"])
        assert.ok(hasSpokenWords(speech), speech);
    },
  ],
  [
    "bare thanks quietly ends after 8 s of silence, cancels on speech, and ignores background noise",
    async () => {
      // Bare thanks + brief reply ("Gerne!") + 8 s silence -> ends quietly with no warning sound.
      const room = createRoom({ seconds: 30 });
      await room.open();
      await room.talk(600);
      await playAll(room, 800);
      await room.pass(1_200);
      await room.talk(400);
      room.events().thanks?.();
      const replyOver = await playAll(room, 600);
      await room.pass(7_800);
      assert.equal(room.light(), "listening", "still open just before 8 s");
      assert.equal(room.end(), undefined);
      await room.pass(400);
      assert.equal(room.end()?.reason, "inactivity");
      assert.equal(room.light(), "off");
      assert.equal(room.capturing(), false);
      assert.equal(room.problem(), undefined);
      assert.equal(room.messages("inactivity.warning").length, 0, "no warning beep after thanks");
      assert.deepEqual(room.sounds, []);
      near(
        room.messages("conversation.ended")[0]!.at - replyOver,
        8_000,
        "8 s after brief reply",
        100,
      );

      // OpenAI Live ordering: brief reply starts and plays before transcript finalizes as thanks.
      const earlyReply = createRoom({ seconds: 30 });
      await earlyReply.open();
      earlyReply.events().heard(true);
      const earlyOver = await playAll(earlyReply, 600);
      await earlyReply.pass(200);
      earlyReply.events().heard(false);
      earlyReply.events().thanks?.();
      await earlyReply.pass(7_600);
      assert.equal(earlyReply.light(), "listening", "still open before 8 s");
      await earlyReply.pass(400);
      assert.equal(earlyReply.end()?.reason, "inactivity");
      assert.equal(earlyReply.messages("inactivity.warning").length, 0);
      near(
        earlyReply.messages("conversation.ended")[0]!.at - earlyOver,
        8_000,
        "8 s after early reply",
        100,
      );

      // Bare thanks with no reply at all -> still ends quietly after 8 s.
      const silent = createRoom({ seconds: 30 });
      await silent.open();
      await silent.talk(400);
      const thanksAt = silent.clock.now();
      silent.events().thanks?.();
      await silent.pass(7_800);
      assert.equal(silent.light(), "listening");
      await silent.pass(400);
      assert.equal(silent.end()?.reason, "inactivity");
      assert.equal(silent.messages("inactivity.warning").length, 0);
      near(
        silent.messages("conversation.ended")[0]!.at - thanksAt,
        8_000,
        "8 s with no reply",
        100,
      );

      // Bare thanks + user speaks again at 3 s -> cancels 8 s timer and restores normal 30 s timeout.
      const resumed = createRoom({ seconds: 30 });
      await resumed.open();
      await resumed.talk(400);
      resumed.events().thanks?.();
      await playAll(resumed, 600);
      await resumed.pass(3_000);
      assert.equal(resumed.light(), "listening");
      await resumed.talk(500);
      await resumed.pass(6_000);
      assert.equal(
        resumed.light(),
        "listening",
        "stays open well past 8 s after user spoke at 3 s",
      );
      await playAll(resumed, 1_000);
      await resumed.pass(20_000);
      assert.equal(resumed.light(), "listening", "normal 30 s timeout restored");
      await resumed.pass(12_000);
      assert.equal(resumed.end()?.reason, "inactivity");
      assert.equal(
        resumed.messages("inactivity.warning").length,
        1,
        "normal warning on full timeout",
      );

      // Continuous loud non-speech mic audio during the 8 s silence does not keep it open.
      const noisy = createRoom({ seconds: 30 });
      await noisy.open();
      await noisy.talk(400);
      noisy.events().thanks?.();
      const noisyOver = await playAll(noisy, 600);
      noisy.count(true);
      await noisy.pass(8_200);
      assert.equal(noisy.end()?.reason, "inactivity");
      assert.equal(noisy.messages("inactivity.warning").length, 0);
      near(noisy.messages("conversation.ended")[0]!.at - noisyOver, 8_000, "noise ignored", 100);
    },
  ],
  [
    "core and session handle bare Danke/Thanks, cancellation, follow-up requests, noise, echo and goodbyes",
    async () => {
      // 1. Bare "Danke" and bare "Thanks" + brief reply + 8 s silence -> ends cleanly.
      await Promise.all(
        (
          [
            ["Danke.", "Gerne!"],
            ["Thanks!", "You're welcome!"],
          ] as const
        ).map(async ([phrase, reply]) => {
          const s = await startCoreSession(30);
          s.core().hear("user", "Wie spät ist es?", true);
          await s.reply("Es ist drei Uhr.", 400);
          // Let core's real-time stretch gap pass before the user thanks Boopler.
          await Bun.sleep(450);
          await s.pass(400);
          s.core().hear("user", phrase, true);
          await s.reply(reply, 400);
          // Non-speech noise transcripts and Boopler's own echo do not keep it open.
          s.core().hear("user", reply, true);
          s.core().hear("user", "...", true);
          s.core().hear("user", "[Musik]", true);
          s.core().hear("user", "(Husten)", true);
          await s.pass(7_800);
          assert.equal(s.light(), "listening", `${phrase}: still open before 8 s`);
          await s.pass(400);
          assert.equal(s.end()?.reason, "inactivity", phrase);
          assert.equal(s.light(), "off", phrase);
          assert.equal(s.warnings().length, 0, `${phrase}: quiet end without warning`);
          assert.deepEqual(s.sounds, [], phrase);
          s.dispose();
        }),
      );

      // 2. Bare "Danke" + user speaks at 3 s -> stays open past 8 s (restores 30 s timeout).
      {
        const s = await startCoreSession(30);
        s.core().hear("user", "Danke.", true);
        await s.reply("Gerne!", 400);
        await s.pass(3_000);
        s.core().hear("user", "Wie wird das Wetter morgen?", true);
        await s.pass(10_000);
        assert.equal(s.light(), "listening", "user spoke at 3 s -> stays open past 8 s");
        assert.equal(s.end(), undefined);
        s.dispose();
      }

      // 3. "Danke, und wie wird das Wetter?" -> does NOT arm the 8 s timer.
      {
        const s = await startCoreSession(30);
        s.core().hear("user", "Danke, und wie wird das Wetter?", true);
        await s.reply("Morgen wird es sonnig.", 400);
        await s.pass(15_000);
        assert.equal(s.light(), "listening", "follow-up request must not arm 8 s timer");
        assert.equal(s.end(), undefined);
        s.dispose();
      }

      // 4. Clear goodbye "Danke, das war's." -> still ends immediately with reason "voice".
      {
        const s = await startCoreSession(30);
        s.core().hear("user", "Danke, das war's.", true);
        await s.reply("Bis bald!", 400);
        await Bun.sleep(1_200);
        await s.pass(1_200);
        assert.equal(s.end()?.reason, "voice", "clear goodbye still ends immediately");
        assert.equal(s.light(), "off");
        s.dispose();
      }
    },
  ],
  [
    "a spoken goodbye cancels work first, plays a short farewell and closes",
    async () => {
      const room = createRoom({
        farewell: async (say, wait) => {
          say(1_000, { kind: "other" });
          await wait(1_100);
        },
      });
      await room.open();
      await room.talk(1_000);
      room.events().goodbye();
      room.events().goodbye();
      await room.settle();
      assert.equal(room.workCancelled(), 1, "before any farewell");
      assert.equal(room.views.at(-1)?.phase, "closing");
      assert.equal(room.light(), "listening", "the light stays on while the farewell plays");
      await room.pass(2_500);
      assert.equal(room.end()?.reason, "voice");
      assert.equal(room.playedSound(), 50, "the farewell was heard to its end");
      assert.equal(room.messages("conversation.closing").length, 1);
      assert.equal(room.messages("conversation.ended").length, 1);

      const stuck = createRoom({ farewell: () => new Promise(() => undefined) });
      await stuck.open();
      stuck.events().goodbye();
      await stuck.pass(4_500);
      const closing = stuck.messages("conversation.closing")[0]!.at;
      near(stuck.messages("conversation.ended")[0]!.at - closing, 4_000, "farewell limit");

      const tapped = createRoom({ farewell: () => new Promise(() => undefined) });
      await tapped.open();
      tapped.events().goodbye();
      await tapped.pass(200);
      await tapped.tap();
      assert.equal(tapped.light(), "off");
      assert.equal(tapped.messages("conversation.ended").length, 1);
    },
  ],
  [
    "the first reason to close wins, and stale events change nothing",
    async () => {
      const room = createRoom();
      await room.open();
      const old = room.events();
      await room.pass(1_000);
      room.client.tap();
      old.goodbye();
      old.failed("provider-ended");
      await room.settle();
      assert.equal(room.messages("conversation.ended").length, 1);
      assert.equal(room.retired.length, 1);
      const ends = room.wire.length;
      old.audio(loud, { kind: "other" });
      old.heard();
      old.work("late", true);
      old.interrupted();
      old.failed("internal");
      await room.pass(500);
      assert.equal(room.wire.length, ends);
      assert.equal(room.playedSound(), 0);
      // The next tap opens a new generation, and the old one's events still can't touch it.
      await room.open();
      old.failed("internal");
      old.audio(loud, { kind: "other" });
      await room.pass(200);
      assert.equal(room.light(), "listening");
      assert.equal(room.opened(), 2);
      assert.equal(room.messages("conversation.open").at(-1)?.message.generation, 2);
      assert.equal(room.messages("conversation.open").at(-1)?.message.memory, "fresh");
    },
  ],
  [
    "a tap while the old conversation is cleaned up waits, and another tap takes it back",
    async () => {
      let finish: (() => void) | undefined;
      const room = createRoom({
        close: () =>
          new Promise((resolve) => {
            finish = () => resolve({ confirmed: true, unresolvedWork: true });
          }),
      });
      await room.open();
      await room.pass(300);
      await room.tap();
      await room.pass(200);
      await room.tap();
      assert.equal(room.views.at(-1)?.phase, "connecting");
      assert.equal(room.opened(), 1, "no start goes out before the cleanup is done");
      await room.pass(200);
      await room.tap();
      assert.equal(room.views.at(-1)?.phase, "off");
      await room.pass(200);
      await room.tap();
      finish?.();
      await room.settle();
      assert.equal(room.opened(), 2);
      assert.deepEqual(room.retired, [true], "an uncertain change is reported");
    },
  ],
  [
    "a tap that closes while it still connects closes the microphone and sends nothing",
    async () => {
      let open: (() => void) | undefined;
      const room = createRoom({
        opens: () =>
          new Promise((resolve) => {
            open = () => resolve({ memory: "fresh" });
          }),
      });
      await room.tap();
      assert.equal(room.light(), "connecting");
      await room.pass(200);
      await room.tap();
      assert.deepEqual([room.light(), room.capturing()], ["off", false], "at once");
      open?.();
      await room.pass(500);
      assert.equal(room.capturing(), false);
      assert.equal(room.light(), "off");
      assert.equal(room.heardByProvider(), 0);
      assert.equal(room.end()?.reason, "tap");
      // Two contacts within 150 ms are one tap.
      const bounced = createRoom();
      bounced.client.tap();
      bounced.client.tap();
      await bounced.settle();
      await bounced.pass(frameMs);
      assert.equal(bounced.light(), "listening");
    },
  ],
  [
    "every failure switches the microphone off, says why and stays off",
    async () => {
      const cases: readonly (readonly [ClientProblem, (room: Room) => void | Promise<void>])[] = [
        ["interrupted", (room) => room.events().failed("provider-ended")],
        ["content-filtered", (room) => room.events().failed("content-filtered")],
        ["account", (room) => room.events().failed("account-changed")],
        ["usage", (room) => room.events().failed("usage-stopped")],
        ["connection-lost", (room) => room.sockets.at(-1)!.cut()],
        ["microphone-lost", (room) => room.lose("microphone-lost")],
        ["audio-fault", (room) => room.lose("audio-fault")],
        [
          "microphone-lost",
          async (room) => {
            room.microphoneWorks(false);
            await room.pass(3_100);
          },
        ],
      ];
      for (const [problem, cause] of cases) {
        const room = createRoom();
        await room.open();
        room.say(5_000);
        await room.pass(500);
        await cause(room);
        await room.settle();
        assert.equal(room.light(), "off", problem);
        assert.equal(room.capturing(), false, problem);
        assert.equal(room.problem(), problem);
        assert.deepEqual(room.sounds, ["failure"], problem);
        assert.equal(room.closes(), 1, `${problem}: the provider session was closed once`);
        assert.ok(room.workCancelled() >= 1, problem);
        await room.pass(2_000);
        assert.equal(room.light(), "off", `${problem}: nothing opens by itself`);
        room.microphoneWorks(true);
        await room.open();
      }
    },
  ],
  [
    "a failed start says why and never turns green",
    async () => {
      for (const [code, problem] of [
        ["activity-unsupported", "unsupported"],
        ["provider-unavailable", "provider"],
      ] as const) {
        const room = createRoom({ opens: () => Promise.reject(new ConversationError(code, "no")) });
        await room.tap();
        assert.equal(room.problem(), problem);
        assert.ok(room.views.every(({ light }) => light !== "listening"));
      }
      const slow = createRoom({ opens: () => new Promise(() => undefined) });
      await slow.tap();
      await slow.pass(20_500);
      assert.equal(slow.problem(), "provider");
      const denied = createRoom({ permission: "microphone-denied" });
      await denied.tap();
      assert.equal(denied.problem(), "microphone-denied");
      assert.equal(denied.opened(), 0);
    },
  ],
  [
    "leaving the app closes everything, and coming back opens nothing",
    async () => {
      const room = createRoom();
      await room.open();
      room.say(3_000);
      await room.pass(300);
      room.client.interrupt("background");
      await room.pass(500);
      assert.equal(room.light(), "off");
      assert.equal(room.capturing(), false);
      assert.equal(room.closes(), 1);
      assert.deepEqual(room.sounds, [], "leaving is no failure");
      assert.equal(room.summaries.at(-1)?.reason, "background");
    },
  ],
  [
    "a short network gap loses nothing, a long one closes",
    async () => {
      const room = createRoom();
      await room.open();
      await room.pass(1_000);
      room.online(false);
      await room.pass(4_000);
      room.online(true);
      await room.pass(200);
      assert.equal(room.light(), "listening");
      assert.ok(room.heardByProvider() >= 60);
      const heard = room.heardByProvider();
      await room.pass(1_000);
      assert.ok(room.heardByProvider() > heard);

      const long = createRoom();
      await long.open();
      long.online(false);
      await long.pass(10_500);
      assert.equal(long.light(), "off");
      assert.equal(long.problem(), "connection-lost");
    },
  ],
  [
    "memory stays bounded when the provider stops taking sound or makes far too much",
    async () => {
      const room = createRoom();
      await room.open();
      room.takesSound(false);
      await room.pass(15_500);
      assert.equal(room.end()?.error, "input-backlog");
      const flood = createRoom();
      await flood.open();
      for (let frame = 0; frame < 3_100; frame += 1) flood.events().audio(loud, { kind: "other" });
      await flood.settle();
      assert.equal(flood.end()?.error, "output-overflow");
    },
  ],
  [
    "a cleared memory ends the conversation, open or still starting, and says why",
    async () => {
      const room = createRoom();
      await room.open();
      room.events().memoryCleared();
      await room.settle();
      assert.equal(room.end()?.reason, "memory-cleared");
      assert.equal(room.end()?.error, undefined);
      assert.deepEqual([room.light(), room.capturing(), room.closes()], ["off", false, 1]);
      await room.pass(200);
      await room.open();

      const starting = createRoom({ opens: () => new Promise(() => undefined) });
      await starting.tap();
      starting.events().memoryCleared();
      await starting.settle();
      assert.equal(starting.end()?.reason, "memory-cleared");
      assert.deepEqual([starting.light(), starting.closes()], ["off", 1]);
    },
  ],
  [
    "an hour is the limit, at the next quiet moment",
    async () => {
      const room = createRoom({ seconds: 120 });
      await room.open();
      for (let minute = 0; minute < 61 && !room.end(); minute += 1) {
        await room.talk(500);
        room.say(500);
        await room.pass(59_500);
      }
      assert.equal(room.end()?.reason, "limit");
      near(endedAfter(room), 60 * 60_000, "limit", 1_100);
    },
  ],
  [
    "an older companion asks for an update and never gets the old question mode",
    async () => {
      for (const [status, problem] of [
        [404, "update-companion"],
        [405, "update-companion"],
        [401, "unauthorized"],
        [503, "busy"],
        [426, "unreachable"],
      ] as const) {
        const room = createRoom({ status });
        await room.tap();
        assert.equal(room.problem(), problem, String(status));
        assert.equal(room.wire.length, 0);
      }
    },
  ],
  [
    "the gateway refuses the old question messages, wrong orders and other versions",
    async () => {
      const refusals: readonly (readonly [string, (room: Room) => void])[] = [
        [
          "bad-message",
          (room) => room.sockets[0]!.inject(JSON.stringify({ type: "turn.commit", turnId: 1 })),
        ],
        [
          "conversation-order",
          (room) =>
            room.sockets[0]!.inject(JSON.stringify({ type: "conversation.start", generation: 2 })),
        ],
        ["audio-order", (room) => room.sockets[0]!.inject(encodeMicFrame(7, 1, quiet))],
        ["audio-order", (room) => room.sockets[0]!.inject(encodeMicFrame(1, 9_999, quiet))],
        [
          "ack-order",
          (room) =>
            room.sockets[0]!.inject(
              JSON.stringify({ type: "output.ack", generation: 1, sequence: 500 }),
            ),
        ],
      ];
      for (const [code, cause] of refusals) {
        const room = createRoom();
        await room.open();
        await room.pass(200);
        cause(room);
        await room.settle();
        assert.equal(room.messages("error").at(-1)?.message.code, code);
        assert.equal(room.light(), "off");
        assert.equal(room.closes(), 1);
      }
      assert.deepEqual(
        parseV3ClientMessage(JSON.stringify({ type: "session.hello", protocolVersion: 2 })),
        { type: "unsupported-version" },
      );
      assert.equal(
        parseV3ClientMessage(
          JSON.stringify({ type: "session.hello", protocolVersion: 3, resumeConversationId: "x" }),
        ),
        undefined,
      );
      assert.deepEqual([v3Limits.windowFrames, v3Limits.speakerWindowFrames], [8, 50]);
    },
  ],
  [
    "Boopler's own words in the microphone are recognised, a short answer isn't mistaken for them",
    async () => {
      const said = "Der nächste Termin ist am Donnerstag um neun Uhr.";
      assert.ok(repeatsButler("Termin ist am Donnerstag", said));
      assert.ok(!repeatsButler("am Donnerstag", said));
      assert.ok(!repeatsButler("nein, am Freitag um neun", said));
      const names = ["Boopler", "Buttler", "Butler"];
      for (const heard of names)
        for (const spoken of names) {
          assert.ok(repeatsButler(`Hier ist ${heard}`, `Hallo, hier ist ${spoken}.`));
          assert.ok(!repeatsButler(`Danke, ${heard}`, `Hallo, hier ist ${spoken}.`));
          assert.ok(!repeatsButler(`${heard}, wie spät ist es?`, `Hallo, hier ist ${spoken}.`));
        }
    },
  ],
  [
    "the end of a question that's written late doesn't silence his answer, and a real interruption does",
    async () => {
      await Promise.all([
        ...[100, 1_400].map(async (lateMs) => {
          const its = countedTalk();
          asksForACapital(its);
          its.core.hear("assistant", "Paris.", false);
          await its.speaks(lateMs);
          its.core.hear("user", " von Frankreich?", false);
          const before = its.counts();
          await its.speaks(200);
          assert.equal(its.counts().interruptions, 0, `written ${lateMs} ms after he has begun`);
          assert.ok(its.counts().passed > before.passed, "one hears him to the end");
          its.core.dispose();
        }),
        (async () => {
          const its = countedTalk();
          asksForACapital(its);
          its.core.hear("assistant", "That's a long story.", false);
          await its.speaks(2_000);
          its.core.hear("user", "Stop", false);
          const before = its.counts();
          assert.equal(before.interruptions, 1);
          await its.speaks(200);
          assert.equal(its.counts().passed, before.passed, "he's silent at once");
          its.core.dispose();
        })(),
        // A voice on this computer doesn't stop by itself, and it hears the whole question before it answers.
        (async () => {
          const its = countedTalk(false);
          asksForACapital(its);
          its.core.hear("assistant", "Paris.", false);
          await its.speaks(300);
          its.core.hear("user", "Stop", false);
          assert.equal(
            its.counts().interruptions,
            1,
            "silent at once, also right after he has begun",
          );
          its.core.dispose();
        })(),
      ]);
    },
  ],
  [
    "somebody's words only answer a question that they have heard, and not for long",
    async () => {
      type Talk = {
        readonly speaks: (words: string, then?: "played" | "cut" | "waits") => void;
        readonly isOver: () => void;
        // Somebody says something. Which questions can the tool take it as the answer to?
        readonly says: (
          words: string,
          // Codex hears the words by itself, and doesn't ask for them.
          isCodex?: boolean,
          // What happens before the tool gets its call.
          meanwhile?: () => unknown,
        ) => Promise<readonly string[] | undefined>;
        // What he had said since the first piece of work, as far as they had surely heard it.
        readonly hasHeard: () => string | undefined;
      };
      const talk = async (
        run: (its: Talk) => Promise<unknown>,
        hasGreeted = true,
        // Some of it is done, and the rest wants a yes.
        first: "blocked" | "done" = "blocked",
      ) => {
        let [place, works] = [0, 0];
        const answered: ToolCall["answers"][] = [];
        const heard: (string | undefined)[] = [];
        let since: string | undefined;
        const desk = {
          call: async ({ answers, heard: said, words }: ToolCall) => {
            answered.push(answers);
            since = said?.get("1");
            heard.push(await words?.());
            // Only the first one wants a yes.
            return works === 1
              ? { kind: first, results: [{}], speak: "Shall I?", wantsYes: true }
              : { kind: "done", results: [{}] };
          },
          close: nothing,
        };
        const core = createConversationCore({
          route: "official",
          name: "official",
          deviceId: "b-00000001",
          conversationId: "c",
          generation: 1,
          events: {
            heard: nothing,
            audio: () => (place += 1),
            interrupted: nothing,
            work: nothing,
            goodbye: nothing,
            caption: nothing,
            memoryCleared: nothing,
            failed: nothing,
          },
          toolHub: {
            knowsTool: () => true,
            definitions: () => [],
            openConversation: () => desk,
          } as unknown as ToolHub,
          log: nothing,
          provider: { say: nothing, stopWork: nothing },
        });
        core.openDesk("a", () => false);
        const isOver = () => core.endWork(`${works}`, "completed");
        const speaks: Talk["speaks"] = (words, then = "played") => {
          core.hear("assistant", words, false);
          core.hearProvider(loud);
          if (then !== "waits") core.played(place, then === "cut");
        };
        if (hasGreeted) speaks("Hello.");
        await aMoment();
        await run({
          speaks,
          isOver,
          hasHeard: () => since,
          says: async (words, isCodex = false, meanwhile = nothing) => {
            isOver();
            works += 1;
            core.hear("user", words, true);
            core.startWork(`${works}`);
            if (!isCodex) await core.requestFor(`${works}`);
            await meanwhile();
            await core.callTool({ workId: `${works}`, name: "delete", args: {} });
            assert.equal(heard.at(-1), words, "the tool can look at their own words");
            return answered.at(-1);
          },
        });
        core.dispose();
      };
      await Promise.all([
        // The first question of a conversation, before anything was played.
        talk(async ({ says, isOver, speaks }) => {
          assert.deepEqual(await says("Delete it."), []);
          isOver();
          speaks("Shall I?", "waits");
          await aMoment();
          assert.deepEqual(await says("Yes."), [], "nobody has heard a sound yet");
        }, false),
        talk(async ({ says, isOver, speaks }) => {
          assert.deepEqual(await says("Delete it."), []);
          speaks("Let me see.");
          isOver();
          // The rest of the same sentence.
          speaks("");
          await aMoment();
          assert.deepEqual(await says("Yes."), [], "that wasn't the question yet");
        }),
        talk(async ({ says, isOver, speaks }) => {
          await says("Delete it.");
          isOver();
          await says("And how is the weather?");
          isOver();
          speaks("Sunny.");
          await aMoment();
          assert.deepEqual(await says("Yes."), [], "he never got to ask");
        }),
        talk(async ({ says, isOver, speaks }) => {
          await says("Delete it.");
          isOver();
          speaks("Shall I?");
          assert.deepEqual(await says("Yes."), [], "so soon, nobody knows what he's asking");
        }),
        ...(["waits", "cut"] as const).map((then) =>
          talk(async ({ says, isOver, speaks }) => {
            await says("Delete it.");
            isOver();
            speaks("Shall I?", then);
            await aMoment();
            assert.deepEqual(await says("Yes."), [], then);
          }),
        ),
        talk(async ({ says, isOver, speaks }) => {
          await says("Delete it.", true);
          isOver();
          speaks("Shall I?");
          await aMoment();
          assert.deepEqual(await says("Yes.", true), ["1"], "the other edition");
        }),
        talk(
          async ({ says, isOver, speaks }) => {
            await says("Turn everything off.");
            isOver();
            speaks("The rest, too?", "waits");
            assert.deepEqual(
              await says("Thanks."),
              [],
              "a part is done, and nobody has heard it yet",
            );
          },
          true,
          "done",
        ),
        talk(
          async ({ says, isOver, speaks }) => {
            await says("Turn everything off.");
            isOver();
            speaks("The rest, too?");
            await aMoment();
            assert.deepEqual(
              await says("Yes."),
              ["1"],
              "a part is done, and he asks about the rest",
            );
          },
          true,
          "done",
        ),
        ...[false, true].map((isCodex) =>
          talk(async ({ hasHeard, isOver, says, speaks }) => {
            await says("Turn everything off.", isCodex);
            speaks("One moment.");
            isOver();
            speaks("The lights are off. ");
            speaks("The freezer, too?");
            await aMoment();
            await says("Yes.", isCodex);
            assert.equal(hasHeard(), "The lights are off. The freezer, too?");
          }),
        ),
        ...[false, true].map((isCodex) =>
          talk(async ({ hasHeard, isOver, says, speaks }) => {
            await says("Turn everything off.", isCodex);
            isOver();
            speaks("The lights are off. ");
            await aMoment();
            speaks("The freezer, too?", "cut");
            // They've heard him for a second. But that was about the lights.
            assert.deepEqual(await says("Yes, thanks!", isCodex), ["1"]);
            assert.equal(hasHeard(), "", "nobody has heard the question to its end");
            await aMoment();
            speaks("You're welcome.");
            await aMoment();
            await says("Yes.", isCodex);
            assert.equal(hasHeard(), "You're welcome.", "and it doesn't come back");
          }),
        ),
        // They've talked into the question, and say something once more before he goes on.
        ...[false, true].map((isCodex) =>
          talk(async ({ hasHeard, isOver, says, speaks }) => {
            await says("Turn everything off.", isCodex);
            isOver();
            speaks("The lights are off. ");
            await aMoment();
            speaks("The freezer, too?", "cut");
            for (const words of ["Wait.", "Yes."]) {
              await says(words, isCodex);
              assert.equal(hasHeard(), "", words);
              await aMoment();
            }
          }),
        ),
        // Each answer is only for what he has said right before it.
        ...["No.", "Hm."].flatMap((words) =>
          [false, true].map((isCodex) =>
            talk(async ({ hasHeard, isOver, says, speaks }) => {
              await says("Turn everything off.", isCodex);
              isOver();
              speaks("The freezer, too?");
              await aMoment();
              await says(words, isCodex);
              isOver();
              if (words === "No.") speaks("And the light in the hall?");
              await aMoment();
              await says("Yes.", isCodex);
              const newest = words === "No." ? "And the light in the hall?" : "The freezer, too?";
              assert.equal(hasHeard(), newest, words);
            }),
          ),
        ),
        // He goes on while the work for their words has already begun, after a break or because they've talked into it.
        ...[false, true].flatMap((isCodex) =>
          (["played", "cut"] as const).map((then) =>
            talk(async ({ hasHeard, isOver, says, speaks }) => {
              await says("Turn everything off.", isCodex);
              isOver();
              speaks("The lights are off. ");
              await aMoment();
              if (then === "cut") speaks("And ", then);
              await says("Yes, thanks!", isCodex, async () => {
                await aMoment();
                speaks("The freezer, too?");
              });
              assert.equal(hasHeard(), then === "cut" ? "" : "The lights are off. ");
            }),
          ),
        ),
        talk(async ({ says, isOver, speaks }) => {
          await says("Delete it.");
          isOver();
          speaks("Shall I?");
          await aMoment();
          assert.deepEqual(await says("At what time is that?"), ["1"]);
          assert.deepEqual(await says("Yes."), ["1"], "with one question in between");
          assert.deepEqual(await says("Yes."), [], "by now, it means something else");
        }),
      ]);
    },
  ],
  [
    "once he may not use any more what he knew at the beginning, his AI gets no further request, he says why, and then it's over",
    async () => {
      await Promise.all([
        beginKnowing().then(async ({ core, isOverAfter, outdate, says, speaks, stopped }) => {
          core.startWork("1");
          outdate();
          assert.deepEqual([stopped, says], [["1"], [why.en]]);
          assert.equal(await isOverAfter(1_500), false, "his words are on their way");
          speaks();
          assert.equal(await isOverAfter(600), false, "maybe there's more");
          assert.equal(await isOverAfter(900), true);
          core.dispose();
        }),
        beginKnowing().then(async ({ core, isOverAfter, outdate, says, speaks, stopped }) => {
          core.hear("user", "When do I go to the dentist?", true);
          core.hear("assistant", "On Tuesday at two.", true);
          core.hear("user", "What else", false);
          outdate();
          assert.equal(await isOverAfter(1_500), false, "somebody is talking to him");
          core.hear("user", "What else can you do?", true);
          core.startWork("2");
          const request = await core.requestFor("2");
          assert.ok(request?.kind === "asked");
          assert.deepEqual(
            request.before.map(({ text }) => text),
            ["What else can you do?"],
            "what was said before can come from there, too",
          );
          assert.equal(await isOverAfter(1_500), false, "this is something new, so he works on it");
          core.endWork("2", "completed");
          assert.deepEqual([stopped, says], [[], []]);
          speaks();
          assert.equal(await isOverAfter(1_500), true);
          core.dispose();
        }),
        beginKnowing().then(async ({ core, endsTool, outdate, says, stopped }) => {
          core.startWork("1");
          const change = core.callTool({ workId: "1", name: "change", args: {} });
          outdate();
          assert.deepEqual([stopped, says], [[], []], "nobody stops a change in the middle");
          endsTool();
          await change;
          assert.deepEqual([stopped, says], [["1"], [why.en]]);
          core.dispose();
        }),
        beginKnowing().then(async ({ core, says, stopped, take }) => {
          core.hear("user", "When do I go to the dentist?", true);
          take();
          core.startWork("1");
          assert.equal(
            await core.requestFor("1"),
            undefined,
            "he looks before his AI gets anything",
          );
          assert.deepEqual([stopped, says], [["1"], [why.en]]);
          core.dispose();
        }),
        beginKnowing().then(async ({ core, endsTool, outdate, says, stopped }) => {
          core.startWork("1");
          const search = core.callTool({ workId: "1", name: "search", args: {} });
          outdate();
          assert.deepEqual([stopped, says], [["1"], [why.en]], "nobody waits for a search");
          endsTool();
          await search;
          assert.equal(says.length, 1, "he says it once");
          core.dispose();
        }),
        beginKnowing().then(async ({ core, isOverAfter, outdate }) => {
          outdate();
          assert.equal(await isOverAfter(2_500), false);
          assert.equal(await isOverAfter(1_000), true, "nobody says anything");
          core.dispose();
        }),
      ]);
    },
  ],
  [
    "ending an open conversation at <= 5% battery (not charging) signals lowBattery and blinks red once after light goes off",
    async () => {
      let currentStatus: DeviceStatus = { battery: 5, isCharging: false };
      const order: string[] = [];
      let blinks = 0;
      const room = createRoom({
        deviceStatus: () => currentStatus,
        onLowBatteryBlink: () => {
          blinks += 1;
          order.push(`blink:${room.views.at(-1)?.light}`);
        },
      });
      // 1) Tap to open, speak, then tap to end at 5% not charging -> blinks once after light is off.
      room.client.tap();
      await room.pass(200);
      assert.equal(room.views.at(-1)?.light, "listening");
      room.client.tap();
      await room.pass(200);
      assert.equal(blinks, 1);
      assert.deepEqual(order, ["blink:off"]);
      assert.equal(room.messages("conversation.ended").at(-1)?.message.lowBattery, true);

      // 2) Voice goodbye at 4% not charging -> server sends lowBattery: true, blinks once (no double blink).
      currentStatus = { battery: 4, isCharging: false };
      room.client.tellStatus();
      await room.pass(60);
      room.client.tap();
      await room.pass(200);
      room.events()?.goodbye();
      await room.pass(200);
      assert.equal(blinks, 2);
      assert.equal(room.messages("conversation.ended").at(-1)?.message.lowBattery, true);

      // 3) Charging at 4% -> NO blink, NO lowBattery flag.
      currentStatus = { battery: 4, isCharging: true };
      room.client.tellStatus();
      await room.pass(60);
      room.client.tap();
      await room.pass(200);
      room.client.tap();
      await room.pass(200);
      assert.equal(blinks, 2);
      assert.equal(room.messages("conversation.ended").at(-1)?.message.lowBattery, undefined);

      // 4) 6% not charging -> NO blink, NO lowBattery flag.
      currentStatus = { battery: 6, isCharging: false };
      room.client.tellStatus();
      await room.pass(60);
      room.client.tap();
      await room.pass(200);
      room.client.tap();
      await room.pass(200);
      assert.equal(blinks, 2);
      assert.equal(room.messages("conversation.ended").at(-1)?.message.lowBattery, undefined);

      // 5) Background interrupt at 3% -> NO blink.
      currentStatus = { battery: 3, isCharging: false };
      room.client.tellStatus();
      await room.pass(60);
      room.client.tap();
      await room.pass(200);
      room.client.interrupt("background");
      await room.pass(100);
      assert.equal(blinks, 2);
      room.client.dispose();
    },
  ],
  [
    "two presses, three and a long one run once each, without a sound, and one press still talks at once",
    async () => {
      const ran: Press[] = [];
      const room = createRoom({
        inUse: ["twice", "three-times", "held"],
        onPress: async (press) => {
          ran.push(press);
          return press === "held" ? "failed" : "done";
        },
      });
      const sent = () =>
        room.wire.flatMap(({ message }) => (message.type === "button.pressed" ? [message] : []));
      await room.presses(100, 180, 100, 600);
      assert.deepEqual([ran.splice(0), room.pressed.splice(0)], [["twice"], ["done"]]);
      await room.presses(100, 180, 100, 180, 100, 600);
      assert.deepEqual([ran.splice(0), room.pressed.splice(0)], [["three-times"], ["done"]]);
      await room.presses(1_500, 600);
      assert.deepEqual([ran.splice(0), room.pressed.splice(0)], [["held"], ["failed"]]);
      // That's for switching him off.
      await room.presses(3_500, 600);
      assert.deepEqual([ran, room.light()], [[], "off"]);
      assert.deepEqual(
        sent().map(({ number, press }) => [number, press]),
        [
          [1, "twice"],
          [2, "three-times"],
          [3, "held"],
        ],
      );
      assert.deepEqual(room.sounds, []);
      assert.equal(room.heardByProvider(), 0, "nobody heard a word of it");
      assert.ok(!room.capturing());

      room.client.tap();
      await room.pass(100);
      assert.equal(room.light(), "listening");
      room.client.dispose();
    },
  ],
  [
    "the first press opens the conversation at once, and its words wait here until nobody presses again",
    async () => {
      assert.deepEqual(await firstWordsWith([]), await firstWordsWith(["held"]));
      const [start, open, heard] = await firstWordsWith(["twice"]);
      assert.deepEqual([start, open], (await firstWordsWith([])).slice(0, 2));
      near(heard, 400, "the first word goes out");
    },
  ],
  [
    "a press in a conversation only ends it, and nothing else happens",
    async () => {
      const ran: Press[] = [];
      const room = createRoom({
        inUse: ["twice", "three-times", "held"],
        onPress: async (press) => {
          ran.push(press);
          return "done";
        },
      });
      for (const times of [[100], [1_500], [100, 180, 100], [100, 150, 100, 150, 100]]) {
        await room.presses(100, 800);
        assert.equal(room.light(), "listening");
        await room.presses(...times, 900);
        assert.deepEqual([room.light(), ran], ["off", []], String(times));
      }
      // Also if he says so himself in the middle of one.
      await room.presses(100, 800);
      room.sockets
        .at(-1)!
        .inject(JSON.stringify({ type: "button.pressed", number: 1, press: "twice" }));
      await room.pass(100);
      assert.deepEqual(ran, []);
      assert.equal(room.messages("button.answered").at(-1)?.message.result, "failed");
      assert.equal(room.light(), "listening");
      room.client.dispose();
    },
  ],
  [
    "the same number runs once, and gets the same answer again",
    async () => {
      let runs = 0;
      const answer = Promise.withResolvers<PressOutcome>();
      const room = createRoom({
        onPress: () => {
          runs += 1;
          return answer.promise;
        },
      });
      room.client.connect();
      await room.settle();
      const press = (number: number) =>
        room.sockets[0]!.inject(JSON.stringify({ type: "button.pressed", number, press: "twice" }));
      press(1);
      press(1);
      await room.settle();
      answer.resolve("done");
      await room.settle();
      press(1);
      await room.settle();
      assert.equal(runs, 1);
      assert.deepEqual(
        room.messages("button.answered").map(({ message }) => [message.number, message.result]),
        [1, 1, 1].map((number) => [number, "done"]),
      );
      room.client.dispose();
    },
  ],
  [
    "only what's in use counts: without three, two are clear at once, and without two, they do nothing",
    async () => {
      const room = createRoom({ inUse: ["twice"], onPress: async () => "done" });
      await room.presses(100, 180, 100);
      assert.equal(room.messages("button.answered").length + room.pressed.length > 0, true);
      room.client.dispose();
      const other = createRoom({ inUse: ["three-times"], onPress: async () => "done" });
      await other.presses(100, 180, 100, 700);
      assert.deepEqual([other.pressed, other.light(), other.capturing()], [[], "off", false]);
      other.client.dispose();
      // As before, for somebody without any: the second press ends what the first one has begun, and a long one is one press.
      const older = createRoom({ onPress: async () => "done" });
      await older.presses(100, 200, 100, 700);
      assert.deepEqual([older.pressed, older.light()], [[], "off"]);
      await older.presses(2_000, 200);
      assert.equal(older.light(), "listening");
      older.client.dispose();
    },
  ],
  [
    "a press that doesn't get through fails without a sound, and never comes later",
    async () => {
      const ran: Press[] = [];
      const inUse: readonly Press[] = ["twice"];
      const onPress = async (press: Press) => {
        ran.push(press);
        return "done" as const;
      };
      const gone = createRoom({ inUse, onPress, status: 503 });
      await gone.presses(100, 180, 100, 700);
      assert.deepEqual([gone.pressed, gone.sounds, gone.light()], [["failed"], [], "off"]);

      const lost = createRoom({ inUse, onPress });
      lost.client.connect();
      await lost.pass(100);
      lost.online(false);
      await lost.presses(100, 180, 100);
      lost.sockets[0]!.cut();
      lost.online(true);
      await lost.pass(1_000);
      assert.deepEqual([lost.pressed, ran], [["failed"], []]);
      await lost.presses(100, 180, 100, 100);
      assert.deepEqual([lost.pressed, ran], [["failed", "done"], ["twice"]]);

      const older = createRoom({ inUse });
      await older.presses(100, 180, 100, 700);
      assert.deepEqual([older.pressed, older.problem()], [["failed"], "update-companion"]);
      assert.ok(older.wire.every(({ message }) => message.type !== "button.pressed"));

      const slow = createRoom({ inUse, onPress: () => new Promise(() => undefined) });
      await slow.presses(100, 180, 100, 17_000);
      assert.deepEqual(slow.pressed, ["failed"]);
      for (const room of [gone, lost, older, slow]) room.client.dispose();
    },
  ],
  [
    "a single press that fails right away still says so, once it's clear that it was only one",
    async () => {
      const room = createRoom({
        inUse: ["twice"],
        onPress: async () => "done",
        permission: "microphone-denied",
      });
      await room.presses(100, 200);
      assert.deepEqual(room.sounds, []);
      await room.pass(400);
      assert.deepEqual(room.sounds, ["failure"]);
      room.client.dispose();
    },
  ],
  [
    "a press with a sentence opens a conversation that begins with it, and only once",
    async () => {
      const room = createRoom({
        inUse: ["twice"],
        onPress: async () => ({ asks: "Will it rain today?" }),
      });
      await room.presses(100, 180, 100, 300);
      assert.deepEqual([room.light(), room.pressed], ["listening", []]);
      assert.deepEqual(room.asked, [undefined, "Will it rain today?"]);
      const starts = room.wire.filter(({ message }) => message.type === "conversation.start");
      assert.deepEqual(
        starts.map(({ message }) => message.press),
        [undefined, 1],
      );
      await room.presses(100, 800);
      await room.presses(100, 800);
      assert.deepEqual(room.asked.slice(2), [undefined], "the next talk is a usual one");
      await room.presses(100, 800);
      // Nobody can start one for a press that he hasn't been told to.
      room.sockets
        .at(-1)!
        .inject(JSON.stringify({ type: "conversation.start", generation: 4, press: 1 }));
      await room.settle();
      assert.equal(room.messages("error").at(-1)?.message.code, "conversation-order");
      room.client.dispose();
    },
  ],
  [
    "his ring counts the presses from the moment that the finger lands, and then goes on as ever",
    async () => {
      assert.deepEqual(on(1), [1, 4, 7, 10, 13]);
      assert.deepEqual(on(2), [1, 2, 4, 5, 7, 8, 10, 11, 13, 14]);
      assert.equal(on(3).length, 15);
      for (let lights = 9; lights <= 30; lights += 1) {
        const [first, second] = [on(1, lights), on(2, lights)];
        assert.ok(first.every((light) => second.includes(light)));
        const gaps = first.map((light, n) =>
          n + 1 < first.length ? first[n + 1]! - light : first[0]! + lights - light,
        );
        assert.ok(gaps.filter((gap) => gap !== 3).length <= 1, `${lights} lights: ${gaps}`);
        assert.ok(
          gaps.every((gap) => gap >= 2 && gap <= 4),
          `${lights} lights: ${gaps}`,
        );
      }

      const inUse: readonly Press[] = ["twice", "three-times", "held"];
      const counted = async (
        uses: readonly Press[],
        times: readonly number[],
        onPress: () => Promise<PressOutcome> = async () => "done",
      ) => {
        const room = createRoom({ inUse: uses, onPress });
        room.client.connect();
        await room.pass(100);
        const from = room.clock.now();
        await room.presses(...times);
        await room.pass(1_500);
        room.client.dispose();
        return {
          ring: room.counts.map(([count, at]) => [count, Math.round(at - from)]),
          seen: room.seenCounts,
        };
      };
      // One press: the first third stays until it's clear that nobody presses again.
      assert.deepEqual(await counted(inUse, [100]), {
        ring: [
          [1, 0],
          [undefined, 500],
        ],
        seen: [1, undefined],
      });
      assert.deepEqual(await counted(inUse, [100, 180, 100, 180, 100]), {
        ring: [
          [1, 0],
          [2, 280],
          [3, 560],
          [undefined, 910],
        ],
        seen: [1, 2],
      });
      // Two are clear right away if three aren't in use. One sees them for a moment all the same.
      assert.deepEqual((await counted(["twice"], [100, 180, 60])).ring, [
        [1, 0],
        [2, 280],
        [undefined, 630],
      ]);
      // Two that mean nothing.
      assert.deepEqual(await counted(["three-times"], [100, 180, 100]), {
        ring: [
          [1, 0],
          [2, 280],
          [undefined, 780],
        ],
        seen: [1, 2, undefined],
      });
      assert.deepEqual((await counted(["held"], [1_500])).ring, [
        [1, 0],
        ["hold", 1_000],
        [undefined, 1_500],
      ]);
      assert.deepEqual((await counted(["held"], [4_500])).ring, [
        [1, 0],
        ["hold", 1_000],
        ["empty", 3_000],
        [undefined, 4_000],
      ]);
      // Without anything on a press, and in a conversation, it's the same as ever.
      assert.deepEqual(await counted([], [100, 600, 100]), { ring: [], seen: [undefined] });
      const room = createRoom({ inUse, onPress: async () => "done" });
      await room.presses(100, 800);
      room.counts.length = 0;
      await room.presses(100, 150, 100, 800);
      assert.deepEqual([room.counts, room.light()], [[], "off"]);
      // What came of it waits until the ring has counted.
      await room.presses(100, 180, 100, 180, 20);
      const order: string[] = [];
      room.afterCount(() => order.push("shown"));
      assert.deepEqual(order, []);
      await room.pass(400);
      assert.deepEqual(order, ["shown"]);
      room.client.dispose();
    },
  ],
];

let failed = 0;
for (const [name, run] of checks) {
  try {
    await run();
    console.log(`PASS  ${name}`);
  } catch (error) {
    failed += 1;
    console.log(`FAIL  ${name}`);
    console.log(error instanceof Error ? error.stack : error);
  }
}
console.log(`${checks.length - failed} of ${checks.length} v3 protocol checks passed`);
process.exit(failed === 0 ? 0 : 1);
