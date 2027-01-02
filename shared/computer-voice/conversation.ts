import type { ConversationMemory } from "../memory/conversations.ts";
import { createPcmFrameChunker, int16ToBytes } from "../pcm.ts";
import type {
  TextAi,
  TextBeginning,
  TextCall,
  TextConversation,
  TextMessage,
  TextTool,
} from "../text-ais/text-ai.ts";
import type { ToolDefinition, ToolHub } from "../tool-hub.ts";
import { streamLimits } from "../v2-protocol.ts";
import { createConversationCore, within } from "../v3-conversation.ts";
import { hasSpokenWords } from "../v3-goodbye.ts";
import {
  ConversationError,
  type CloseReceipt,
  type ConversationEngine,
  type ConversationEvents,
  type VoiceConnection,
  type VoiceConversation,
} from "../v3-engine.ts";
import type { ConversationObserver } from "../v3-parts.ts";
import type { FailureCode } from "../v3-protocol.ts";
import {
  endConversationDefinition,
  endConversationTool,
  hostWords,
  placeForWork,
  type Place,
} from "../v3-words.ts";
import { aheadOfTime } from "./ahead.ts";
import { spokenLanguageOf } from "../spoken-language.ts";
import { createPieces, toSay, type Piece } from "./pieces.ts";
import { newWords, onlyListens, onlyStops, onlyWaits, waitMs } from "./turn.ts";
import type { Ears, Listener, Mouth, Pause } from "./types.ts";
import { beforeWords, computerVoiceWords, quietMark, whatDay } from "./words.ts";

// A continuous conversation with an AI that only knows text. This computer hears what somebody says, the AI answers, and this computer
// speaks, sentence by sentence while the answer is still coming. Everything about tools, the goodbye and the memory is the shared core's,
// the same as with OpenAI's live voice.
//
// What makes it fast: the AI gets the words after a short pause already, although nobody knows yet whether that was all. Until it's sure,
// nobody hears the answer, and no tool runs. If somebody goes on, that answer is thrown away, and the AI gets all of the words.

export type ComputerVoiceOptions = {
  readonly ai: TextAi;
  readonly ears: Ears;
  readonly mouth: Mouth;
  /** Whose memory and tools these are. */
  readonly account: string;
  readonly toolHub?: ToolHub;
  readonly memory?: ConversationMemory;
  /** What the people at home want from him, in their own words. */
  readonly instructions?: () => string;
  /** What he sounds like, see `Sentence`. Asked again for every conversation, so he never changes in the middle of one. */
  readonly voice?: () => string;
  /** Where this Boopler is. Asked again with every question, because they can move him. */
  readonly place?: (boopler: string) => Place | undefined;
  /** Asks in a pause already. An AI that's paid by use costs more that way. */
  readonly asksEarly?: boolean;
  readonly progressMs?: number;
  readonly workStallMs?: number;
  readonly log?: (event: string, fields: Record<string, unknown>) => void;
  /** Takes what was said, which the log never holds. */
  readonly record?: ConversationObserver;
  readonly date?: () => Date;
};

// What an AI writes instead of an answer, and nobody may hear. A small one also writes the name of this tool now and then, and doesn't use it.
const marks = [quietMark, endConversationTool];

const frameMs = 20;
// So much of his sound waits to be played. Enough for a moment in which the computer is busy, and few enough to forget when somebody
// interrupts him.
const aheadFrames = 1_500 / frameMs;
// Between two sentences, one takes a breath.
const breathFrames = 160 / frameMs;
// If the first sentence takes longer than that, he begins with its first clause.
const hurryMs = 300;
// If he hasn't begun to answer by then, his ring says that he's thinking.
const thinkingMs = 1_500;
// A sentence gets its sound once the last but one is over. That's early enough, and an interruption wastes less.
const piecesAhead = 2;
// The core lets nothing of an old answer through for so long after an interruption.
const afterCutMs = 720;
const noWordsMs = 900;
const justCutMs = 8_000;
const echoTailMs = 600;
// So much of what he said last can come back out of the microphone.
const echoChars = 200;
// In a long talk, the oldest ones go, many at once. So what an AI has read stays the same most of the time.
const mostExchanges = 60;
const keptExchanges = 30;
const lookEveryMs = 100;
// How long he needs for a letter. Of a sentence that he never finished, nobody knows how long it would have been.
const framesPerLetter = 3;
const now = () => performance.now();

