import { join } from "node:path";

import { readPrivateJson, writePrivateJson } from "../../../private-file.ts";
import { isFree, type ReadHowCareful } from "../../how-careful.ts";
import type { Item } from "../../types.ts";
import { knock } from "../neighbours.ts";
import { Explained, NoAnswer, type Asking, type Node } from "../program.ts";
import { kindFor, openerType, tidy } from "../things.ts";
import { findShellys, type MadeUp } from "./find.ts";
import {
  colorAt,
  newRequest,
  nowOf,
  oldRequest,
  partsOf,
  valuesOf,
  type Now,
  type Order,
  type Part,
  type Values,
} from "./parts.ts";
import { askOld, openLine, Silent, whoIs, type Line, type Place, type Who } from "./talk.ts";

/** All of them together are one connection, and this is its address. Each part of one is something like `shelly:A8032AB636EC/switch:0`. */
export const shellyHome = "shelly:";
const nodeAt = (id: string, { at }: Pick<Part, "at">) => `${shellyHome}${id}/${at}`;
const partAt = (node: string) => {
  const [, id = "", at = ""] = /^shelly:([\dA-F]{12})\/(.+)$/.exec(node) ?? [];
  return { id, at };
};

/** What he keeps about a Shelly. There's no key or password in it. */
type Kept = {
  readonly place: Place;
  readonly isOld: boolean;
  readonly model: string;
  readonly name: string;
  readonly parts: readonly Part[];
  // What people have typed in here, and what he may use or not, for each part.
  readonly names?: Readonly<Record<string, string>>;
  readonly uses?: Readonly<Record<string, boolean>>;
  /** The doors that he may open, each with its names here and in Shelly's app when somebody allowed that, or `false` once switched off. */
  readonly doors?: Readonly<Record<string, readonly [here: string, there: string] | false>>;
};
type Found = { readonly id: string; readonly its: Kept; readonly status: Values };
/** By name, and those without one come last. */
const inOrder = ({ id: one, its }: Found, { id: other, its: others }: Found) => {
  const [name, otherName] = [its, others].map((each) => each.parts[0]?.name || each.name);
  if (name && otherName) return name.localeCompare(otherName);
  return name ? -1 : otherName ? 1 : one.localeCompare(other);
};
/** All that a search has found. Nothing of it is in the list yet. */
export type FoundShellys = { readonly all: readonly Found[]; readonly locked: number };

export type ShellysOptions = {
  // Only for the check and for trying it out: these, and none of the real ones.
  readonly madeUp?: MadeUp | undefined;
  readonly searchMs?: number;
  readonly searchAgainMs?: number;
};

/** A new line takes a moment, so it stays open while somebody is at it. */
const quietMs = 60_000;
const usualSearchAgainMs = 60_000;
/** New names from Shelly's app count from now on, but nobody has to ask for them all the time. */
const learnAgainMs = 10 * 60_000;
/** Nobody goes from home to a friend's within a few seconds. */
const staysMs = 5_000;
/** It can be behind three walls. */
const knockMs = 1_500;

/** What people look for first. */
const kindsInOrder: readonly string[] = ["lamp", "blinds", "switch", "plug", "opener"];

const mireds = (kelvin: number) => Math.round(1_000_000 / kelvin);
const typeOf = ({ colors, dims, kind, whites }: Part) => {
  if (kind === "lamp") return colors ? 0x010d : whites ? 0x010c : dims ? 0x0101 : 0x0100;
  return { plug: 0x010a, switch: 0x010f, blinds: 0x0202, opener: openerType }[kind];
};
/**
 * A part in the words of the standard, as if it had a code. So the same plan and the same rule count for it, see `plans.ts`. What the Shelly hasn't
 * told yet is `null`.
 */
const nodeOf = (node: string, part: Part, now: Now): Node => {
  const { colors, dims, kind, whites } = part;
  const { brightness, isOn = null, open, stopsAnywhere, watts } = now;
  const how =
    kind === "blinds"
      ? {
          "1/258/14": open === undefined ? null : (100 - open) * 100,
          "1/258/65529": [0, 1, 2],
          "1/258/65532": stopsAnywhere ? 5 : 1,
        }
      : {
          "1/6/0": isOn,
          ...(dims
            ? { "1/8/0": brightness === undefined ? null : Math.round(brightness * 2.54) }
            : {}),
          "1/768/65532": (colors ? 8 : 0) + (whites ? 16 : 0),
          ...(whites ? { "1/768/16395": mireds(whites[1]), "1/768/16396": mireds(whites[0]) } : {}),
        };
  return {
    node_id: node,
    available: true,
    attributes: {
      "1/29/0": [{ 0: typeOf(part) }],
      ...how,
      ...(watts === undefined ? {} : { "1/144/8": watts * 1_000 }),
    },
  };
};

