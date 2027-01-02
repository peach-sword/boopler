import type { Connections } from "../../shared/connections/connections.ts";
import type { Choice, PressProblem, PressThing } from "../../shared/connections/types.ts";
import { presses, pressTimes } from "../../shared/press.ts";
import { limits, type Answer, type Shortcut, type Shortcuts } from "../app/state.ts";

/** What people have put on a press. Everything from the page and from the file goes through here. */

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;
const textOf = (value: unknown, most: number) =>
  typeof value === "string" ? value.trim().replaceAll(/\s+/g, " ").slice(0, most) : "";
/** A prompt keeps its lines. */
const promptOf = (value: unknown) =>
  typeof value === "string"
    ? value
        .replaceAll(/\r\n?/g, "\n")
        .replaceAll(/[^\S\n]+/g, " ")
        .replaceAll(/ ?\n ?/g, "\n")
        .replaceAll(/\n{3,}/g, "\n\n")
        .trim()
        .slice(0, limits.says)
        .trim()
    : "";
/** They're made of an ID, a room and a name. */
const longestId = 300;

const kinds: readonly Choice["kind"][] = ["light", "device", "blinds", "scene", "list"];
function readThing(value: unknown): PressThing | undefined {
  if (!isRecord(value)) return undefined;
  let id = typeof value.id === "string" ? value.id.slice(0, longestId) : "";
  let name = textOf(value.name, longestId);
  let room = textOf(value.room, longestId);
  let kind = kinds.find((one) => one === value.kind);
  let to = (["on", "off", "over"] as const).find((one) => one === value.to);
  if (!id || !name || !kind || kind === "list" || !to) return undefined;
  return { id, name, ...(room ? { room } : {}), kind, to: kind === "scene" ? "on" : to };
}

export function readShortcut(value: unknown): Shortcut | undefined {
  if (!isRecord(value)) return undefined;
  if (value.do === "ask") {
    let says = promptOf(value.says);
    return says ? { do: "ask", says } : undefined;
  }
  if (value.do === "add" && isRecord(value.list)) {
    let item = textOf(value.item, limits.item);
    let { id, name } = value.list;
    return item && typeof id === "string" && typeof name === "string"
      ? { do: "add", list: { id: id.slice(0, longestId), name: textOf(name, longestId) }, item }
      : undefined;
  }
  if (value.do !== "home" || !Array.isArray(value.things)) return undefined;
  let things = value.things.slice(0, limits.things).flatMap((one) => readThing(one) ?? []);
  return things.length > 0 ? { do: "home", things } : undefined;
}

export function readShortcuts(value: unknown): Shortcuts {
  if (!isRecord(value)) return {};
  return Object.fromEntries(
    presses.flatMap((press) => {
      let its = readShortcut(value[press]);
      return its ? [[press, its]] : [];
    }),
  );
}

const limit = () => AbortSignal.timeout(pressTimes.runMs);

/** Does what's on a press, one after the other. Otherwise, two presses in a row could both see the lamp on, and both switch it off. */
export function openShortcuts(onPress: Connections["onPress"]) {
  let last: Promise<unknown> = Promise.resolve();

  async function work(boopler: string, shortcut: Shortcut): Promise<readonly PressProblem[]> {
    if (shortcut.do === "ask") return [];
    if (shortcut.do === "home") return onPress.run(boopler, shortcut.things, limit());
    let { item, list } = shortcut;
    let isThere = await onPress.add(boopler, list.id, item, limit());
    return isThere ? [] : [{ name: list.name, why: "failed" }];
  }

  return {
    /** What didn't work. Nothing if all of it did. */
    run(boopler: string, shortcut: Shortcut) {
      let mine = last.then(() => work(boopler, shortcut));
      last = mine.catch(() => undefined);
      return mine;
    },
    choices: (boopler: string) => onPress.choices(boopler, limit()),
    find: (boopler: string, names: readonly string[]) => onPress.find(boopler, names, limit()),
    /** Before somebody puts a scene on a press. He looks into it each time, also if he starts all of them by voice. */
    async lookInto(boopler: string, id: string): Promise<Answer> {
      let why = await onPress.problemWith(boopler, id, limit());
      return why ? { ok: false, why: `shortcut-${why}` } : { ok: true };
    },
  };
}
