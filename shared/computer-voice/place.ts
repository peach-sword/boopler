import { totalmem } from "node:os";

import { within } from "../v3-conversation.ts";
import type { SpokenLanguage } from "../v3-words.ts";
import { earTimes, type Recognizer } from "./ears.ts";
import { staysLoaded } from "./rest.ts";
import type { Mouth } from "./types.ts";

// Where the recognizer runs on this computer. He finds that out by himself: he says a sentence that nobody hears, and the recognizer writes
// it down. So people never have to pick anything, and nobody needs a list of all the computers in the world.
//
// What counts is the first question after a break, because most conversations have only one or two. The recognizer starts at the press, while
// somebody talks. A graphics chip writes the words down faster than a processor, but some need seconds to start. Only where it always stays
// in memory does that cost nothing.

export type Place = "processor" | "graphics";
/**
 * He has two pairs of ears. With the better ones, he gets half as many German sentences wrong from across the room or while others talk. But
 * they need more memory and more time.
 */
export type EarSize = "small" | "large";

export type Tried = {
  readonly place: Place;
  /** About how long people wait for an answer, with an AI that's fast. */
  readonly answerMs: number;
  /** Whether he would also be fast enough here with the better ears. */
  readonly couldBeBetter: boolean;
};

const sentences = {
  en: "Hello! It's good to have you here. What can I do for you?",
  de: "Hallo! Schön, dass du da bist. Was kann ich für dich tun?",
} satisfies Record<SpokenLanguage, string>;

/** The shortest question takes about as long, from the press to the last word. Whoever starts faster than that costs nobody any time. */
const talkMs = 1_500;
/** The graphics chip has to be so much faster. On the processor, nothing can go wrong with a driver, and local AI keeps its memory. */
const worthMs = 100;
/** Whoever needs longer is out. A broken driver could take forever. If it only starts once, it may take its time. */
const longestMs = 10_000;
const longestOnceMs = 60_000;
/** He makes at least so much sound in a second. With less, he'd stutter. */
const leastSpeed = 1.3;
/** After more than four seconds, people would think that he's broken. And nobody should wait for long only because of better ears. */
const mostAnswerMs = { small: 4_000, large: 1_600 } satisfies Record<EarSize, number>;
/** The better ears need about so many times as long: 2.2 on a Ryzen AI 9 laptop, 2.5 on an M4, and 3.5 on a laptop from 2020. */
const betterTakes = 3.5;
/** They need 1.4 GB more. A computer with 16 GB never has all of it. */
const leastMemoryForBetter = 0.85 * 16 * 2 ** 30;
/** The first words of a fast AI, and the rest of its first sentence. */
const aiMs = 400;
const leastAnswerMs = 800;
/** Something else can get in the way once. */
const rounds = 2;
const now = () => performance.now();

/** With more than four threads it's hardly any faster, and one always stays free for everything else. */
export const threadsFor = (cores: number) => Math.min(4, Math.max(1, cores - 1));

/** How llama.cpp's server runs the recognizer. */
export const recognizerArgs = (
  { model, sound }: { readonly model: string; readonly sound: string },
  place: Place,
  threads: number,
) => {
  // Half a minute of speech needs 551 of these tokens.
  const its = ["-m", model, "--mmproj", sound, "-np", "1", "-c", "1024", "-t", String(threads)];
  return place === "graphics"
    ? [...its, "-ngl", "99"]
    : [...its, "-ngl", "0", "--no-mmproj-offload", "--device", "none"];
};

/** The processor is always there, and the graphics chip if llama.cpp's server can use it. */
export const placesOn = async (server: string): Promise<readonly Place[]> => {
  const child = Bun.spawn([server, "--list-devices"], {
    stdin: "ignore",
    stdout: "pipe",
    stderr: "ignore",
    timeout: longestMs,
  });
  const list = await new Response(child.stdout).text();
  return /^\s+\S+: /m.test(list) ? ["processor", "graphics"] : ["processor"];
};

const wordsOf = (text: string) => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
/** He has to understand himself. On a graphics chip with a broken driver, a recognizer writes nonsense. */
const isRight = (written: string, said: string) => {
  const found = new Set(wordsOf(written));
  const all = wordsOf(said);
  return all.filter((word) => found.has(word)).length >= 0.75 * all.length;
};