/** Each request in the words of the standard, and what it means for a Shelly. */
const orders: Readonly<Record<string, (how: Values) => Order>> = {
  "6/On": () => ({ isOn: true }),
  "6/Off": () => ({ isOn: false }),
  "6/Toggle": () => ({ isPressed: true }),
  "8/MoveToLevelWithOnOff": ({ level }) => ({
    isOn: true,
    brightness: Math.round(Number(level) / 2.54),
  }),
  "768/MoveToColor": ({ colorX, colorY }) => ({
    isOn: true,
    color: colorAt(Number(colorX) / 65_536, Number(colorY) / 65_536),
  }),
  "768/MoveToColorTemperature": ({ colorTemperatureMireds: its }) => ({
    isOn: true,
    white: Math.round(1_000_000 / Number(its)),
  }),
  "258/UpOrOpen": () => ({ move: "open" }),
  "258/DownOrClose": () => ({ move: "close" }),
  "258/StopMotion": () => ({ move: "stop" }),
  "258/GoToLiftPercentage": ({ liftPercent100thsValue: closed }) => ({
    open: 100 - Math.round(Number(closed) / 100),
  }),
};

/** What a Shelly says about itself, over its line, or without one for an old one. */
const statusOf = ({ place }: Pick<Kept, "place">, line: Line | undefined) =>
  line ? line.ask("Shelly.GetStatus") : askOld(place, "status");
const aboutOf = async (
  { isOld, model, place }: Pick<Kept, "isOld" | "model" | "place">,
  line: Line | undefined,
) => {
  const settings = await (line ? line.ask("Shelly.GetConfig") : askOld(place, "settings"));
  const status = await statusOf({ place }, line);
  const name = isOld ? settings.name : valuesOf(valuesOf(settings.sys).device).name;
  return { status, its: { name: tidy(name), parts: partsOf(isOld, model, settings, status) } };
};

/** Everything about a new one. Some have nothing in them that he can use, such as a thermometer. */
const meet = async (who: Who): Promise<readonly Found[]> => {
  const { id, isLocked, isOld, model, place } = who;
  if (isLocked) return [];
  const line = isOld ? undefined : await openLine(who);
  try {
    const { its, status } = await aboutOf(who, line);
    return its.parts.length ? [{ id, status, its: { place, isOld, model, ...its } }] : [];
  } finally {
    line?.close();
  }
};

