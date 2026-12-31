import type { MonotonicClock } from "./clock.ts";

// He's thinking from the moment he hands something over until he begins to answer. His ring shows
// that in its second colour (section 4 of the protocol).
//
// In five real lookups on 28 December 2026, he said something short like "one moment" 0.7 to 1.5 s
// after he had begun, and his answer came 1.4 to 1.5 s after the work was done. So what he says while
// he's still at work changes nothing. Otherwise the ring would change its colour four times.

// Without an answer for this long after the work, he's only listening again.
const answerMs = 4_000;
// A gap this long starts something new. What was already playing when the work ended isn't the answer,
// unless it goes on for longer than the second one.
const gapMs = 400;
const stillSpeakingMs = 1_500;
// The first word of the request itself can come this much after he has begun.
const lateWordsMs = 1_000;
// Nobody has said anything more for this long. The end of the words is reported late and counts, too.
const quietMs = 1_200;

export type Thinking = {
  readonly work: (id: string, running: boolean) => void;
  // One frame with his voice in it.
  readonly speaks: () => void;
  // Somebody in the room says something. began: with the first word of something new.
  readonly heard: (began: boolean) => void;
  readonly stop: () => void;
};

export const createThinking = ({
  clock,
  onChange,
}: {
  readonly clock: MonotonicClock;
  readonly onChange: (isThinking: boolean) => void;
}): Thinking => {
  const works = new Set<string>();
  let beganAt = 0;
  // The work is done, and he hasn't begun to answer.
  let doneAt: number | undefined;
  let spokeAt = Number.NEGATIVE_INFINITY;
  // Somebody talks to him meanwhile, and he listens.
  let quietAt: number | undefined;
  let shown = false;
  let cancel: (() => void) | undefined;

  const update = () => {
    cancel?.();
    cancel = undefined;
    const now = clock.now();
    if (doneAt !== undefined && now >= doneAt + answerMs) doneAt = undefined;
    if (quietAt !== undefined && now >= quietAt) quietAt = undefined;
    const next = (works.size > 0 || doneAt !== undefined) && quietAt === undefined;
    const waits = [quietAt, doneAt === undefined ? undefined : doneAt + answerMs].filter(
      (at) => at !== undefined,
    );
    if (waits.length > 0) cancel = clock.schedule(Math.min(...waits) - now, update);
    if (next === shown) return;
    shown = next;
    onChange(next);
  };

  return {
    work: (id, running) => {
      if (running) {
        works.add(id);
        beganAt = clock.now();
        doneAt = quietAt = undefined;
      } else if (works.delete(id) && works.size === 0) doneAt = clock.now();
      update();
    },
    speaks: () => {
      const now = clock.now();
      const isNew = now - spokeAt > gapMs;
      spokeAt = now;
      // He answers somebody who talked to him meanwhile.
      if (quietAt !== undefined) quietAt = now + quietMs;
      if (doneAt === undefined || !(isNew || now - doneAt > stillSpeakingMs)) return;
      doneAt = undefined;
      update();
    },
    heard: (began) => {
      const now = clock.now();
      const isInterrupting = shown && began && now - beganAt > lateWordsMs;
      if (quietAt === undefined && !isInterrupting) return;
      quietAt = now + quietMs;
      // Whatever he says next is for these words.
      doneAt = undefined;
      update();
    },
    stop: () => {
      works.clear();
      doneAt = quietAt = undefined;
      update();
    },
  };
};
