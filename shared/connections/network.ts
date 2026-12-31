import { connect, isIP } from "node:net";

import type { FetchLike } from "@modelcontextprotocol/client";

/*
 * Home Assistant mostly has no encryption at home. Its key stays there, as long as the computer does. But in a café,
 * anybody can answer to the name `homeassistant.local` and would get the key. So he first looks at what stands behind
 * an address, and at the router. Both have a hardware address that a stranger doesn't know, and macOS recognizes a
 * network by its router in the same way. The name of a Wi-Fi isn't enough, because anybody can use it, too.
 */

/** Where a name leads from here. */
export type Place = {
  // Everything goes to this address from then on, so a second answer to the same name changes nothing.
  readonly address: string;
  // Marks of what stands there and of the router, or only `here` if it's this computer. Without any, he can't tell.
  readonly marks: readonly string[];
};
/** What this computer can tell about the network that it's in. */
export type Network = {
  readonly find: (host: string, port: number) => Promise<Place>;
  // The marks of the routers that lead to the internet right now.
  readonly around: () => Promise<readonly string[]>;
};

const here = "here";

/** Somebody answers there, but he doesn't know this network. So nothing goes out. */
export class Elsewhere extends Error {}

const answerMs = 3_000;
// Whatever is in the same network is a lot faster than that.
const helloMs = 300;

/** Whether somebody answers there, and the address of this computer on that way. */
const knock = (host: string, port: number) =>
  new Promise<string>((resolve, reject) => {
    const socket = connect({ host, port, timeout: answerMs });
    socket.once("connect", () => {
      const { localAddress = "" } = socket;
      socket.destroy();
      resolve(localAddress);
    });
    socket.once("timeout", () => socket.destroy(new Error("nobody answers")));
    socket.once("error", reject);
  });

const run = async (...command: readonly string[]) => {
  try {
    const PATH = `${process.env.PATH ?? ""}:/usr/bin:/bin:/usr/sbin:/sbin`;
    const started = Bun.spawn([...command], {
      env: { ...process.env, PATH, LC_ALL: "C" },
      stdout: "pipe",
      stderr: "ignore",
      timeout: answerMs,
    });
    return await new Response(started.stdout).text();
  } catch {
    return "";
  }
};

/** How to ask this system. Each answer is text for people, with these words in it. */
export const systems = {
  linux: {
    way: (to: string) => ["ip", "route", "get", to],
    router: (device: string) => ["ip", "route", "show", "default", "dev", device],
    routers: ["ip", "route", "show", "default"],
    kind: (device: string) => ["ip", "-o", "link", "show", "dev", device],
    hardware: (address: string) => ["ip", "neigh", "show", "to", address],
    device: /\bdev (\S+)/,
    via: /\bvia (\S+)/,
  },
  darwin: {
    way: (to: string) => ["route", "-n", "get", ...(isIP(to) === 6 ? ["-inet6"] : []), to],
    router: (device: string) => ["route", "-n", "get", "-ifscope", device, "default"],
    routers: ["route", "-n", "get", "default"],
    kind: (device: string) => ["ifconfig", device],
    hardware: (address: string) => [isIP(address) === 6 ? "ndp" : "arp", "-n", address],
    device: /interface: (\S+)/,
    via: /gateway: (\S+)/,
  },
} as const;

const system = systems[process.platform === "darwin" ? "darwin" : "linux"];
type System = (typeof systems)[keyof typeof systems];
/** Through which device this goes, and which router comes next, if there's one in between. */
export const wayIn = (text: string, { device, via }: System = system) => {
  const [found, router] = [device, via].map((one) => one.exec(text)?.[1]);
  return { device: found ?? "", router: router && isIP(router) ? router : undefined };
};

// Always a word of its own, because a part of a long address can look the same.
const hardware = /(?<!\S)(?:[\da-f]{1,2}:){5}[\da-f]{1,2}(?!\S)/i;

// The same address can be on two devices of this computer, such as its Wi-Fi and Docker. Only one of them carries the
// request, and every answer names the device in each line.
const lineFor = (device: string, text: string) =>
  text.split("\n").find((line) => line.split(/\s+/).includes(device)) ?? "";

/** The hardware address on this device, always written in the same way. A Mac leaves out zeros. */
export const hardwareIn = (text: string, device: string) => {
  const [found] = hardware.exec(lineFor(device, text)) ?? [];
  const whole = found
    ?.toLowerCase()
    .split(":")
    .map((part) => part.padStart(2, "0"))
    .join(":");
  // Two routers that stand in for each other share one of these, and it's the same in many companies. The last one is
  // what some systems show instead of the real one.
  const isEverywhere =
    /^(?:00:00:5e:00:0[12]|00:00:0c:(?:07:ac|9f:f.)|00:07:b4|00:00:00:00:00|02:00:00:00:00:00)/;
  return whole && !isEverywhere.test(whole) ? whole : undefined;
};

const markOf = (text: string) =>
  new Bun.CryptoHasher("sha256").update(text).digest("hex").slice(0, 16);

type Neighbour = { readonly address: string | undefined; readonly device: string };
/** The system only knows the hardware address of something that it has talked to. */
const hardwareOf = async ({ address, device }: Neighbour) => {
  if (address === undefined) return undefined;
  const known = await run(...system.hardware(address));
  if (hardware.test(lineFor(device, known))) return hardwareIn(known, device);
  await Promise.race([knock(address, 80).catch(() => undefined), Bun.sleep(helloMs)]);
  return hardwareIn(await run(...system.hardware(address)), device);
};

