import type { Choice, PressThing, PressTo } from "../../shared/connections/types.ts";
import { presses, type Press } from "../../shared/press.ts";
import type { ToolAnswer, ToolDefinition, ToolHub } from "../../shared/tool-hub.ts";
import type { Answer, Shortcut, Shortcuts } from "../app/state.ts";
import { readShortcut } from "./shortcuts.ts";

/*
 * "When I press you twice, turn off the living room lights." His AI saves that, and does nothing of it now. Whoever has something on that press
 * already gets asked first.
 */

export interface ShortcutsByVoice {
  now: (boopler: string) => Shortcuts;
  /** What these names mean, and which of them nobody knows. */
  find: (
    boopler: string,
    names: readonly string[],
  ) => Promise<{ found: readonly (readonly Choice[])[]; all: readonly Choice[] }>;
  lookInto: (boopler: string, id: string) => Promise<Answer>;
  save: (boopler: string, press: Press, shortcut: Shortcut | undefined) => boolean;
}

export const shortcutTool = "set_shortcut";
const pressWords: Record<Press, string> = {
  twice: "twice",
  "three-times": "three times",
  held: "long press",
};
const toWords: Record<PressTo, string> = { on: "on", off: "off", over: "on or off" };
/** What the AI writes down first. The small model decides much better that way than with one more sentence. */
const whats = {
  home: "lamps, blinds, scenes or anything else with a switch, such as a coffee machine",
  list: "something for a list",
  talk: "only talking, such as the weather",
  never: "a door, a lock, heating, an oven or a washing machine",
  clear: "nothing any more",
  look: "they only ask what is on it",
} as const;
const whens = { later: "with each press from now on", now: "right now" } as const;
const text = (description: string) => ({ type: "string", description });

const definition: ToolDefinition = {
  name: shortcutTool,
  effect: "write",
  source: "local",
  risk: "write",
  reversible: true,
  description:
    'Saves what Boopler does later, when somebody presses him twice, three times, or long. Use it, and no other tool, whenever the user says what a press should do, such as "When I press you twice, turn off the lights" or "Wenn ich dich lange drücke, mach das Licht aus". Nothing of it happens now, so never switch anything and never put anything on a list for such a wish. One press always talks to the AI, and that can\'t be changed. It also says what is on a press now. Afterwards, repeat in one short sentence what is saved. It can hold things at home, or one thing for a list, or one fixed prompt for the AI. Doors, locks, heating, ovens and washing machines can\'t be on a press.',
  parameters: {
    type: "object",
    properties: {
      when: {
        type: "string",
        enum: Object.values(whens),
        description:
          "When the user wants it. “I pressed you twice by mistake, turn off the light” is right now",
      },
      what: {
        type: "string",
        enum: Object.values(whats),
        description: "What the user wants the press to do",
      },
      press: {
        type: "string",
        // With "once" missing, the small model took "twice" for it in 3 of 4 tries.
        enum: ["once", ...Object.values(pressWords)],
        description: 'Which press. "Lange drücken" and "hold" are long press',
      },
      home: {
        type: "array",
        description:
          "For lamps, plugs, blinds and scenes: each one that they mean, such as every lamp in a room, with its exact name",
        items: {
          type: "object",
          properties: {
            name: { type: "string" },
            to: {
              type: "string",
              enum: Object.values(toWords),
              description:
                "For a blind, on is up and off is down. “On or off” is for a press that switches it over each time",
            },
          },
          required: ["name", "to"],
        },
      },
      item: text("For a list, such as the shopping list: only the thing that goes on it"),
      ask: text(
        "Only for something to talk about with each press, such as the weather, or a fixed prompt: exactly what the user would say then, and all of it",
      ),
      theirAnswer: {
        type: "string",
        enum: ["yes", "no", "unclear"],
        description:
          "Leave this out, unless this tool has told you to ask the user first: what they answered. Anything that isn't clearly a yes is a no or unclear",
      },
    },
    required: ["when", "what", "press"],
  },
};

/** For his AI, in English. */
export function inWords(shortcut: Shortcut) {
  if (shortcut.do === "ask") return `send the AI the fixed prompt "${shortcut.says}"`;
  if (shortcut.do === "add") return `put "${shortcut.item}" on the list "${shortcut.list.name}"`;
  return shortcut.things
    .map(({ kind, name, to }) => {
      if (kind === "scene") return `start "${name}"`;
      let way = kind === "blinds" ? { on: "up", off: "down", over: "up or down" }[to] : toWords[to];
      return `"${name}" ${way}`;
    })
    .join(", ");
}

const blocked = (speak: string, wantsYes = false): ToolAnswer => ({
  kind: "blocked",
  speak,
  ...(wantsYes ? { wantsYes } : {}),
});
const done = (speak: string): ToolAnswer => ({ kind: "done", results: [speak], speak });
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

