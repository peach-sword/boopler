import { strangeFields } from "../fields.ts";
import {
  isSingleLockOrder,
  isToMove,
  otherDoorsIn,
  type Thing as HomeThing,
} from "../home-assistant.ts";
import { isFree, type HowCareful, type ReadHowCareful } from "../how-careful.ts";
import type { Ability, Answer, HasYes, JsonSchema, LastAsked, Words } from "../service.ts";
import type { DeviceKind } from "../types.ts";
import { keptAsIs, namesDoor } from "./doors.ts";
import {
  canChange,
  isRisky,
  lights,
  machines,
  planFor,
  powerOf,
  refusalOf,
  rooms,
  whyAlone,
  whyLeft,
} from "./plans.ts";
import { hasToRun, isAskedIn, isNamedIn, isYes } from "./plugs.ts";
import { Explained, NoAnswer, type Node, type NodeId, type Speaks } from "./program.ts";
import type { Step, Wish } from "./steps.ts";
import { cut, stateOf, thingsIn, withOwnNames, type Thing } from "./things.ts";

/** A device in the list of connections, with what people have set for it. */
export type Row = {
  readonly node: NodeId;
  readonly name: string;
  readonly mayOnlyRead: boolean;
  // The Booplers that may use it. Missing means all of them.
  readonly allowed?: readonly string[] | undefined;
  /** With a code: somebody has allowed what moves like blinds in there, see `mayMoveIn` in `things.ts`. */
  readonly mayMove?: boolean | undefined;
};
type Mine = Thing & { readonly called: string; readonly row: Row; readonly canChange: boolean };

/** A wall switch is mostly for a lamp. */
const kindsOnPress: Partial<Record<DeviceKind, "light" | "device" | "blinds">> = {
  lamp: "light",
  switch: "light",
  plug: "device",
  tv: "device",
  blinds: "blinds",
};
const freshMs = 2_000;
const mostPaths = 9;
const mostAtOnce = 5;
// What he asks a device himself before he says what it's doing. Everything else, such as a sensor, can sleep to save
// its battery, and tells what changes anyway.
const asks: Partial<Record<DeviceKind, readonly string[]>> = {
  ...Object.fromEntries([...lights].map((kind) => [kind, ["6/0", "8/0"]])),
  ...Object.fromEntries(
    [...machines].map((kind) => [kind, ["96/1", "96/2", "96/4", "89/1", "81/1"]]),
  ),
  vacuum: ["97/4", "85/1", "336/2", "47/12"],
  "air conditioner": ["6/0", "513/0", "513/17", "513/18", "513/28"],
  tv: ["6/0", "8/0", "1286/0", "1287/1"],
  blinds: ["258/14"],
  lock: ["257/0", "257/2", "257/3", "257/37", "257/51"],
  opener: ["6/0", "258/14"],
};
/** With a code, blinds tell by themselves where they are, and some sleep to save their battery. Those that somebody translates for tell nothing. */
const asksFor = ({ kind, node }: Thing) =>
  (kind === "blinds" && typeof node === "number" ? undefined : asks[kind]) ?? [];

const text = (description: string) => ({ type: "string", description });
const whole = (description: string) => ({ type: "integer", description });

/** Each kind of device with the names of all that there are, so the AI finds what somebody means. */
const listOf = (things: readonly Thing[]) =>
  [...Map.groupBy(things, ({ kind }) => kind)]
    .map(([kind, its]) => `${called[kind] ?? kind}: ${its.map(({ name }) => name).join(", ")}`)
    .join("; ");
/** Nobody knows what hangs on a switch in the wall. But mostly it's a lamp, and then it's one of "all the lights". */
const called: Partial<Record<DeviceKind, string>> = {
  switch: "wall switch, mostly for a lamp",
  opener: "opener, and each one only opens what its name says, never another door",
};
const chosen = (things: readonly Thing[], description: string) => ({
  type: "array",
  items: { type: "string", enum: things.map(({ name }) => name) },
  description,
});

const hasAny = (things: readonly Thing[], ...kinds: readonly DeviceKind[]) =>
  things.some(({ kind }) => kinds.includes(kind));
/** A plug with a freezer on it is on, too. So he hears what people know by themselves. Without that, the small model got it wrong, see the README of `software/devices`. */
const aboutPower =
  " A plug can be on while the machine on it is finished. It only runs if it takes more than a few watts.";
/** Without this, he'd only say that he can't, and nobody would know why their blinds don't move. */
const notYet =
  "Boopler doesn't move this until somebody allows it on the Boopler's page, under Connections";
