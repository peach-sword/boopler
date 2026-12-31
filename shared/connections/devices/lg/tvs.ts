import { createSocket } from "node:dgram";
import { join } from "node:path";

import { homeAddresses } from "../../../adding/address.ts";
import { readPrivateJson, writePrivateJson } from "../../../private-file.ts";
import { Explained, NoAnswer, type Asking, type Node } from "../program.ts";
import { tidy } from "../things.ts";
import { findTvs, type FoundTv, type MadeUp } from "./find.ts";
import {
  answerMs,
  Forgotten,
  NoWay,
  openTalk,
  TvError,
  whoIs,
  type Door,
  type Talk,
} from "./talk.ts";

type Named = { readonly id: string; readonly name: string };
/** What he keeps about a TV. With the key, one can only do what the TV has asked people about. */
type Kept = Door & {
  readonly key: string;
  // Its own numbers in the network, one for the cable and one for Wi-Fi. They wake it up.
  readonly wakes: readonly string[];
  // An input also has the app that shows it.
  readonly inputs: readonly (Named & { readonly app?: string })[];
  readonly apps: readonly Named[];
  readonly channels: readonly (Named & { readonly number: string })[];
  // The TV has forgotten him, so he doesn't try it again until somebody allows it.
  readonly isForgotten?: boolean;
};
type Now = {
  readonly isOn: boolean;
  readonly volume?: number;
  readonly isMuted?: boolean;
  readonly app?: string;
};
type Payload = Readonly<Record<string, unknown>>;

export type TvsOptions = {
  // Only for the check and for trying it out: these TVs, and none of the real ones.
  readonly madeUp?: readonly MadeUp[] | undefined;
  readonly wakeMs?: number;
  readonly searchAgainMs?: number;
};

const quietMs = 5 * 60_000;
const usualWakeMs = 20_000;
const usualWakePort = 9;
const usualSearchAgainMs = 60_000;

const listOf = (value: unknown) => (Array.isArray(value) ? (value as readonly Payload[]) : []);
const textOf = (value: unknown) => (typeof value === "string" ? value : "");
const named = (value: Payload, name: unknown): readonly Named[] => {
  const its = { id: textOf(value.id), name: tidy(name) };
  return its.id && its.name ? [its] : [];
};

const listMs = 15_000;
/** Where the TV tells what it can show, and how to wake it up. */
const lists: Readonly<Record<string, (answer: Payload) => Partial<Kept>>> = {
  "tv/getExternalInputList": ({ devices }) => ({
    inputs: listOf(devices).flatMap((one) =>
      named(one, one.label).map((its) => ({ ...its, app: textOf(one.appId) })),
    ),
  }),
  "com.webos.applicationManager/listLaunchPoints": ({ launchPoints }) => ({
    apps: listOf(launchPoints).flatMap((one) => named(one, one.title)),
  }),
  "tv/getChannelList": ({ channelList }) => ({
    channels: listOf(channelList).flatMap((one) =>
      named({ id: one.channelId }, one.channelName).map((its) => ({
        ...its,
        number: textOf(one.channelNumber),
      })),
    ),
  }),
  "com.webos.service.connectionmanager/getinfo": ({ wiredInfo, wifiInfo }) => ({
    wakes: [wiredInfo, wifiInfo].flatMap((one) => {
      const its = textOf((one as Payload | undefined)?.macAddress).replaceAll(/[^\da-f]/gi, "");
      return its.length === 12 ? [its] : [];
    }),
  }),
};

/** What it's doing right now. Some also answer in standby, and say so. Only old ones don't know that, but then they show nothing. */
const standby = /power off|suspend|active standby/i;
const nowOf = async (talk: Talk): Promise<Now> => {
  let hasAnswered = false;
  const get = async (uri: string): Promise<Payload> => {
    try {
      const answer = await talk.request(uri, undefined, answerMs);
      hasAnswered = true;
      return answer;
    } catch (error) {
      hasAnswered ||= error instanceof TvError;
      return {};
    }
  };
  const [{ processing, state }, { appId: app }, sound] = await Promise.all([
    get("com.webos.service.tvpower/power/getPowerState"),
    get("com.webos.applicationManager/getForegroundAppInfo"),
    get("audio/getVolume"),
  ]);
  if (!hasAnswered) {
    // It fell asleep without a word. The next request tries a new line, and that takes less time.
    talk.close();
    throw new NoAnswer("the TV is asleep");
  }
  // On its way there, it still calls itself "Active".
  const isOff =
    typeof state === "string" ? standby.test(`${state} ${textOf(processing)}`) : app === "";
  // Newer TVs have it one level deeper.
  const its = (sound.volumeStatus ?? sound) as Payload;
  const isMuted = its.muteStatus ?? its.muted ?? its.mute;
  // With a sound bar, for example, many can only make it louder or quieter.
  const output = textOf(its.soundOutput);
  const canSet =
    output.startsWith("tv_") ||
    (output !== "external_speaker" && (its.volumeSyncable ?? its.supportvolume) !== false);
  const isKnown = typeof its.volume === "number" && its.volume >= 0;
  return {
    isOn: !isOff,
    ...(typeof app === "string" ? { app } : {}),
    ...(isKnown && canSet ? { volume: its.volume as number } : {}),
    ...(typeof isMuted === "boolean" ? { isMuted } : {}),
  };
};

