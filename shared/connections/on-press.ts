import { harmlessIn, whyNotOnPress } from "./home-assistant.ts";
import type { ToolResult } from "./connections.ts";
import type { JsonSchema } from "./service.ts";
import type { Choice, PressProblem, PressThing } from "./types.ts";

/*
 * What people can put on a press: lamps and other harmless things, scenes, and something for a list. All of it goes the same way as an order by
 * voice, with the same checks. Only nobody has said anything, and a cushion can press, too. So whatever needs somebody's words or their yes isn't in here:
 * doors, locks, openers, heating, ovens and other machines, and what has to run all the time, such as a freezer.
 */

/** One thing that's there right now, and how to switch it. */
export type Found = Choice & {
  /** Missing if nobody knows it yet. */
  readonly isOn?: boolean | undefined;
  /** All of its names, if it has several. His AI can use each one. */
  readonly names?: readonly string[];
  readonly order: (isOn: boolean) => { readonly tool: string; readonly args: Args };
};
/** What the page and the file get of it. */
export const asChoice = ({ id, kind, name, room }: Found): Choice => ({
  id,
  kind,
  name,
  ...(room ? { room } : {}),
});
type Args = Readonly<Record<string, unknown>>;
type Call = (
  tool: string,
  args: Args,
  how: { readonly signal: AbortSignal },
) => Promise<ToolResult>;

const groupOf = ({ kind }: Pick<Choice, "kind">) => (kind === "blinds" ? "blinds" : "others");
/** The names that a tool for devices says something about. */
const rowsIn = (text: string, key: "devices" | "problems") => {
  try {
    const rows = (JSON.parse(text) as Record<string, unknown>)[key];
    return (Array.isArray(rows) ? rows : []) as readonly {
      readonly name: string;
      readonly isOn?: boolean;
      readonly open?: number;
    }[];
  } catch {
    return [];
  }
};
const deviceTool = (name: string) => `mcp__devices__${name}`;

/**
 * Does all of it at the same time, and says what didn't work. "Switch over" is for all of them together: if one lamp is on, all of them go off.
 * Otherwise, one that's on already would turn every press around for the rest.
 */
export const runOnPress = async (
  wanted: readonly PressThing[],
  all: readonly Found[],
  call: Call,
  signal: AbortSignal,
): Promise<readonly PressProblem[]> => {
  const problems: PressProblem[] = [];
  const each = wanted.flatMap((thing) => {
    const found = all.find(({ id }) => id === thing.id);
    if (!found) problems.push({ name: thing.name, why: "gone" });
    return found ? [{ found, to: thing.to }] : [];
  });
  const isDevice = ({ found }: (typeof each)[number]) => found.id.startsWith("device|");
  const unknown = each.filter((one) => one.to === "over" && isDevice(one));
  const now = unknown.length
    ? rowsIn(
        (
          await call(
            deviceTool("look_at_devices"),
            { devices: unknown.map(({ found }) => found.name) },
            { signal },
          )
        ).text,
        "devices",
      )
    : [];
  const isOnNow = ({ isOn, name }: Found) => {
    const its = now.find((one) => one.name === name);
    return its ? (its.isOn ?? (its.open ?? 0) > 0) : isOn === true;
  };
  const isAnyOn = (group: string) =>
    each.some(({ found, to }) => to === "over" && groupOf(found) === group && isOnNow(found));
  const orders = each.map(({ found, to }) => ({
    found,
    isOn: to === "over" ? !isAnyOn(groupOf(found)) : to === "on",
  }));

  // All devices of a kind go in one call, because they tell in one answer which of them didn't do it.
  const groups = Map.groupBy(orders, ({ found, isOn }) => {
    const { args, tool } = found.order(isOn);
    return Array.isArray(args.devices) ? `${tool} ${groupOf(found)} ${isOn}` : found.id;
  });
  await Promise.all(
    [...groups.values()].map(async (its) => {
      const { args, tool } = its[0]!.found.order(its[0]!.isOn);
      const names = its.map(({ found }) => found.name);
      const { isDone, questions, text } = await call(
        tool,
        Array.isArray(args.devices) ? { ...args, devices: names } : args,
        { signal },
      );
      const left = rowsIn(text, "problems").map(({ name }) => name);
      const failed = isDone && !questions ? names.filter((one) => left.includes(one)) : names;
      for (const name of failed) problems.push({ name, why: whyNotOnPress(text) });
    }),
  );
  return problems;
};