const isNotYet = (one: Mine) =>
  one.slides !== undefined && typeof one.node === "number" && !one.canChange;
const aboutBlinds = (things: readonly Mine[]) => {
  const names = things.filter(isNotYet).map(({ name }) => name);
  return names.length
    ? `. If the user wants to move ${names.join(" or ")}: ${notYet}. Tell them that`
    : "";
};
const lookAt = (things: readonly Mine[]): Ability => ({
  name: "look_at_devices",
  does: `Says what the devices at the user's home are doing right now, such as whether a lamp is on, how long the dishwasher still needs, or how warm it is.${hasAny(things, "plug", "switch") ? aboutPower : ""} There are: ${listOf(things)}${aboutBlinds(things)}`,
  mayChange: false,
  schema: {
    type: "object",
    properties: { devices: chosen(things, "Only these. All of them if it's missing") },
    required: [],
  },
});

/** Without "leave it out", the small model asks before it has to. */
const theirAnswer = (asksMachines: boolean, asksRisky: boolean) => ({
  type: "string",
  enum: ["yes", "no", "unclear"],
  description:
    asksMachines || asksRisky
      ? `Only for ${[...(asksMachines ? ["such a machine"] : []), ...(asksRisky ? ["something that a call has left as it is"] : [])].join(", or for ")}, and only once the user was asked about this very call: what they answered. Anything that isn't clearly a yes is a no or unclear${asksMachines ? "" : ". Otherwise leave it out"}`
      : "Only if a tool asked you to check with the user first: what they answered. Anything that isn't clearly a yes is a no or unclear. Otherwise leave it out",
});
const asksFirst =
  " A washing machine, a dryer or a dishwasher only starts, goes on or stops after a yes. Call it as soon as you know which one, and never ask the user before that: the first call changes nothing and says what to ask them. Then make the same call again with theirAnswer.";

const staysOn =
  " Whatever has to run all the time, such as a freezer, a router or an aquarium, stays on when the user wants everything off. Only switch it off if they name it, and tell them what you've left on.";
const without =
  ". If they want everything off, leave out what has to run all the time, such as a freezer, a router or an aquarium";
