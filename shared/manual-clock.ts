// A controlled monotonic clock for offline rehearsals: time moves only when a
// check advances it, and due timers run in order.
import type { MonotonicClock } from "./clock.ts";

export const createManualClock = () => {
  let now = 0;
  let tasks: { at: number; run: () => void; live: boolean }[] = [];
  const clock: MonotonicClock = {
    now: () => now,
    schedule: (ms, run) => {
      const task = { at: now + Math.max(0, ms), run, live: true };
      tasks.push(task);
      return () => {
        task.live = false;
      };
    },
  };
  const advance = (ms: number) => {
    const until = now + ms;
    for (;;) {
      const due = tasks
        .filter((task) => task.live && task.at <= until)
        .toSorted((a, b) => a.at - b.at)[0];
      if (!due) break;
      now = due.at;
      due.live = false;
      due.run();
    }
    now = until;
    tasks = tasks.filter((task) => task.live);
  };
  return { clock, advance, set: (at: number) => advance(at - now) };
};
