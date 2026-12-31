import type { SessionTerms } from "./usage-store.ts";

// The hard spending stop of one GPT-Live session. The session is billed for every second it's open,
// silence included, so the money left is a time by which it has to be over. That's the only thing
// about its length this decides: a conversation within its allowance goes on for as long as it likes.
export type LiveBudget = {
  // Seconds after the start by which the session has to be asked to close.
  readonly closeBySeconds: () => number;
  // Sets the most a piece of separately billed work can cost aside. Refused when it has no such
  // limit, or when the session couldn't stay open until then.
  readonly hold: (id: string, mostPico: bigint, elapsedSeconds: number) => boolean;
  // The work's real cost takes the place of what was held. While it's unknown, the hold stays.
  readonly settle: (id: string, pico: bigint) => void;
};

export const createLiveBudget = ({
  allowancePico,
  terms,
  closingSeconds,
}: {
  readonly allowancePico: bigint;
  readonly terms: SessionTerms;
  // How long the session may still run, and be billed, once it was asked to close.
  readonly closingSeconds: number;
}): LiveBudget | undefined => {
  const work = new Map<string, bigint>();
  const closeBy = (extra = 0n) => {
    const spent = [...work.values()].reduce((sum, pico) => sum + pico, extra);
    const left = allowancePico - spent;
    const seconds = left <= 0n ? 0 : Number(left / terms.picoPerSecond);
    // A day is more than any session gets, and keeps the timer within its range.
    return Math.min(seconds - closingSeconds, 86_400);
  };
  if (closeBy() < terms.minimumSeconds) return undefined;
  return {
    closeBySeconds: () => closeBy(),
    hold: (id, mostPico, elapsedSeconds) => {
      if (mostPico <= 0n || work.has(id) || closeBy(mostPico) <= elapsedSeconds) return false;
      work.set(id, mostPico);
      return true;
    },
    settle: (id, pico) => {
      if (work.has(id)) work.set(id, pico);
    },
  };
};
