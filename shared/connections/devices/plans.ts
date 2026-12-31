import { isFree, type HowCareful } from "../how-careful.ts";
import type { DeviceKind } from "../types.ts";
import type { Node } from "./program.ts";
import { hasToRun } from "./plugs.ts";
import {
  command,
  partOf,
  write,
  type ByWord,
  type Part,
  type Plan,
  type Step,
  type Wish,
} from "./steps.ts";
import { areasOf, goesOff, modesOf, programsOf, type Thing } from "./things.ts";
import { planForTv } from "./tv.ts";

// He can change these right away. Everything else, such as an oven, he only looks at. Locks open up from "relaxed".
export const lights: ReadonlySet<DeviceKind> = new Set(["lamp", "plug", "switch"]);
export const rooms: ReadonlySet<DeviceKind> = new Set(["thermostat", "air conditioner"]);
/** Nobody wants these to start by mistake, so somebody has to say yes first. */
export const machines: ReadonlySet<DeviceKind> = new Set([
  "washing machine",
  "dishwasher",
  "dryer",
]);

/** Whether there's anything that he can change about it. `isAllowed` only matters for what moves like blinds and has a code. */
export const canChange = (
  thing: Pick<Thing, "kind" | "part" | "slides">,
  node: Node,
  isAllowed: boolean,
  level: HowCareful = "careful",
): boolean => {
  const { at, has, takes } = partOf(node, thing.part);
  if (lights.has(thing.kind)) return at("6/0") !== undefined;
  if (rooms.has(thing.kind)) return at("513/28") !== undefined || at("6/0") !== undefined;
  if (machines.has(thing.kind))
    return [0, 1, 2, 3].some((its) => takes(96, its)) || programsOf(node, thing.part).length > 0;
  if (thing.kind === "vacuum") return modesOf(node, thing.part, 84).length > 0;
  if (thing.kind === "tv") return at("6/0") !== undefined;
  if (thing.kind === "lock") {
    const unlock = has(257, 4096) || takes(257, 39) ? 39 : 1;
    return isFree(level, "doors") && (takes(257, 0) || takes(257, unlock));
  }
  // A Shelly is only here once somebody has allowed it. With a code, people can allow what moves like blinds, and nothing else that opens a door.
  const isShelly = typeof node.node_id === "string";
  if (thing.slides) return takes(258, 0) && (isShelly || isAllowed);
  return thing.kind === "opener" && isShelly;
};

const colorNumber = (value: number) => Math.min(65_279, Math.round(value * 65_536));
/** From red, green and blue to the two numbers with which lamps know colors. */
const colorOf = (hex: string) => {
  const parts = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex)?.slice(1);
  if (!parts) return undefined;
  const [r, g, b] = parts.map((part) => {
    const its = parseInt(part, 16) / 255;
    return its > 0.04045 ? ((its + 0.055) / 1.055) ** 2.4 : its / 12.92;
  }) as [number, number, number];
  const x = r * 0.4124 + g * 0.3576 + b * 0.1805;
  const y = r * 0.2126 + g * 0.7152 + b * 0.0722;
  const all = x + y + r * 0.0193 + g * 0.1192 + b * 0.9505;
  return all > 0 ? { colorX: colorNumber(x / all), colorY: colorNumber(y / all) } : undefined;
};

const between = (value: number, least: number, most: number) =>
  Math.min(most, Math.max(least, value));
const atOnce = { transitionTime: 0, optionsMask: 1, optionsOverride: 1 };

/** Whether something with a switch goes on or off with this wish. To dim it to 0 switches it off, also a plug. */
export const powerOf = ({ isOn, brightness }: Wish): boolean | undefined => {
  if (isOn === false || brightness === 0) return false;
  return isOn === undefined && brightness === undefined ? undefined : true;
};

