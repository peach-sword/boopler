import { hostClock, type MonotonicClock } from "../../shared/clock.ts";
import { pressTimes, type Press, type PressCount, type PressResult } from "../../shared/press.ts";
import { pressShowMs, type Pressed } from "../app/state.ts";

const counts: Record<Press, PressCount> = { twice: 2, "three-times": 3, held: "hold" };

/**
 * What his ring does about a press, for the page, so the picture of him does the same: it counts, turns while something runs, and says what came of it.
 * He shows all of that by himself. So this follows what he has sent, and can be a moment late.
 */
export function openPressed(
  show: (boopler: string, now: Pressed | undefined) => void,
  clock: MonotonicClock = hostClock,
) {
  let all = new Map<string, { now: Pressed; at: number; cancel?: () => void }>();

  function set(boopler: string, now: Pressed | undefined) {
    let before = all.get(boopler);
    before?.cancel?.();
    if (now === undefined) all.delete(boopler);
    else all.set(boopler, { now, at: before?.now === now ? before.at : clock.now() });
    if (before?.now !== now) show(boopler, now);
  }
  function then(boopler: string, ms: number, run: () => void) {
    let its = all.get(boopler);
    if (!its) return run();
    its.cancel?.();
    its.cancel = clock.schedule(Math.max(0, its.at + ms - clock.now()), run);
  }

  return {
    /** While it isn't clear yet what somebody presses. */
    counts: (boopler: string, count: PressCount | undefined) =>
      set(boopler, count === "empty" ? undefined : count),
    /** Shows what somebody has pressed while `work` runs, and then what came of it. */
    async runs<Result>(
      boopler: string,
      press: Press,
      work: Promise<Result>,
      resultOf: (result: Result) => PressResult,
    ) {
      let count = counts[press];
      set(boopler, count as Pressed);
      then(boopler, pressTimes.countMs, () => set(boopler, "runs"));
      // Somebody can press again meanwhile, and then only that counts.
      let isMine = () => {
        let now = all.get(boopler)?.now;
        return now === count || now === "runs";
      };
      let result = await work;
      if (!isMine()) return result;
      let came = resultOf(result);
      let isCounting = all.get(boopler)?.now === count;
      then(boopler, isCounting ? pressTimes.countMs : 0, () => {
        if (came === "talk") return set(boopler, undefined);
        set(boopler, came);
        then(boopler, pressShowMs[came], () => set(boopler, undefined));
      });
      return result;
    },
  };
}
