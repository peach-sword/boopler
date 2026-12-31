import type { Handle, RemixNode } from "remix/component";

import { readContext, type ContextReader } from "#remixcn/lib/state.ts";
import type { PhoneTexts } from "../locales/en.ts";
import type { PhoneAction, PhoneState } from "../state.ts";

/** What nearly every part of the app needs. */
export interface PhoneShared {
  state: PhoneState;
  /** All words, in the language of the phone. */
  text: PhoneTexts;
  /** Tells the program what somebody did here. */
  act(action: PhoneAction): void;
  /** What somebody has copied. Undefined if the phone doesn't say it. */
  paste(): Promise<string | undefined>;
  /** Opens a page in the browser. */
  open(address: string): void;
}

/** Shares it with everything inside. It renders nothing of its own. */
export function PhonePage(handle: Handle<PhoneShared & { children?: RemixNode }, PhoneShared>) {
  return () => {
    let { children, ...shared } = handle.props;
    handle.context.set(shared);
    return children;
  };
}

/** It changes all the time, so read it whenever you need it, and never keep it. */
export const phoneOf = (handle: ContextReader) => readContext<PhoneShared>(handle, PhonePage)!;
