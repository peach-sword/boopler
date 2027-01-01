import assert from "node:assert/strict";

import type {
  TextAi,
  TextBeginning,
  TextMessage,
  TextQuestion,
  TextTool,
} from "../text-ais/text-ai.ts";
import type { ToolHub } from "../tool-hub.ts";
import type { Place as Where } from "../v3-words.ts";
import type { ConversationMemory } from "../memory/conversations.ts";
import { aboveAudibleFloor } from "../pcm.ts";
import { hostClock } from "../clock.ts";
import { createConversationClient, type AudioEvents, type ClientView } from "../v3-client.ts";
import { ConversationError } from "../v3-engine.ts";
import { createConversationSession } from "../v3-session.ts";
import { createComputerVoiceEngine } from "./conversation.ts";
import type { Recognizer } from "./ears.ts";
import { toSay } from "./pieces.ts";
import { tryOut, type EarSize, type Place } from "./place.ts";
import { createRest } from "./rest.ts";
import { createServerRecognizer } from "./server-recognizer.ts";
import type { Ears, Heard, Mouth } from "./types.ts";

// The chain with made-up ears, a made-up voice and a made-up AI, at real speed: when he answers, what he says, and what the AI gets. And the
// short test on a made-up computer. Run it with `bun run computer-voice-check`.

const now = () => performance.now();
const sleep = Bun.sleep;

/** A second of tone for about three words. */
const toneOf = (words: string) =>
  Int16Array.from({ length: Math.max(1, words.split(/\s+/).length) * 5_000 }, (_, at) =>
    Math.round(6_000 * Math.sin(at / 8)),
  );

type Answer = (question: TextQuestion) => AsyncIterable<string>;
const slowly = (text: string, ms = 20): Answer =>
  async function* ({ signal }) {
    for (const word of text.match(/\s*\S+/g) ?? []) {
      await sleep(ms);
      signal.throwIfAborted();
      yield word;
    }
  };

type Setup = {
  readonly answers: readonly Answer[];
  readonly toolMs?: number;
  readonly asksEarly?: boolean;
  /** He remembers Friday's dentist until this says that he may not any more. He only finds out if he looks. */
  readonly mustForget?: () => boolean;
  /** In which room he is. */
  readonly where?: () => Where;
  /** What he sounds like. */
  readonly voice?: () => string;
  /** The tools only change something after a yes, such as a calendar that deletes an appointment. */
  readonly wantsYes?: boolean;
  /** This Boopler may not look into the calendar. */
  readonly isLimited?: true;
  /** As a small local AI gets it: shorter instructions and simpler tool schemas. */
  readonly isSmall?: boolean;
};

const remembers = (mustForget: () => boolean) => {
  const over = new AbortController();
  return {
    open: async () => ({
      state: "continued",
      context: {
        latest: { parts: [{ at: "", source: "assistant", text: "Your dentist is on Friday." }] },
        older: { notes: [], shortened: false },
      },
      retired: over.signal,
      whyOutdated: { en: "Google doesn't let me in.", de: "Google lässt mich nicht rein." },
      look: () => {
        if (mustForget()) over.abort("outdated");
      },
      save: async () => ({ saved: true }),
      interrupt: async () => ({ saved: true }),
      end: () => undefined,
      release: () => undefined,
    }),
    check: async () => undefined,
  } as unknown as ConversationMemory;
};

const start = async (setup: Setup) => {
  const {
    answers,
    asksEarly,
    isLimited,
    isSmall,
    mustForget,
    toolMs = 50,
    wantsYes,
    where,
    voice,
  } = setup;
  const startedAt = now();
  const log: string[] = [];
  const told = (what: string) => log.push(`${Math.round(now() - startedAt)} ${what}`);
  const asked: (readonly TextMessage[])[] = [];
  /** The tools that the AI knew of, with each question. */
  const offered: (readonly string[])[] = [];
  const offeredTools: (readonly TextTool[])[] = [];
  const stopped: number[] = [];
  let heard: Heard | undefined;
  let isAnswering = false;
  const ears: Ears = {
    warm: async () => undefined,
    listen: (events) => {
      heard = events;
      return {
        push: () => undefined,
        answers: (on) => {
          isAnswering = on;
        },
        next: () => undefined,
        skip: () => undefined,
        close: () => undefined,
      };
    },
    close: async () => undefined,
  };
  const said: string[] = [];
  const sounded: (string | undefined)[] = [];
  const mouth: Mouth = {
    warm: async () => undefined,
    say: async function* ({ signal, text, voice: its }) {
      await sleep(40);
      if (signal.aborted) return;
      said.push(text);
      sounded.push(its);
      const tone = toneOf(text);
      for (let at = 0; at < tone.length && !signal.aborted; at += 3_840)
        yield tone.slice(at, at + 3_840);
    },
    close: async () => undefined,
  };
  let next = 0;
  const prepared: TextBeginning[] = [];
  let began: TextBeginning | undefined;
  const ai: TextAi = {
    ...(isSmall === undefined ? {} : { isSmall }),
    prepare: (beginning) => void prepared.push(beginning),
    open: ({ instructions, tools }) => {
      began = { instructions, tools };
      return {
        ready: Promise.resolve(),
        ask: (question) => {
          const number = asked.push(question.messages) - 1;
          offered.push(question.tools.map(({ name }) => name));
          offeredTools.push(question.tools);
          told(`asked ${number}`);
          question.signal.addEventListener("abort", () => stopped.push(number), { once: true });
          const answer = answers[Math.min(next, answers.length - 1)]!;
          return {
            async *[Symbol.asyncIterator]() {
              try {
                yield* answer(question);
              } finally {
                if (!question.signal.aborted) next += 1;
              }
            },
          };
        },
        close: async () => undefined,
      };
    },
    close: async () => undefined,
  };
  const ran: string[] = [];
  const toolHub = {
    definitions: (_account?: string, boopler?: string) =>
      [
        {
          name: "calendar_read",
          effect: "read",
          source: "calendar",
          risk: "read",
          description: "Reads the calendar.",
          parameters: { type: "object", properties: {} },
        },
        {
          name: "list_add",
          effect: "write",
          source: "list",
          risk: "reversible",
          description: "Adds something to the shopping list.",
          parameters: {
            type: "object",
            properties: { wanted: { type: "string" }, item: { type: "string" } },
            required: ["wanted"],
          },
          forSmall: { type: "object", properties: { item: { type: "string" } }, required: [] },
        },
      ].filter(({ source }) => !isLimited || !boopler || source !== "calendar"),
    knowsTool: (name: string) => name === "calendar_read" || name === "list_add",
    openConversation: () => ({
      call: async (
        { answers: yes = [], name }: { name: string; answers?: readonly string[] },
        signal: AbortSignal,
      ) => {
        if (wantsYes && yes.length === 0)
          return { kind: "blocked", speak: "Nothing changed yet.", wantsYes: true };
        ran.push(name);
        told(`tool ${name}`);
        const halt = Promise.withResolvers<boolean>();
        signal.addEventListener("abort", () => halt.resolve(false), { once: true });
        const isDone = await Promise.race([sleep(toolMs).then(() => true), halt.promise]);
        return isDone
          ? { kind: "done", results: [{ events: ["Dentist at four"] }] }
          : { kind: "blocked", speak: "The action could not be completed." };
      },
      close: () => undefined,
    }),
  } as unknown as ToolHub;

  // A small gateway: it gives every frame a place, plays one every 20 ms, and throws away what waits when somebody interrupts.
  let queue: { place: number; loud: boolean }[] = [];
  let place = 0;
  let loudFrames = 0;
  const sounds: { from: number; to: number }[] = [];
  let ended: string | undefined;
  const engine = createComputerVoiceEngine({
    ai,
    ears,
    mouth,
    account: "check",
    toolHub,
    date: () => new Date("2026-12-29T14:30:00"),
    ...(asksEarly === undefined ? {} : { asksEarly }),
    ...(mustForget ? { memory: remembers(mustForget) } : {}),
    ...(where ? { place: where } : {}),
    ...(voice ? { voice } : {}),
    log: (event) => told(event),
  });
  const connection = engine({
    deviceId: "check",
    connectionId: "check-0001",
    credential: "check",
  });
  const conversation = connection.open(
    { conversationId: "check", generation: 1 },
    {
      heard: () => told("somebody talks"),
      audio: (pcm16) => {
        place += 1;
        queue.push({ place, loud: aboveAudibleFloor(pcm16) });
        return place;
      },
      interrupted: () => {
        told("interrupted");
        const waiting = queue;
        queue = [];
        for (const frame of waiting) conversation.played(frame.place, true);
      },
      work: (_, running) => told(running ? "thinking" : "thinking over"),
      goodbye: () => {
        told("goodbye");
        conversation.cancelWork();
        void conversation.farewell().then(() => {
          ended = "goodbye";
          told("farewell over");
        });
      },
      caption: () => undefined,
      memoryCleared: () => undefined,
      failed: (code) => {
        ended = code;
        told(`failed ${code}`);
      },
    },
  );
  await conversation.opened;
  let clock = now();
  const playing = setInterval(() => {
    for (; clock <= now(); clock += 20) {
      const frame = queue.shift();
      if (!frame) continue;
      if (frame.loud) {
        loudFrames += 1;
        const at = now() - startedAt;
        const last = sounds.at(-1);
        if (last && at - last.to < 400) last.to = at;
        else sounds.push({ from: at, to: at });
      }
      conversation.played(frame.place, false);
    }
  }, 5);
  return {
    asked,
    began,
    offered,
    offeredTools,
    log,
    prepared,
    ran,
    said,
    sounded,
    sounds,
    stopped,
    since: () => now() - startedAt,
    ended: () => ended,
    loudFrames: () => loudFrames,
    /** Somebody says this. The recognizer has it 250 ms after the last sound, and the first words only while he answers. */
    say: async (text: string, { done = 0.95, ms = 400 }: { done?: number; ms?: number } = {}) => {
      heard!.began();
      await sleep(ms / 2);
      if (text && isAnswering) heard!.words(text.split(" ").slice(0, -1).join(" ") || text);
      await sleep(ms / 2);
      const endedAt = now();
      await sleep(250);
      heard!.paused({ text, done, endedAt });
      return endedAt - startedAt;
    },
    close: async () => {
      clearInterval(playing);
      const receipt = await conversation.close();
      // The next conversation begins with the same, so an AI on this computer has read it by then. A limited one is rare, and has to wait.
      if (!isLimited) assert.deepEqual(prepared, [began, began]);
      return receipt;
    },
  };
};

