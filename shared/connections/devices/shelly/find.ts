import { createSocket } from "node:dgram";

import { homeAddresses } from "../../../adding/address.ts";
import { isPrivateAddress } from "../../../listener.ts";
import { knock, neighbours } from "../neighbours.ts";
import { whoIs, type Place, type Who } from "./talk.ts";

/** Shellys that don't exist, on this computer alone: where each one listens, and where they hear a search. See `stand-in.ts`. */
export type MadeUp = { readonly findPort: number; readonly ports: readonly number[] };

/** Where they are when somebody tries it out. */
export const madeUpShellys: MadeUp = {
  findPort: 21_950,
  ports: Array.from({ length: 11 }, (_, at) => 21_951 + at),
};

const [usualPort, safePort] = [80, 443];
/** Everything at home that has a name says it here (RFC 6762). A firewall such as `ufw` lets that through. */
const everybody = { address: "224.0.0.251", port: 5_353 };
/** Old ones only have themselves in the first list, together with every printer at home. */
const lists = ["_http._tcp.local", "_shelly._tcp.local"];
const usualSearchMs = 2_500;
const againMs = [0, 400, 1_000];
const longestName = 128;

const types = { address: 1, list: 12, service: 33 };
const question = Buffer.concat([
  Buffer.from([0, 0, 0, 0, 0, lists.length, 0, 0, 0, 0, 0, 0]),
  ...lists.flatMap((list) => [
    ...list.split(".").flatMap((part) => [Buffer.from([part.length]), Buffer.from(part)]),
    Buffer.from([0, 0, types.list, 0, 1]),
  ]),
]);

/** The name at this place, and where the next thing begins. A name can go on at an earlier place. */
const nameAt = (message: Buffer, start: number) => {
  const parts: string[] = [];
  let at = start;
  let next: number | undefined;
  for (let step = 0; step < longestName; step += 1) {
    const length = message.readUInt8(at);
    if (length >= 0xc0) {
      next ??= at + 2;
      at = message.readUInt16BE(at) & 0x3fff;
      continue;
    }
    if (length === 0) return { name: parts.join(".").toLowerCase(), next: next ?? at + 1 };
    parts.push(message.toString("utf8", at + 1, at + 1 + length));
    at += 1 + length;
  }
  throw new Error("this name never ends");
};

const isShelly = (name: string) => name.startsWith("shelly") || name.endsWith(lists[1]!);
const placeAt = (host: string, port: number): Place => ({
  host,
  ...(port === safePort ? { isEncrypted: true } : port === usualPort ? {} : { port }),
});
/** Where the Shellys are that an answer tells about. Everything else at home answers, too, such as printers and TVs. */
export const placesIn = (message: Buffer, from: string): readonly Place[] => {
  if (!(message.readUInt16BE(2) & 0x8000)) return [];
  const [questions = 0, ...answers] = [4, 6, 8, 10].map((at) => message.readUInt16BE(at));
  const hosts = new Map<string, string>();
  const names = new Set<string>();
  const services: { readonly name: string; readonly port: number; readonly host: string }[] = [];
  let at = 12;
  for (let count = 0; count < questions; count += 1) at = nameAt(message, at).next + 4;
  for (let count = answers.reduce((all, one) => all + one, 0); count > 0; count -= 1) {
    const { name, next } = nameAt(message, at);
    const [type, length] = [0, 8].map((after) => message.readUInt16BE(next + after)) as [
      number,
      number,
    ];
    const data = next + 10;
    if (type === types.address) hosts.set(name, [...message.subarray(data, data + 4)].join("."));
    if (type === types.list) names.add(nameAt(message, data).name);
    if (type === types.service)
      services.push({
        name,
        port: message.readUInt16BE(data + 4),
        host: nameAt(message, data + 6).name,
      });
    at = data + length;
  }
  const its = services.filter(({ name }) => isShelly(name));
  // Without an address, it's whoever has answered. A router can pass it on for somebody in another network, and then it has one.
  if (its.length) return its.map(({ host, port }) => placeAt(hosts.get(host) ?? from, port));
  return [...names].some(isShelly) ? [{ host: from }] : [];
};

export type Search = {
  // Only for the check and for trying it out: these, instead of everybody at home.
  readonly madeUp?: MadeUp | undefined;
  // Hears of each one at once.
  readonly onFound?: (who: Who) => void;
  /**
   * In many homes, not everybody hears a question that goes to all. So he also knocks at every door. Only do that right after a click, because it
   * looks like a stranger who tries all of them.
   */
  readonly mayKnock?: boolean;
  // Only for the check, so it doesn't take as long.
  readonly searchMs?: number | undefined;
};

/** Asks the home network which Shellys are there. Whoever says so gets a visit, and only what he hears there counts. */
export const findShellys = async (
  signal: AbortSignal,
  { madeUp, mayKnock = false, onFound = () => undefined, searchMs = usualSearchMs }: Search = {},
): Promise<readonly Who[]> => {
  const found = new Map<string, Who>();
  const visits = new Map<string, Promise<void>>();
  const visit = (place: Place) => {
    const door = `${place.host}:${place.port ?? (place.isEncrypted ? safePort : usualPort)}`;
    // Nobody sends him to the internet, or to something on this computer.
    if (visits.has(door) || !(madeUp || isPrivateAddress(place.host))) return;
    const work = async () => {
      const who = await whoIs(place);
      if (!who) return;
      found.set(who.id, who);
      onFound(who);
    };
    visits.set(door, work());
  };

  // This computer can be in several networks, such as Wi-Fi and a cable.
  const sockets = (madeUp ? [undefined] : homeAddresses()).map((own) => {
    const socket = createSocket({ type: "udp4", reuseAddr: true });
    // A network that's just gone, for example. The others still answer.
    socket.on("error", () => undefined);
    socket.on("message", (message, { address }) => {
      try {
        placesIn(message, address).forEach(visit);
      } catch {
        // That's no answer, or only half of one.
      }
    });
    const bound = new Promise<void>((resolve) =>
      socket.bind({ port: madeUp ? 0 : everybody.port }, resolve),
    );
    const isReady = bound.then(() => {
      if (!own) return;
      socket.addMembership(everybody.address, own);
      // Otherwise, everything goes the usual way, and with a VPN that isn't the home.
      socket.setMulticastInterface(own);
    });
    const { address, port } = madeUp ? { address: "127.0.0.1", port: madeUp.findPort } : everybody;
    const ask = () =>
      void isReady
        .then(() => socket.send(question, port, address, () => undefined))
        .catch(() => undefined);
    return { ask, socket };
  });
  const timers = againMs.map((ms) => setTimeout(() => sockets.forEach(({ ask }) => ask()), ms));
  const tryDoors = async () => {
    const doors: readonly Place[] =
      madeUp?.ports.map((port) => ({ host: "127.0.0.1", port })) ??
      neighbours().map((host) => ({ host }));
    await Promise.all(
      doors.map(async (place) => {
        if (await knock(place.host, place.port ?? usualPort)) visit(place);
      }),
    );
  };

  try {
    const knocking = mayKnock ? tryDoors() : undefined;
    const began = performance.now();
    while (performance.now() - began < searchMs && !signal.aborted) await Bun.sleep(20);
    await knocking;
    await Promise.all(visits.values());
  } finally {
    timers.forEach(clearTimeout);
    for (const { socket } of sockets) socket.close();
  }
  signal.throwIfAborted();
  return [...found.values()];
};