const planForLight = (wish: Wish, { at, has, number }: Part, kind: DeviceKind): Plan => {
  const { isOn, brightness, color, warmth } = wish;
  if ([isOn, brightness, color, warmth].every((one) => one === undefined))
    return { why: `for a ${kind}, isOn says what` };
  if (powerOf(wish) === false) return { steps: [command(6, "Off")] };
  const canDim = at("8/0") !== undefined;
  const missing: string[] = [];
  const steps = [
    brightness !== undefined && canDim
      ? command(8, "MoveToLevelWithOnOff", {
          ...atOnce,
          level: Math.round(between(brightness, 1, 100) * 2.54),
        })
      : command(6, "On"),
  ];
  if (brightness !== undefined && !canDim) missing.push("can't be dimmed");
  if (color !== undefined) {
    const its = colorOf(color);
    // The AI knows the number of every color. So it tries again, and nobody has to tell it.
    if (!its) return { why: `${color} isn't written as #rrggbb. Call it again with the number` };
    if (has(768, 8)) steps.push(command(768, "MoveToColor", { ...atOnce, ...its }));
    else missing.push("has no colors");
  }
  if (warmth !== undefined) {
    const [coldest, warmest] = [number("768/16395") || 153, number("768/16396") || 500];
    if (has(768, 16))
      steps.push(
        command(768, "MoveToColorTemperature", {
          ...atOnce,
          colorTemperatureMireds: Math.round(between(1_000_000 / warmth, coldest, warmest)),
        }),
      );
    else missing.push("has only one white");
  }
  if (!missing.length) return { steps };
  // Nobody who wants it blue wants it on in white.
  const isUseless = isOn === undefined && brightness === undefined && steps.length === 1;
  return isUseless
    ? { why: `it ${missing.join(" and ")}` }
    : { steps, note: `it's on, but ${missing.join(" and ")}` };
};

/**
 * What somebody could regret only moves if they mean exactly that. "Turn everything off" doesn't mean the blinds, because somebody can stand on the
 * balcony. So each of these needs a call of its own. A sentence in the description of the tool wasn't enough for any of them.
 */
const itsOwnCall = (whose: string, how: string, otherwise: string) =>
  `did the user name ${whose} in their last sentence? Then call this again right now, ${how}. If not, ${otherwise}`;
const blindsAlone = itsOwnCall(
  "the blinds",
  "for them alone, with open",
  "they stay as they are, because they aren't a part of everything",
);
const heatingAlone = itsOwnCall(
  "the heating",
  "for it alone",
  "it stays as it is, because it isn't a part of everything, and a home without it gets cold",
);
const openerAlone = (how: string) =>
  itsOwnCall(
    "this door",
    `for it alone, with ${how}`,
    "it stays as it is, because it isn't a part of everything",
  );
const keepsRunning = itsOwnCall(
  "this one",
  "for it alone",
  "it stays on, because it has to run all the time",
);
/** Why this one doesn't move together with the others. Nothing if it may. */
export const whyAlone = (
  { isLikeBlinds, kind, node, whole }: Pick<Thing, "isLikeBlinds" | "kind" | "node" | "whole">,
  all: readonly Pick<Thing, "kind">[],
  wish: Wish,
  level: HowCareful = "careful",
): string | undefined => {
  const { isOn } = wish;
  const isMixed = all.some((one) => one.kind !== kind);
  if (kind === "opener" && isMixed && !isFree(level, "unnamedDoors"))
    return openerAlone(isLikeBlinds ? "open" : "do: press");
  if (kind === "lock" && isMixed && !isFree(level, "unnamedDoors"))
    return openerAlone("do: lock or unlock");
  if (kind === "blinds" && isMixed && isOn !== undefined) return blindsAlone;
  // With a code, `isRisky` is stricter.
  const isAllowed = typeof node === "string" && (kind === "plug" || kind === "switch");
  if (
    isAllowed &&
    powerOf(wish) === false &&
    all.length > 1 &&
    hasToRun(whole) &&
    !isFree(level, "staysOn")
  )
    return keepsRunning;
  return kind === "thermostat" && isMixed && isOn === false && !isFree(level, "staysOn")
    ? heatingAlone
    : undefined;
};
/**
 * Whether the freezer or the router can go off with it. For a Shelly that somebody explicitly allowed on the page, they have read there that
 * "Turn everything off" means it, too. For one with a code, or an untouched Shelly that's only on at "relaxed", nobody has. So a person has to mean it,
 * and his AI can't decide that even when it's the sole target.
 */
