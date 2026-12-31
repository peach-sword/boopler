import { createSocket } from "node:dgram";

import { homeAddresses } from "../../../adding/address.ts";
import { knock, neighbours } from "../neighbours.ts";
import { tidy } from "../things.ts";
import { usualPort, whoIs, type Place } from "./talk.ts";

/** One of LG's TVs that's on right now. */
export type FoundTv = Place & {
  readonly id: string;
  readonly name: string;
  // Its type, such as "OLED55C1". It tells two of them apart that nobody has given a name.
  readonly model?: string;
};
/** A TV that doesn't exist, on this computer alone: where it listens. See `stand-in.ts`. */
export type MadeUp = {
  readonly findPort: number;
  readonly port: number;
  readonly wakePort: number;
};

/** Where they are when somebody tries it out. */
export const madeUpTvs: readonly MadeUp[] = [
  { findPort: 21_900, port: 23_001, wakePort: 20_009 },
  { findPort: 21_901, port: 23_002, wakePort: 20_010 },
];

// What LG's TVs listen to. It's in LG's own code: https://github.com/ConnectSDK/Connect-SDK-Android-Core
const secondScreen = "urn:lge-com:service:webos-second-screen:1";
const everybody = { address: "239.255.255.250", port: 1_900 };
const searchMs = 2_500;
const againMs = [0, 400, 1_000];
/** Whoever hears the question has a second to answer. After that, he knocks. */
const knockAfterMs = 1_300;
const nameMs = 1_500;
const longestPage = 65_536;

const question = [
  "M-SEARCH * HTTP/1.1",
  `HOST: ${everybody.address}:${everybody.port}`,
  'MAN: "ssdp:discover"',
  "MX: 1",
  `ST: ${secondScreen}`,
  "",
  "",
].join("\r\n");

const headersOf = (text: string) =>
  new Map(
    text.split("\r\n").flatMap((line): [string, string][] => {
      const at = line.indexOf(":");
      return at < 1 ? [] : [[line.slice(0, at).trim().toLowerCase(), line.slice(at + 1).trim()]];
    }),
  );

type Name = Pick<FoundTv, "name" | "model">;
const noName: Name = { name: "TV" };
/** As it comes, a TV is called "[LG] webOS TV OLED55C1". Nobody says that. */
const spoken = (name: string): Name => {
  const own = tidy(name.replace(/^\[LG\]\s*/i, ""));
  const [isUsual, model] = /^webos tv\b\s*(.*)$/i.exec(own) ?? [];
  if (isUsual === undefined) return own ? { name: own } : noName;
  return model ? { ...noName, model } : noName;
};

/** The TV says its name on a small page, and only its own one counts. */
const nameAt = async (location: string | undefined, host: string, signal: AbortSignal) => {
  const page = URL.parse(location ?? "");
  if (page?.protocol !== "http:" || page.hostname !== host) return noName;
  const answer = await fetch(page, {
    redirect: "error",
    signal: AbortSignal.any([signal, AbortSignal.timeout(nameMs)]),
  }).catch(() => undefined);
  let text = "";
  const words = new TextDecoder();
  try {
    for await (const part of answer?.body ?? []) {
      text += words.decode(part, { stream: true });
      if (text.length > longestPage) break;
    }
  } catch {
    // What's there may be enough.
  }
  const [, name = ""] = /<friendlyName>([^<]*)<\/friendlyName>/i.exec(text) ?? [];
  return spoken(name.replaceAll("&amp;", "&").replaceAll("&apos;", "'").replaceAll("&quot;", '"'));
};

export type Search = {
  // Only for the check and for trying it out: these, instead of everybody at home.
  readonly madeUp?: readonly MadeUp[] | undefined;
  // The one that counts. Once it's there, the search is over.
  readonly only?: string | undefined;
  /**
   * A firewall such as `ufw` drops the answers to a question that went to everybody. So if nobody answers, he tries where TVs
   * listen, at each address at home. Only do that right after a click or a wish, because it looks like a stranger who tries all doors.
   */
  readonly mayKnock?: boolean;
};