/** What the AI wants to put on a press, or why that doesn't work. */
async function shortcutFrom(
  boopler: string,
  { ask, home, item }: Readonly<Record<string, unknown>>,
  { find, lookInto }: ShortcutsByVoice,
): Promise<Shortcut | string> {
  let wishes = (Array.isArray(home) ? home : []).flatMap((one) => {
    let to = isRecord(one) && Object.entries(toWords).find(([, its]) => its === one.to);
    return isRecord(one) && typeof one.name === "string" && to
      ? [{ name: one.name, to: to[0] as PressTo }]
      : [];
  });
  let kinds = [wishes.length > 0, Boolean(item), Boolean(ask)].filter(Boolean).length;
  if (kinds > 1)
    return "Nothing is saved. A press can only hold things at home, or one thing for a list, or one fixed prompt. Ask the user which one they want.";
  if (ask)
    return readShortcut({ do: "ask", says: ask }) ?? "Nothing is saved, because ask is empty.";
  let { all, found } = await find(
    boopler,
    wishes.map(({ name }) => name),
  );
  if (item) {
    let lists = all.filter(({ kind }) => kind === "list");
    let list = lists.find(({ name }) => /shop|grocer|einkauf|poschti/i.test(name)) ?? lists[0];
    if (!list) return "Nothing is saved, because no list is connected that a press can use.";
    return readShortcut({ do: "add", list, item }) ?? "Nothing is saved, because item is empty.";
  }
  let missing = wishes.filter((_, at) => found[at]!.length === 0).map(({ name }) => name);
  if (missing.length > 0) {
    let names = all
      .filter(({ kind }) => kind !== "list")
      .map(({ name, room }) => `"${name}"${room ? ` (${room})` : ""}`);
    return `Nothing is saved, because ${missing.join(", ")} can't be on a press. These can: ${names.join(", ") || "nothing yet"}. If the user means one of them, make this call again with its exact name. If not, say that it can't be on a press. Don't switch anything now.`;
  }
  let things: PressThing[] = [];
  for (let [at, { to }] of wishes.entries())
    for (let one of found[at]!) {
      let its = one.kind === "scene" ? await lookInto(boopler, one.id) : undefined;
      if (its && !its.ok)
        return `Nothing is saved, because ${one.name} ${its.why === "shortcut-door" ? "also moves a door" : "could open a door, and nobody can see what's in it"}. So it can't be on a press. Tell the user that.`;
      if (!things.some(({ id }) => id === one.id)) things.push({ ...one, to });
    }
  return readShortcut({ do: "home", things }) ?? "Nothing is saved, because home is empty.";
}

/** The same tools, and the one for shortcuts. */
export const withShortcuts = (hub: ToolHub, its: ShortcutsByVoice): ToolHub => ({
  ...hub,
  knowsTool: (name) => name === shortcutTool || hub.knowsTool(name),
  definitions: (account, boopler) => [...hub.definitions(account, boopler), definition],
  openConversation(identity) {
    let conversation = hub.openConversation(identity);
    let { deviceId: boopler } = identity;
    /** In which pieces of work he has asked whether he may replace what's on a press. */
    let asked = new Map<Press, Set<string | undefined>>();
    return {
      ...conversation,
      async call(request, signal) {
        let { answers, args, isPress, name, work } = request;
        if (name !== shortcutTool) return conversation.call(request, signal);
        // Nobody has said it right now.
        if (isPress) return blocked("Nothing is saved. Somebody has to say that themselves.");
        if (args.when === whens.now)
          return blocked(
            asked.size > 0
              ? "Nothing has changed, and nothing is saved. If the user has said no to your question, everything stays as it is, so switch nothing and say that."
              : "Nothing is saved, because the user wants it right now. Do it now with the tool that fits, and don't call this one again.",
          );
        let press = presses.find((one) => pressWords[one] === args.press);
        if (!press)
          return blocked(
            "Nothing is saved. One press always talks to the AI, and that can't be changed. Tell the user that, and that they can have it on twice, three times or a long press. Don't save it there before they say so.",
          );
        let before = its.now(boopler)[press];
        let when = `on ${pressWords[press]}`;
        if (args.what === whats.never)
          return blocked(
            "Nothing is saved. Doors, locks, heating, ovens and washing machines can't be on a press, because a cushion can press, too. Tell the user that in one friendly sentence. Don't offer to save anything else.",
          );
        if (args.what === whats.look)
          return done(
            before ? `Right now, this is ${when}: ${inWords(before)}.` : `Nothing is ${when} yet.`,
          );
        let shortcut =
          args.what === whats.clear ? undefined : await shortcutFrom(boopler, args, its);
        if (typeof shortcut === "string") return blocked(shortcut);
        if (before && shortcut && JSON.stringify(before) !== JSON.stringify(shortcut)) {
          let works = [...(asked.get(press) ?? [])];
          let hasAnswered = works.some((one) =>
            answers && one ? answers.includes(one) : work === undefined || one !== work,
          );
          if (hasAnswered && args.theirAnswer === "no") {
            asked.delete(press);
            return done(`Nothing has changed. This stays ${when}: ${inWords(before)}.`);
          }
          if (!hasAnswered || args.theirAnswer !== "yes") {
            asked.set(press, new Set([...works, work]));
            return blocked(
              `Nothing is saved yet, because this is ${when} already: ${inWords(before)}. Say that, and ask whether you should replace it. Once they've answered, make exactly this call again with theirAnswer.`,
              true,
            );
          }
        }
        asked.delete(press);
        if (!its.save(boopler, press, shortcut)) return blocked("That couldn't be saved.");
        return done(
          shortcut
            ? `Saved ${when}: ${inWords(shortcut)}. Nothing has been switched now. Tell the user in one short sentence what happens from now on with this press.`
            : `Nothing is ${when} any more. Tell the user that.`,
        );
      },
    };
  },
});
