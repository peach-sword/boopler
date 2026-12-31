import type { PhoneAround } from "../bridge.ts";
import { Trouble } from "../trouble.ts";
import type { AnyOne } from "./far.ts";

/** Nothing real: no Bluetooth, no key, no Wi-Fi. Each person has a key of their own. */
const keyOf = (person: number) => `sk-made-up-${person}-0123456789abcdef0123456789`;
const nobodyAfterMs = 60_000;
const lookEveryMs = 150;

export interface PretendOptions {
  him: AnyOne;
  /** The phone's own sheet comes up from below. It resolves once somebody has tapped on "Set Up", and throws if they close it. */
  askToSetUp(signal: AbortSignal): Promise<void>;
  /** People hear it, too. */
  play(samples: Float32Array, rate: number): Promise<void>;
  /** Such as "he's too far away to hear it". */
  isTooLoud(): boolean;
  wearsHeadphones(): boolean;
  isKeyRight(): boolean;
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** What a real phone does for the app, in a browser. It forgets everything when the page is loaded again. */
export function pretendPhone({
  askToSetUp,
  him,
  isKeyRight,
  isTooLoud,
  play,
  wearsHeadphones,
}: PretendOptions) {
  let kept: string | undefined;
  let person = 1;
  let phone: PhoneAround = {
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    async find(signal) {
      let since = performance.now();
      while (!him.isAwake()) {
        await wait(lookEveryMs);
        signal.throwIfAborted();
        if (performance.now() - since > nobodyAfterMs) throw new Trouble("nobody");
      }
      await askToSetUp(signal);
      let { promise: gone, resolve } = Promise.withResolvers<void>();
      let connection = him.connect(resolve);
      if (!connection) throw new Trouble("lost");
      return { ...connection, gone };
    },
    async play(samples, rate) {
      if (wearsHeadphones()) throw new Trouble("headphones");
      await play(samples, rate);
      if (!isTooLoud()) him.hear(samples, rate);
    },
    load: async () => kept,
    async save(next) {
      kept = next;
    },
    async checkKey() {
      await wait(700);
      return isKeyRight() ? undefined : "refused";
    },
    // Nobody should paste a real one here.
    paste: async () => keyOf(person),
    open: (address) => void window.open(address, "_blank", "noreferrer"),
  };
  return {
    phone,
    /** Another phone doesn't know anything. If it's somebody else's, it also gets another key. */
    change(isSomebodyElses: boolean) {
      kept = undefined;
      if (isSomebodyElses) person += 1;
    },
  };
}
