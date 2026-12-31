import { bytesToInt16 } from "../pcm.ts";
import {
  createSpeechDetector,
  stepSamples,
  type SpeechDetectorWeights,
} from "./speech-detector.ts";
import type { Ears, Heard, Listener } from "./types.ts";

// Listens to one microphone: when somebody begins, when they pause, and what they said. The speech detector gets every bit of sound. The
// recognizer needs longer and has only one thing to do at a time, so it gets the sound when it matters: right in a pause, and while
// somebody talks into his answer.

export type Recognizer = {
  readonly warm: () => Promise<void>;
  /** What somebody says in this sound, mono and 16 kHz, 35 seconds at most. */
  readonly write: (sound: Int16Array, signal: AbortSignal) => Promise<string>;
  readonly close: () => Promise<void>;
};

/** From 0 to 1: how much it sounds as if somebody were done. It doesn't know the words. */
export type Judge = (sound: Int16Array) => Promise<number>;

export const earTimes = {
  /** Quiet for so long is a pause. Then the recognizer gets everything so far. */
  pauseMs: 224,
  /** So much from before the first sound goes with it. Words often begin softly. */
  beforeMs: 320,
  /**
   * While he answers, he looks at the words so often, because somebody may go on or interrupt him. At other times nobody needs them before
   * the next pause, and then the recognizer has nothing else to do.
   */
  wordsMs: 320,
  /**
   * After a while in which nobody says anything, the conversation ends by itself, but not while somebody talks. That can be after ten
   * seconds. So once half of that is over, he looks now and then whether these are words.
   */
  idleMs: 5_000,
  idleWordsMs: 1_200,
  /** So much stays when it was only himself. A word needs that much around it. */
  skippedMs: 1_500,
  /** After so long, a pause closes everything before it for good. */
  longMs: 20_000,
  /** The recognizer doesn't take more at once. Whoever talks for so long without a pause gets cut in the middle. */
  mostMs: 32_000,
} as const;
export type EarTimes = { readonly [Name in keyof typeof earTimes]: number };

export type EarsOptions = {
  readonly weights: SpeechDetectorWeights;
  readonly recognizer: Recognizer;
  readonly judge?: Judge;
  readonly times?: Partial<EarTimes>;
  /** The last conversation is over. */
  readonly onIdle?: () => void;
  readonly log?: (event: string, fields: Record<string, unknown>) => void;
};

const perMs = 16;
const stepMs = stepSamples / perMs;
// It begins above the first and ends below the second, so it doesn't flicker.
const speechAt = 0.5;
const quietBelow = 0.35;
const stepsToBegin = 2;

// Others in the room are further away from him, and so are a TV and a radio. What's so much quieter than the one who talks to him isn't meant
// for him. Without that, he only noticed the end of a question after 1.2 seconds instead of 0.3 while others went on talking (24
// questions, others 20 dB quieter, 29 December 2026).
const othersBelowDb = 15;
/** Whoever goes on after a pause has to be a bit louder than that. */
const goesOnBelowDb = 10;
// Somebody talks louder than this only for a fifth of the time. So it doesn't matter if something falls down meanwhile.
const usually = 0.8;
const usualSteps = 3_000 / stepMs;
const leastSteps = 5;
// Once somebody is done, that fades by 1 dB in a second. So after a while everybody counts again.
const fadesDb = 0.03;

/** Without anybody who listens to how it sounds. */
const probably = 0.7;

const loudnessOf = (samples: Float32Array) =>
  10 * Math.log10(samples.reduce((sum, sample) => sum + sample ** 2, 1e-7) / samples.length);