export const isRisky = (
  { isUnclear, kind, node, whole }: Pick<Thing, "isUnclear" | "kind" | "node" | "whole">,
  isOn?: boolean,
  isAllowed = typeof node === "string",
) =>
  !isAllowed &&
  (kind === "plug" || kind === "switch") &&
  (isUnclear || (isOn !== true && hasToRun(whole)));
/** `again` is how his AI makes the call once somebody has answered. */
export const leftAlone = (
  whole: string,
  isWantedOn: boolean,
  again = "Once they've answered, call this again for it, with theirAnswer",
) => {
  const [is, danger, wish] = isWantedOn ? ["off", "a heater", "on"] : ["on", "the freezer", "off"];
  const reason = hasToRun(whole)
    ? "it has to run all the time"
    : `its name doesn't say what hangs on it, and that can be ${danger}`;
  return `it's still ${is}, because ${reason}. Tell the user that, and ask whether it should go ${wish}, too. ${again}`;
};
/** Without that, his AI only said "I couldn't turn it off" after a yes, and nobody could ever switch it off like that. */
export const askedUnclearly = (name: string, isWantedOn: boolean) =>
  `it's still ${isWantedOn ? "off" : "on"}, because the user hasn't heard a question that was only about this. Ask them once more right now, with the name in the question, such as "Should I turn ${name} ${isWantedOn ? "on" : "off"}?" Once they've answered, make this call again`;
/**
 * Why such a one doesn't move. Nothing if it may: somebody has named it in their own words, or has heard the question about it to its end, and their words
 * are a yes. When somebody talked into "The lights are off" with "Yes, thanks!", his AI alone took that for a yes in 16 of 16. With a field for the answer,
 * it can also hand over a no. Without one, it switched the plug off in 1 of 22.
 */
export const whyLeft = (
  { name, whole }: Pick<Thing, "name" | "whole">,
  isOn: boolean,
  isNamed: boolean,
  /** Whether he has asked at all, and whether that was clearly about this one. */
  { isAsked, isClear }: { readonly isAsked: boolean; readonly isClear: boolean },
  answer: unknown,
): { readonly why: string; readonly asks: boolean } | undefined => {
  if (answer === "no")
    return { why: "they said no, so it stays as it is. Tell them that", asks: false };
  if (isNamed) return undefined;
  if (!isAsked) return { why: leftAlone(whole, isOn), asks: true };
  if (!isClear) return { why: askedUnclearly(name, isOn), asks: true };
  if (answer === "yes") return undefined;
  if (answer === "unclear")
    return {
      why: "it isn't clear whether they want that, so it stays as it is. Ask them again",
      asks: true,
    };
  return {
    why: "nothing has happened yet, because theirAnswer is missing. The user has just answered, so don't ask them again. Make the same call right now, with theirAnswer: yes, no or unclear",
    asks: false,
  };
};

const planForBlinds = ({ isOn, open, do: what }: Wish, { has }: Part): Plan => {
  if (what === "stop") return { steps: [command(258, "StopMotion")] };
  if (open === undefined)
    return { why: isOn === undefined ? "for blinds, open says how far" : blindsAlone };
  if (open >= 100) return { steps: [command(258, "UpOrOpen")] };
  if (open <= 0) return { steps: [command(258, "DownOrClose")] };
  if (!has(258, 4)) return { why: "it only opens and closes all the way" };
  const liftPercent100thsValue = Math.round(100 - open) * 100;
  return { steps: [command(258, "GoToLiftPercentage", { liftPercent100thsValue })] };
};