const marksOf = async (neighbours: readonly Neighbour[]) => {
  const found = await Promise.all(neighbours.map(hardwareOf));
  return [...new Set(found.filter((one) => one !== undefined))].map(markOf);
};

/** All addresses behind a name, as the system finds them for a request. It also knows names that only exist at home. */
const addressesOf = async (host: string) => {
  const name = host.replace(/^\[|\]$/g, "");
  if (isIP(name)) return [name];
  const found = await Bun.dns.lookup(name, { backend: "system" });
  // Some come with the number of this computer's device, and no request can have that in its address.
  return found.map(({ address }) => address.replace(/%.*/, ""));
};

/** What stands at this address, and which router this network has. */
const find: Network["find"] = async (host, port) => {
  const all = await addressesOf(host);
  // After this, the system also knows the hardware address.
  const whoAnswers = (family: number) =>
    Promise.any(
      all
        .filter((one) => isIP(one) === family)
        .map(async (one) => ({ address: one, own: await knock(one, port) })),
    );
  const { address, own } = await whoAnswers(4).catch(() => whoAnswers(6));
  if (own === address || /^127\.|^::1$/.test(address)) return { address, marks: [here] };
  const { device, router: next } = wayIn(await run(...system.way(address)));
  const [kind, onwards] = await Promise.all([
    run(...system.kind(device)),
    run(...system.router(device)),
  ]);
  // In a VPN, nothing has a hardware address. But only this computer's keys open it, so its own address there is enough.
  if (/\bPOINTOPOINT\b/.test(kind)) return { address, marks: [markOf(`tunnel ${own}`)] };
  const nearby = [next ?? address, wayIn(onwards).router];
  return { address, marks: await marksOf(nearby.map((one) => ({ address: one, device }))) };
};

// Linux lists several ways to the internet, one in each line.
const around: Network["around"] = async () =>
  marksOf(
    (await run(...system.routers))
      .split(/\n(?=default )/)
      .map((way) => wayIn(way))
      .map(({ device, router }) => ({ address: router, device })),
  );

export const thisNetwork: Network = { find, around };

// Nobody goes from home to a café within a few seconds.
const staysMs = 5_000;

/**
 * Every request to a service goes through this. Without encryption, it only goes out in the network in which somebody
 * has connected the service. It's the same one if the router is the same, or if the same thing stands behind the
 * address. So neither a new router nor a new computer for Home Assistant is a problem, only both at once.
 */
export const onlyAtHome = ({
  network,
  known,
  learn,
  note = () => undefined,
  now = Date.now,
}: {
  readonly network: Network;
  // The marks of the right network. Without any, nothing goes out.
  readonly known: () => readonly string[] | "any";
  // It's the right network, and this is what it looks like now.
  readonly learn: (marks: readonly string[]) => void;
  // Whether this computer is somewhere else.
  readonly note?: (isElsewhere: boolean) => void;
  readonly now?: (() => number) | undefined;
}) => {
  const isKnown = (marks: readonly string[]) => {
    const its = known();
    return its === "any" ? marks.length > 0 : marks.some((one) => its.includes(one));
  };
  const isStrange = async () => {
    const marks = await network.around();
    return marks.length > 0 && !isKnown([here, ...marks]);
  };
  const lookFor = async (host: string, port: number) => {
    const place = network.find(host, port);
    let isOver = false;
    // In most cafés, nobody has this name, and some computers only know that after 10 seconds.
    const patience = Bun.sleep(answerMs).then(async () =>
      isOver || !(await isStrange()) ? place : undefined,
    );
    try {
      const found = await Promise.race([place, patience]);
      if (found) return found;
      throw new Error("nobody answers");
    } catch (error) {
      note(await isStrange());
      throw error;
    } finally {
      isOver = true;
    }
  };
  const places = new Map<string, { at: number; place: Promise<Place> }>();
  const placeOf = async (host: string, port: number) => {
    const key = `${host}:${port}`;
    const before = places.get(key);
    if (before && now() - before.at < staysMs) return before.place;
    const place = lookFor(host, port);
    places.set(key, { at: now(), place });
    try {
      return await place;
    } catch (error) {
      places.delete(key);
      throw error;
    }
  };
  /** Where this request may go. */
  return async (
    to: string | URL,
    init: Parameters<FetchLike>[1],
  ): Promise<Parameters<FetchLike>> => {
    const url = new URL(to);
    if (url.protocol !== "http:") return [to, init];
    const { address, marks } = await placeOf(url.hostname, Number(url.port || 80));
    // Whatever stays on this computer is safe everywhere.
    const isSafe = marks.includes(here) || isKnown(marks);
    note(!isSafe);
    if (!isSafe)
      throw new Elsewhere(
        marks.length ? "this is another network" : "this computer can't recognize its network",
      );
    learn(marks);
    const headers = new Headers(init?.headers);
    headers.set("host", url.host);
    url.hostname = isIP(address) === 6 ? `[${address}]` : address;
    // Otherwise, it would go to the proxy that some computers use for the internet.
    return [url, { ...init, headers, proxy: false } as typeof init];
  };
};
export type AtHome = ReturnType<typeof onlyAtHome>;

/** While somebody connects a service, the first network in which it answers is the right one. */
export const firstNetwork = (network: Network, now?: () => number) => {
  const marks = new Set<string>();
  const atHome = onlyAtHome({
    network,
    now,
    known: () => (marks.size ? [...marks] : "any"),
    learn: (its) => its.forEach((one) => marks.add(one)),
  });
  return { atHome, marks };
};

/** The MCP package puts an error of its own around this one. */
export const elsewhereIn = (error: unknown) =>
  [error, error instanceof Error && error.cause].find((one) => one instanceof Elsewhere);
