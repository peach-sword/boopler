import type { MonotonicClock } from "./clock.ts";

// How a Boopler tells one press from two, three or a long one (protocol/puck-protocol-v3.md, section 17). The phone uses this file, and the
// firmware follows the same rules. It imports nothing from Bun or Node, and a browser loads it, too.

/** What people can put something of their own on. One press always opens a conversation. */
export const presses = ["twice", "three-times", "held"] as const;
export type Press = (typeof presses)[number];

export const isPress = (value: unknown): value is Press => presses.some((one) => one === value);

export const pressTimes = {
  // The next press of a series begins within this time after the last one was let go.
  nextMs: 400,
  // Held for so long, and let go again. Anything longer belongs to the firmware: off, and starting again.
  heldMs: 1_000,
  heldMostMs: 3_000,
  // His ring shows each press for at least so long, also if everything has gone faster.
  countMs: 350,
  // Held for too long, the ring runs empty in this time.
  emptyMs: 1_000,
  // How long the software may take for what's on a press.
  runMs: 15_000,
  // How long he waits for its answer.
  answerMs: 20_000,
} as const;

/**
 * What his ring says about the finger on his button, so people see that he has noticed each press: a third of it for the first one, two for the
 * second, and all of it for the third. "hold" is the whole ring, once a long press is long enough to let go. With "empty", it was too long.
 */
export type PressCount = 1 | 2 | 3 | "hold" | "empty";

/** What came of a press. With "talk", he starts a conversation for it, and the software says in there what the person has put on it. */
export const pressResults = ["done", "failed", "talk"] as const;
export type PressResult = (typeof pressResults)[number];

type Talks = {
  /** Opens a conversation, or closes the one that's open. With `isFirst`, its sound stays here until `settle`. */
  readonly tap: (isFirst?: boolean) => void;
  readonly settle: () => void;
  /** It wasn't meant for talking. The ring goes on turning until it's clear what it was. */
  readonly takeBack: () => void;
  readonly press: (press: Press) => void;
  readonly busy: () => boolean;
};

/**
 * One finger on the button. The first press opens a conversation at once, so nobody waits for anything. If another one follows, that
 * conversation ends before anybody has heard a word of it.
 */
export const createPresses = ({
  clock,
  inUse,
  onCount,
  talks,
}: {
  readonly clock: MonotonicClock;
  /** Only these count. Without any, every press is the same as ever. */
  readonly inUse: () => readonly Press[];
  /** What the ring counts right now, or nothing any more. It's the same as ever while none is in use, and in a conversation. */
  readonly onCount?: (count: PressCount | undefined) => void;
  readonly talks: Talks;
}) => {
  let count = 0;
  let down: { readonly at: number; readonly wasBusy: boolean } | undefined;
  let cancelWait: (() => void) | undefined;
  // The last press that was the end of something. One that follows it right away belongs to it.
  let overAt = Number.NEGATIVE_INFINITY;

  let counted: PressCount | undefined;
  let countedAt = 0;
  let cancelCount: (() => void)[] = [];
  let afterwards: (() => void)[] = [];

  const stopCount = () => {
    for (const cancel of cancelCount) cancel();
    cancelCount = [];
  };
  const showCount = (next: PressCount | undefined) => {
    stopCount();
    if (next !== counted) {
      counted = next;
      countedAt = clock.now();
      onCount?.(next);
    }
    if (next !== undefined) return;
    const all = afterwards;
    afterwards = [];
    for (const run of all) run();
  };
  /** It's clear what was pressed. Whoever pressed fast still sees the last one. */
  const endCount = () => {
    if (counted === undefined) return;
    stopCount();
    const leftMs = counted === "empty" ? 0 : countedAt + pressTimes.countMs - clock.now();
    if (leftMs <= 0) return showCount(undefined);
    cancelCount = [clock.schedule(leftMs, () => showCount(undefined))];
  };
  const countDown = () => {
    if (inUse().length === 0) return;
    if (count === 0 && (talks.busy() || (waitsForMore() && isTooSoon()))) return;
    // What came of the one before isn't news any more.
    afterwards = [];
    showCount(count === 0 ? 1 : count === 1 ? 2 : 3);
    if (count > 0 || !inUse().includes("held")) return;
    const { emptyMs, heldMostMs, heldMs } = pressTimes;
    cancelCount = [
      clock.schedule(heldMs, () => {
        // `showCount` ends these, so each one begins the next.
        showCount("hold");
        cancelCount = [
          clock.schedule(heldMostMs - heldMs, () => {
            showCount("empty");
            cancelCount = [clock.schedule(emptyMs, () => showCount(undefined))];
          }),
        ];
      }),
    ];
  };

  const stopWaiting = () => {
    cancelWait?.();
    cancelWait = undefined;
  };
  const isOver = () => {
    count = 0;
    overAt = clock.now();
  };
  /** Nobody presses again. */
  const settle = () => {
    stopWaiting();
    const all = count;
    count = 0;
    if (all === 1 || (all === 2 && !inUse().includes("twice"))) talks.settle();
    else if (all === 2) talks.press("twice");
    endCount();
  };
  const wait = () => {
    stopWaiting();
    cancelWait = clock.schedule(pressTimes.nextMs, settle);
  };
  const waitsForMore = () => inUse().some((one) => one !== "held");
  const isTooSoon = () => clock.now() - overAt < pressTimes.nextMs;

  const first = (heldMs: number, wasBusy: boolean) => {
    if (talks.busy()) {
      talks.tap();
      return isOver();
    }
    if (waitsForMore() && isTooSoon()) return isOver();
    if (heldMs >= pressTimes.heldMs && inUse().includes("held")) {
      if (!wasBusy && heldMs <= pressTimes.heldMostMs) talks.press("held");
      return;
    }
    talks.tap(waitsForMore());
    if (!waitsForMore()) return;
    count = 1;
    wait();
  };

  return {
    down: () => {
      if (down) return;
      stopWaiting();
      down = { at: clock.now(), wasBusy: talks.busy() };
      countDown();
    },
    up: () => {
      if (!down) return;
      const { at, wasBusy } = down;
      const heldMs = clock.now() - at;
      down = undefined;
      if (count === 0) {
        first(heldMs, wasBusy);
        // Otherwise it stays until it's clear that nobody presses again.
        if (count === 0) endCount();
        return;
      }
      // Nobody means two presses of which the second one is long. So it does what it always did, and ends the conversation.
      if (heldMs >= pressTimes.heldMs) {
        if (count === 1) talks.tap();
        else talks.settle();
        endCount();
        return isOver();
      }
      count += 1;
      if (count === 2 && inUse().includes("three-times")) {
        talks.takeBack();
        return wait();
      }
      talks.press(count === 2 ? "twice" : "three-times");
      endCount();
      isOver();
    },
    /** The finger slipped off, or the phone took the touch away. */
    cancel: () => {
      if (!down) return;
      down = undefined;
      if (count > 0) settle();
      else showCount(undefined);
    },
    /** Once the ring doesn't count any more, such as for what came of a press. */
    afterCount: (run: () => void) => {
      if (counted === undefined) run();
      else afterwards.push(run);
    },
  };
};

export type Presses = ReturnType<typeof createPresses>;
