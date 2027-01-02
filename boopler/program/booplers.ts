import { join } from "node:path";

import type { Newcomer } from "../../shared/adding/program.ts";
import type { DeviceSettings } from "../../shared/adding/steps.ts";
import {
  changeDevices,
  putDevice,
  readDevices,
  type DeviceList,
  type ProfilePaths,
} from "../../shared/pairing.ts";
import { presses, type Press } from "../../shared/press.ts";
import { readPrivateJson } from "../../shared/private-file.ts";
import type { Place } from "../../shared/v3-words.ts";
import { texts } from "../app/locales/texts.ts";
import {
  colors,
  limits,
  rooms,
  thinkingColors,
  type Battery,
  type Boopler,
  type Color,
  type Language,
  type Room,
  type Settings,
  type Shortcut,
  type Shortcuts,
} from "../app/state.ts";
import { createSavedFile } from "./saved-file.ts";
import { readShortcuts } from "./shortcuts.ts";

/** What's kept about each one, beside the pairing in `devices.json`. */
interface Kept {
  id: string;
  name: string;
  room: Room;
  isRoomPicked: boolean;
  color: Color;
  thinkingColor: Color;
  /** What he says he is, such as "phone" for the test app. Missing for everybody who was added before 29 December 2026. */
  model?: string | undefined;
  seenAt?: string | undefined;
  shortcuts: Shortcuts;
}

/** After so long without a connection, the page says what helps if he stays dark. */
const missingMs = 3 * 24 * 60 * 60 * 1000;

/**
 * Somebody has removed him, but he hasn't heard it yet, because he sleeps. All that's left of him is the fingerprint of his secret, so that the program knows him
 * when he comes.
 */
interface Leaving {
  credentialSha256: string;
  since: string;
}

/** Whoever hasn't come by then is lost, or somebody has made him new with his button. */
const leavingMs = 365 * 24 * 60 * 60 * 1000;

/** What only counts while the program runs. */
type Live = Pick<Boopler, "light" | "isConnected" | "battery" | "lowBatteryBlink" | "pressed">;

const isRoom = (value: unknown): value is Room => rooms.some((room) => room === value);
export const isColor = (value: unknown): value is Color =>
  typeof value === "string" && /^#[0-9a-f]{6}$/.test(value);

const isText = (value: unknown): value is string => typeof value === "string";

const firstFree = <Value>(all: readonly Value[], taken: readonly Value[]) =>
  all.find((one) => !taken.includes(one)) ?? all[taken.length % all.length]!;

/** The room that a new one gets by himself. */
const freeRoom = (others: readonly Pick<Kept, "room">[]) =>
  firstFree(
    rooms,
    others.map(({ room }) => room),
  );

function readKept(value: unknown, before: readonly Kept[]): Kept | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  let { color, id, isRoomPicked, model, name, room, seenAt, shortcuts, thinkingColor } =
    value as Record<string, unknown>;
  if (!isText(id) || !isText(name) || !isRoom(room) || !isColor(color)) return undefined;
  return {
    id,
    name,
    room,
    // Until 29 December 2026, nobody noted it.
    isRoomPicked: typeof isRoomPicked === "boolean" ? isRoomPicked : room !== freeRoom(before),
    color,
    // Whoever was added before there were two has the usual one.
    thinkingColor: isColor(thinkingColor) ? thinkingColor : thinkingColors.peach,
    ...(isText(model) ? { model } : {}),
    ...(isText(seenAt) ? { seenAt } : {}),
    shortcuts: readShortcuts(shortcuts),
  };
}

function readLeaving(value: unknown): Leaving | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  let { credentialSha256, since } = value as Record<string, unknown>;
  if (!isText(credentialSha256) || !isText(since)) return undefined;
  return Date.now() - Date.parse(since) < leavingMs ? { credentialSha256, since } : undefined;
}

const readAll = <One>(
  value: unknown,
  read: (one: unknown, before: readonly One[]) => One | undefined,
) => {
  let all: One[] = [];
  for (let one of Array.isArray(value) ? value : []) {
    let its = read(one, all);
    if (its) all.push(its);
  }
  return all;
};

/** The terminal only knows one name for him. If it's the name of a room, that's where he is, and every language has its own word. */
function called(label: string): Partial<Kept> {
  let room = rooms.find((one) =>
    Object.values(texts).some((text) => text.rooms[one].toLowerCase() === label.toLowerCase()),
  );
  return room ? { room } : { name: label };
}