export const createEars = ({
  weights,
  recognizer,
  judge,
  times: own = {},
  onIdle = () => undefined,
  log = () => undefined,
}: EarsOptions): Ears => {
  const times = { ...earTimes, ...own };
  const open = new Set<Listener>();

  // One after the other.
  let running: Promise<unknown> = Promise.resolve();
  let waiting = 0;
  const recognize = (part: Int16Array, signal: AbortSignal) => {
    waiting += 1;
    const work = running
      .then(async () => {
        signal.throwIfAborted();
        return (await recognizer.write(part, signal)).trim();
      })
      .finally(() => (waiting -= 1));
    running = work.catch(() => undefined);
    return work;
  };

  const listen = (heard: Heard): Listener => {
    const detector = createSpeechDetector(weights);
    const lifetime = new AbortController();
    const { signal } = lifetime;

    // The sound that's still needed. Every position counts from the first sample of the conversation.
    let sound = new Int16Array(16_000 * 10);
    let base = 0;
    let total = 0;
    const slice = (from: number, to: number) => sound.slice(from - base, to - base);
    const keepFrom = (from: number) => {
      if (from <= base) return;
      sound.copyWithin(0, from - base, total - base);
      base = from;
    };
    const keep = (samples: Int16Array) => {
      if (total - base + samples.length > sound.length) {
        const larger = new Int16Array(Math.max(sound.length * 2, total - base + samples.length));
        larger.set(sound.subarray(0, total - base));
        sound = larger;
      }
      sound.set(samples, total - base);
      total += samples.length;
    };
    const step = new Float32Array(stepSamples);
    let filled = 0;

    /** Where the words begin that nobody has closed yet. Missing until somebody speaks. */
    let from: number | undefined;
    /** Where somebody began after the last pause. */
    let begun = 0;
    /** Where somebody spoke last. */
    let spoke = 0;
    /** Until where the recognizer has looked while somebody talks. */
    let looked = 0;
    /** When somebody has said something for the last time, or he. */
    let lastWords = 0;
    /** What somebody said in the parts that are closed. */
    let written = "";
    let isTalking = false;
    let isAnswering = false;
    let loud = 0;
    let quiet = 0;
    /** How loud the one talks who asks him something. Missing while that can be anybody. */
    let level: number | undefined;
    let lastSteps: readonly number[] = [];
    // Changes with everything new. An answer of the recognizer for something older means nothing any more.
    let round = 0;

    const failed = (error: unknown) => {
      if (signal.aborted) return;
      log("recognizer-failed", { name: error instanceof Error ? error.name : "unknown" });
      heard.failed();
    };
    const all = (text: string) => `${written} ${text}`.trim();

    const lookAtWords = () => {
      looked = total;
      const mine = round;
      recognize(slice(from!, total), signal).then((text) => {
        if (signal.aborted || mine !== round || !text) return;
        lastWords = total;
        heard.words(all(text));
      }, failed);
    };

    // Everything until here is one part. What comes next is another one of the same words.
    const closePart = async (text: Promise<string>) => {
      from = undefined;
      const before = written;
      written = `${before} ${await text}`.trim();
    };

    const pause = async () => {
      const mine = round;
      const part = slice(from!, total);
      const isLong = spoke - from! > times.longMs * perMs;
      // Sound can come in faster than it was spoken, after he was opened. So the silence counts, and not when it came in.
      const endedAt = performance.now() - (total - spoke) / perMs;
      const startedAt = performance.now();
      const judged = judge?.(part).catch(() => undefined);
      const text = await recognize(part, signal);
      const recognizeMs = Math.round(performance.now() - startedAt);
      const done = text ? ((await judged) ?? probably) : 1;
      if (signal.aborted) return;
      log("pause", { soundMs: Math.round(part.length / perMs), recognizeMs, done });
      if (mine !== round) {
        // They go on already.
        if (text && isTalking) heard.words(all(text));
        return;
      }
      if (text) lastWords = total;
      if (isLong) await closePart(Promise.resolve(text));
      heard.paused({ text: isLong ? written : all(text), done, endedAt });
    };

    const hear = (samples: Float32Array) => {
      const speech = detector.step(samples);
      const loudness = loudnessOf(samples);
      const isNear =
        level === undefined || loudness > level - (isTalking ? othersBelowDb : goesOnBelowDb);
      loud = speech >= speechAt && isNear ? loud + 1 : 0;
      quiet = speech < quietBelow || !isNear ? quiet + 1 : 0;
      if (loud > 0) {
        lastSteps = [...lastSteps, loudness].slice(-usualSteps);
        if (isTalking && lastSteps.length >= leastSteps)
          level = lastSteps.toSorted((a, b) => a - b)[Math.floor(lastSteps.length * usually)];
      } else if (!isTalking) {
        lastSteps = [];
        if (level !== undefined) level -= fadesDb;
      }
      if (!isTalking) {
        if (loud < stepsToBegin) {
          if (from === undefined) keepFrom(total - times.beforeMs * perMs);
          return;
        }
        isTalking = true;
        level = undefined;
        round += 1;
        begun = Math.max(base, total - (stepsToBegin * stepMs + times.beforeMs) * perMs);
        from ??= begun;
        spoke = looked = total;
        return heard.began();
      }
      if (quiet === 0) spoke = total;
      if (quiet * stepMs >= times.pauseMs) {
        isTalking = false;
        return void pause().catch(failed);
      }
      if (total - from! > times.mostMs * perMs) {
        const part = recognize(slice(from!, total), signal);
        const rest = total;
        void closePart(part).catch(failed);
        from = begun = looked = rest;
        return;
      }
      const isIdle = total - lastWords >= times.idleMs * perMs;
      const waits = isAnswering ? times.wordsMs : times.idleWordsMs;
      const isDue = (isAnswering || isIdle) && total - looked >= waits * perMs;
      if (isDue && waiting === 0 && quiet === 0) lookAtWords();
    };

    const listener: Listener = {
      push: (pcm16) => {
        const samples = bytesToInt16(pcm16);
        for (let at = 0; at < samples.length;) {
          const some = samples.subarray(at, at + stepSamples - filled);
          for (let index = 0; index < some.length; index += 1)
            step[filled + index] = some[index]! / 32_768;
          keep(some);
          filled += some.length;
          at += some.length;
          if (filled < stepSamples) continue;
          filled = 0;
          hear(step);
        }
      },
      answers: (on) => {
        isAnswering = on;
        lastWords = total;
        // Once he has answered, anybody can ask the next question. But whoever is in the middle of one goes on with it.
        if (!on && from === undefined) level = undefined;
      },
      skip: () => {
        if (from !== undefined) from = Math.max(from, total - times.skippedMs * perMs);
        begun = Math.max(begun, total - times.skippedMs * perMs);
        written = "";
      },
      next: () => {
        written = "";
        // Somebody may have begun again already. That stays.
        from = isTalking ? begun : undefined;
        keepFrom(from ?? total - times.beforeMs * perMs);
        if (!isTalking) round += 1;
      },
      close: () => {
        lifetime.abort();
        if (open.delete(listener) && open.size === 0) onIdle();
      },
    };
    open.add(listener);
    return listener;
  };

  return {
    warm: recognizer.warm,
    listen,
    close: async () => {
      for (const listener of open) listener.close();
      await recognizer.close();
    },
  };
};