const stepMs = 100;
const [screen, sound] = [1, 2];
/**
 * The TV in the words of the standard, as if it had a code: a screen, and how loud it is. So the same plan and the same rule count for it, see
 * `plans.ts`. Its apps are inputs, too, because for people it's all the same. Instead of numbers, all of them have the names that the TV gives them, so
 * a new app doesn't move the others.
 */
const nodeOf = (id: string, { apps, channels, inputs }: Kept, now: Now): Node => {
  const shows = [...inputs, ...apps.filter((one) => !inputs.some(({ app }) => app === one.id))];
  const front = shows.find((one) => now.app === ("app" in one ? one.app : one.id));
  return {
    node_id: id,
    available: true,
    attributes: {
      [`${screen}/29/0`]: [{ 0: 0x28 }],
      [`${screen}/6/0`]: now.isOn,
      [`${screen}/1286/65529`]: [0, 1, 2],
      [`${screen}/1287/0`]: shows.map((one) => ({ 0: one.id, 2: one.name })),
      [`${screen}/1287/1`]: front?.id ?? null,
      [`${screen}/1284/0`]: channels.map((one) => ({ 0: one.id, 2: one.name, 5: one.number })),
      [`${sound}/29/0`]: [{ 0: 0x22 }],
      [`${sound}/6/0`]: now.isMuted === undefined ? null : !now.isMuted,
      [`${sound}/8/0`]: now.volume === undefined ? null : Math.round(now.volume * 2.54),
    },
  };
};

/** Each request in the words of the standard, with the TV's own ones for it. */
const translated: Readonly<
  Record<string, (talk: Talk, payload: Payload, kept: Kept) => Promise<unknown>>
> = {
  [`${screen}/6/Off`]: async (talk) => {
    // Some also listen in standby, and there the same request would turn them on.
    if (!(await nowOf(talk)).isOn) return;
    // Some hang up before they have answered, and some never answer.
    await talk.request("system/turnOff", undefined, answerMs).catch((error: unknown) => {
      if (!(error instanceof NoAnswer)) throw error;
    });
  },
  [`${screen}/1286/Play`]: (talk) => talk.request("media.controls/play"),
  [`${screen}/1286/Pause`]: (talk) => talk.request("media.controls/pause"),
  [`${screen}/1286/Stop`]: (talk) => talk.request("media.controls/stop"),
  [`${screen}/1287/SelectInput`]: (talk, { index }, { inputs }) =>
    inputs.some(({ id }) => id === index)
      ? talk.request("tv/switchInput", { inputId: index })
      : talk.request("system.launcher/launch", { id: index }),
  [`${screen}/1284/ChangeChannelByNumber`]: (talk, { majorNumber }) =>
    talk.request("tv/openChannel", { channelId: majorNumber }),
  [`${sound}/6/On`]: (talk) => talk.request("audio/setMute", { mute: false }),
  [`${sound}/6/Off`]: (talk) => talk.request("audio/setMute", { mute: true }),
  [`${sound}/8/MoveToLevel`]: (talk, { level }) =>
    talk.request("audio/setVolume", { volume: Math.round(Number(level) / 2.54) }),
  // One after the other. A sound bar misses some of them if they come too fast.
  [`${sound}/8/Step`]: async (talk, { stepMode, stepSize }) => {
    const steps = Math.round(Number(stepSize) / 2.54);
    for (let step = 0; step < steps; step += 1) {
      if (step) await Bun.sleep(stepMs);
      await talk.request(stepMode === 0 ? "audio/volumeUp" : "audio/volumeDown");
    }
  },
};

/** Six times nothing, and then sixteen times its own number. A TV in standby only listens for that. */
const wakeWith = (own: string) => Buffer.from(`${"ff".repeat(6)}${own.repeat(16)}`, "hex");
/** To everybody at home, because a TV in standby has no address. */
const everybody = () => [
  "255.255.255.255",
  ...homeAddresses().map((own) => own.replace(/\d+$/, "255")),
];
const sendWake = (owns: readonly string[], hosts: readonly string[], port: number) =>
  new Promise<void>((resolve) => {
    const socket = createSocket("udp4");
    // Without a network, nobody can wake it up. Then he says that it didn't go on.
    socket.on("error", () => resolve());
    socket.bind(0, () => {
      socket.setBroadcast(true);
      const packets = owns.flatMap((own) => hosts.map((to) => ({ packet: wakeWith(own), to })));
      let left = packets.length;
      const sent = () => {
        if ((left -= 1) === 0) socket.close(() => resolve());
      };
      for (const { packet, to } of packets) socket.send(packet, port, to, sent);
    });
  });