const openSession = async (answers: readonly Answer[], inactivitySeconds = 30) => {
  const startedAt = now();
  const log: string[] = [];
  let heard: Heard | undefined;
  let isAnswering = false;
  const ears: Ears = {
    warm: async () => undefined,
    listen: (events) => {
      heard = events;
      return {
        push: () => undefined,
        answers: (on) => {
          isAnswering = on;
        },
        next: () => undefined,
        skip: () => undefined,
        close: () => undefined,
      };
    },
    close: async () => undefined,
  };
  const said: string[] = [];
  const mouth: Mouth = {
    warm: async () => undefined,
    say: async function* ({ signal, text }) {
      await sleep(40);
      if (signal.aborted) return;
      said.push(text);
      const tone = toneOf(text);
      for (let at = 0; at < tone.length && !signal.aborted; at += 3_840)
        yield tone.slice(at, at + 3_840);
    },
    close: async () => undefined,
  };
  let next = 0;
  const ai: TextAi = {
    prepare: () => undefined,
    open: () => ({
      ready: Promise.resolve(),
      ask: (question) => {
        const answer = answers[Math.min(next, answers.length - 1)]!;
        return {
          async *[Symbol.asyncIterator]() {
            try {
              yield* answer(question);
            } finally {
              if (!question.signal.aborted) next += 1;
            }
          },
        };
      },
      close: async () => undefined,
    }),
    close: async () => undefined,
  };
  const engine = createComputerVoiceEngine({
    ai,
    ears,
    mouth,
    account: "check",
    date: () => new Date("2026-12-29T14:30:00"),
    log: (event) => log.push(event),
  });
  const views: ClientView[] = [];
  const sounds: string[] = [];
  const ended = Promise.withResolvers<{ readonly reason: string; readonly at: number }>();
  let endInfo: { readonly reason: string; readonly at: number } | undefined;
  let lastSoundAt = 0;
  let playedLoud = 0;
  let audio: AudioEvents | undefined;
  let queue: { readonly sequence: number; readonly loud: boolean }[] = [];
  const quietFrame = new Uint8Array(640);
  const client = createConversationClient<string>({
    clock: hostClock,
    companion: () => "companion",
    connect: (_c, sock) => {
      let live = true;
      const session = createConversationSession({
        deviceId: "check",
        engine,
        clock: hostClock,
        log: (event) => log.push(event),
        transport: {
          json: (message) => {
            if (message.type === "conversation.ended" && !endInfo) {
              endInfo = { reason: message.reason, at: now() - startedAt };
              ended.resolve(endInfo);
            }
            const raw = JSON.stringify(message);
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
        play: (sequence, pcm16) => queue.push({ sequence, loud: aboveAudibleFloor(pcm16) }),
        clear: () => {
          queue = [];
        },
        close: () => {
          audio = undefined;
          queue = [];
        },
      };
    },
    inactivitySeconds: () => inactivitySeconds,
    onView: (view) => views.push(view),
    sound: (kind) => sounds.push(kind),
  });
  let pumpClock = now();
  const pump = setInterval(() => {
    for (; pumpClock <= now(); pumpClock += 20) {
      const frame = queue.shift();
      if (frame) {
        if (frame.loud) {
          playedLoud += 1;
          lastSoundAt = now() - startedAt;
        }
        audio?.played(frame.sequence);
      }
      audio?.heard(quietFrame);
    }
  }, 5);
  client.tap();
  for (let wait = 0; wait < 200 && views.at(-1)?.light !== "listening"; wait += 1) await sleep(20);
  assert.equal(views.at(-1)?.light, "listening");
  return {
    said,
    log,
    sounds,
    light: () => views.at(-1)?.light ?? "off",
    ended: () => endInfo,
    endedPromise: ended.promise,
    lastSoundAt: () => lastSoundAt,
    playedLoud: () => playedLoud,
    say: async (text: string, { done = 0.95, ms = 300 }: { done?: number; ms?: number } = {}) => {
      heard!.began();
      await sleep(ms / 2);
      if (text && isAnswering) heard!.words(text.split(" ").slice(0, -1).join(" ") || text);
      await sleep(ms / 2);
      const endedAt = now();
      await sleep(150);
      heard!.paused({ text, done, endedAt });
    },
    waitReply: async (beforeLoud: number) => {
      for (let wait = 0; wait < 300; wait += 1) {
        if (playedLoud > beforeLoud && queue.length === 0 && !isAnswering) return;
        await sleep(30);
      }
      assert.fail("reply did not finish");
    },
    close: async () => {
      clearInterval(pump);
      client.dispose();
      await engine.closeAll();
    },
  };
};

const lastUser = (messages: readonly TextMessage[]) =>
  messages.findLast(({ role }) => role === "user") as { readonly text: string };
const assistants = (messages: readonly TextMessage[]) =>
  messages.flatMap((message) => (message.role === "assistant" ? [message.text] : []));

const bye: Answer = async function* ({ call, signal }) {
  yield "Bis bald!";
  await call({ id: "c1", name: "end_conversation", args: {} }, signal);
};

const fails: Answer = async function* () {
  yield* [];
  throw new ConversationError("provider-error", "made up");
};

const looksOnce: Answer = async function* ({ call, messages, signal }) {
  if (messages.every(({ role }) => role !== "tool"))
    await call({ id: "c1", name: "calendar_read", args: {} }, signal);
  yield "Um vier hast du den Zahnarzt.";
};
const addsOnce: Answer = async function* ({ call, messages, signal }) {
  if (messages.every(({ role }) => role !== "tool"))
    await call({ id: "c1", name: "list_add", args: {} }, signal);
  yield "Milch steht auf der Liste.";
};
const addsAfterYes: Answer = async function* ({ call, signal }) {
  const { success } = await call({ id: "c1", name: "list_add", args: {} }, signal);
  yield success ? "Erledigt." : "Soll ich das wirklich tun?";
};
const knowsOfDentist = (messages: readonly TextMessage[]) =>
  /dentist/i.test(JSON.stringify(messages));
const resultOf = (messages: readonly TextMessage[]) => {
  const tool = messages.findLast(({ role }) => role === "tool");
  return tool?.role === "tool" ? tool.result : "";
};

const playsMusic: Answer = async function* ({ call, messages, signal }) {
  const last = messages.at(-1);
  if (last?.role === "user" && last.text === "Stopp!") return yield "Die Musik ist aus.";
  await call({ id: "c1", name: "list_add", args: {} }, signal);
  yield "Im Wohnzimmer läuft jetzt Jazz, und zwar ein ganz ruhiges Album von früher.";
};
const thinksLong: Answer = async function* ({ signal }) {
  await sleep(3_000);
  signal.throwIfAborted();
  yield "Morgen regnet es.";
};

/** How long something takes to start and to write a sentence down. Or a graphics chip with a broken driver. */
type Speed = { readonly start?: number; readonly write: number } | "nonsense" | "nothing";
/** What he picks on a computer with these. */
const pickOn = async (
  computer: Partial<Record<Place, Speed>>,
  {
    memory = 16,
    seconds = 3,
    size = "small",
    stays = false,
  }: { memory?: number; seconds?: number; size?: EarSize; stays?: boolean } = {},
) => {
  let running = 0;
  const recognizerIn = (place: Place): Recognizer => {
    const its = computer[place]!;
    return {
      warm: async () => {
        running += 1;
        if (its === "nothing") throw new Error("it doesn't start");
        if (its !== "nonsense") await sleep(its.start ?? 0);
      },
      write: async () => {
        if (its === "nonsense" || its === "nothing") return "ÄÄÄÄ 111 ÄÄÄÄ";
        await sleep(its.write);
        return "hallo, schön dass du da bist! Was kann ich für dich tun";
      },
      close: async () => void (running -= 1),
    };
  };
  const mouth: Mouth = {
    warm: async () => undefined,
    say: async function* () {
      await sleep(20);
      yield new Int16Array(16_000 * seconds);
    },
    close: async () => undefined,
  };
  const pick = await tryOut({
    places: (["processor", "graphics"] as const).filter((place) => place in computer),
    recognizerIn,
    mouth,
    language: "de",
    signal: new AbortController().signal,
    size,
    stays,
    // Not all of it is really there.
    memoryBytes: 0.95 * memory * 2 ** 30,
  });
  assert.equal(running, 0, "something still runs");
  return pick;
};

/** Whether he offers better ears to a computer that's so fast and has so much memory. */
const isOffered = async (write: number, memory: number) =>
  (await pickOn({ processor: { write } }, { memory }))?.couldBeBetter;

const hello = async () => Response.json({ text: "Hallo" });
const keysOf = (tools: readonly TextTool[] | undefined, name: string) =>
  Object.keys((tools?.find((one) => one.name === name)?.parameters.properties ?? {}) as object);

const checks: Record<string, () => Promise<string>> = {
  "hears where the first question gets its answer soonest": async () => {
    const slow = { write: 500 };
    const faster = await pickOn({ processor: slow, graphics: { write: 100 } });
    assert.equal(faster?.place, "graphics");
    // Somebody talks for a moment, but not for two seconds.
    const late = { processor: slow, graphics: { start: 2_100, write: 50 } };
    const starting = await pickOn(late);
    assert.equal(starting?.place, "processor");
    // It only starts once if it stays in memory.
    assert.equal((await pickOn(late, { stays: true }))?.place, "graphics");
    const hardly = await pickOn({ processor: { write: 100 }, graphics: { write: 50 } });
    assert.equal(hardly?.place, "processor");
    return `answers after about ${faster.answerMs}, ${starting.answerMs} and ${hardly.answerMs} ms`;
  },
  "doesn't trust a graphics chip that writes nonsense or doesn't start": async () => {
    for (const graphics of ["nonsense", "nothing"] as const)
      assert.equal((await pickOn({ processor: { write: 300 }, graphics }))?.place, "processor");
    return "he stays on the processor";
  },
  "says so if a computer is too weak": async () => {
    assert.equal(await pickOn({ processor: "nothing" }), undefined);
    // Less sound than time would make him stutter.
    assert.equal(await pickOn({ processor: { write: 10 } }, { seconds: 0.01 }), undefined);
    return "he can't hear there, or would stutter";
  },
  "offers the better ears only to a computer that's strong enough": async () => {
    assert.equal(await isOffered(150, 16), true);
    assert.equal(await isOffered(150, 8), false, "too little memory");
    assert.equal(await isOffered(400, 16), false, "too slow");
    // Once they're here, only the clock counts.
    const its = await pickOn({ processor: { write: 600 } }, { size: "large" });
    assert.equal(await pickOn({ processor: { write: 1_300 } }, { size: "large" }), undefined);
    return `answers after ${its?.answerMs} ms with them`;
  },
  "gives the memory back when nobody needs it, and comes again": async () => {
    let started = 0;
    let running = 0;
    const recognizer = createServerRecognizer({
      restAfterMs: 600,
      start: async () => {
        started += 1;
        running += 1;
        const over = Promise.withResolvers<void>();
        const stop = async () => {
          running -= 1;
          over.resolve();
        };
        return { request: hello, ended: over.promise, stop };
      },
    });
    const write = () => recognizer.write(new Int16Array(160), new AbortController().signal);
    await write();
    await sleep(400);
    // It counts from the last time.
    await write();
    await sleep(400);
    assert.equal(running, 1);
    await sleep(500);
    assert.equal(running, 0);
    assert.equal(await write(), "Hallo");
    assert.equal(started, 2);
    await recognizer.close();
    assert.equal(running, 0);
    return "one program at most, and none after a while";
  },
  "gives it back sooner if the computer is short of memory": async () => {
    let isShort = false;
    let rests = 0;
    const memory = { lookMs: 100, isShort: async () => isShort };
    const rest = createRest(() => (rests += 1), Number.POSITIVE_INFINITY, memory);
    rest.used();
    await sleep(350);
    assert.equal(rests, 0);
    isShort = true;
    await sleep(350);
    assert.equal(rests, 1);
    rest.used();
    rest.cancel();
    await sleep(250);
    assert.equal(rests, 1);
    return "it stays for as long as there's enough, and goes once";
  },
  "answers a question soon, sentence by sentence": async () => {
    const talk = await start({
      answers: [
        slowly(
          "Die Hauptstadt von Australien ist Canberra. Sie liegt zwischen Sydney und Melbourne.",
        ),
      ],
    });
    const end = await talk.say("Wie heisst die Hauptstadt von Australien?");
    await sleep(1_000);
    assert.deepEqual(talk.said[0], "Die Hauptstadt von Australien ist Canberra.");
    const first = talk.sounds[0]!.from - end;
    assert(first >= 790 && first < 1_000, `first sound after ${first} ms`);
    await sleep(3_800);
    assert.equal(talk.said.length, 2);
    await talk.close();
    return `first sound ${Math.round(first)} ms after the last word`;
  },
  "begins with the first part of a sentence if the AI is slow, also after a tool": async () => {
    const slow = slowly(
      "Nimm drei reife Bananen und zerdrücke sie gut, dann gib noch etwas Butter und Zucker dazu.",
      120,
    );
    const talk = await start({
      answers: [
        async function* (question) {
          yield* slow(question);
          await question.call({ id: "c1", name: "calendar_read", args: {} }, question.signal);
          yield* slow(question);
        },
      ],
    });
    const end = await talk.say("Wie backe ich ein Bananenbrot?");
    await sleep(6_500);
    const parts = [
      "Nimm drei reife Bananen und zerdrücke sie gut,",
      "dann gib noch etwas Butter und Zucker dazu.",
    ];
    assert.deepEqual(talk.said, [...parts, ...parts]);
    const ms = talk.sounds[0]!.from - end;
    assert(ms < 1_500, `first sound after ${ms} ms`);
    await talk.close();
    return `first sound after ${Math.round(ms)} ms, and the whole sentence takes 2,200`;
  },
  "tells the AI how full his battery is, and in which room he is, also after somebody has carried him":
    async () => {
      let where: Where = {
        room: { en: "bathroom", de: "Bad" },
        name: "Bob",
        battery: { isCharging: true },
      };
      const talk = await start({ answers: [slowly("Es ist an.", 5)], where: () => where });
      const besideWish = () =>
        talk.asked.at(-1)!.findLast(({ role }) => role === "developer") as {
          readonly text: string;
        };
      await talk.say("Mach das Licht an.");
      await sleep(900);
      const { text: first } = talk.asked[0]![0] as { text: string };
      assert.match(first, /"Bob"\. If they name no room/);
      assert.match(
        first,
        /Boopler's battery is charging right now, so its level isn't known\. Only/,
      );
      assert.match(besideWish().text, /They are in the bathroom, in German "Bad"\./);
      where = { room: { en: "kitchen", de: "Küche" } };
      await sleep(900);
      await talk.say("Mach das Licht aus.");
      await sleep(900);
      assert.match(besideWish().text, /They are in the kitchen, in German "Küche"\./);
      await talk.close();
      return `asked ${talk.asked.length} times`;
    },
  "keeps his voice until the end of a conversation, also if somebody picks another one":
    async () => {
      let voice = "vera";
      const heardIn = async () => {
        const talk = await start({ answers: [slowly("Es ist an.", 5)], voice: () => voice });
        voice = "jonas";
        await talk.say("Mach das Licht an.");
        await sleep(1_200);
        await talk.close();
        return new Set(talk.sounded);
      };
      assert.deepEqual(await heardIn(), new Set(["vera"]));
      assert.deepEqual(await heardIn(), new Set(["jonas"]));
      return "the next one begins with the new voice";
    },
  "waits for the rest of a sentence, and asks only once with all of it": async () => {
    const talk = await start({ answers: [slowly("Morgen wird es sonnig in Zürich.")] });
    await talk.say("Wie wird das Wetter?", { done: 0.3 });
    // The conversation would end by itself after a quiet time, so it has to know that somebody talks, also before he's sure what they want.
    assert(talk.log.some((line) => line.endsWith("somebody talks")));
    await sleep(300);
    assert.equal(talk.asked.length, 1);
    await talk.say("Wie wird das Wetter morgen in Zürich?");
    await sleep(900);
    assert.equal(talk.asked.length, 2);
    assert.deepEqual(talk.stopped, [0]);
    assert.equal(lastUser(talk.asked[1]!).text, "Wie wird das Wetter morgen in Zürich?");
    assert.equal(talk.sounds.length, 1);
    await talk.close();
    return "the first question was thrown away";
  },
  "waits longer if there's no end, whatever it sounds like": async () => {
    const talk = await start({ answers: [slowly("Mach ich.")] });
    const end = await talk.say("Schreib Sam, dass ich", { done: 0.95 });
    await sleep(2_700);
    const first = talk.sounds[0]!.from - end;
    assert(first >= 2_490 && first < 2_700, `first sound after ${first} ms`);
    await talk.close();
    return `first sound ${Math.round(first)} ms after the last word`;
  },
  "takes what comes after a longer pause as one request, if nobody has heard him yet": async () => {
    const talk = await start({ answers: [slowly("Hafermilch und Brot stehen drauf.", 400)] });
    await talk.say("Setz Hafermilch auf die Liste.");
    await sleep(750);
    await talk.say("Und Brot.");
    await sleep(1_500);
    assert.equal(lastUser(talk.asked.at(-1)!).text, "Setz Hafermilch auf die Liste. Und Brot.");
    assert.equal(talk.asked.at(-1)!.filter(({ role }) => role === "user").length, 1);
    await talk.close();
    return `asked ${talk.asked.length} times`;
  },
  "keeps everything when somebody goes on twice": async () => {
    const talk = await start({ answers: [slowly("Alles drei steht drauf.", 400)] });
    await talk.say("Setz Hafermilch auf die Liste.");
    await sleep(700);
    // The first pause here is too short to be the end, and the ears give all of these words again.
    await talk.say("Und Brot.");
    await sleep(100);
    await talk.say("Und Brot und Käse.");
    await sleep(2_600);
    const all = "Setz Hafermilch auf die Liste. Und Brot und Käse.";
    assert.equal(lastUser(talk.asked.at(-1)!).text, all, talk.log.join("\n"));
    assert.equal(talk.asked.at(-1)!.filter(({ role }) => role === "user").length, 1);
    assert.equal(talk.sounds.length, 1);
    await talk.close();
    return `asked ${talk.asked.length} times`;
  },
  "doesn't begin while somebody goes on, also when his answer is ready": async () => {
    const talk = await start({ answers: [slowly("Milch und Brot stehen drauf.", 220)] });
    await talk.say("Setz Milch auf die Liste.");
    // He may answer soon, but his sound isn't there yet. Right before that, they go on.
    await sleep(600);
    const before = talk.since();
    const end = await talk.say("Und Brot dazu.", { ms: 1_500 });
    assert(!talk.sounds.some(({ from }) => from > before && from < end), "he spoke meanwhile");
    await sleep(1_200);
    assert.equal(talk.sounds.length, 1, talk.log.join("\n"));
    assert.equal(lastUser(talk.asked.at(-1)!).text, "Setz Milch auf die Liste. Und Brot dazu.");
    await talk.close();
    return "he waited, and answered both";
  },
  "is silent at once when somebody interrupts, and remembers only what was heard": async () => {
    const talk = await start({
      answers: [
        slowly(
          "Also, das ist eine lange Geschichte, die vor vielen Jahren in einem kleinen Dorf in den Bergen begann. Dort lebte ein alter Mann.",
        ),
        slowly("Klar, dann kürzer."),
        slowly("Gern geschehen."),
      ],
    });
    await talk.say("Erzähl mir eine Geschichte.");
    await sleep(1_600);
    const before = talk.since();
    await talk.say("Mach es kürzer.", { ms: 600 });
    await sleep(2_100);
    const stop = talk.sounds[0]!.to - before;
    assert(stop < 380, `silent after ${stop} ms`);
    const [cut] = assistants(talk.asked.at(-1)!);
    assert(cut?.endsWith("…") && cut.startsWith("Also,") && cut.length < 90, String(cut));
    assert.equal(lastUser(talk.asked.at(-1)!).text, "Mach es kürzer.");
    assert.equal(talk.said.at(-1), "Klar, dann kürzer.");
    // What he said since then changes nothing about it.
    await talk.say("Super, das reicht mir schon.");
    await sleep(1_000);
    assert.deepEqual(assistants(talk.asked.at(-1)!), [cut, "Klar, dann kürzer."]);
    await talk.close();
    return `silent ${Math.round(stop)} ms after somebody began, remembers "${cut}"`;
  },
  'goes on after a "Mhm" and after his own voice in the microphone': async () => {
    const talk = await start({
      answers: [
        slowly(
          "Der Zug nach Winterthur fährt um siebzehn Uhr zweiundvierzig auf Gleis neun, und er braucht fünfundzwanzig Minuten.",
        ),
      ],
    });
    await talk.say("Wann fährt der Zug nach Winterthur?");
    await sleep(1_000);
    await talk.say("Mhm.");
    await sleep(200);
    await talk.say("Fährt um siebzehn Uhr.");
    await sleep(3_500);
    assert(!talk.log.some((line) => line.includes("interrupted")), talk.log.join("\n"));
    assert.equal(talk.asked.length, 1);
    await talk.close();
    return "nothing interrupted";
  },
  'takes a "Ja" right after his question as the answer': async () => {
    const talk = await start({
      answers: [slowly("Soll ich den Termin wirklich löschen?"), slowly("Erledigt.")],
    });
    await talk.say("Lösch den Termin am Freitag.");
    await sleep(2_100);
    await talk.say("Ja.");
    await sleep(1_000);
    assert.equal(talk.said.at(-1), "Erledigt.");
    await talk.close();
    return "he went on with it";
  },
  'takes a "Ja" as the yes that a tool wants, also when it could go on': async () => {
    const talk = await start({ answers: [addsAfterYes], wantsYes: true });
    await talk.say("Setz Milch auf die Liste.");
    await sleep(2_600);
    await talk.say("Ja.", { done: 0.1 });
    await sleep(2_200);
    assert.deepEqual(talk.ran, ["list_add"]);
    assert.deepEqual(talk.said, ["Soll ich das wirklich tun?", "Erledigt."]);
    // With the next words, the AI also learns that the tool still waits. Without that, a small one deleted something after another question.
    const waiting = talk.asked.at(-1)!.find(({ role }) => role === "tool");
    assert(waiting?.role === "tool" && waiting.wantsYes);
    await talk.close();
    return "he asked only once";
  },
  "runs no tool before somebody is done, and shows that he's thinking": async () => {
    const withTool: Answer = async function* ({ call, signal }) {
      await sleep(100);
      const { text } = await call({ id: "c1", name: "calendar_read", args: {} }, signal);
      signal.throwIfAborted();
      assert(text.includes("Dentist"));
      yield* slowly("Um vier hast du den Zahnarzt.")({ signal } as TextQuestion);
    };
    const talk = await start({ answers: [withTool, slowly("Gern.")], toolMs: 700 });
    const end = await talk.say("Was steht heute an?", { done: 0.6 });
    await sleep(600);
    assert.deepEqual(talk.ran, []);
    await sleep(2_800);
    assert.deepEqual(talk.ran, ["calendar_read"]);
    const at = (what: string) =>
      Number(talk.log.find((line) => line.endsWith(what))?.split(" ")[0]);
    assert(at("tool calendar_read") - end >= 1_140);
    assert(at("thinking") <= at("tool calendar_read"));
    assert(at("thinking over") >= at("tool calendar_read") + 690);
    await talk.say("Danke dir.");
    await sleep(900);
    const roles = talk.asked
      .at(-1)!
      .slice(-5)
      .map(({ role }) => role);
    assert.deepEqual(roles, ["user", "tool", "assistant", "developer", "user"]);
    await talk.close();
    return "the tool ran once, and the AI still knows what it said";
  },
  "finishes a change when somebody goes on meanwhile, and knows it afterwards": async () => {
    const talk = await start({ answers: [addsOnce], toolMs: 1_500 });
    await talk.say("Setz Milch auf die Liste.");
    await sleep(700);
    await talk.say("Und Brot.");
    await sleep(2_500);
    assert.deepEqual(talk.ran, ["list_add"]);
    assert(resultOf(talk.asked.at(-1)!).includes("Dentist"), "it was stopped");
    const roles = talk.asked
      .at(-1)!
      .slice(-4)
      .map(({ role }) => role);
    assert.deepEqual(roles, ["user", "tool", "developer", "user"]);
    const lights = talk.log
      .map((line) => line.replace(/^\d+ /, ""))
      .filter((line) => line.startsWith("thinking"));
    assert.equal(lights.at(-1), "thinking over", lights.join(", "));
    assert.equal(lights.filter((light) => light === "thinking").length * 2, lights.length);
    await talk.close();
    return "the next question knew the result";
  },
  "stops a search when somebody wants something else": async () => {
    const talk = await start({ answers: [looksOnce], toolMs: 10_000 });
    await talk.say("Was steht heute an?");
    await sleep(700);
    const end = await talk.say("Ach, vergiss es.");
    await sleep(1_100);
    assert(resultOf(talk.asked.at(-1)!).includes("could not"), "it went on");
    const first = talk.sounds[0]?.from ?? Number.NaN;
    assert(first - end < 1_000, `first sound after ${first - end} ms`);
    await talk.close();
    return `the next answer came ${Math.round(first - end)} ms after the last word`;
  },
  "sends no AI anything from before once he had to forget it": async () => {
    let saidNo = 0;
    const talk = await start({
      answers: [looksOnce, slowly("Das weiss ich nicht mehr.")],
      mustForget: () => saidNo >= 1,
    });
    await talk.say("Was steht heute an?");
    await sleep(2_600);
    assert(knowsOfDentist(talk.asked[0]!), "he doesn't remember Friday");
    saidNo = 1;
    await talk.say("Und am Freitag?");
    await sleep(600);
    assert(!knowsOfDentist(talk.asked.at(-1)!), JSON.stringify(talk.asked.at(-1)));
    assert.equal(lastUser(talk.asked.at(-1)!).text, "Und am Freitag?");
    await talk.close();
    // The AI has the question already, but nobody is sure yet that it's over.
    saidNo = 0;
    const early = await start({ answers: [slowly("Um vier.", 300)], mustForget: () => saidNo > 0 });
    await early.say("Was steht heute an?");
    await sleep(100);
    saidNo = 1;
    await sleep(1_500);
    assert.deepEqual(early.asked.map(knowsOfDentist), [true, false]);
    assert.deepEqual(early.said, ["Um vier."]);
    await early.close();
    return "the next question knows nothing of it, and neither does one that had just been asked";
  },
  "lets no request go on once he had to forget what's in it, and says why": async () => {
    const why = ["Google lässt mich nicht rein."];
    // He already has the answer of the calendar, and still wants to ask the AI with it.
    let isOver = false;
    let went = 0;
    const goesOn: Answer = async function* ({ call, signal }) {
      await call({ id: "c1", name: "calendar_read", args: {} }, signal);
      signal.throwIfAborted();
      went += 1;
      yield "Um vier hast du den Zahnarzt.";
    };
    const mustForget = () => isOver;
    const tool = await start({ answers: [goesOn], toolMs: 700, mustForget });
    await tool.say("Was steht heute an?");
    await sleep(900);
    isOver = true;
    await sleep(1_500);
    assert.equal(went, 0, "the AI got the appointment after the no");
    assert.deepEqual(tool.said, why);
    await tool.close();
    // The AI is still thinking, without any tool.
    isOver = false;
    const thinking = await start({ answers: [slowly("Um vier.", 1_500)], mustForget });
    await thinking.say("Was steht heute an?");
    await sleep(700);
    isOver = true;
    await sleep(1_500);
    assert.equal(thinking.stopped.length, 1, "the request went on");
    assert.deepEqual(thinking.said, why);
    await thinking.close();
    return "not after a tool, and not without one";
  },
  "doesn't even hear of what this one may not use": async () => {
    const talk = await start({ answers: [slowly("Das kann ich hier nicht.")], isLimited: true });
    await talk.say("Was hab ich morgen vor?");
    await sleep(1_100);
    const only = ["list_add", "end_conversation"];
    assert.deepEqual(talk.offered, [only]);
    assert.deepEqual(
      talk.began!.tools.map(({ name }) => name),
      only,
    );
    assert.doesNotMatch(talk.began!.instructions, /Reads the calendar/);
    // All the others do.
    assert(talk.prepared[0]!.instructions.includes("Reads the calendar"));
    await talk.close();
    return "no word about the calendar";
  },
  "stays quiet when it wasn't for him": async () => {
    const talk = await start({ answers: [slowly("[quiet]"), slowly("Es ist halb drei.")] });
    await talk.say("Hast du die Kinder schon abgeholt?");
    // His ring would think from 1.5 seconds on, and later he'd say that it takes longer.
    await sleep(1_900);
    assert.equal(talk.loudFrames(), 0);
    assert(!talk.log.some((line) => line.endsWith("thinking")), "his ring was thinking");
    await talk.say("Boopler, wie spät ist es?");
    await sleep(1_100);
    assert.deepEqual(talk.said, ["Es ist halb drei."]);
    assert(assistants(talk.asked.at(-1)!).includes("[quiet]"));
    await talk.close();
    return "nobody heard anything";
  },
  'is silent after a "Stopp!", and asks no AI about it': async () => {
    const talk = await start({
      answers: [
        slowly("Bern ist die Bundesstadt der Schweiz und liegt an der Aare."),
        slowly("Am Rhein."),
      ],
    });
    await talk.say("Erzähl mir etwas über Bern.");
    await sleep(1_600);
    await talk.say("Stopp, bitte!");
    await sleep(1_700);
    const loud = talk.loudFrames();
    assert(!talk.log.some((line) => line.endsWith("thinking")), "his ring was thinking");
    await sleep(500);
    assert.equal(talk.loudFrames(), loud);
    assert.equal(talk.asked.length, 1);
    // The next question isn't one with it, and the AI knows that they stopped him.
    await talk.say("Und wo liegt Basel?");
    await sleep(1_200);
    assert.equal(talk.said.at(-1), "Am Rhein.");
    const words = talk.asked.at(-1)!.flatMap((one) => (one.role === "user" ? [one.text] : []));
    assert.deepEqual(words, [
      "Erzähl mir etwas über Bern.",
      "Stopp, bitte!",
      "Und wo liegt Basel?",
    ]);
    await talk.close();
    return "nobody was asked";
  },
  'takes back a question with a "Stopp!"': async () => {
    const talk = await start({ answers: [thinksLong, slowly("Gern.")] });
    await talk.say("Wie wird das Wetter morgen?");
    await sleep(1_300);
    await talk.say("Stopp.");
    await sleep(2_800);
    assert.deepEqual(talk.said, []);
    assert.equal(talk.asked.length, 1);
    await talk.close();
    return "he said nothing";
  },
  'tells what he has done, also after a "Stopp!"': async () => {
    const talk = await start({ answers: [addsOnce], toolMs: 1_800 });
    await talk.say("Setz Milch auf die Liste.");
    await sleep(1_400);
    await talk.say("Stopp!");
    await sleep(2_600);
    assert.deepEqual(talk.ran, ["list_add"]);
    assert.deepEqual(talk.said, ["Milch steht auf der Liste."]);
    await talk.close();
    return "it couldn't be stopped any more";
  },
  'lets the AI decide when a "Stopp!" can mean the music': async () => {
    const talk = await start({ answers: [playsMusic] });
    await talk.say("Spiel etwas Jazz.");
    await sleep(2_000);
    await talk.say("Stopp!");
    await sleep(2_000);
    assert.equal(talk.said.at(-1), "Die Musik ist aus.");
    // He's silent now, so it isn't about his own words.
    await sleep(700);
    await talk.say("Stopp!");
    await sleep(2_000);
    assert.equal(talk.asked.length, 3);
    // But this never means a thing at home.
    await sleep(700);
    await talk.say("Moment.");
    await sleep(1_500);
    assert.equal(talk.asked.length, 3);
    await talk.close();
    return 'but not with a "Moment"';
  },
  "never says a mark aloud": async () => {
    const answers = ["[quiet", "End", "Entlang der Aare.", "end_conversation"].map((text) =>
      slowly(text),
    );
    const talk = await start({ answers });
    await talk.say("Hast du die Kinder schon abgeholt?");
    await sleep(1_300);
    assert.deepEqual(talk.said, []);
    await talk.say("Wie heisst Ende auf Englisch?");
    await sleep(1_300);
    assert.deepEqual(talk.said, ["End"]);
    await talk.say("Wo kann ich in Bern spazieren?");
    await sleep(1_800);
    assert.deepEqual(talk.said, ["End", "Entlang der Aare."]);
    await talk.say("Danke, das reicht.");
    await sleep(1_300);
    assert.equal(talk.ended(), "goodbye");
    assert.equal(talk.said.length, 2);
    await talk.close();
    // It can also come after some words.
    const other = await start({
      answers: [slowly("Gern. [quiet]"), slowly("Bis bald! end_conversation")],
    });
    await other.say("Danke dir.");
    await sleep(1_500);
    await other.say("Das war's.");
    await sleep(1_900);
    assert.deepEqual(other.said, ["Gern.", "Bis bald!"]);
    assert.equal(other.ended(), "goodbye");
    await other.close();
    return "but he says a real answer that begins like one";
  },
  "says goodbye and ends": async () => {
    const talk = await start({ answers: [bye] });
    const end = await talk.say("Danke, das war's.");
    await sleep(1_900);
    assert.equal(talk.ended(), "goodbye");
    assert.deepEqual(talk.said, ["Bis bald!"]);
    assert(talk.loudFrames() > 20);
    const over = Number(talk.log.find((line) => line.endsWith("farewell over"))?.split(" ")[0]);
    await talk.close();
    return `over ${Math.round(over - end)} ms after the last word`;
  },
  "says so when the AI fails once, and ends when it fails again": async () => {
    const talk = await start({ answers: [fails] });
    await talk.say("Wie spät ist es?");
    await sleep(1_100);
    assert.deepEqual(talk.said, ["Das hat nicht geklappt."]);
    assert.equal(talk.ended(), undefined);
    await sleep(1_000);
    await talk.say("Wie spät ist es?");
    await sleep(500);
    assert.equal(talk.ended(), "provider-error");
    await talk.close();
    return "one sentence, then the end";
  },
  "does nothing after a cough": async () => {
    const talk = await start({ answers: [slowly("Ja?")] });
    await talk.say("");
    await sleep(900);
    assert.equal(talk.asked.length, 0);
    await talk.close();
    return "nobody was asked";
  },
  "waits with the question if asking early costs too much": async () => {
    const talk = await start({ answers: [slowly("Vier.")], asksEarly: false });
    const end = await talk.say("Was ist zwei plus zwei?");
    await sleep(1_000);
    assert.equal(talk.asked.length, 1);
    const at = Number(talk.log.find((line) => line.endsWith("asked 0"))?.split(" ")[0]);
    assert(at - end >= 790);
    await talk.close();
    return `asked after ${Math.round(at - end)} ms`;
  },
  "hides extra tool fields from a small AI": async () => {
    for (const isSmall of [false, true]) {
      const talk = await start({ answers: [slowly("Erledigt.")], isSmall });
      await talk.say("Mach das Licht aus.");
      await sleep(1_200);
      const expected = isSmall ? ["item"] : ["wanted", "item"];
      assert.deepEqual(keysOf(talk.prepared[0]?.tools, "list_add"), expected);
      assert.deepEqual(keysOf(talk.began?.tools, "list_add"), expected);
      assert.deepEqual(keysOf(talk.offeredTools[0], "list_add"), expected);
      await talk.close();
    }
    return "both at the start and with each question";
  },
  "gives the voice numbers that it can read": async () => {
    const german = [
      ["um 20.05 Uhr", "um 20:05 Uhr"],
      ["6.30 bis 21.30 Uhr", "6:30 bis 21:30 Uhr"],
      ["um 8.15, 9.15 und 10.15 Uhr", "um 8:15, 9:15 und 10:15 Uhr"],
      ["um 9 Uhr 00 und um 20 Uhr 05", "um 9 Uhr und um 20 Uhr 5"],
      ["2'997 oder 3.913.644 Leute", "2 997 oder 3 913 644 Leute"],
      [
        "CHF 14.90/Monat, 1,50 Euro, 4.05 Franken",
        "14 Franken 90 pro Monat, ein Euro 50, 4 Franken 5",
      ],
      ["Zone 2 CHF 540", "Zone 2, 540 Franken"],
      ["0,50–1,40 €/Set", "0 Komma 5 0–1 Komma 4 0 Euro pro Set"],
      ["42 g Hefe und 6 dl Milch", "42 Gramm Hefe und 6 Deziliter Milch"],
      ["21.5 Grad oder 0.125", "21 Komma 5 Grad oder 0 Komma 1 2 5"],
      ["von 1.25 auf 2.50 Prozent", "von 1 Komma 2 5 auf 2 Komma 5 0 Prozent"],
      ["eine 3.5-Zimmer-Wohnung", "eine 3 Komma 5-Zimmer-Wohnung"],
      ["25 durch 4 ist 6.25", "25 durch 4 ist 6 Komma 2 5"],
      ["Das ergibt etwa 6.25", "Das ergibt etwa 6 Komma 2 5"],
      ["etwa 1 Stunde", "etwa eine Stunde"],
      ["In 1 Stunde und vor 1 Jahr", "In einer Stunde und vor einem Jahr"],
      ["ab 1 Uhr auf SRF 1", "ab ein Uhr auf SRF 1"],
      ["Der 16. Präsident", "Der sechzehnte Präsident"],
      ["auf dem 3. Platz in der 2. Liga", "auf dem dritten Platz in der zweiten Liga"],
      ["vom 6. bis 14. Februar", "vom sechsten bis vierzehnten Februar"],
      ["von 1756 bis 1901", "von siebzehnhundertsechsundfünfzig bis neunzehnhunderteins"],
      // The voice can read these, or they can mean something else.
      ["um 14:30 Uhr und um 14 Uhr 30"],
      ["5 Franken 50"],
      ["8,1 Prozent", "8 Komma 1 Prozent"],
      ["1,789 Euro pro Liter", "1 Komma 7 8 9 Euro pro Liter"],
      ["Abfahrten: 23.45, 0.15 und 8.17 Gleis 7"],
      ["um 8.17 plus 5 Minuten sind alle Plätze vergeben"],
      ["um 20.15, am 30.12. um 8 Uhr, am 6.2."],
      ["28.12. Montag"],
      ["Das Ergebnis vom 3.12. steht um 8.17 fest"],
      ["0900 1234 56"],
      ["im Jahr 2026"],
      ["iOS 26.2, Version 2.5 vom RV1106, CHE-123.456.789 und 192.168.178.20"],
      ["Gleis 1 Richtung Bern"],
      ["Es sind noch 3. Willst du mehr?"],
      ["Nimm die 3. Das ist die beste."],
      ["CHF 20–30 oder CHF 2.5 Mio.", "CHF 20–30 oder CHF 2 Komma 5 Mio."],
    ];
    const english = [
      ["CHF 4.50/month, 2.50 francs or 4.99€", "4 francs 50 per month, 2 francs 50 or 4 euros 99"],
      ["2'997 people for 42g", "2,997 people for 42 grams"],
      ["On 31 March 1889", "On the 31th of March 1889"],
      ["Wednesday, 30 December", "Wednesday, the 30th of December"],
      ["every 24 December", "every 24th December"],
      ["February 6 to 14, 2027", "February 6 to 14th, 2027"],
      ["at 2:30 pm on December 30th for $5.50"],
      ["March 3 to 5 pm for CHF 20–30, in May 5 to 10 degrees"],
      ["€1.789 per litre", "1.789 euros per litre"],
    ];
    for (const [written = "", said = written] of german)
      assert.equal(toSay({ text: written, language: "de" }), said);
    for (const [written = "", said = written] of english)
      assert.equal(toSay({ text: written, language: "en" }), said);

    // However somebody writes an amount, it's the same one. Only a comma or a point before the last three digits can be a decimal one.
    let ways = 0;
    for (const [digits, cents, de, en] of [
      ["997", "50", "997 Franken 50", "997 francs 50"],
      ["2997", "", "2 997 Franken", "2,997 francs"],
      ["2997", "50", "2 997 Franken 50", "2,997 francs 50"],
      ["1250000", "–", "1 250 000 Franken", "1,250,000 francs"],
    ] as const)
      for (const gap of ["", "'", "’", " ", ".", ","])
        for (const point of cents ? [".", ","].filter((one) => one !== gap) : [""])
          for (const [language, said] of [
            ["de", de],
            ["en", en],
          ] as const) {
            const amount = digits.replace(/\B(?=(?:\d{3})+$)/g, gap) + point + cents;
            if (!cents && gap === (language === "de" ? "," : ".")) continue;
            for (const text of [`CHF ${amount}`, `CHF${amount}`, `${amount} CHF`]) {
              assert.equal(toSay({ text, language }), said, text);
              ways += 1;
            }
          }
    return `${german.length} German forms, ${english.length} English ones, and ${ways} ways to write an amount`;
  },
  "quietly ends 8 s after bare thanks in a session, even with background noise": async () => {
    const [de, en, resumed, followUp] = await Promise.all([
      // 1a. Bare "Danke." + "Gerne!" + cough & noise marker + 8 s silence -> ends cleanly.
      (async () => {
        const s = await openSession([slowly("Es ist halb drei."), slowly("Gerne!")]);
        try {
          let loud = s.playedLoud();
          await s.say("Wie spät ist es?");
          await s.waitReply(loud);
          loud = s.playedLoud();
          await s.say("Danke.");
          await s.waitReply(loud);
          const replyOver = s.lastSoundAt();
          await sleep(2_000);
          await s.say("");
          await sleep(2_000);
          await s.say("[Musik]");
          await sleep(1_800);
          assert.equal(s.light(), "listening", "still open before 8 s");
          assert.equal(s.ended(), undefined);
          const end = await Promise.race([s.endedPromise, sleep(4_000).then(() => undefined)]);
          assert.ok(end, "conversation should end after ~8 s silence");
          assert.equal(end.reason, "inactivity");
          assert.equal(s.light(), "off");
          assert.deepEqual(s.sounds, [], "quiet close without warning beep");
          const quietMs = Math.round(end.at - replyOver);
          assert.ok(quietMs >= 7_400 && quietMs <= 8_800, `ended after ${quietMs} ms`);
          return quietMs;
        } finally {
          await s.close();
        }
      })(),
      // 1b. Bare "Thanks!" + "You're welcome!" + 8 s silence -> ends cleanly.
      (async () => {
        const s = await openSession([slowly("You're welcome!")]);
        try {
          const loud = s.playedLoud();
          await s.say("Thanks!");
          await s.waitReply(loud);
          const replyOver = s.lastSoundAt();
          const end = await Promise.race([s.endedPromise, sleep(10_500).then(() => undefined)]);
          assert.ok(end, "English thanks should end after ~8 s silence");
          assert.equal(end.reason, "inactivity");
          assert.equal(s.light(), "off");
          assert.deepEqual(s.sounds, []);
          const quietMs = Math.round(end.at - replyOver);
          assert.ok(quietMs >= 7_400 && quietMs <= 8_800, `ended after ${quietMs} ms`);
          return quietMs;
        } finally {
          await s.close();
        }
      })(),
      // 2. Bare "Danke." + user speaks again at 3 s -> cancels 8 s timer and stays open.
      (async () => {
        const s = await openSession([slowly("Gerne!"), slowly("Morgen wird es sonnig.")]);
        try {
          let loud = s.playedLoud();
          await s.say("Danke.");
          await s.waitReply(loud);
          await sleep(3_000);
          loud = s.playedLoud();
          await s.say("Wie wird das Wetter morgen?");
          await s.waitReply(loud);
          await sleep(5_500);
          assert.equal(s.light(), "listening", "user spoke at 3 s -> stays open past 8 s");
          assert.equal(s.ended(), undefined);
          assert.equal(s.said.at(-1), "Morgen wird es sonnig.");
        } finally {
          await s.close();
        }
      })(),
      // 3. "Danke, und wie wird das Wetter?" -> does NOT arm the 8 s timer.
      (async () => {
        const s = await openSession([slowly("Morgen wird es sonnig.")]);
        try {
          const loud = s.playedLoud();
          await s.say("Danke, und wie wird das Wetter?");
          await s.waitReply(loud);
          assert.ok(!s.log.includes("v3-thanks"), "follow-up request must not arm thanks timer");
          await sleep(9_000);
          assert.equal(s.light(), "listening", "stays open past 8 s");
          assert.equal(s.ended(), undefined);
        } finally {
          await s.close();
        }
      })(),
    ]);
    void resumed;
    void followUp;
    return `closed after ${de} ms (DE) and ${en} ms (EN), stayed open on speech at 3 s and follow-up`;
  },
};

const only = process.argv[2];
const results = await Promise.all(
  Object.entries(checks)
    .filter(([name]) => !only || name.includes(only))
    .map(async ([name, check]) => {
      try {
        return `ok    ${name}: ${await check()}`;
      } catch (error) {
        process.exitCode = 1;
        return `WRONG ${name}: ${error instanceof Error ? error.message : String(error)}`;
      }
    }),
);
console.log(results.join("\n"));
process.exit();