const sayIt = async (mouth: Mouth, language: SpokenLanguage, signal: AbortSignal) => {
  const startedAt = now();
  let speakMs = 0;
  const parts: Int16Array[] = [];
  for await (const part of mouth.say({ text: sentences[language], language, signal })) {
    speakMs ||= now() - startedAt;
    parts.push(part);
  }
  const tookMs = now() - startedAt;
  const sound = new Int16Array(parts.reduce((sum, { length }) => sum + length, 0));
  let at = 0;
  for (const part of parts) {
    sound.set(part, at);
    at += part.length;
  }
  return { sound, speakMs, speed: sound.length / 16 / tookMs };
};

/** How long people would wait for these words with their first question. Undefined if it doesn't work there. */
const hearIt = async (
  recognizer: Recognizer,
  sound: Int16Array,
  said: string,
  signal: AbortSignal,
  stays: boolean,
) => {
  const mostMs = stays ? longestOnceMs : longestMs;
  const stop = AbortSignal.any([signal, AbortSignal.timeout(mostMs)]);
  try {
    const startedAt = now();
    await within(recognizer.warm(), mostMs, () => new Error("it doesn't start"));
    const startMs = now() - startedAt;
    // The first time takes longer.
    if (stays) await recognizer.write(sound, stop);
    const readyAt = now();
    const written = await recognizer.write(sound, stop);
    if (!isRight(written, said)) return undefined;
    return now() - readyAt + (stays ? 0 : Math.max(0, startMs - talkMs));
  } catch {
    return undefined;
  } finally {
    await recognizer.close();
  }
};

/** Undefined if this computer can't hear and speak, or only far too slowly. It takes a few seconds, and nobody hears it. */
export const tryOut = async ({
  language,
  log = () => undefined,
  memoryBytes = totalmem(),
  mouth,
  places,
  recognizerIn,
  signal,
  size = "small",
  stays = staysLoaded,
}: {
  /** The best one wins, and in doubt the first one. */
  readonly places: readonly Place[];
  readonly recognizerIn: (place: Place) => Recognizer;
  readonly mouth: Mouth;
  readonly language: SpokenLanguage;
  readonly signal: AbortSignal;
  /** The recognizer stays in memory when nobody needs it. */
  readonly stays?: boolean;
  /** Which ears `recognizerIn` has. */
  readonly size?: EarSize;
  readonly memoryBytes?: number;
  readonly log?: (event: string, fields: Record<string, unknown>) => void;
}): Promise<Tried | undefined> => {
  await sayIt(mouth, language, signal);
  const { sound, speakMs, speed } = await sayIt(mouth, language, signal);
  signal.throwIfAborted();
  let best: { readonly place: Place; readonly hearMs: number } | undefined;
  for (const place of places) {
    const all: number[] = [];
    for (let round = 0; round < rounds; round += 1) {
      const hearMs = await hearIt(recognizerIn(place), sound, sentences[language], signal, stays);
      signal.throwIfAborted();
      if (hearMs === undefined) break;
      all.push(hearMs);
    }
    log("tried-place", { place, hearMs: all.map(Math.round) });
    // Once isn't enough. Whoever fails the second time would also fail later.
    if (all.length < rounds) continue;
    const hearMs = Math.min(...all);
    if (!best || hearMs < best.hearMs - worthMs) best = { place, hearMs };
  }
  log("tried-voice", { speakMs: Math.round(speakMs), speed: Math.round(speed * 10) / 10 });
  if (!best || speed < leastSpeed) return undefined;
  const answerIn = (hearMs: number) =>
    Math.round(Math.max(leastAnswerMs, earTimes.pauseMs + hearMs + aiMs) + speakMs);
  const answerMs = answerIn(best.hearMs);
  if (answerMs > mostAnswerMs[size]) return undefined;
  const couldBeBetter =
    memoryBytes >= leastMemoryForBetter &&
    answerIn(best.hearMs * betterTakes) <= mostAnswerMs.large;
  return { place: best.place, answerMs, couldBeBetter };
};
