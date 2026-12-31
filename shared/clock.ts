// A clock that never jumps with the wall clock. Tests drive a fake one.
export type MonotonicClock = {
  readonly now: () => number;
  readonly schedule: (ms: number, run: () => void) => () => void;
};

export const hostClock: MonotonicClock = {
  now: () => performance.now(),
  schedule: (ms, run) => {
    const timer = setTimeout(run, ms);
    return () => clearTimeout(timer);
  },
};
