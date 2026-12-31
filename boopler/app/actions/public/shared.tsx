import { on, type Handle, type RemixNode } from "remix/component";

import { defineChangeEvent, readContext, type ContextReader } from "#remixcn/lib/state.ts";
import { button } from "#remixcn/ui/button.tsx";
import type { Texts } from "../../locales/en.ts";
import type { Ai, State, View } from "../../state.ts";
import { act } from "./live.ts";
import type { Pictures } from "./picture-types.ts";

/** What nearly every part of the page needs. */
export interface Shared {
  /** What the program says right now. */
  state: State;
  /** All words, in the language of the page. */
  text: Texts;
}

/** Shares the pictures with whatever draws him or a room. The phone's app has them, too, see `phone/`. */
export function WithPictures(
  handle: Handle<{ pictures: Pictures; children?: RemixNode }, Pictures>,
) {
  return () => {
    handle.context.set(handle.props.pictures);
    return handle.props.children;
  };
}
export const picturesOf = (handle: ContextReader) => readContext<Pictures>(handle, WithPictures)!;

/** Shares it with everything inside, so nobody has to hand it on. It renders nothing of its own. */
export function Page(
  handle: Handle<Shared & { pictures: Pictures; children?: RemixNode }, Shared>,
) {
  return () => {
    let { children, pictures, ...shared } = handle.props;
    handle.context.set(shared);
    return <WithPictures pictures={pictures}>{children}</WithPictures>;
  };
}

/** It changes all the time, so read it whenever you need it, and never keep it. */
export const pageOf = (handle: ContextReader) => readContext<Shared>(handle, Page)!;

export const isGoogle = (what: string | undefined) =>
  what === "google-calendar" || what === "gmail";

/** Where people say that nobody may train an AI with their words. The others don't do that anyway. */
export const trainingPages: Partial<Record<Ai, string>> = {
  chatgpt: "https://chatgpt.com/settings/data-controls",
  mistral: "https://admin.mistral.ai",
};
/** One click, once for each account at an AI that may train. Nothing from Google goes there before that. */
export const doesntTrain = ({ ai, mayTrain: account }: State["runsOn"], { links }: Texts) =>
  account && (
    <button
      key="doesnt-train"
      type="button"
      mix={[button(), on("click", () => void act({ do: "say-untrained", account }))]}
    >
      {trainingPages[ai] ? links.isOff : links.doesnt}
    </button>
  );

export const intoView = (node: Element | null) => {
  let isCalm = matchMedia("(prefers-reduced-motion: reduce)").matches;
  node?.scrollIntoView({ block: "nearest", behavior: isCalm ? "auto" : "smooth" });
};
/** In a small window, most of a row can be below the edge. Its name stays in sight, and as much of the rest as there's room for. */
export const comesIntoView = (node: HTMLElement) => intoView(node.closest("li"));

/** Somebody wants to go to another part of the window. It bubbles up to the window, which opens it. */
export const OpenEvent = defineChangeEvent("boopler:open", (view: View) => ({ view }));