const nothingElse = " If none of them is what the user means, change nothing, and say so.";
/** Only what these devices have. So the AI doesn't try to dim a home without lamps. */
const changeSome = (
  things: readonly Thing[],
  level: HowCareful = "careful",
  isAllowed: (node: NodeId) => boolean = (node) => typeof node === "string",
): Ability => {
  const has = (kinds: ReadonlySet<DeviceKind>) => things.some(({ kind }) => kinds.has(kind));
  const [blinds, locks, vacuums, tvs] = (["blinds", "lock", "vacuum", "tv"] as const).map((kind) =>
    has(new Set([kind])),
  );
  const openers = things.some(({ isLikeBlinds, kind }) => kind === "opener" && !isLikeBlinds);
  const sliding = things.flatMap(({ isLikeBlinds, name }) => (isLikeBlinds ? [name] : []));
  const doing = [
    ...(has(machines) || vacuums ? ["start"] : []),
    ...(has(machines) || vacuums || tvs ? ["pause", "resume"] : []),
    ...(has(machines) || vacuums || tvs || blinds || sliding.length ? ["stop"] : []),
    ...(vacuums ? ["dock"] : []),
    ...(openers ? ["press"] : []),
    ...(locks ? ["lock", "unlock"] : []),
    ...(tvs ? ["louder", "quieter", "mute", "unmute"] : []),
  ];
  const whatFor = [
    ...(has(machines) ? ["For a machine"] : []),
    ...(vacuums ? ["For a vacuum, which can also go back to its dock"] : []),
    ...(tvs ? ["For a TV: pause, resume, louder, quieter, mute, unmute"] : []),
    ...(blinds ? ["Blinds can only stop"] : []),
    ...(sliding.length ? [`${sliding.join(" and ")} can only stop`] : []),
    ...(openers
      ? [
          "One presses an opener, and nobody knows from here whether that opens or shuts it. Only press one if the user wants it opened or shut right now. If they want it to stay as it is, as in “Keep the gate closed” or “Leave the gate open”, don't want anybody in, or only talk about it, press nothing. If the user means a door that isn't here, press none, also no other one",
        ]
      : []),
    ...(locks
      ? [
          "For a lock: lock or unlock. Only use this if the user wants it locked or unlocked right now; if they want it left as it is or only ask about it, do nothing",
        ]
      : []),
  ];
  const hasPower = hasAny(things, "plug", "switch");
  const hasRisky = things.some((thing) => isRisky(thing, undefined, isAllowed(thing.node)));
  const asksMachines = has(machines) && !isFree(level, "machines");
  const asksRisky = hasRisky && !isFree(level, "staysOn");
  const warnsPower = hasPower && !isFree(level, "staysOn");
  const properties: JsonSchema = {
    devices: chosen(
      things,
      `All that the user means, such as every lamp in a room${warnsPower ? without : ""}`,
    ),
    ...(has(lights) || has(rooms) || tvs
      ? { isOn: { type: "boolean", description: "For everything with a switch" } }
      : {}),
    ...(has(lights)
      ? {
          brightness: whole("For a lamp, from 1 to 100"),
          color: text("For a lamp with colors, as #rrggbb. Blue is #0000ff"),
          warmth: whole("For the white of a lamp, in kelvin: 2200 is a candle, 6500 is daylight"),
        }
      : {}),
    ...(has(rooms)
      ? {
          temperature: {
            type: "number",
            description:
              "For a thermostat or an air conditioner, in degrees Celsius. If the user only wants it warmer or cooler, look first, and count from heatsTo or coolsTo",
          },
          mode: {
            type: "string",
            enum: ["heat", "cool", "auto"],
            description: "Only for one that can do both",
          },
        }
      : {}),
    ...(blinds || sliding.length
      ? {
          open: whole(
            sliding.length
              ? `Only for ${[...(blinds ? ["blinds"] : []), ...sliding].join(", ")}, and never instead of another door or garage. From 0 for closed to 100 for all the way open`
              : "Only for blinds, and never instead of a door or a garage. From 0 for closed to 100 for all the way up",
          ),
        }
      : {}),
    ...(tvs
      ? {
          show: text(
            "For a TV, what to put on: an app, an input, or a channel, as the user says it, such as Netflix. For a channel, its number works, too. If the TV is off, it goes on by itself",
          ),
          volume: whole(
            "For a TV, from 0 to 100. If the user only wants it louder or quieter, use do",
          ),
        }
      : {}),
    ...(doing.length
      ? { do: { type: "string", enum: doing, description: whatFor.join(". ") } }
      : {}),
    ...(has(machines) || vacuums
      ? { program: text("For a machine or a vacuum, one of its programs. Look first") }
      : {}),
    ...(vacuums
      ? {
          rooms: {
            type: "array",
            items: { type: "string" },
            description: "For a vacuum that knows rooms, the ones to clean. Everywhere without it",
          },
        }
      : {}),
    ...(has(machines) || hasRisky ? { theirAnswer: theirAnswer(asksMachines, asksRisky) } : {}),
  };
  return {
    name: "change_devices",
    does: [
      "Changes devices at the user's home.",
      asksMachines ? asksFirst : "",
      warnsPower ? staysOn : "",
      nothingElse,
      ` There are: ${listOf(things)}`,
    ].join(""),
    mayChange: true,
    schema: { type: "object", properties, required: ["devices"] },
  };
};

const can = (name: string, does: string, mayChange = true): Ability => ({
  name,
  does,
  mayChange,
  schema: {},
});
/** What the page says about one device. The AI gets the same for all of them together, with their names. */
export const abilitiesOf = (
  things: readonly Thing[],
  node: Node,
  level: HowCareful = "careful",
): readonly Ability[] => {
  const changes = things.filter((thing) => canChange(thing, node, true, level));
  const after = isFree(level, "machines") ? [] : changes.filter(({ kind }) => machines.has(kind));
  return [
    can("look", "See what it's doing", false),
    ...(changes.length > after.length ? [can("change", "Switch it")] : []),
    ...(after.length ? [can("start", "Start it, after a yes")] : []),
  ];
};

/** Such a switch is only on while somebody presses it. From "off", his AI made "The gate is open now", and nothing had happened. */
const unknownDoor = "nobody knows from here whether it's open";
const mayNotOpen = "Boopler may not open or shut it, so nothing has happened";
/** "Turn everything off", "open everything" and "keep the gate closed" never move a door, also if his AI thinks so. */
/** "But open the side gate", and "mach nur das Gartentor auf". */
const linking = /(?<=(?:^|[,;:–—.!?])\s*)(?:but|so|aber|sondern)\s+|(?<!\p{L})(?:only|nur)\s+/giu;
const unnamed =
  "it stays as it is, because the user hasn't said that this door should move. If they want that, ask them to say which one, such as “Open the garage”";
const nowhere = "can't be reached right now";
const tooLate = "didn't answer in time, so it isn't known whether that worked";
const say = (words: string, isError = false): Answer => ({
  content: [{ type: "text", text: words }],
  isError,
});

