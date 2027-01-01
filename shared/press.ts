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
  // How long the software may take for what's on a press.
  runMs: 15_000,
  // How long he waits for its answer.
  answerMs: 20_000,
} as const;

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
  talks,
}: {
  readonly clock: MonotonicClock;
  /** Only these count. Without any, every press is the same as ever. */
  readonly inUse: () => readonly Press[];
  readonly talks: Talks;
}) => {
  let count = 0;
  let down: { readonly at: number; readonly wasBusy: boolean } | undefined;
  let cancelWait: (() => void) | undefined;
  // The last press that was the end of something. One that follows it right away belongs to it.
  let overAt = Number.NEGATIVE_INFINITY;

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
  };
  const wait = () => {
    stopWaiting();
    cancelWait = clock.schedule(pressTimes.nextMs, settle);
  };
  const waitsForMore = () => inUse().some((one) => one !== "held");

  const first = (heldMs: number, wasBusy: boolean) => {
    const now = clock.now();
    if (talks.busy()) {
      talks.tap();
      return isOver();
    }
    if (waitsForMore() && now - overAt < pressTimes.nextMs) return isOver();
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
    },
    up: () => {
      if (!down) return;
      const { at, wasBusy } = down;
      const heldMs = clock.now() - at;
      down = undefined;
      if (count === 0) return first(heldMs, wasBusy);
      // Nobody means two presses of which the second one is long. So it does what it always did, and ends the conversation.
      if (heldMs >= pressTimes.heldMs) {
        if (count === 1) talks.tap();
        else talks.settle();
        return isOver();
      }
      count += 1;
      if (count === 2 && inUse().includes("three-times")) {
        talks.takeBack();
        return wait();
      }
      talks.press(count === 2 ? "twice" : "three-times");
      isOver();
    },
    /** The finger slipped off, or the phone took the touch away. */
    cancel: () => {
      if (!down) return;
      down = undefined;
      if (count > 0) settle();
    },
  };
};

export type Presses = ReturnType<typeof createPresses>;
