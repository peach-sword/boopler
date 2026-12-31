import { totalmem } from "node:os";

import { isShortOfMemory } from "../models/memory.ts";

// A program that nobody has needed for a while goes, and gives its memory back. It comes again by itself with the next request, in the time
// that somebody needs for their first words.

/** Long enough for a second question. */
const shortMs = 5 * 60_000;
/** With 32 GB or more, nobody misses what they take. So they stay, and he never waits for them, unless something else needs the memory. */
const plentyBytes = 30e9;
export const staysLoaded = totalmem() >= plentyBytes;
export const restAfterMs = staysLoaded ? Number.POSITIVE_INFINITY : shortMs;
/** So often it looks whether the computer is short of memory. That's longer than anybody is silent in a conversation. */
const lookMs = 60_000;

export const createRest = (
  rest: () => unknown,
  ms = restAfterMs,
  memory = { lookMs, isShort: isShortOfMemory },
) => {
  let timer: Timer | undefined;
  const cancel = () => {
    clearTimeout(timer);
    timer = undefined;
  };
  const wait = (until: number) => {
    const mine = setTimeout(
      async () => {
        const isOver = performance.now() >= until || (await memory.isShort());
        // Somebody may need it again meanwhile.
        if (timer !== mine) return;
        if (isOver) rest();
        else wait(until);
      },
      Math.max(0, Math.min(until - performance.now(), memory.lookMs)),
    );
    mine.unref();
    timer = mine;
  };
  return {
    /** Somebody needs it right now. */
    used: () => {
      cancel();
      wait(performance.now() + ms);
    },
    cancel,
  };
};