const changeable = (things: readonly Mine[]) =>
  things.filter((thing) => thing.canChange && !thing.row.mayOnlyRead);
const mayUse = ({ row }: Mine, boopler: string) => !row.allowed || row.allowed.includes(boopler);

/** The things that somebody means, and what to say about names that don't fit. */
const pick = (things: readonly Mine[], names: unknown, boopler: string) => {
  const wanted = Array.isArray(names) ? names.map(String) : undefined;
  const found = wanted
    ? things.filter(({ name }) => wanted.some((one) => one.toLowerCase() === name.toLowerCase()))
    : things;
  const strange = (wanted ?? []).filter(
    (one) => !things.some(({ name }) => name.toLowerCase() === one.toLowerCase()),
  );
  const problems = [
    ...strange.map((name) => ({ name, problem: "there's no device with this name" })),
    // Without names, he doesn't mention what he may not use.
    ...(wanted ? found : [])
      .filter((one) => !mayUse(one, boopler))
      .map(({ name }) => ({ name, problem: "this Boopler may not use it" })),
  ];
  return { found: found.filter((one) => mayUse(one, boopler)), problems };
};

/** Others that are the same for his AI, because their names only differ in a sign or at the end of a long one. */
const twinsOf = (thing: Mine, all: readonly Mine[]) =>
  all.filter((one) => one.called === thing.called && one.whole !== thing.whole);
/** What only this one has in its name, from the first word that isn't the same in all of them. */
const endOf = (thing: Mine, all: readonly Mine[]) => {
  const words = thing.whole.split(" ");
  const from = words.findIndex((word, at) => all.some((one) => one.whole.split(" ")[at] !== word));
  return cut(words.slice(from < 0 ? -1 : from).join(" "));
};
/** His AI may have taken the wrong one, so nothing happens before the person has said which one they mean. */
const whichOne = (same: readonly Mine[]) =>
  `nothing has happened to it, because ${same.length} of them have almost the same name, and only the user knows which one they mean. ${same.map((one) => `${one.name} ends with “${endOf(one, same)}”`).join(", ")}. Ask them, and once they've answered, call this again with the right name`;

/** What to ask the person before one of the machines does something. */
const asking = (
  questions: readonly string[],
  about: readonly { name: string; program: unknown }[],
): Answer => {
  const each = about.map(({ name, program }) =>
    typeof program === "string" ? `${name}, which is set to "${program}"` : name,
  );
  return {
    ...say(
      [
        "Nothing has happened yet, because the user has to say yes first.",
        `It's about ${each.join(" and ")}.`,
        'Tell them in one short sentence what you\'d do, with the program, and ask "Shall I?".',
        "Once they've answered, make this call again with theirAnswer.",
      ].join(" "),
      true,
    ),
    questions,
  };
};

const inGroups = <T>(all: readonly T[], most: number) =>
  Array.from({ length: Math.ceil(all.length / most) }, (_, index) =>
    all.slice(index * most, (index + 1) * most),
  );

const whyNoLock = (
  sentence: string,
  { whole: title }: Pick<Thing, "whole">,
  known: readonly string[],
  count: number,
  action: Wish["do"],
): string | undefined => {
  if (action !== "lock" && action !== "unlock") return undefined;
  if (count > 1)
    return "it stays as it is, because Boopler only locks or unlocks one lock at a time here. Ask the user which lock they mean, and whether to lock or unlock it";
  const match = /^(.*)\s+\(([^()]+)\)$/u.exec(title);
  const lock: HomeThing = match
    ? { names: `${match[1]!.trim()}, ${title}`, areas: match[2]!.trim(), domain: "lock" }
    : { names: title, domain: "lock" };
  const isUnlock = action === "unlock";
  if (isSingleLockOrder(sentence, lock, known, isUnlock)) return undefined;
  if (isSingleLockOrder(sentence, lock, known, !isUnlock))
    return isUnlock
      ? "it stays as it is, because this would unlock it and the user wants it locked. Call this again with do: lock"
      : "it stays as it is, because this would lock it and the user wants it unlocked. Call this again with do: unlock";
  return "it stays as it is, because the user hasn't given one clear order naming this lock in that direction. Don't call this again for it. Ask them which lock they mean, and whether to lock or unlock it";
};