/** What each of these names means. Two things in different rooms can have the same one. */
export const calledIn = (all: readonly Found[], names: readonly string[]) =>
  names.map((name) => {
    // An AI also writes "Living room: Ceiling lamp", or "Ceiling lamp (Living room)".
    const whole = name.trim().toLowerCase();
    const its = [whole, whole.replace(/^[^:]+: /, ""), whole.replace(/ \([^()]+\)$/, "")];
    return all.filter(
      (one) =>
        one.kind !== "list" &&
        [one.name, ...(one.names ?? [])].some((each) => its.includes(each.toLowerCase())),
    );
  });

/** What can be switched in one Home Assistant, from its own list of what's there. */
export const inHomeAssistant = (
  service: string,
  text: string,
  { add, off, on }: Readonly<Record<"add" | "off" | "on", string | undefined>>,
): readonly Found[] =>
  harmlessIn(text).flatMap(({ area, domain, isOn, kind, name, names }): readonly Found[] => {
    const room = area ? { room: area } : {};
    const its = { id: `${service}|${domain}|${area ?? ""}|${name}`, name, names, kind, ...room };
    if (kind === "list")
      return add ? [{ ...its, order: () => ({ tool: add, args: { name } }) }] : [];
    if (!on || !off) return [];
    const args = { name, ...(area ? { area } : {}), domain: [domain] };
    return [
      {
        ...its,
        isOn,
        order: (wanted: boolean) => ({
          tool: wanted || kind === "scene" ? on : off,
          args: { ...args, wanted: wanted || kind === "scene" ? "on" : "off" },
        }),
      },
    ];
  });

/** Somebody's own scripts. Each one is a tool, and whoever needs something for it can't be on a press. */
export const scriptsIn = (
  service: string,
  tools: readonly { readonly name: string; readonly tool: string; readonly schema: JsonSchema }[],
  titles: ReadonlyMap<string, string>,
): readonly Found[] =>
  tools.flatMap(({ name, schema: { required }, tool }) => {
    if (Array.isArray(required) && required.length) return [];
    const own = name.replace(/^script__/, "");
    const words = own.replaceAll("_", " ");
    return [
      {
        id: `${service}|script||${own}`,
        name: titles.get(own) ?? words.charAt(0).toUpperCase() + words.slice(1),
        kind: "scene" as const,
        order: () => ({ tool, args: {} }),
      },
    ];
  });

/** The lists in Apple's Reminders. Their names come with every look at them. */
export const inReminders = (
  service: string,
  text: string,
  add: string | undefined,
): readonly Found[] => {
  const { lists = [] } = text ? (JSON.parse(text) as { readonly lists?: readonly string[] }) : {};
  return [...new Set(add ? lists : [])].map((name) => ({
    id: `${service}|list||${name}`,
    name,
    kind: "list",
    order: () => ({ tool: add!, args: { list: name } }),
  }));
};

/** People's own devices: with a code, a Shelly, or a TV. */
export const deviceChoice = (
  id: string,
  name: string,
  kind: Extract<Choice["kind"], "light" | "device" | "blinds">,
): Found => ({
  id: `device|${id}`,
  name,
  kind,
  order: (isOn) => ({
    tool: deviceTool("change_devices"),
    args: { devices: [name], ...(kind === "blinds" ? { open: isOn ? 100 : 0 } : { isOn }) },
  }),
});