const signalOf = (signal: AbortSignal | undefined, ms: number | undefined) =>
  AbortSignal.any([
    ...(signal ? [signal] : []),
    ...(ms === undefined ? [] : [AbortSignal.timeout(ms)]),
  ]);

/** LG's TVs that people have said yes on. He only talks to one when somebody wants something from it. */
export const openTvs = async ({
  folder,
  log,
  madeUp,
  onNews = () => undefined,
  searchAgainMs = usualSearchAgainMs,
  wakeMs = usualWakeMs,
}: TvsOptions & {
  readonly folder: string;
  // A TV has forgotten him.
  readonly onNews?: () => void;
  readonly log: (event: string, fields: Readonly<Record<string, unknown>>) => void;
}) => {
  const file = join(folder, "tvs.json");
  const kept = new Map(
    Object.entries(((await readPrivateJson(file))?.tvs ?? {}) as Readonly<Record<string, Kept>>),
  );
  // What each one did when he last asked.
  const nows = new Map<string, Now>();
  const nodeNow = (id: string): Node | undefined => {
    const its = kept.get(id);
    return its && nodeOf(id, its, nows.get(id) ?? { isOn: false });
  };
  const lines = new Map<string, Promise<Talk>>();
  const quiet = new Map<string, ReturnType<typeof setTimeout>>();
  const searched = new Map<string, number>();
  const searching = new Set<string>();
  let saving: Promise<unknown> = Promise.resolve();
  const save = () => {
    const mine = saving.then(() =>
      writePrivateJson(file, { version: 1, tvs: Object.fromEntries(kept) }),
    );
    saving = mine.catch(() => undefined);
    return mine;
  };
  const change = async (id: string, more: Partial<Kept>) => {
    const its = kept.get(id);
    if (!its || JSON.stringify({ ...its, ...more }) === JSON.stringify(its)) return;
    kept.set(id, { ...its, ...more });
    await save().catch(() => log("tv-not-saved", {}));
  };

  const forget = (id: string, line: Promise<Talk>) => {
    if (lines.get(id) === line) lines.delete(id);
  };
  const letGo = (id: string) => {
    clearTimeout(quiet.get(id));
    const line = lines.get(id);
    lines.delete(id);
    void line?.then(({ close }) => close()).catch(() => undefined);
  };
  /**
   * After a new start of the router, a TV can have another address. If it's off, nobody finds it, and that's fine. So he doesn't search for it all the
   * time.
   */
  const searchFor = async (id: string, mayKnock = false) => {
    if (searching.has(id) || Date.now() - (searched.get(id) ?? 0) < searchAgainMs) return;
    searching.add(id);
    const all = await findTvs(new AbortController().signal, { madeUp, mayKnock, only: id }).catch(
      () => [],
    );
    searching.delete(id);
    searched.set(id, Date.now());
    const host = all.find((one) => one.id === id)?.host;
    if (host) await change(id, { host });
  };
  /**
   * New apps and channels count from now on. Nobody waits for that, because a TV can have a thousand of them. Whatever it doesn't tell stays as it
   * was.
   */
  const learn = (id: string, talk: Talk) => {
    for (const [uri, read] of Object.entries(lists))
      talk.request(uri, undefined, listMs).then(
        (answer) => change(id, read(answer)),
        () => undefined,
      );
  };
  /** The open line to it, or a new one. */
  const lineTo = async (id: string): Promise<Talk> => {
    const its = kept.get(id);
    if (!its) throw new NoAnswer("nobody knows this TV");
    if (its.isForgotten) throw new Forgotten();
    clearTimeout(quiet.get(id));
    const timer = setTimeout(() => letGo(id), quietMs);
    timer.unref();
    quiet.set(id, timer);
    const open = lines.get(id);
    if (open) return open;
    const line = openTalk({ door: its, id, key: its.key })
      .then(({ key, talk }) => {
        void talk.ended.then(() => forget(id, line));
        // The TV may give him a new one.
        void change(id, { key });
        learn(id, talk);
        return talk;
      })
      .catch(async (error: unknown) => {
        // It says that it's the TV, but with another certificate. Only a new yes can say that this is right.
        if (error instanceof NoWay && (await whoIs(its)) === id) throw new Forgotten();
        throw error;
      });
    lines.set(id, line);
    line.catch((error: unknown) => {
      forget(id, line);
      if (error instanceof NoAnswer) void searchFor(id);
      if (!(error instanceof Forgotten)) return;
      log("tv-has-forgotten-him", {});
      void change(id, { isForgotten: true });
      onNews();
    });
    return line;
  };
  /** A TV that nobody reaches is off. That's what it nearly always means, and people see it anyway. */
  const look = async (id: string) => {
    const now = await lineTo(id)
      .then(nowOf)
      .catch((error: unknown): Now => {
        if (error instanceof NoAnswer) return { isOn: false };
        throw error;
      });
    nows.set(id, now);
    return now;
  };
  const wake = async (id: string, signal: AbortSignal | undefined) => {
    if ((await look(id)).isOn) return;
    const its = kept.get(id);
    if (!its?.wakes.length) throw new Explained("nobody can turn it on from here");
    const port = madeUp?.find((one) => one.port === its.port)?.wakePort;
    const hosts = port ? [its.host] : [its.host, ...everybody()];
    const end = Date.now() + wakeMs;
    let hasSearched = false;
    while (Date.now() < end) {
      signal?.throwIfAborted();
      await sendWake(its.wakes, hosts, port ?? usualWakePort);
      await Bun.sleep(700);
      if ((await look(id)).isOn) return;
      if (hasSearched || Date.now() < end - wakeMs / 2) continue;
      // It may be on already, with another address. So he looks for it everywhere, but only once.
      hasSearched = true;
      searched.delete(id);
      void searchFor(id, true);
    }
    throw new Explained(
      'it didn\'t go on. Its own settings have to allow that: "Turn on via Wi-Fi" under General, Mobile TV On, or on newer ones "Wake on LAN" under Support, IP control settings',
    );
  };

  return {
    find: (signal: AbortSignal, only?: string) => findTvs(signal, { madeUp, mayKnock: true, only }),
    node: nodeNow,
    hasForgotten: (id: string) => kept.get(id)?.isForgotten === true,
    /** The same requests as for a device with a code. */
    ask: async (what: string, args: object, { ms, signal }: Asking = {}): Promise<unknown> => {
      const {
        attribute_path,
        cluster_id,
        command_name,
        endpoint_id,
        node_id,
        payload = {},
      } = args as Readonly<Record<string, unknown>>;
      const id = String(node_id);
      if (what === "read_attribute") {
        await Promise.race([
          look(id),
          new Promise<never>((_resolve, reject) =>
            signalOf(signal, ms).addEventListener("abort", () =>
              reject(
                signal?.aborted ? signal.reason : new NoAnswer("the TV didn't answer in time"),
              ),
            ),
          ),
        ]);
        const paths = [attribute_path].flat().map(String);
        return Object.fromEntries(
          Object.entries(nodeNow(id)?.attributes ?? {}).filter(([path]) => paths.includes(path)),
        );
      }
      const request = `${String(endpoint_id)}/${String(cluster_id)}/${String(command_name)}`;
      if (request === `${screen}/6/On`) return wake(id, signal);
      const its = translated[request];
      const tv = kept.get(id);
      if (what !== "device_command" || !its || !tv) throw new Explained("it can't do that");
      const line = lineTo(id).catch((error: unknown) => {
        // What nobody reaches is off. That's likely, but nobody knows it.
        const isOff = error instanceof NoAnswer && request === `${screen}/6/Off`;
        throw isOff ? new Explained("it doesn't answer, so it's most likely off already") : error;
      });
      await its(await line, payload as Payload, tv);
      return undefined;
    },
    /** Asks the people in front of it. Once they've said yes, he may use it, also after a restart. */
    add: async ({ host, id, port }: FoundTv, onQuestion: () => void, signal: AbortSignal) => {
      const door = { host, ...(port === undefined ? {} : { port }) };
      const { certificate, key, talk } = await openTalk({ door, id, onQuestion, signal });
      const its: Kept = {
        ...door,
        certificate,
        key,
        wakes: [],
        inputs: [],
        apps: [],
        channels: [],
      };
      letGo(id);
      kept.set(id, its);
      nows.set(id, { isOn: true });
      if (talk.isOpen()) {
        const line = Promise.resolve(talk);
        lines.set(id, line);
        void talk.ended.then(() => forget(id, line));
      }
      learn(id, talk);
      await save();
      log("tv-added", {});
    },
    remove: async (id: string) => {
      letGo(id);
      nows.delete(id);
      if (kept.delete(id)) await save();
    },
    close: async () => {
      for (const id of lines.keys()) letGo(id);
      await saving;
    },
  };
};
export type Tvs = Awaited<ReturnType<typeof openTvs>>;