const [off, automatic, cooling, heating] = [0, 1, 3, 4];
const modeNumbers = { auto: automatic, cool: cooling, heat: heating };

/** A thermostat, or an air conditioner. It names itself how warm and how cold it can go. */
const planForRoom = (
  { isOn, temperature, mode }: Wish,
  { at, has, number }: Part,
  kind: DeviceKind,
): Plan => {
  if ([isOn, temperature, mode].every((one) => one === undefined))
    return { why: `for a ${kind}, temperature says how warm` };
  // An air conditioner has a switch of its own.
  const hasSwitch = at("6/0") !== undefined;
  if (isOn === false) return { steps: [hasSwitch ? command(6, "Off") : write("513/28", off)] };
  const steps: Step[] = hasSwitch ? [command(6, "On")] : [];
  if (at("513/28") === undefined)
    return temperature === undefined && !mode ? { steps } : { why: "it only goes on and off" };
  const [heats, cools] = [has(513, 1), has(513, 2)];
  if (mode === "heat" && !heats) return { why: "it can't heat" };
  if (mode === "cool" && !cools) return { why: "it can't cool" };
  if (mode === "auto" && !has(513, 32)) return { why: "it can't choose by itself" };
  const wanted = temperature === undefined ? undefined : Math.round(temperature * 100);
  const [now, feels] = [number("513/28"), number("513/0")];
  const isTooWarm = feels !== undefined && feels > (wanted ?? number("513/17") ?? feels);
  const isTooCold = feels !== undefined && feels < (wanted ?? number("513/18") ?? feels);
  // If nobody says whether to heat or to cool, the room does. In between, it's what people have the device for.
  const fits =
    !cools || (heats && (isTooCold || (kind === "thermostat" && !isTooWarm))) ? heating : cooling;
  const keeps = wanted === undefined ? now !== off : [automatic, cooling, heating].includes(now!);
  const next = mode ? modeNumbers[mode] : keeps && now !== undefined ? now : fits;
  // Also when it's the same as now. Somebody may have switched it off a moment ago, and it hasn't told yet.
  steps.push(write("513/28", next));
  if (wanted !== undefined) {
    const goals = [
      // Where it aims to, the limits that people have set, those of the device, and those of the standard.
      ...(next === cooling
        ? []
        : [{ goal: 18, least: [21, 3], most: [22, 4], usual: [700, 3_000], by: 0 }]),
      ...(next === heating
        ? []
        : [
            {
              goal: 17,
              least: [23, 5],
              most: [24, 6],
              usual: [1_600, 3_200],
              // In between, it neither heats nor cools.
              by: next === automatic ? (number("513/25") ?? 25) * 10 : 0,
            },
          ]),
    ];
    for (const { by, goal, least, most, usual } of goals) {
      const limit = (paths: readonly number[], otherwise: number) =>
        paths.map((path) => number(`513/${path}`)).find((one) => one !== undefined) ?? otherwise;
      const [from, to] = [limit(least, usual[0]!), limit(most, usual[1]!)];
      if (wanted < from || wanted > to)
        return { why: `it only goes from ${from / 100} to ${to / 100} degrees` };
      steps.push(write(`513/${goal}`, Math.min(to, wanted + by)));
    }
  }
  return { steps };
};

const named = <T extends { readonly name: string }>(all: readonly T[], name: string) =>
  all.find((one) => one.name.toLowerCase() === name.toLowerCase());
const listed = (all: readonly { readonly name: string }[]) =>
  all.length ? `, only ${all.map(({ name }) => name).join(", ")}` : "";