/** All Shellys of a home. He only talks to one when somebody wants something from it, or looks at the list of them. */
export const openShellys = async ({
  folder,
  hasCode,
  howCareful = () => "careful",
  log,
  madeUp,
  onNews = () => undefined,
  searchAgainMs = usualSearchAgainMs,
  searchMs,
}: ShellysOptions & {
  readonly folder: string;
  // Whether somebody has added the same one with its code. Then it's in the list of devices already.
  readonly hasCode: (id: string) => boolean;
  readonly howCareful?: ReadHowCareful;
  // Something about them can be new.
  readonly onNews?: () => void;
  readonly log: (event: string, fields: Readonly<Record<string, unknown>>) => void;
}) => {
  const file = join(folder, "shellys.json");
  const saved = await readPrivateJson(file);
  const kept = new Map(Object.entries((saved?.shellys ?? {}) as Readonly<Record<string, Kept>>));
  // How many have a password. Nobody can use them, but people wonder where they are.
  let locked = Number(saved?.locked ?? 0);
  const nows = new Map<string, Now>();
  const lines = new Map<string, Promise<Line>>();
  const quiet = new Map<string, ReturnType<typeof setTimeout>>();
  const looking = new Map<string, Promise<void>>();
  const learnedAt = new Map<string, number>();
  const seenAt = new Map<string, number>();
  const away = new Set<string>();
  let searching: Promise<unknown> | undefined;
  let searchedAt = -Infinity;
  let saving: Promise<unknown> = Promise.resolve();
  const save = () => {
    const mine = saving.then(() =>
      writePrivateJson(file, { version: 1, locked, shellys: Object.fromEntries(kept) }),
    );
    saving = mine.catch(() => undefined);
    return mine;
  };
  const change = async (id: string, more: Partial<Kept>) => {
    const its = kept.get(id);
    if (!its || JSON.stringify({ ...its, ...more }) === JSON.stringify(its)) return;
    kept.set(id, { ...its, ...more });
    onNews();
    await save().catch(() => log("shellys-not-saved", {}));
  };
  const isSeen = (id: string) => Date.now() - (seenAt.get(id) ?? -Infinity) < staysMs;
  const known = (id: string) => {
    const its = kept.get(id);
    if (!its) throw new Explained("it isn't there any more");
    return its;
  };

  const letGo = (id: string) => {
    clearTimeout(quiet.get(id));
    const line = lines.get(id);
    lines.delete(id);
    void line?.then(({ close }) => close()).catch(() => undefined);
  };
  const lineTo = (id: string, place: Place): Promise<Line> => {
    clearTimeout(quiet.get(id));
    const timer = setTimeout(() => letGo(id), quietMs);
    timer.unref();
    quiet.set(id, timer);
    const open = lines.get(id);
    if (open) return open;
    const line = openLine({ id, place });
    lines.set(id, line);
    const forget = () => {
      if (lines.get(id) === line) lines.delete(id);
    };
    line.then(({ ended }) => void ended.then(forget), forget);
    return line;
  };
  /**
   * How he talks to it: over a line, or without one for an old one. Somebody else can have its address by now, also another Shelly, such as at a
   * friend's. So he always makes sure who's there.
   */
  const reach = async (id: string): Promise<Line | undefined> => {
    const { isOld, place } = known(id);
    if (lines.has(id)) return lineTo(id, place);
    if (isSeen(id)) return undefined;
    const { host, isEncrypted, port = isEncrypted ? 443 : 80 } = place;
    if (!(await knock(host, port, knockMs))) throw new NoAnswer("nobody is there");
    if (!isOld) return lineTo(id, place);
    if ((await whoIs(place))?.id !== id) throw new NoAnswer("somebody else is there");
    seenAt.set(id, Date.now());
    return undefined;
  };
  /** After a new start of the router, all of them can have other addresses. Most say their new one within a moment. */
  const hasMoved = async (id: string) => {
    const { place } = known(id);
    if (!searching && Date.now() - searchedAt >= searchAgainMs)
      searching = findShellys(new AbortController().signal, {
        madeUp,
        onFound: (who) => void change(who.id, { place: who.place }),
        searchMs,
      })
        .catch(() => undefined)
        .finally(() => {
          searching = undefined;
          searchedAt = Date.now();
        });
    const isSearching = () => searching !== undefined;
    while (isSearching() && kept.get(id)?.place === place) await Bun.sleep(20);
    return kept.get(id)?.place !== place;
  };
  const find = async (id: string) => {
    try {
      return await reach(id);
    } catch (error) {
      if (!(error instanceof NoAnswer)) throw error;
      if (await hasMoved(id)) return reach(id);
      throw error;
    }
  };
  /**
   * Does something with it. Some hang up in the middle of an answer. And a line can be dead without a sign, for example after the computer slept.
   * Whatever he wants from a Shelly is the same the second time, so he makes sure again where it is, and tries it once more.
   */
  const use = async <T>(id: string, work: (line: Line | undefined) => Promise<T>): Promise<T> => {
    let isReached = false;
    const once = async () => {
      const line = await find(id);
      isReached = true;
      return work(line);
    };
    const isSure = !lines.has(id) && !isSeen(id);
    try {
      const its = await once().catch((error: unknown) => {
        // He has just looked, and it was there. So it won't say more the second time.
        const isHopeless = !isReached || (isSure && error instanceof Silent);
        if (isHopeless || !(error instanceof NoAnswer)) throw error;
        letGo(id);
        seenAt.delete(id);
        return once();
      });
      away.delete(id);
      return its;
    } catch (error) {
      if (!(error instanceof NoAnswer)) throw error;
      away.add(id);
      // If he hasn't found it, nothing has happened, and he can say so.
      throw isReached ? error : new Explained("can't be reached right now");
    }
  };

  const isOnNow = (id: string, part: Part) => {
    const { isMoving, isOn = isMoving } = nows.get(nodeAt(id, part)) ?? {};
    return isOn;
  };
  /** All that the page shows of it. How much power it takes changes all the time, and isn't there. */
  const seenOf = (id: string) =>
    [away.has(id), ...(kept.get(id)?.parts ?? []).map((part) => isOnNow(id, part))].join();
  const lookAt = async (id: string) => {
    const before = seenOf(id);
    try {
      const status = await use(id, (line) => statusOf(known(id), line));
      const { isOld, parts } = known(id);
      for (const part of parts) nows.set(nodeAt(id, part), nowOf(isOld, part, status));
    } finally {
      if (seenOf(id) !== before) onNews();
    }
    if (Date.now() - (learnedAt.get(id) ?? 0) < learnAgainMs) return;
    learnedAt.set(id, Date.now());
    // Its name can be new, or it moves blinds now instead of two lamps. Nobody waits for that.
    void use(id, (line) => aboutOf(known(id), line))
      .then(({ its }) => change(id, its))
      .catch(() => undefined);
  };
  /** Several parts of one can be asked at the same time, and one answer is enough for all of them. */
  const look = (id: string) => {
    const mine = looking.get(id) ?? lookAt(id).finally(() => looking.delete(id));
    looking.set(id, mine);
    return mine;
  };

  const nameOf = (
    id: string,
    { name, names, parts }: Kept,
    part: Part,
  ): Pick<Item, "hasNoName" | "name"> => {
    const own = names?.[part.at] || part.name;
    if (own) return { name: own };
    // With these four, people find it in Shelly's app.
    const whole = name || `Shelly ${id.slice(-4)}`;
    const isOne = parts.length === 1;
    return {
      name: isOne ? whole : `${whole} ${parts.indexOf(part) + 1}`,
      // A number only says where it is, and nobody knows what hangs on it.
      ...(name && isOne ? {} : { hasNoName: true }),
    };
  };
  const doorNames = (id: string, its: Kept, part: Part) =>
    [nameOf(id, its, part).name, nameOf(id, { ...its, names: {} }, part).name] as const;
  const mayOpen = (id: string, its: Kept, part: Part) => {
    const door = its.doors?.[part.at];
    if (door === false) return false;
    return isFree(howCareful(), "doors") || Bun.deepEquals(door, doorNames(id, its, part));
  };
  const allItems = (): readonly Item[] => {
    const level = howCareful();
    return [...kept].flatMap(([id, its]) =>
      hasCode(id)
        ? []
        : its.parts.map((part): Item => {
            const isOn = isOnNow(id, part);
            const called = nameOf(id, its, part);
            const kind = kindFor(part.kind, called.name);
            // The freezer, the router or the boiler can hang on everything else, and what says that it moves blinds can be a garage door.
            const isDelicate = kind !== "lamp";
            return {
              id: nodeAt(id, part),
              ...called,
              kind,
              isUsed:
                kind === "opener"
                  ? mayOpen(id, its, part)
                  : (its.uses?.[part.at] ?? (!isDelicate || isFree(level, "delicate"))),
              ...(isDelicate ? { isDelicate } : {}),
              ...(isOn === undefined ? {} : { isOn }),
            };
          }),
    );
  };
  const items = () =>
    allItems().toSorted(
      (one, other) => kindsInOrder.indexOf(one.kind) - kindsInOrder.indexOf(other.kind),
    );

  return {
    /** Looks for all of them that he can use. */
    find: async (signal: AbortSignal): Promise<FoundShellys> => {
      const found = await findShellys(signal, { madeUp, mayKnock: true, searchMs });
      const all = await Promise.all(found.map((who) => meet(who).catch(() => [])));
      signal.throwIfAborted();
      return { all: all.flat(), locked: found.filter(({ isLocked }) => isLocked).length };
    },
    /** From now on, they're in the list, and stay in this place. What people have set for one before stays, too. */
    keep: async (found: FoundShellys) => {
      for (const { id, its, status } of found.all.toSorted(inOrder)) {
        letGo(id);
        kept.set(id, { ...kept.get(id), ...its });
        for (const part of its.parts) nows.set(nodeAt(id, part), nowOf(its.isOld, part, status));
        learnedAt.set(id, Date.now());
        away.delete(id);
      }
      locked = found.locked;
      log("shellys-found", { shellys: found.all.length, locked });
      await save();
    },
    /** Everything in them, for the page. */
    items,
    locked: () => locked,
    /** Whether somebody explicitly allowed this Shelly part on the page (rather than the level allowing it). */
    isAllowed: (node: string) => {
      const { at, id } = partAt(node);
      return kept.get(id)?.uses?.[at] === true;
    },
    node: (node: string): Node | undefined => {
      const { at, id } = partAt(node);
      const part = kept.get(id)?.parts.find((one) => one.at === at);
      return part && nodeOf(node, part, nows.get(node) ?? {});
    },
    /** The same requests as for a device with a code. */
    ask: async (what: string, args: object, { ms, signal }: Asking = {}): Promise<unknown> => {
      const { cluster_id, command_name, node_id, payload } = args as Values;
      const node = String(node_id);
      const { at, id } = partAt(node);
      const part = known(id).parts.find((one) => one.at === at);
      if (!part) throw new Explained("it isn't there any more");
      if (what === "read_attribute") {
        const limits = [signal, ms === undefined ? undefined : AbortSignal.timeout(ms)];
        const limit = AbortSignal.any(limits.filter((one) => one !== undefined));
        const { promise: over, reject } = Promise.withResolvers<never>();
        limit.addEventListener("abort", () =>
          reject(signal?.aborted ? signal.reason : new NoAnswer("it didn't answer in time")),
        );
        await Promise.race([look(id), over]);
        return nodeOf(node, part, nows.get(node) ?? {}).attributes;
      }
      const order = orders[`${String(cluster_id)}/${String(command_name)}`];
      if (what !== "device_command" || !order) throw new Explained("it can't do that");
      const its = order(valuesOf(payload));
      const tell = (line: Line | undefined) => {
        signal?.throwIfAborted();
        return line
          ? line.ask(...newRequest(at, its))
          : askOld(known(id).place, ...oldRequest(part, its));
      };
      if (!("isPressed" in its) && part.kind !== "opener") return void (await use(id, tell));
      // To press twice isn't the same as once: the second time stops the door, or shuts it again. So he first makes sure that somebody is there, and then
      // says it only once.
      await use(id, (line) => statusOf(known(id), line));
      await tell(await find(id));
      return undefined;
    },
    /** Asks all of them, while somebody looks at the list. */
    look: async () => {
      await Promise.all([...kept.keys()].map((id) => look(id).catch(() => undefined)));
    },
    /** Whether any of them has answered the last time. */
    isThere: () => !kept.size || [...kept.keys()].some((id) => !away.has(id)),
    /** What people call one of them, and whether he may use it. With an empty name, it has its own one again. */
    set: async (node: string, { isUsed, name }: { isUsed?: boolean; name?: string }) => {
      const { at, id } = partAt(node);
      const its = kept.get(id);
      if (!its) return;
      const { [at]: _before, ...others } = its.names ?? {};
      const own = tidy(name);
      const names = name === undefined ? its.names : own ? { ...others, [at]: own } : others;
      const part = its.parts.find((one) => one.at === at);
      const doorIn = (now: Kept) => {
        const called = part && doorNames(id, now, part);
        return called && kindFor(part.kind, called[0]) === "opener" ? called : undefined;
      };
      const [door, wasDoor] = [doorIn({ ...its, ...(names ? { names } : {}) }), doorIn(its)];
      const { [at]: savedDoor, ...doors } = its.doors ?? {};
      // Whoever calls their door something else here still means the same one. A yes for blinds is none for a door,
      // and renaming a door never writes the current level into its switch.
      const nextDoor: readonly [string, string] | false | undefined =
        door === undefined
          ? undefined
          : isUsed === true
            ? door
            : isUsed === false
              ? false
              : savedDoor === false
                ? false
                : wasDoor !== undefined && Bun.deepEquals(savedDoor, wasDoor)
                  ? door
                  : wasDoor === undefined && its.uses?.[at] === false
                    ? false
                    : undefined;
      await change(id, {
        ...(names ? { names } : {}),
        ...(isUsed === undefined || door ? {} : { uses: { ...its.uses, [at]: isUsed } }),
        ...(its.doors || nextDoor !== undefined
          ? { doors: nextDoor === undefined ? doors : { ...doors, [at]: nextDoor } }
          : {}),
      });
    },
    forget: async () => {
      for (const id of kept.keys()) letGo(id);
      kept.clear();
      nows.clear();
      away.clear();
      locked = 0;
      await save();
    },
    close: async () => {
      for (const id of lines.keys()) letGo(id);
      await saving;
    },
  };
};
export type Shellys = Awaited<ReturnType<typeof openShellys>>;