/** All Booplers of this program: who they are, where they hang, and what they do right now. */
export async function openBooplers(
  paths: ProfilePaths,
  onChange: () => void,
  onProblem: (error: unknown) => void,
) {
  let file = join(paths.dir, "booplers.json");
  let saved = await readPrivateJson(file);
  let kept = readAll(saved?.booplers, readKept);
  let leaving = readAll(saved?.leaving, readLeaving);
  let live = new Map<string, Live>();
  /** The pairing as it was at the last look. */
  let onDisk: DeviceList = [];
  /** Who isn't saved yet, because the page still asks about him. He's only in here, so after a restart he's new again. */
  let undecided: DeviceList = [];
  /** Whom the page asks about, and who has come in so lately that it couldn't ask yet. */
  let asked: string | undefined;
  let justIn = new Set<string>();
  const isOpen = ({ id }: { id: string }) => id === asked || justIn.has(id);
  const paired = (): DeviceList => [...onDisk, ...undecided];
  let { done, save } = createSavedFile(
    file,
    () => ({ version: 1, booplers: kept, ...(leaving.length > 0 ? { leaving } : {}) }),
    onProblem,
  );
  // Until 28 December 2026, whoever was removed was still in here with his name.
  if (saved?.removed) save();

  function begin(id: string, from: Partial<Kept> = {}): Kept {
    return {
      name: "",
      room: freeRoom(kept),
      isRoomPicked: from.room !== undefined,
      color: colors.green,
      thinkingColor: thinkingColors.peach,
      shortcuts: {},
      ...from,
      id,
    };
  }

  /** One after the other, because each one reads the list and then changes it. */
  let last: Promise<unknown> = Promise.resolve();
  function inTurn<Result>(job: () => Promise<Result>) {
    let mine = last.then(job);
    last = mine.catch(() => undefined);
    return mine;
  }

  const read = () =>
    inTurn(async () => {
      onDisk = await readDevices(paths);
      return paired();
    });

  /** The pairing decides who is there. A command on the terminal can change it, too. */
  async function follow() {
    await read();
    let devices = paired();
    let isKnown = (id: string) => kept.some((one) => one.id === id);
    let isPaired = ({ id }: Kept) => devices.some((device) => device.id === id);
    if (kept.every(isPaired) && devices.every(({ id }) => isKnown(id))) return;
    kept = kept.filter(isPaired);
    for (let { id, label } of devices) if (!isKnown(id)) kept = [...kept, begin(id, called(label))];
    save();
    onChange();
  }

  const find = (id: string) => kept.find((one) => one.id === id);
  const liveOf = (id: string): Live => live.get(id) ?? { light: "off", isConnected: false };
  /** Only a real one can hang in its chip's loader during a failed update. */
  const isMissing = ({ id, model, seenAt }: Kept) =>
    model !== undefined &&
    model !== "phone" &&
    seenAt !== undefined &&
    !liveOf(id).isConnected &&
    Date.now() - Date.parse(seenAt) > missingMs;

  function change(
    id: string,
    { color, name, room, thinkingColor }: Partial<Omit<Kept, "id" | "seenAt">>,
  ) {
    if (!find(id)) return false;
    let next = {
      ...(name === undefined
        ? {}
        : { name: name.trim().replaceAll(/\s+/g, " ").slice(0, limits.name) }),
      ...(isRoom(room) ? { room, isRoomPicked: true } : {}),
      ...(isColor(color) ? { color } : {}),
      ...(isColor(thinkingColor) ? { thinkingColor } : {}),
    };
    kept = kept.map((one) => (one.id === id ? { ...one, ...next } : one));
    onChange();
    save();
    return true;
  }

  await follow();

  return {
    list: (): Boopler[] =>
      kept.map((one) => ({
        id: one.id,
        name: one.name,
        room: one.room,
        isRoomPicked: one.isRoomPicked,
        color: one.color,
        thinkingColor: one.thinkingColor,
        seenAt: one.seenAt,
        shortcuts: one.shortcuts,
        isMissing: isMissing(one),
        ...liveOf(one.id),
      })),
    paired,
    read,
    follow,
    change,

    shortcut: (id: string, press: Press): Shortcut | undefined => find(id)?.shortcuts[press],
    /** What somebody puts on a press. Nothing takes it off. */
    setShortcut(id: string, press: Press, shortcut: Shortcut | undefined) {
      if (!find(id)) return false;
      kept = kept.map((one) => {
        if (one.id !== id) return one;
        let { [press]: _before, ...others } = one.shortcuts;
        return { ...one, shortcuts: shortcut ? { ...others, [press]: shortcut } : others };
      });
      onChange();
      save();
      return true;
    },

    /** Somebody pressed him while adding one. He's a new one every time, because his number is printed on his back and proves nothing. */
    async add({ credentialSha256, model, number }: Newcomer) {
      // He isn't saved yet. But if the list can't be written, he has to hear it now, so that he tries again.
      await inTurn(() => changeDevices(paths, (devices) => ({ devices, result: undefined })));
      let { result: one } = putDevice(paired(), {
        // Only the commands on the terminal show it.
        label: `${model.replaceAll(/[^A-Za-z0-9 _-]/g, "")} ${number.slice(-4)}`
          .trim()
          .slice(0, 32),
        credentialSha256,
        pairedAt: new Date().toISOString(),
      });
      justIn.add(one.id);
      undecided = [...undecided, one];
      kept = [...kept, begin(one.id, { model })];
      onChange();
      save();
      return one.id;
    },

    /** Saves everybody but this one, because the page still asks about him. It never asks about somebody who's saved. */
    async saveAllBut(id: string | undefined) {
      asked = id;
      if (id !== undefined) justIn.delete(id);
      if (undecided.every(isOpen)) return;
      await inTurn(async () => {
        // Somebody may have answered while the others had their turn.
        let decided = undecided.filter((one) => !isOpen(one));
        if (decided.length === 0) return;
        onDisk = await changeDevices(paths, (devices) => {
          let next = [...devices, ...decided];
          return { devices: next, result: next };
        });
        undecided = undecided.filter((one) => !decided.includes(one));
      });
    },

    /** With isGoodbye, he still has to hear it. That's noted before he's off the list, so nothing in between can lose it. */
    async remove(id: string, isGoodbye = false) {
      let him = paired().find((one) => one.id === id);
      if (!him || !find(id)) return false;
      let { credentialSha256 } = him;
      const isOther = (one: { id: string }) => one.id !== id;
      const forgetNote = () => {
        leaving = leaving.filter((one) => one.credentialSha256 !== credentialSha256);
      };
      forgetNote();
      if (isGoodbye) {
        leaving = [...leaving, { credentialSha256, since: new Date().toISOString() }];
        save();
        await done();
      }
      try {
        await inTurn(async () => {
          if (onDisk.some((one) => !isOther(one)))
            onDisk = await changeDevices(paths, (devices) => {
              let next = devices.filter(isOther);
              return { devices: next, result: next };
            });
          undecided = undecided.filter(isOther);
          justIn.delete(id);
        });
      } catch (error) {
        // He's still here, so there's nothing for him to hear.
        forgetNote();
        save();
        throw error;
      }
      kept = kept.filter(isOther);
      live.delete(id);
      onChange();
      save();
      return true;
    },

    isLeaving: (credentialSha256: string) =>
      leaving.some((one) => one.credentialSha256 === credentialSha256),
    /** He's gone. False if nobody has removed him here. */
    left(credentialSha256: string) {
      let rest = leaving.filter((one) => one.credentialSha256 !== credentialSha256);
      if (rest.length === leaving.length) return false;
      leaving = rest;
      save();
      return true;
    },

    /** What he does right now. */
    note(id: string, now: Partial<Live>) {
      let before = liveOf(id);
      let next = { ...before, ...now };
      if (Object.keys(now).every((key) => before[key as keyof Live] === next[key as keyof Live]))
        return;
      live.set(id, next);
      if (now.isConnected !== undefined) {
        let seenAt = new Date().toISOString();
        kept = kept.map((one) => (one.id === id ? { ...one, seenAt } : one));
        // Only once he's gone, because the start of a conversation has enough to write.
        if (!now.isConnected) save();
      }
      onChange();
    },

    /**
     * What his AI hears about where he is, and how full his battery is. If nobody knows that, it hears so. When nobody told it anything,
     * the local AI said in 3 of 20 tries that he has no battery.
     */
    placeOf(id: string): Place | undefined {
      let one = find(id);
      if (!one) return undefined;
      let { isRoomPicked, name, room } = one;
      // In the middle of a sentence, English writes it small.
      let words = { en: texts.en.rooms[room].toLowerCase(), de: texts.de.rooms[room] };
      return {
        ...(isRoomPicked ? { room: words } : {}),
        ...(name ? { name } : {}),
        battery: liveOf(id).battery ?? {},
      };
    },

    /** What he has to be told, because he has no screen. */
    settingsOf(id: string, settings: Settings, language: Language): DeviceSettings | undefined {
      let one = find(id);
      return (
        one && {
          // Without a name of his own, he's called like his room, on the page as well.
          name: one.name || texts[language].rooms[one.room],
          color: one.color,
          thinkingColor: one.thinkingColor,
          offAfterSeconds: settings.offAfterSeconds,
          quieterDb: settings.quieterDb,
          shortcuts: presses.filter((press) => one.shortcuts[press]),
        }
      );
    },

    /** Resolves once everything is on the disk. */
    async saved() {
      await last;
      await done();
    },
  };
}

export type Booplers = Awaited<ReturnType<typeof openBooplers>>;
export type { Battery };