const programSteps = (program: string | undefined, node: Node, part: number): Plan => {
  if (program === undefined) return { steps: [] };
  const all = programsOf(node, part);
  const its = named(all, program);
  if (!its)
    return {
      why: `it has no program ${program}${listed(all)}. If one of them fits, call it again with that one`,
    };
  // Some machines refuse the program that's set already.
  const isSet = node.attributes[`${part}/${its.cluster}/1`] === its.number;
  return {
    steps: isSet ? [] : [command(its.cluster, "ChangeToMode", { newMode: its.number })],
  };
};

const planForMachine = ({ do: what, program }: Wish, node: Node, part: number): Plan => {
  const first = programSteps(program, node, part);
  if ("why" in first) return first;
  if (what === "dock" || (!what && !program)) return { why: "for a machine, do says what" };
  if (!what) return first;
  const { number, takes } = partOf(node, part);
  const [isRunning, isPaused] = [number("96/4") === 1, number("96/4") === 2];
  if (what === "start" && isRunning) return { why: "it's running already" };
  if ((what === "stop" || what === "pause") && !isRunning && !isPaused)
    return { why: "it isn't running" };
  // Whoever says "start" to a machine that waits wants it to go on.
  const its = what === "start" && isPaused ? "resume" : what;
  const all = ["Pause", "Stop", "Start", "Resume"];
  const wanted = all.findIndex((name) => name.toLowerCase() === its);
  return takes(96, wanted)
    ? { steps: [...first.steps, command(96, all[wanted]!)] }
    : { why: `nobody can ${what} it from here` };
};

const [cleans, rests] = [0x4001, 0x4000];
const planForVacuum = (
  { do: what, program, rooms: where = [] }: Wish,
  node: Node,
  part: number,
): Plan => {
  const { at, takes } = partOf(node, part);
  const first = programSteps(program, node, part);
  if ("why" in first) return first;
  const steps = [...first.steps];
  const last = what ?? (where.length ? "start" : undefined);
  if (!last) return steps.length ? { steps } : { why: "for a vacuum, do says what" };
  const [isRunning, isPaused] = [at("97/4") === 1, at("97/4") === 2];
  // Whoever says "start" to one that waits wants it to go on where it was. With a room, they want that one.
  const goesOn = isPaused && !where.length && takes(97, 3);
  if (last === "start" && !goesOn) {
    if (isRunning && !where.length && !steps.length) return { why: "it's running already" };
    const areas = areasOf(node, part);
    const chosen = where.map((name) => ({ name, its: named(areas, name) }));
    const strange = chosen.find(({ its }) => !its);
    if (strange) return { why: `it knows no room ${strange.name}${listed(areas)}` };
    const newAreas = chosen.map(({ its }) => its!.number);
    // Without a room it's everywhere, and not only where it was the last time.
    const before = (at("336/2") ?? []) as readonly number[];
    if (newAreas.length || before.length) steps.push(command(336, "SelectAreas", { newAreas }));
  }
  const modeFor = (tag: number) =>
    modesOf(node, part, 84).find(({ tags }) => tags.includes(tag))?.number;
  const goInto = (tag: number) => {
    const newMode = modeFor(tag);
    return newMode === undefined ? undefined : command(84, "ChangeToMode", { newMode });
  };
  const its: ByWord<Step | undefined> = {
    start: goesOn ? command(97, "Resume") : goInto(cleans),
    resume: takes(97, 3) ? command(97, "Resume") : goInto(cleans),
    pause: takes(97, 0) ? command(97, "Pause") : undefined,
    stop: goInto(rests),
    dock: takes(97, 128) ? command(97, "GoHome") : goInto(rests),
  };
  const step = its[last];
  return step ? { steps: [...steps, step] } : { why: `nobody can ${last} it from here` };
};