type Said = {
  readonly kind: "said";
  readonly text: string;
  /** The places of its first frame and of its last one so far. 0 before there's any. */
  from: number;
  to: number;
  /** How many frames all of it has, once they are on their way. */
  whole?: number;
  /** How many of them people have heard. */
  heard: number;
};
type Part = Said | { readonly kind: "done"; readonly message: TextMessage };

/** What somebody said, and what he did and said for it. */
type Exchange = {
  /** He had to forget everything before it, so it holds nothing of that. */
  isFresh: boolean;
  /** What we tell the AI right before it. */
  readonly before: TextMessage;
  readonly said: string;
  readonly parts: Part[];
};

type Turn = {
  readonly exchange: Exchange;
  readonly stop: AbortController;
  /** Nobody goes on talking, so he may act and speak. */
  readonly sure: PromiseWithResolvers<void>;
  isSure: boolean;
  /** When somebody had said the last of it. */
  readonly endedAt: number;
  /** When the AI got everything that it knows for it. */
  askedAt?: number;
  /** They only want him to be quiet, or to wait. */
  readonly isStop: boolean;
  /** One of his tools has begun. */
  hasActed: boolean;
  work?: string;
  /** People hear him. */
  hasSound: boolean;
  /** The AI has answered, and everything of it has gone to the speaker. */
  readonly over: PromiseWithResolvers<void>;
  isOver: boolean;
};

export const asTextTool = (
  {
    name,
    description,
    effect,
    forSmall,
    parameters,
  }: Pick<ToolDefinition, "name" | "description" | "parameters" | "forSmall"> &
    Partial<Pick<ToolDefinition, "effect">>,
  isSmall = false,
): TextTool => ({
  name,
  description,
  parameters: isSmall && forSmall ? forSmall : parameters,
  ...(effect ? { effect } : {}),
});
/** Some Booplers may not use everything, and then their AI doesn't hear of it either. Without one, it's what all the others may use. */
type Whose = ComputerVoiceOptions & { readonly deviceId?: string };
const definitionsFor = ({ account, deviceId, toolHub }: Whose) =>
  toolHub?.definitions(account, deviceId) ?? [];
const toolsOf = (options: Whose): readonly TextTool[] =>
  [...definitionsFor(options), endConversationDefinition].map((tool) =>
    asTextTool(tool, options.ai.isSmall),
  );