/** What the AI can do with all devices that people have added, and with everything behind them. */
export const deviceSkills = (server: Speaks, howCareful: ReadHowCareful = () => "careful") => {
  const isAllowed = (node: NodeId) => server.isAllowed?.(node) ?? typeof node === "string";
  const thingsFor = (rows: readonly Row[]): readonly Mine[] => {
    const level = howCareful();
    const all = rows.flatMap((row) => {
      const node = server.node(row.node);
      if (!node) return [];
      return thingsIn(node, row.name).map((thing) => ({
        ...thing,
        row,
        canChange: canChange(thing, node, row.mayMove === true, level),
      }));
    });
    return withOwnNames(all);
  };
  /**
   * Devices tell what's new a moment later, and a machine hardly ever tells how long it still needs. So he asks them,
   * and gets them as they are right now. Whoever doesn't answer is missing, and `whyNot` says why.
   */
  const askThem = async (things: readonly Mine[], signal: AbortSignal) => {
    const now = new Map<NodeId, Node>();
    const why = new Map<NodeId, string>();
    await Promise.all(
      [...Map.groupBy(things, ({ node }) => node)].map(async ([id, its]) => {
        const node = server.node(id);
        if (!node?.available) return;
        const paths = its
          .flatMap((thing) =>
            thing.parts.flatMap((part) => asksFor(thing).map((path) => `${part}/${path}`)),
          )
          .filter((path) => path in node.attributes);
        // A small device only takes a few at once. All lamps behind a bridge are two.
        const areLights = its.every(({ kind }) => lights.has(kind));
        const groups =
          areLights && paths.length > mostPaths ? [["*/6/0", "*/8/0"]] : inGroups(paths, mostPaths);
        try {
          const told = {};
          for (const attribute_path of groups) {
            const args = { node_id: id, attribute_path };
            Object.assign(told, await server.ask("read_attribute", args, { ms: freshMs, signal }));
          }
          // It may have told more meanwhile, such as what it can show.
          const latest = server.node(id) ?? node;
          now.set(id, { ...latest, attributes: { ...latest.attributes, ...told } });
        } catch (error) {
          if (signal.aborted) throw error;
          if (error instanceof Explained) why.set(id, error.message);
        }
      }),
    );
    return { now, whyNot: ({ isThere, node }: Mine) => (isThere && why.get(node)) || nowhere };
  };

  const look = async (
    things: readonly Mine[],
    names: unknown,
    boopler: string,
    signal: AbortSignal,
  ) => {
    const { found: wanted, problems } = pick(things, names, boopler);
    const mine = things.filter((one) => mayUse(one, boopler));
    // If it can't tell two of them apart, his AI hears about both, and what makes the difference.
    const found = mine.filter((one) => wanted.includes(one) || twinsOf(one, wanted).length > 0);
    const { now, whyNot } = await askThem(found, signal);
    const devices = found.map((thing) => {
      const { isThere, kind } = thing;
      const twins = twinsOf(thing, found);
      const name = {
        name: thing.name,
        ...(twins.length ? { nameEndsWith: endOf(thing, twins) } : {}),
        kind,
      };
      const node = isThere ? now.get(thing.node) : undefined;
      if (!node) return { ...name, problem: whyNot(thing) };
      const state = stateOf(node, thing);
      if (isNotYet(thing)) return { ...name, ...state, note: notYet };
      if (kind !== "opener") return { ...name, ...state };
      // A garage door that says it's blinds also says how far it's open.
      if (state.open !== undefined)
        return { ...name, ...state, ...(thing.canChange ? {} : { note: mayNotOpen }) };
      return { ...name, note: thing.canChange ? unknownDoor : `${unknownDoor}. ${mayNotOpen}` };
    });
    return say(JSON.stringify({ devices: [...devices, ...problems] }), devices.length === 0);
  };

  /** A lock can acknowledge before its bolt moves, so confirm LockState before claiming success. */
  const confirmLock = async (
    thing: Mine,
    wanted: "lock" | "unlock" | "unbolt",
    signal: AbortSignal,
  ) => {
    const path = `${thing.part}/257/0`;
    const matches = (state: unknown) =>
      wanted === "lock"
        ? state === 1
        : wanted === "unbolt"
          ? state === 2
          : state === 2 || state === 3;
    const until = Date.now() + 3_000;
    for (let tries = 0; tries === 0 || Date.now() < until; tries += 1) {
      if (tries) await Bun.sleep(Math.min(250, Math.max(0, until - Date.now())));
      if (signal.aborted) throw signal.reason;
      const ms = Math.min(freshMs, Math.max(200, until - Date.now()));
      const read = await server
        .ask("read_attribute", { node_id: thing.node, attribute_path: [path] }, { ms, signal })
        .catch((error: unknown) => {
          if (signal.aborted) throw error;
          return undefined;
        });
      const state =
        read && typeof read === "object" ? (read as Record<string, unknown>)[path] : undefined;
      if (matches(state)) return undefined;
    }
    return `didn't confirm that it's ${wanted === "lock" ? "locked" : "unlocked"} right now, so somebody should check the door`;
  };

  /** Why it didn't work, if it didn't. */
  const run = async (thing: Mine, steps: readonly Step[], signal: AbortSignal) => {
    try {
      let lockAction: "lock" | "unlock" | "unbolt" | undefined;
      for (const step of steps) {
        const { args, what } = step(thing.part);
        const cmd = (args as { readonly command_name?: unknown }).command_name;
        if (cmd === "LockDoor") lockAction = "lock";
        else if (cmd === "UnboltDoor") lockAction = "unbolt";
        else if (cmd === "UnlockDoor") lockAction = "unlock";
        const answer = await server.ask(what, { node_id: thing.node, ...args }, { signal });
        const refusal = refusalOf(answer, thing);
        if (refusal) return refusal;
      }
      return lockAction ? await confirmLock(thing, lockAction, signal) : undefined;
    } catch (error) {
      if (signal.aborted) throw error;
      if (error instanceof Explained) return error.message;
      if (error instanceof NoAnswer) return tooLate;
      return server.node(thing.node)?.available ? "couldn't do that" : nowhere;
    }
  };

  const change = async (
    things: readonly Mine[],
    { devices, theirAnswer: said, ...rest }: Readonly<Record<string, unknown>>,
    boopler: string,
    signal: AbortSignal,
    hasYes: HasYes,
    lastAsked: LastAsked,
    words: Words,
    elsewhere: readonly Thing[],
  ): Promise<Answer> => {
    const all = changeable(things);
    const { found, problems: unknown } = pick(all, devices ?? [], boopler);
    // His AI also knows the names of what somebody has to allow first.
    const waits = things.filter((one) => isNotYet(one) && mayUse(one, boopler));
    const problems = unknown.map((one) =>
      waits.some(({ name }) => name.toLowerCase() === one.name.toLowerCase())
        ? { ...one, problem: notYet }
        : one,
    );
    // Only "done: []" would sound as if there had been nothing to do.
    if (!found.length && !problems.length)
      return say(
        "Nothing has happened, because devices is empty. Make this call again with the names of all devices that the user means.",
        true,
      );
    const wish = Object.fromEntries(
      Object.entries(rest).filter(([, value]) => value !== null && value !== ""),
    ) as Wish;
    // Where the freezer could go off, a person has to mean it. So here he looks at their own words, and at what they've heard and answered.
    const level = howCareful();
    const power = powerOf(wish);
    const risky =
      power === undefined || isFree(level, "staysOn")
        ? []
        : found.filter((thing) => isRisky(thing, power, isAllowed(thing.node)));
    const isOpener = ({ kind }: Mine) => kind === "opener";
    const needsWords =
      risky.length > 0 ||
      found.some(isOpener) ||
      (!isFree(level, "unnamedDoors") && found.some(({ kind }) => kind === "lock"));
    const sentence = (needsWords && (await words().catch(() => undefined))) || "";
    const powered = all.filter(({ kind }) => kind === "plug" || kind === "switch");
    const before = lastAsked();
    const hasAnswered = (question: string) =>
      before?.state === "answered" && before.questions.includes(question);
    const usable = all.filter((one) => mayUse(one, boopler));
    const mixedUp = new Map(
      found.flatMap((thing) => {
        const same = usable.filter((one) => one === thing || twinsOf(thing, usable).includes(one));
        const question = JSON.stringify([
          "which one",
          ...same.map(({ node, part }) => [node, part]),
        ]);
        const isClear = same.every((one) => found.includes(one)) || hasAnswered(question);
        return isClear ? [] : [[thing, { question, why: whichOne(same) }] as const];
      }),
    );
    const keyOf = ({ node, part }: Mine) => JSON.stringify([power, node, part]);
    const isWanted = power === true;
    const askedAbout = powered.filter((one) => before?.questions.includes(keyOf(one)));
    const left = new Map(
      risky.flatMap((thing) => {
        const but = (these: readonly Mine[]) => these.filter((one) => one !== thing);
        const isAsked = before?.state === "answered" && askedAbout.includes(thing);
        const isClear = isAskedIn(before?.heard ?? "", isWanted, thing, but(askedAbout));
        const isNamed = isNamedIn(sentence, isWanted, thing, but(powered));
        // Only a yes that they've really said is one.
        const answer = said === "yes" && !isYes(sentence, isWanted, thing) ? "unclear" : said;
        const its = whyLeft(thing, isWanted, isNamed, { isAsked, isClear }, answer);
        return its ? [[thing, its] as const] : [];
      }),
    );
    // What to do depends on what they're doing right now. Only for a lamp or blinds it's always the same,
    // except for a risky Shelly plug/switch whose cached on/off state can be stale.
    const isSimple = ({ kind }: Mine) => lights.has(kind) || kind === "blinds" || kind === "opener";
    const { now, whyNot } = await askThem(
      found.filter(
        (thing) => !isSimple(thing) || (left.has(thing) && typeof thing.node === "string"),
      ),
      signal,
    );
    // If it's like that already, there's nothing to say about it, and nothing to do.
    const isSo = ({ node, part }: Mine) =>
      (typeof node === "string" ? now.get(node) : server.node(node))?.attributes[`${part}/6/0`] ===
      power;
    const plans = found.map((thing) => {
      const node = isSimple(thing)
        ? (now.get(thing.node) ?? server.node(thing.node))
        : now.get(thing.node);
      const isHere = thing.isThere && node !== undefined;
      const its = left.get(thing);
      const which = mixedUp.get(thing);
      // Also one that he only looks at. Two with nearly the same name get a question of their own.
      const others = things.filter(
        (one) =>
          (isOpener(one) || one.kind === "lock") &&
          one !== thing &&
          !(one.kind !== thing.kind && one.whole.toLowerCase() === thing.whole.toLowerCase()) &&
          !twinsOf(thing, usable).includes(one),
      );
      const known = [
        ...[...others, ...elsewhere].map((one) => one.whole),
        ...(server.doorsOff?.() ?? []),
      ];
      const door = { names: thing.whole, domain: "cover" };
      const alsoSaid = otherDoorsIn(sentence, door);
      // With another door or "everything" in there, it has to be a clear order for this one, as in Home Assistant. "Open the front door and the garage" is,
      // but "open the front door, I'm in the garage" and "open the door by the garage" aren't. Sentences before it don't matter, but an "if" does, and so
      // does a "no, wait" after it. Nothing of that holds back a stop. Three dots are only a pause.
      const sentences = sentence.replaceAll(linking, "").split(/(?<=(?<!\.)[.!?])\s+/u);
      const isClear =
        wish.do === "stop" ||
        (!alsoSaid.length && !/\b(?:everything|alles)\b/iu.test(sentence)) ||
        sentences.some((_, at) =>
          isToMove(sentences.slice(at).join(" "), door, [...known, ...alsoSaid], false),
        );
      const isNamed = isClear && namesDoor(sentence, thing.whole, known);
      const isUnnamed =
        isOpener(thing) &&
        (isFree(level, "unnamedDoors")
          ? wish.do !== "stop" && keptAsIs(sentence, thing.whole, known)
          : !isNamed);
      const lockBlocked =
        thing.kind === "lock" && !isFree(level, "unnamedDoors")
          ? whyNoLock(sentence, thing, known, found.length, wish.do)
          : undefined;
      const alone =
        which?.why ??
        its?.why ??
        whyAlone(thing, found, wish, level) ??
        (isUnnamed ? unnamed : lockBlocked);
      return {
        thing,
        program: isHere ? stateOf(node, thing).program : undefined,
        plan: !isHere
          ? { why: whyNot(thing) }
          : its && !which && isSo(thing)
            ? { steps: [] }
            : alone
              ? { why: alone }
              : planFor(thing, node, wish),
      };
    });
    // The AI has one tool for all of them. Asked for a radio station in the kitchen, it sometimes switched the lamp there on with
    // `show: "SRF 3"`, and said that the radio is on. So if none of these has what it wants, it hears that before anything happens.
    const strange = strangeFields(changeSome(found, level, isAllowed).schema, wish);
    if (strange.length && plans.some(({ plan }) => "steps" in plan))
      return say(
        `Nothing has happened, because ${strange.join(" and ")} isn't for ${found.map(({ name }) => name).join(", ")}. Maybe the user means something else, so look at your other tools, too.`,
        true,
      );
    const open = [
      ...[...mixedUp.values()].map(({ question }) => question),
      ...[...left].flatMap(([thing, its]) =>
        its.asks && !mixedUp.has(thing) && !isSo(thing) ? keyOf(thing) : [],
      ),
    ];
    // One answer can be for the questions of several calls, but only if they're from the same moment. Nobody has heard an older one that's still open.
    const older = before?.state === "just asked" ? before.questions : [];
    // To pause is what somebody wants in a hurry, and nothing is lost with it.
    const isPause = wish.do === "pause" && wish.program === undefined;
    const big = isFree(level, "machines")
      ? []
      : plans.filter(
          ({ plan, thing }) =>
            machines.has(thing.kind) && "steps" in plan && plan.steps.length > 0 && !isPause,
        );
    if (big.length) {
      // After he has asked, the AI knows the program that's set, and names it. That's still the same question.
      const question = JSON.stringify([
        big
          .map(({ program, thing: { node, part } }) => [
            node,
            part,
            String(wish.program ?? program).toLowerCase(),
          ])
          .toSorted(),
        wish.do,
      ]);
      if (said === "no" || said === "unclear") {
        // The question is over, so a later yes means something else.
        if (said === "no") hasYes(question);
        return say(
          `Nothing has happened. ${said === "no" ? "They said no, so tell them that it stays as it is." : "Ask them again."}`,
        );
      }
      if (said !== "yes" || !hasYes(question))
        // What's left as it is comes up after that, because this question isn't about it.
        return asking(
          [question, ...older],
          big.map(({ program, thing: { name } }) => ({ name, program: wish.program ?? program })),
        );
    }

    const done: { readonly name: string; readonly note?: string }[] = [];
    await Promise.all(
      [...Map.groupBy(plans, ({ thing }) => thing.node).values()].map(async (its) => {
        let isGone = false;
        // A bridge can only do a few things at once. And if it's gone, nobody waits for each of its lamps.
        for (const group of inGroups(its, mostAtOnce))
          await Promise.all(
            group.map(async ({ plan, thing }) => {
              const { name } = thing;
              const problem =
                "why" in plan ? plan.why : isGone ? nowhere : await run(thing, plan.steps, signal);
              if (problem) problems.push({ name, problem });
              else done.push({ name, ...("note" in plan && plan.note ? { note: plan.note } : {}) });
              isGone ||= problem === tooLate;
            }),
          );
      }),
    );
    const notes = done.flatMap(({ name, note }) => (note ? { name, note } : []));
    const answer = say(
      JSON.stringify({
        done: done.map(({ name }) => name),
        ...(notes.length ? { notes } : {}),
        ...(problems.length ? { problems } : {}),
      }),
      done.length === 0,
    );
    return open.length ? { ...answer, questions: [...new Set([...older, ...open])] } : answer;
  };

  return {
    /** The AI of a Boopler only hears of what he may use. Without one, it's everything. */
    abilities: (rows: readonly Row[], boopler?: string): readonly Ability[] => {
      const things = thingsFor(rows).filter((one) => !boopler || mayUse(one, boopler));
      const some = changeable(things);
      return [
        ...(things.length ? [lookAt(things)] : []),
        ...(some.length ? [changeSome(some, howCareful(), isAllowed)] : []),
      ];
    },
    /** What can go on a press. Two with nearly the same name can't, because nobody is there whom he could ask which one it is. */
    onPress: (rows: readonly Row[], boopler: string) => {
      const all = changeable(thingsFor(rows)).filter((one) => mayUse(one, boopler));
      return all.flatMap((one) => {
        const { kind, name, node, part, whole } = one;
        const its = kindsOnPress[kind];
        const isHarmless =
          its &&
          !hasToRun(whole) &&
          !isRisky(one, undefined, isAllowed(node)) &&
          !twinsOf(one, all).length;
        return isHarmless ? [{ id: `${node}|${part}`, name, kind: its }] : [];
      });
    },
    call: async (
      rows: readonly Row[],
      name: string,
      args: Readonly<Record<string, unknown>>,
      {
        boopler,
        signal,
        hasYes = () => false,
        lastAsked = () => undefined,
        words = async () => undefined,
        off = [],
      }: {
        readonly boopler: string;
        readonly signal: AbortSignal;
        readonly hasYes?: HasYes | undefined;
        readonly lastAsked?: LastAsked | undefined;
        readonly words?: Words | undefined;
        /** The devices that are switched off on the page. Somebody can still mean a door there, so another one mustn't move for it. */
        readonly off?: readonly Row[];
      },
    ): Promise<Answer> => {
      const things = thingsFor(rows);
      return name === "look_at_devices"
        ? look(things, args.devices, boopler, signal)
        : change(
            things,
            args,
            boopler,
            signal,
            hasYes,
            lastAsked,
            words,
            thingsFor(off).filter(({ kind }) => kind === "opener" || kind === "lock"),
          );
    },
  };
};
export type DeviceSkills = ReturnType<typeof deviceSkills>;