/** If the door was open already, a press shuts it. So "The garage is open" would only be a guess. */
const planForOpener = ({ do: what }: Wish, node: Node, part: number): Plan =>
  what === "press"
    ? {
        steps: [command(6, goesOff(node, part) ? "On" : "Toggle")],
        note: "pressed. Nobody knows from here whether that opens or shuts it, so say only that you've pressed it",
      }
    : { why: "one can only press it. If the user wants that, call this again with do: press" };

/** It says itself how far it's open, so "open" and "shut" are two different things here. */
const planForSlidingDoor = (wish: Wish, part: Part): Plan =>
  wish.open === undefined && wish.do !== "stop"
    ? {
        why: "for this door, open says it: 100 opens it, and 0 shuts it. If the user wants that, call this again with it",
      }
    : planForBlinds(wish, part);

/** Door lock commands need a Matter timed interaction, and some locks refuse remote moves or want a PIN. */
const planForLock = ({ do: what }: Wish, { at, has, takes }: Part): Plan => {
  if (what !== "lock" && what !== "unlock")
    return {
      why: "for a lock, do says what: lock or unlock. If the user wants that, call this again with it",
    };
  if (at("257/51") === true)
    return { why: "it needs a PIN from afar, and Boopler doesn't have one" };
  if (at("257/2") === false || at("257/37") === 2 || at("257/37") === 3)
    return { why: "it doesn't allow locking or unlocking from afar right now" };
  const unbolt = has(257, 4096) || takes(257, 39);
  const [id, name] =
    what === "lock" ? [0, "LockDoor"] : unbolt ? [39, "UnboltDoor"] : [1, "UnlockDoor"];
  if (!takes(257, id)) return { why: `nobody can ${what} it from here` };
  return { steps: [command(257, name, {}, { timed_request_timeout_ms: 10_000 })] };
};

/** How to do what somebody wants with one thing. */
export const planFor = (thing: Thing, node: Node, wish: Wish): Plan => {
  const { kind, part } = thing;
  const its = partOf(node, part);
  if (lights.has(kind)) return planForLight(wish, its, kind);
  if (rooms.has(kind)) return planForRoom(wish, its, kind);
  if (machines.has(kind)) return planForMachine(wish, node, part);
  if (kind === "blinds") return planForBlinds(wish, its);
  if (kind === "lock") return planForLock(wish, its);
  if (kind === "opener")
    return thing.isLikeBlinds ? planForSlidingDoor(wish, its) : planForOpener(wish, node, part);
  if (kind === "vacuum") return planForVacuum(wish, node, part);
  if (kind === "tv") return planForTv(wish, node, thing);
  return { why: "he may only look at it" };
};

const vacuumTroubles: Readonly<Record<number, string>> = {
  0x40: "it doesn't find its dock",
  0x41: "it's stuck",
  0x42: "its dust bin is missing",
  0x43: "its dust bin is full",
  0x44: "its water tank is empty",
  0x45: "its water tank is missing",
  0x46: "its water tank is open",
  0x47: "its mop is missing",
  0x48: "its battery is too low",
};

/** Why a device didn't do it, from what it answered. 0 means that it does it, and no answer means that, too. */
export const refusalOf = (answer: unknown, { kind }: Thing): string | undefined => {
  const all = (Array.isArray(answer) ? answer[0] : answer) as
    | {
        readonly commandResponseState?: Readonly<Record<string, unknown>>;
        readonly status?: number;
        readonly statusText?: string;
        readonly Status?: number;
      }
    | null
    | undefined;
  const its = all?.commandResponseState;
  const code = Number(its?.errorStateId ?? its?.errorStateID ?? all?.status ?? all?.Status ?? 0);
  if (!code) return undefined;
  if (kind === "vacuum" && vacuumTroubles[code]) return vacuumTroubles[code];
  if (its && code === 1)
    return machines.has(kind)
      ? `it can't start from here. Somebody has to close its door and press the button for the remote start on the ${kind} itself first`
      : "it can't start right now";
  return "it can't do that right now";
};