/** What every conversation begins with. It only changes when somebody connects a service or tells him something new about himself. */
const beginningOf = (options: Whose): TextBeginning => ({
  instructions: computerVoiceWords(
    definitionsFor(options),
    options.instructions?.() ?? "",
    options.ai.isSmall,
  ),
  tools: toolsOf(options),
});
const plain = (text: string) =>
  text
    .toLowerCase()
    .replaceAll(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
const sameWords = (a: string, b: string) => plain(a) === plain(b);
// These need somebody to do something, so the conversation can't go on.
const isFinal = (code: FailureCode) =>
  ["account-changed", "usage-stopped", "activity-unsupported"].includes(code);
/** The words with which both begin. The last one of them could still go on. */
const commonStart = (a: string, b: string) => {
  let end = 0;
  for (let at = 0; at < Math.min(a.length, b.length) && a[at] === b[at]; at += 1)
    if (/\s/.test(a[at]!)) end = at;
  return a.slice(0, end);
};

const createComputerVoiceConversation = (
  options: ComputerVoiceOptions & {
    readonly deviceId: string;
    readonly credential?: string;
    readonly log: NonNullable<ComputerVoiceOptions["log"]>;
  },
  { asks, conversationId, generation, sure }: Parameters<VoiceConnection["open"]>[0],
  events: ConversationEvents,
): VoiceConversation => {
  const { account, ai, ears, memory, mouth, toolHub, asksEarly = true } = options;
  const date = options.date ?? (() => new Date());
  const voice = options.voice?.();
  const lifetime = new AbortController();
  let isOpen = false;
  let text: TextConversation | undefined;
  let listener: Listener | undefined;

  // What went to the speaker, and what was played or thrown away.
  let lastPlace = 0;
  let settledPlace = 0;
  let played = Promise.withResolvers<void>();
  // Sentences that people may still hear something of.
  let sounding: readonly Said[] = [];

  let remembered: readonly TextMessage[] = [];
  let today: readonly TextMessage[] = [];
  let exchanges: readonly Exchange[] = [];
  let told = date();
  const where = () => options.place?.(options.deviceId);
  let turn: Turn | undefined;
  let failures = 0;
  // Tools that still run. The next answer has to know what they did.
  let acting: Promise<unknown> = Promise.resolve();
  /** Where he has changed something last. */
  let changedIn: Exchange | undefined;
  // Whose work the ring shows.
  let working: Turn | undefined;

  // What somebody says right now.
  let talkingSince: number | undefined;
  let quiet = Promise.withResolvers<void>();
  let shown = "";
  let latest = "";
  // What they said before, if nobody has heard an answer to it. It belongs to the same request.
  let carried = "";
  let waiting: ReturnType<typeof setTimeout> | undefined;
  let isAnswering = false;
  // Whether this microphone hears him when he speaks.
  let hearsHim = false;
  let spokeAt = Number.NEGATIVE_INFINITY;
  /** These words began while he spoke or right after, so he may be in there, too. */
  let beganBesideHim = false;

  // One thing after the other comes out of the speaker.
  let line: Promise<unknown> = Promise.resolve();
  let recent: readonly Promise<unknown>[] = [];
  let lately = "";
  let cutAt = Number.NEGATIVE_INFINITY;
  // Ends what he says for us, such as that it takes a moment longer.
  let ownWords = new AbortController();

  const say = (words: string) => {
    const signal = AbortSignal.any([lifetime.signal, ownWords.signal]);
    const piece = { text: words, language: core.language() };
    const sound = aheadOfTime(mouth.say({ ...piece, text: toSay(piece), voice, signal }));
    const exchange = turn?.exchange;
    line = line
      .then(async () => {
        await speak(piece, sound, signal, exchange);
        core.hear("assistant", "", true);
      })
      .catch(() => undefined);
  };
  const core = createConversationCore({
    route: "official",
    name: "official",
    deviceId: options.deviceId,
    ...(options.credential === undefined ? {} : { credential: options.credential }),
    conversationId,
    generation,
    ...(asks === undefined ? {} : { asks }),
    events: {
      ...events,
      audio: (pcm16, source) => {
        const place = events.audio(pcm16, source);
        if (place) lastPlace = place;
        return place;
      },
    },
    ...(toolHub === undefined ? {} : { toolHub }),
    ...(memory === undefined ? {} : { memory }),
    progressMs: options.progressMs ?? 8_000,
    ...(options.workStallMs === undefined ? {} : { workStallMs: options.workStallMs }),
    log: options.log,
    ...(options.record === undefined ? {} : { record: options.record }),
    provider: {
      say,
      stopWork: (id, instead) => {
        if (turn?.work === id) {
          turn.work = undefined;
          turn.stop.abort();
        }
        if (instead) say(instead);
      },
      // The core only stops work that it knows about, and we ask the AI long before that. So from now on it's work, too. Whatever nobody
      // is sure about yet gets asked anew.
      forget: () => {
        if (!turn || turn.isOver || turn.askedAt === undefined) return;
        if (turn.isSure) beginWork(turn);
        else stopTurn(turn);
      },
    },
  });

  const fail = (code: FailureCode, source: string) => {
    core.log("conversation-failed", { code, source });
    if (isOpen) events.failed(code);
    else lifetime.abort(new ConversationError(code, source));
  };

  // While something of him still waits to be played, he's speaking.
  const isSpeaking = () => settledPlace < lastPlace;
  const isFarAhead = () => lastPlace - settledPlace >= aheadFrames;
  const untilPlayed = async (signal: AbortSignal) => {
    const stopped = Promise.withResolvers<void>();
    const stop = () => stopped.resolve();
    signal.addEventListener("abort", stop, { once: true });
    await Promise.race([played.promise, stopped.promise]);
    signal.removeEventListener("abort", stop);
    signal.throwIfAborted();
  };
  // Somebody goes on right now, so he doesn't begin. Without a word soon, it was only a noise.
  const isBusy = () =>
    talkingSince !== undefined && (latest !== "" || now() - talkingSince < noWordsMs);
  const untilQuiet = async (signal: AbortSignal) => {
    while (isBusy()) {
      await Promise.race([quiet.promise, Bun.sleep(50)]);
      signal.throwIfAborted();
    }
  };
  /** From the end of a question until nobody hears anything of the answer any more. */
  const lookWhetherHeAnswers = () => {
    const on = isSpeaking() || (turn !== undefined && turn.isSure && !turn.isOver);
    if (isAnswering === on) return;
    isAnswering = on;
    listener?.answers(on);
  };

  const chunker = createPcmFrameChunker();
  const framesOf = (samples: Int16Array) => {
    const bytes = int16ToBytes(samples);
    return Array.from({ length: Math.ceil(bytes.byteLength / streamLimits.frameBytes) }, (_, at) =>
      bytes.subarray(at * streamLimits.frameBytes, (at + 1) * streamLimits.frameBytes),
    ).flatMap(chunker.push);
  };
  const silence = new Uint8Array(streamLimits.frameBytes);

  const speak = async (
    { text: words }: Piece,
    sound: AsyncIterable<Int16Array>,
    signal: AbortSignal,
    exchange?: Exchange,
    begins?: () => Promise<void>,
  ) => {
    const said: Said = { kind: "said", text: words, from: 0, to: 0, heard: 0 };
    const play = async (frame: Uint8Array) => {
      while (isFarAhead()) await untilPlayed(signal);
      signal.throwIfAborted();
      const before = lastPlace;
      core.hearProvider(frame);
      if (lastPlace === before) return;
      said.from ||= lastPlace;
      said.to = lastPlace;
    };
    let isFirst = true;
    for await (const samples of sound) {
      signal.throwIfAborted();
      if (isFirst) {
        isFirst = false;
        const early = afterCutMs - (now() - cutAt);
        if (early > 0) await Bun.sleep(early);
        signal.throwIfAborted();
        await begins?.();
        lately = `${lately} ${words}`.slice(-echoChars);
        core.hear("assistant", `${words} `, false);
        exchange?.parts.push(said);
        sounding = [...sounding, said];
      }
      for (const frame of framesOf(samples)) await play(frame);
    }
    for (const frame of chunker.flush()) await play(frame);
    said.whole = said.to - said.from + 1;
    for (let at = 0; at < breathFrames; at += 1) await play(silence);
  };

  // His answers end where people stopped listening. Of a sentence in which that happened, he said about as many words as there was sound.
  const heardOf = ({ heard, text: words, whole }: Said) => {
    if (heard === 0) return "";
    if (whole !== undefined && heard >= whole) return words;
    const all = words.split(/\s+/);
    const share = Math.min(1, heard / (whole ?? words.length * framesPerLetter));
    return `${all.slice(0, Math.max(1, Math.round(share * all.length))).join(" ")} …`;
  };
  const messagesOf = ({ before, parts, said }: Exchange): readonly TextMessage[] => {
    const messages: TextMessage[] = [before, { role: "user", text: said }];
    let words: readonly string[] = [];
    const close = () => {
      if (words.length) messages.push({ role: "assistant", text: words.join(" ") });
      words = [];
    };
    for (const part of parts) {
      if (part.kind === "said") {
        const heard = heardOf(part);
        if (heard) words = [...words, heard];
        continue;
      }
      close();
      messages.push(part.message);
    }
    close();
    return messages;
  };

  const endWork = (its: Turn) => {
    if (!its.work) return;
    const { work } = its;
    its.work = undefined;
    core.endWork(work, "completed");
  };
  const beginWork = (its: Turn) => {
    // Once his answer is over, nothing is left to think about, also if nobody was meant to hear it.
    if (its.work || its.isOver || !core.isTaking()) return;
    // Only one at a time. Otherwise the ring would wait for the end of the other one forever.
    if (working) endWork(working);
    working = its;
    its.work = crypto.randomUUID();
    core.startWork(its.work, its.askedAt);
  };
  const stopTurn = (its: Turn) => {
    if (its.isOver || its.stop.signal.aborted) return;
    endWork(its);
    its.stop.abort();
  };

  const effectOf = (tool: string) =>
    definitionsFor(options).find(({ name }) => name === tool)?.effect;

  const languageFor = (said: string) => spokenLanguageOf(said) ?? core.language();

  const answer = async (its: Turn) => {
    const { exchange, stop } = its;
    const { signal } = stop;
    await acting;
    // Somebody may have let him forget everything, or a service doesn't let him in any more.
    core.look();
    signal.throwIfAborted();
    const stayQuiet = async () => {
      await its.sure.promise;
      exchange.parts.push({ kind: "done", message: { role: "assistant", text: quietMark } });
      endWork(its);
      core.log("stayed-quiet");
    };
    // Right after a change, "Stopp!" can also mean the music or the blinds. And a change goes on to its end, so they have to hear about it.
    const last = exchanges.findLast((one) => one !== exchange);
    const hasJustChanged = last !== undefined && last === changedIn;
    if (its.isStop && !hasJustChanged) return stayQuiet();
    const askedAt = now();
    its.askedAt = askedAt;
    let firstWordAt: number | undefined;
    const pieces = createPieces(languageFor(exchange.said));
    let answered = "";
    /** What he must not say aloud. */
    let mark: string | undefined;
    let isClear = false;
    let hurrying: ReturnType<typeof setTimeout> | undefined;

    const begins = () => {
      if (its.hasSound) return;
      its.hasSound = true;
      endWork(its);
      core.log("answer-times", {
        askedMs: Math.round(askedAt - its.endedAt),
        firstWordMs: Math.round((firstWordAt ?? now()) - its.endedAt),
        firstSoundMs: Math.round(now() - its.endedAt),
      });
    };
    const sayAll = (found: readonly Piece[]) => {
      for (const piece of found) {
        const before = recent.at(-piecesAhead) ?? Promise.resolve();
        const sound = aheadOfTime(
          (async function* () {
            await before;
            signal.throwIfAborted();
            yield* mouth.say({ text: toSay(piece), language: piece.language, voice, signal });
          })(),
        );
        const spoken = line.then(async () => {
          await its.sure.promise;
          await speak(piece, sound, signal, exchange, async () => {
            // The sound is there now, and somebody can have gone on meanwhile.
            if (!its.hasSound) await untilQuiet(signal);
            begins();
            // After a tool, his next words are the answer.
            endWork(its);
          });
        });
        line = spoken.catch((error: unknown) => {
          if (!signal.aborted) throw error;
        });
        line.catch(() => fail("provider-error", "mouth"));
        recent = [...recent, line.catch(() => undefined)].slice(-piecesAhead);
      }
    };

    // From then on, nothing from before goes to an AI again.
    const isFresh = core.hasForgotten();
    exchange.isFresh = isFresh;
    const before = exchanges.filter((one) => one !== exchange && (one.isFresh || !isFresh));
    const question = {
      messages: [
        ...(isFresh ? today : remembered),
        ...before.flatMap(messagesOf),
        ...messagesOf(exchange),
      ],
      get tools() {
        return toolsOf(options);
      },
      signal,
      call: async ({ args, id, name }: TextCall, wanted: AbortSignal) => {
        clearTimeout(hurrying);
        hurrying = undefined;
        sayAll(pieces.flush());
        await its.sure.promise;
        signal.throwIfAborted();
        its.hasActed = true;
        beginWork(its);
        const work = its.work ?? "";
        const asking = core.callTool({ workId: work, name, args, signal: wanted });
        // Somebody can go on talking meanwhile. Then a search stops, and a change goes on. Either way, the next answer has to know it.
        acting = asking
          .then(({ success, text: result, wantsYes }) => {
            const message = { role: "tool", id, name, args, result, wantsYes } as const;
            exchange.parts.push({ kind: "done", message });
            if (success && effectOf(name) !== "read") changedIn = exchange;
          })
          .catch(() => undefined);
        const reply = await asking;
        // The conversation ends now. Otherwise his goodbye would count as work that gets stopped.
        if (name === endConversationTool) endWork(its);
        return reply;
      },
    };
    // It can happen at any time until the answer is there. Then the request ends.
    const looking = setInterval(core.look, lookEveryMs);
    try {
      for await (const delta of text!.ask(question)) {
        firstWordAt ??= now();
        core.progress();
        answered += delta;
        let fresh = delta;
        // It only takes a word or two until it's clear.
        if (!isClear) {
          const start = answered.trimStart().toLowerCase();
          mark = marks.find((one) => start.startsWith(one));
          if (mark) break;
          if (marks.some((one) => one.startsWith(start))) continue;
          isClear = true;
          fresh = answered;
        }
        sayAll(pieces.push(fresh));
        hurrying ??= setTimeout(() => sayAll(pieces.hurry()), hurryMs);
      }
    } finally {
      clearTimeout(hurrying);
      clearInterval(looking);
    }
    // Sometimes, the last bracket is missing.
    if (
      mark === quietMark ||
      (!isClear && answered.trim().toLowerCase() === quietMark.slice(0, -1))
    )
      return stayQuiet();
    if (answered.toLowerCase().includes(endConversationTool))
      return void (await question.call(
        { id: "goodbye", name: endConversationTool, args: {} },
        signal,
      ));
    // The whole answer looked like the beginning of a mark, such as "End".
    if (!isClear) sayAll(pieces.push(answered));
    sayAll(pieces.flush());
    failures = 0;
    await line;
    if (signal.aborted) return;
    if (its.hasSound) core.hear("assistant", "", true);
    endWork(its);
  };

  const ask = (said: string, endedAt: number, isStop: boolean): Turn => {
    const its: Turn = {
      exchange: {
        isFresh: false,
        before: {
          role: "developer",
          text: beforeWords(date(), told, languageFor(said), where()),
        },
        said,
        parts: [],
      },
      stop: new AbortController(),
      sure: Promise.withResolvers<void>(),
      isSure: false,
      endedAt,
      isStop,
      hasActed: false,
      hasSound: false,
      over: Promise.withResolvers<void>(),
      isOver: false,
    };
    its.sure.promise.catch(() => undefined);
    its.stop.signal.addEventListener("abort", () => its.sure.reject(its.stop.signal.reason), {
      once: true,
    });
    void answer(its)
      .catch(async (error: unknown) => {
        if (its.stop.signal.aborted || lifetime.signal.aborted) return;
        const code = error instanceof ConversationError ? error.code : "provider-error";
        core.log("answer-failed", { code });
        failures += 1;
        if (isFinal(code) || failures > 1) return fail(code, "text-ai");
        await its.sure.promise.catch(() => undefined);
        if (its.stop.signal.aborted) return;
        endWork(its);
        core.say(hostWords.failed[core.language()]);
        await line;
      })
      .finally(() => {
        its.isOver = true;
        its.over.resolve();
        lookWhetherHeAnswers();
      });
    return its;
  };

  const thinkAloud = (its: Turn) =>
    setTimeout(
      () => {
        if (turn === its && !its.hasSound && !its.stop.signal.aborted) beginWork(its);
      },
      Math.max(0, its.endedAt + thinkingMs - now()),
    );

  // Nobody has gone on, so these words are all of it.
  const settle = (said: string, request: string, endedAt: number, isStop: boolean) => {
    waiting = undefined;
    if (!core.isTaking()) return;
    if (!turn || turn.isSure || turn.stop.signal.aborted) turn = ask(request, endedAt, isStop);
    const its = turn;
    if (said.startsWith(shown) && said.length > shown.length)
      core.hear("user", said.slice(shown.length), false);
    core.hear("user", said, true);
    shown = latest = carried = "";
    listener?.next();
    told = date();
    exchanges = [...exchanges, its.exchange];
    if (exchanges.length > mostExchanges) exchanges = exchanges.slice(-keptExchanges);
    its.isSure = true;
    its.sure.resolve();
    lookWhetherHeAnswers();
    thinkAloud(its);
  };

  // The sound of somebody who has just interrupted him still begins with his own voice.
  const isJustCut = () => shown !== "" && now() - cutAt < justCutMs;

  const interrupt = () => {
    if (turn) stopTurn(turn);
    ownWords.abort();
    ownWords = new AbortController();
    cutAt = now();
    line = Promise.resolve();
    recent = [];
    chunker.flush();
  };

  // What somebody says while he speaks, without what the microphone hears of himself. A "Mhm" interrupts nothing, but after his question,
  // a "yes" is the answer.
  const saidMeanwhile = (words: string) => {
    const hasAsked = lately.trimEnd().endsWith("?");
    if (onlyListens(words)) return hasAsked ? words : "";
    const found = newWords(words, lately, hearsHim && !hasAsked);
    hearsHim ||= found.isHim;
    return found.words;
  };

  const hearWords = (words: string) => {
    if (!core.isTaking() || !hasSpokenWords(words)) return;
    if (isSpeaking()) {
      const said = saidMeanwhile(words);
      if (!hasSpokenWords(said)) return listener?.skip();
      interrupt();
      shown = latest = said;
      core.hear("user", said, false);
      core.hear("assistant", "", true);
      return;
    }
    if (beganBesideHim && !isJustCut() && !hasSpokenWords(saidMeanwhile(words))) return;
    // The conversation would end by itself after a while, but not while somebody talks.
    events.heard(false);
    const start = commonStart(latest, words);
    latest = words;
    if (!start.startsWith(shown) || start.length === shown.length) return;
    core.hear("user", start.slice(shown.length), false);
    shown = start;
  };

  const hearPause = ({ done, endedAt, text: words }: Pause) => {
    talkingSince = undefined;
    quiet.resolve();
    quiet = Promise.withResolvers<void>();
    clearTimeout(waiting);
    if (!core.isTaking()) return;
    const meanwhile = isSpeaking() || isJustCut() || beganBesideHim;
    const said = meanwhile ? saidMeanwhile(words) || shown : words.trim();
    if (!hasSpokenWords(said)) {
      shown = latest = "";
      return listener?.next();
    }
    if (isSpeaking()) hearWords(said);
    events.heard(false);
    // Otherwise, "Stopp!" isn't about his words.
    const isTalking = meanwhile || (turn?.isSure === true && !turn.isOver);
    const isStop = onlyWaits(said) || (isTalking && onlyStops(said));
    if (!isStop && turn?.isSure && !turn.hasSound && !turn.hasActed && !turn.isOver) {
      // Somebody went on, and nobody has heard anything of him since. So it's one request.
      const { exchange } = turn;
      carried = exchange.said;
      exchanges = exchanges.filter((one) => one !== exchange);
    }
    const request = isStop ? said : `${carried} ${said}`.trim();
    if (!turn || turn.isSure || !sameWords(turn.exchange.said, request)) {
      if (turn) stopTurn(turn);
      turn = asksEarly ? ask(request, endedAt, isStop) : undefined;
    }
    waiting = setTimeout(
      () => settle(said, request, endedAt, isStop),
      Math.max(0, endedAt + waitMs({ done, text: said }) - now()),
    );
  };

  const open = async () => {
    const startedAt = now();
    const { signal } = lifetime;
    try {
      const saved = await core.openMemory(account);
      core.openDesk(account, () => signal.aborted);
      // A clear since the memory was read must not reach the AI with the old text.
      const isKept = await core.checkMemory();
      signal.throwIfAborted();
      if (!isKept) throw new ConversationError("internal", "the memory was cleared");
      // People can talk already while the two programs start. On a busy computer, that can take longer than their question.
      // They cost nothing, so they don't wait until somebody is sure.
      mouth.warm().catch(() => fail("provider-unavailable", "mouth"));
      ears.warm().catch(() => fail("provider-unavailable", "ears"));
      // Some AIs cost something as soon as they get to read what he knows.
      if (sure) {
        const stopped = Promise.withResolvers<void>();
        signal.addEventListener("abort", () => stopped.resolve(), { once: true });
        await Promise.race([sure, stopped.promise]);
        signal.throwIfAborted();
      }
      told = date();
      today = [
        { role: "developer", text: [whatDay(told), placeForWork(where())].join(" ").trim() },
      ];
      remembered = [...saved.items, ...today];
      text = ai.open({ ...beginningOf(options), messages: remembered });
      text.ready.catch((error: unknown) =>
        fail(error instanceof ConversationError ? error.code : "provider-unavailable", "text-ai"),
      );
      listener = ears.listen({
        began: () => {
          talkingSince = now();
          beganBesideHim = isSpeaking() || now() - spokeAt < echoTailMs;
          clearTimeout(waiting);
          waiting = undefined;
        },
        words: hearWords,
        paused: hearPause,
        failed: () => fail("provider-error", "ears"),
      });
      isOpen = true;
      core.begin();
      // Somebody has put it on a press, so nobody has to say it.
      if (asks !== undefined) settle(asks, asks, now(), false);
      core.log("conversation-open", {
        tools: definitionsFor(options).length,
        memoryItems: saved.items.length,
        ownInstructions: options.instructions?.().length ?? 0,
        openMs: Math.round(now() - startedAt),
      });
      return { memory: saved.state };
    } catch (error) {
      const reason: unknown = signal.aborted ? signal.reason : error;
      const failure =
        reason instanceof ConversationError
          ? reason
          : new ConversationError("provider-unavailable", "the computer's voice didn't start");
      core.log("startup-failed", { code: failure.code });
      throw failure;
    }
  };
  const opened = open();
  void opened.catch(() => undefined);

  let closing: Promise<CloseReceipt> | undefined;
  const close = () =>
    (closing ??= (async () => {
      core.cancelWork();
      isOpen = false;
      clearTimeout(waiting);
      lifetime.abort(new ConversationError("internal", "conversation closed"));
      turn?.stop.abort();
      const settled = core.settleWork();
      await opened.catch(() => undefined);
      listener?.close();
      await text?.close().catch(() => undefined);
      await core.endMemory();
      const unresolvedWork = await settled;
      core.dispose()?.release();
      exchanges = [];
      remembered = [];
      core.log("conversation-closed", { confirmed: true, unresolvedWork });
      return { confirmed: true, unresolvedWork };
    })());

  return {
    opened,
    isAhead: true,
    appendAudio: async (pcm16) => {
      if (isOpen && core.isTaking()) listener?.push(pcm16);
    },
    played: (place, cleared) => {
      settledPlace = Math.max(settledPlace, place);
      if (!cleared) {
        // People hear one after the other, so whatever ended before this frame is over.
        sounding = sounding.filter(({ to }) => to === 0 || to >= place);
        const its = sounding.find(({ from }) => from > 0 && from <= place);
        if (its) its.heard += 1;
      }
      core.played(place, cleared);
      played.resolve();
      played = Promise.withResolvers<void>();
      if (!cleared) spokeAt = now();
      lookWhetherHeAnswers();
    },
    cancelWork: core.cancelWork,
    farewell: async () => {
      const said = core.farewell(() => closing !== undefined);
      // He's done as soon as the last sound has gone to the speaker, or right away if he says nothing.
      const last = turn?.over.promise ?? Promise.resolve();
      await Promise.race([said, last.then(() => line)]);
    },
    close,
  };
};

export const createComputerVoiceEngine = (
  options: ComputerVoiceOptions,
): ConversationEngine & {
  readonly hasAccount: (account: string) => boolean;
  /** After somebody has connected a service or changed what he should know. */
  readonly prepare: () => void;
  readonly closeAll: () => Promise<void>;
} => {
  const { record, log = () => undefined } = options;
  const open = new Set<VoiceConversation>();
  // An AI on this computer reads all of that ahead of time. A conversation can push it out of its memory, so it comes again after each one.
  const prepare = () => options.ai.prepare(beginningOf(options));
  prepare();
  const connect: ConversationEngine = ({ deviceId, connectionId, credential }) => {
    const connection = connectionId.slice(0, 8);
    let conversation: VoiceConversation | undefined;
    return {
      open: (identity, events) => {
        const mine = createComputerVoiceConversation(
          {
            ...options,
            deviceId,
            ...(credential === undefined ? {} : { credential }),
            log: (event, fields) => log(event, { connection, ...fields }),
            ...(record && {
              record: (event, fields) => record(event, { connection, ...fields }),
            }),
          },
          identity,
          events,
        );
        conversation = mine;
        open.add(mine);
        const close = () =>
          mine.close().finally(() => {
            if (open.delete(mine) && open.size === 0) prepare();
          });
        return { ...mine, close };
      },
      close: async () => {
        await conversation?.close();
      },
    };
  };
  return Object.assign(connect, {
    hasAccount: (account: string) => account === options.account,
    prepare,
    closeAll: async () => {
      await Promise.allSettled([...open].map((conversation) => conversation.close()));
      await within(options.ai.close(), 3_000, () => new Error("late")).catch(() => undefined);
    },
  });
};