/** Asks the home network which of LG's TVs are there. One that's off doesn't answer. */
export const findTvs = async (
  signal: AbortSignal,
  { madeUp, mayKnock = false, only }: Search = {},
): Promise<readonly FoundTv[]> => {
  const found: FoundTv[] = [];
  const visits = new Map<string, Promise<void>>();
  const locations = new Map<string, string>();
  /** Anybody could answer that they're a TV by LG. So he goes there and asks. */
  const visit = (place: Place, wantsName = Promise.resolve()) => {
    const door = `${place.host}:${place.port ?? usualPort}`;
    if (visits.has(door)) return;
    const work = async () => {
      const [id] = await Promise.all([whoIs(place), wantsName]);
      if (!id || found.some((one) => one.id === id)) return;
      const name = await nameAt(locations.get(door), place.host, signal);
      found.push({ id, ...name, ...place });
    };
    visits.set(door, work());
  };

  // This computer can be in several networks, such as Wi-Fi and a cable. The TV is in one of them.
  const homes = madeUp ? [undefined] : homeAddresses();
  const sockets = homes.map((own) => {
    const socket = createSocket({ type: "udp4", reuseAddr: true });
    // A network that's just gone, for example. The others still answer.
    socket.on("error", () => undefined);
    socket.on("message", (message, { address: host, port: from }) => {
      const its = headersOf(message.toString());
      if (its.get("st") !== secondScreen) return;
      const port = madeUp?.find(({ findPort }) => findPort === from)?.port;
      const location = its.get("location");
      if (location) locations.set(`${host}:${port ?? usualPort}`, location);
      visit({ host, ...(port === undefined ? {} : { port }) });
    });
    const bound = new Promise<void>((resolve) =>
      socket.bind({ port: 0, ...(own ? { address: own } : {}) }, resolve),
    );
    // Otherwise, everything goes the usual way, and with a VPN that isn't the home.
    const isReady = bound.then(() => own && socket.setMulticastInterface(own));
    const ask = (address: string, port: number) =>
      void isReady
        .then(() => socket.send(question, port, address, () => undefined))
        .catch(() => undefined);
    return { ask, socket };
  });
  const askAll = () => {
    for (const { ask } of sockets)
      if (madeUp) for (const { findPort } of madeUp) ask("127.0.0.1", findPort);
      else ask(everybody.address, everybody.port);
  };
  const timers = againMs.map((ms) => setTimeout(askAll, ms));
  /** The answer to a question for one alone comes through every firewall. Without an answer, the TV only has no name. */
  const askForName = async ({ host }: Place) => {
    for (const { ask } of sockets) ask(host, everybody.port);
    await Bun.sleep(400);
  };
  const tryDoors = async () => {
    const places: readonly Place[] =
      madeUp?.map(({ port }) => ({ host: "127.0.0.1", port })) ??
      neighbours().map((host) => ({ host }));
    await Promise.all(
      places.map(async (place) => {
        if (await knock(place.host, place.port ?? usualPort))
          visit(place, madeUp ? undefined : askForName(place));
      }),
    );
    await Promise.all(visits.values());
  };

  try {
    // Nobody knows how many there are, except for made-up ones.
    const most = madeUp?.length ?? Number.POSITIVE_INFINITY;
    const isDone = () =>
      signal.aborted || found.length >= most || found.some(({ id }) => id === only);
    const began = performance.now();
    const waitUntil = async (ms: number) => {
      while (performance.now() - began < ms && !isDone()) await Bun.sleep(50);
    };
    await waitUntil(knockAfterMs);
    if (mayKnock && !visits.size && !isDone()) await tryDoors();
    else await waitUntil(searchMs);
    // Whoever has answered just now still gets a visit.
    if (!isDone()) await Promise.all(visits.values());
  } finally {
    timers.forEach(clearTimeout);
    for (const { socket } of sockets) socket.close();
  }
  signal.throwIfAborted();
  return found;
};
