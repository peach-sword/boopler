// The approved live trial's guard for one companion start. The legacy /v1/turn provider and the
// streaming engine share it, and each asks it before it sends a turn's first audio to OpenAI:
// the turns this start may make, the reports either route still waits for, a stop either route
// latched, and the hold the profile's usage record gives.
export type TrialBudget = {
  readonly limit: number;
  // Takes the turn, and records it under the host's turn reference. open says whether the turn may
  // still ask OpenAI for something.
  readonly take: (turn?: string, open?: () => boolean) => boolean;
  readonly used: () => number;
  // Why the next turn is refused, or undefined when it may start.
  readonly refusal: () => string | undefined;
  // A connection that may still be billed for something it hasn't reported. Returns its removal.
  readonly track: (owes: () => boolean) => () => void;
  // Ends the trial for this start: every later turn on either route is refused with the code.
  readonly stop: (code: string) => void;
};

export const turnLimitCode = "turn-limit";
export const pendingCode = "usage-pending";

export const createTrialBudget = (
  limit: number,
  {
    hold,
    charged,
  }: {
    readonly hold?: () => string | undefined;
    // open stays true until the turn is over and no report is due any more.
    readonly charged?: (turn: string, open: () => boolean) => void;
  } = {},
): TrialBudget => {
  let used = 0;
  let stopped: string | undefined;
  const owing = new Set<() => boolean>();
  const pending = () => [...owing].some((owes) => owes());
  const refusal = () => {
    if (stopped !== undefined) return stopped;
    if (used >= limit) return turnLimitCode;
    if (pending()) return pendingCode;
    return hold?.();
  };
  return {
    limit,
    refusal,
    take: (turn, open = () => false) => {
      if (refusal() !== undefined) return false;
      used += 1;
      if (turn !== undefined) charged?.(turn, () => open() || pending());
      return true;
    },
    used: () => used,
    track: (owes) => {
      owing.add(owes);
      return () => void owing.delete(owes);
    },
    stop: (code) => {
      stopped ??= code;
    },
  };
};
