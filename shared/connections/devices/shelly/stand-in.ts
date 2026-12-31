import { createSocket } from "node:dgram";

import type { ServerWebSocket } from "bun";

import { newCertificate } from "../lg/stand-in.ts";
import { madeUpShellys } from "./find.ts";

/*
 * A made-up home full of Shellys, on this computer alone. To try it with the program:
 *
 *   bun shared/connections/devices/shelly/stand-in.ts
 *
 * The program looks for them with `--made-up-shellys`, see `boopler/main.ts`. What they get to hear is printed here. Whoever types the number of one and
 * Enter presses its switch on the wall.
 *
 * What they say is cut down from 147 recordings of real ones, by two projects (both Apache 2.0): https://github.com/Luligu/matterbridge-shelly and
 * https://github.com/home-assistant-libs/aioshelly. With requests, they're stricter: real ones don't care about a word that they don't know.
 */

type State = Record<string, unknown>;
type Parts = Record<string, State>;
type Made = {
  // Its own number in the network.
  readonly id: string;
  readonly model: string;
  // How it calls itself there, such as `shellyplus1pm`.
  readonly sort: string;
  readonly isOld: boolean;
  readonly isEncrypted: boolean;
  name: string | null;
  hasPassword: boolean;
  // What people have set, and how it is right now. For an old one, there's a list for each kind of part.
  readonly settings: State;
  readonly status: State;
};

const relayTypes = { General: "General", lamp: "Light" };
const oldRelay = (name: string | null, appliance_type = relayTypes.General, auto_off = 0) => ({
  name,
  appliance_type,
  has_timer: false,
  default_state: "switch",
  btn_type: "toggle",
  auto_on: 0,
  auto_off,
});
const oldMeter = (power: number) => ({
  power,
  overpower: 0,
  is_valid: true,
  timestamp: 1_795_959_422,
  counters: [0, 0, 0],
  total: 0,
});
const old = (
  id: string,
  [model, sort]: readonly [string, string],
  name: string | null,
  settings: State,
  status: State,
): Made => ({
  id,
  model,
  sort,
  name,
  isOld: true,
  isEncrypted: false,
  hasPassword: false,
  settings: { device: { type: model, mac: id, hostname: `${sort}-${id}` }, ...settings },
  status: { mac: id, wifi_sta: { connected: true }, has_update: false, uptime: 20_731, ...status },
});
const newRelay = (id: number, name: string | null, more: State = {}): State => ({
  id,
  name,
  in_mode: "follow",
  initial_state: "match_input",
  auto_on: false,
  auto_on_delay: 60,
  auto_off: false,
  auto_off_delay: 60,
  ...more,
});
const newOne = (
  id: string,
  [model, sort]: readonly [string, string],
  name: string | null,
  settings: Parts,
  status: Parts,
  { types, ...more }: Partial<Made> & { readonly types?: readonly string[] } = {},
): Made => ({
  id,
  model,
  sort,
  name,
  isOld: false,
  isEncrypted: false,
  hasPassword: false,
  settings: {
    ble: { enable: false },
    ...settings,
    sys: { ui_data: types ? { consumption_types: types } : {}, cfg_rev: 29 },
  },
  status: { ble: {}, ...status, sys: { mac: id, uptime: 20_731 }, wifi: { status: "got ip" } },
  ...more,
});
const output = (id: number, on = false, apower = 0) => ({
  id,
  source: "init",
  output: on,
  apower,
  voltage: 234.1,
});

const [relays, blinds] = [
  ["SHSW-25", "shellyswitch25"],
  ["SNSW-102P16EU", "shellyplus2pm"],
] as const;
/** What many homes have: some with a name, some without, and one that opens the garage. */
export const madeUpHome = (): readonly Made[] => [
  old(
    "3494547B0001",
    relays,
    null,
    {
      mode: "relay",
      relays: [oldRelay("Kitchen ceiling", relayTypes.lamp), oldRelay("Kitchen fan")],
      lights: [],
    },
    { relays: [{ ison: false }, { ison: false }], meters: [oldMeter(0), oldMeter(0)] },
  ),
  old(
    "3494547B0002",
    relays,
    "Living room blinds",
    { mode: "roller", relays: [oldRelay(null), oldRelay(null)], rollers: [{ maxtime: 20 }] },
    {
      rollers: [
        { state: "stop", power: 0, last_direction: "open", current_pos: 100, positioning: true },
      ],
      meters: [oldMeter(0), oldMeter(0)],
    },
  ),
  old(
    "EC64C9B00003",
    ["SHRGBW2", "shellyrgbw2"],
    "TV strip",
    { mode: "color", lights: [{ name: null, auto_off: 0 }] },
    {
      lights: [{ ison: false, mode: "color", red: 255, green: 21, blue: 0, white: 40, gain: 70 }],
      meters: [oldMeter(0)],
    },
  ),
  old(
    "485519B00004",
    ["SHCB-1", "shellycolorbulb"],
    "Reading lamp",
    { mode: "color", lights: [{ name: null, auto_off: 0 }] },
    {
      lights: [
        {
          ison: false,
          mode: "color",
          red: 255,
          green: 0,
          blue: 211,
          white: 0,
          gain: 100,
          temp: 3_000,
          brightness: 100,
        },
      ],
      meters: [oldMeter(0)],
    },
  ),
  newOne(
    "A8032AB09718",
    ["SNSW-001P16EU", "shellyplus1pm"],
    null,
    { "input:0": { id: 0, type: "switch" }, "switch:0": newRelay(0, null) },
    { "input:0": { id: 0, state: false }, "switch:0": output(0) },
  ),
  newOne(
    "A8032AB00006",
    blinds,
    "Bedroom blinds",
    { "cover:0": { id: 0, name: null, maxtime_open: 60, maxtime_close: 60 } },
    {
      "cover:0": {
        id: 0,
        source: "init",
        state: "stopped",
        apower: 0,
        pos_control: false,
        last_direction: null,
      },
    },
    // From when it switched two lamps.
    { types: ["light", "light"] },
  ),
  newOne(
    "D885ACB00007",
    ["S4PL-00416EU", "shellypstripg4"],
    "Office strip",
    Object.fromEntries(
      [null, "Printer", "Office lamp", "Aquarium"].map((name, id) => [
        `switch:${id}`,
        newRelay(id, name),
      ]),
    ),
    Object.fromEntries(
      [1.6, 0, 0, 15.4].map((watts, id) => [`switch:${id}`, output(id, watts > 0, watts)]),
    ),
    { types: ["", "", "light"], isEncrypted: true },
  ),
  newOne(
    "A8032AB00008",
    ["SNSW-001X16EU", "shellyplus1"],
    null,
    { "switch:0": newRelay(0, "Garage", { auto_off: true, auto_off_delay: 1 }) },
    { "switch:0": { id: 0, source: "init", output: false } },
  ),
  newOne(
    "A8032AB00009",
    ["SNSW-001X16EU", "shellyplus1"],
    "Cellar",
    { "switch:0": newRelay(0, null) },
    { "switch:0": output(0) },
    { hasPassword: true },
  ),
  // It only has buttons for others, so nobody can switch anything with it.
  newOne(
    "A8032AB00010",
    ["SNSN-0024X", "shellyplusi4"],
    "Hallway buttons",
    { "input:0": { id: 0, name: null, type: "button" } },
    { "input:0": { id: 0, state: null } },
  ),
];

/** It says no, as a real one does. */
class No extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message);
  }
}
const isOneOf =
  (...all: readonly unknown[]) =>
  (value: unknown) =>
    all.includes(value);
const isWithin = (least: number, most: number) => (value: unknown) =>
  Number.isInteger(value) && (value as number) >= least && (value as number) <= most;
const isYesOrNo = (value: unknown) => typeof value === "boolean";
const isColor = (value: unknown) =>
  Array.isArray(value) && value.length === 3 && value.every(isWithin(0, 255));
type Takes = Readonly<Record<string, (value: unknown) => boolean>>;
/** Each word that it knows, and nothing else. */
const checked = (how: State, takes: Takes) => {
  for (const [name, value] of Object.entries(how))
    if (!takes[name]?.(value)) throw new No(-103, `Invalid argument '${name}'`);
  return how;
};

const lamp: Takes = { id: isWithin(0, 9), on: isYesOrNo, brightness: isWithin(0, 100) };
const newWords: Readonly<Record<string, readonly [string, Takes]>> = {
  "Switch.Set": ["switch", { id: isWithin(0, 9), on: isYesOrNo }],
  "Switch.Toggle": ["switch", { id: isWithin(0, 9) }],
  "Light.Set": ["light", lamp],
  "CCT.Set": ["cct", { ...lamp, ct: isWithin(2_700, 6_500) }],
  "RGB.Set": ["rgb", { ...lamp, rgb: isColor }],
  "RGBW.Set": ["rgbw", { ...lamp, rgb: isColor, white: isWithin(0, 255) }],
  "RGBCCT.Set": [
    "rgbcct",
    { ...lamp, rgb: isColor, ct: isWithin(2_700, 6_500), mode: isOneOf("rgb", "cct") },
  ],
  "Cover.Open": ["cover", { id: isWithin(0, 9) }],
  "Cover.Close": ["cover", { id: isWithin(0, 9) }],
  "Cover.Stop": ["cover", { id: isWithin(0, 9) }],
  "Cover.GoToPosition": ["cover", { id: isWithin(0, 9), pos: isWithin(0, 100) }],
};
const color = isWithin(0, 255);
const oldLamp: Takes = { turn: isOneOf("on", "off", "toggle") };
const oldWords: Readonly<Record<string, readonly [string, Takes]>> = {
  relay: ["relays", oldLamp],
  white: ["lights", { ...oldLamp, brightness: isWithin(0, 100) }],
  color: [
    "lights",
    { ...oldLamp, gain: isWithin(0, 100), red: color, green: color, blue: color, white: color },
  ],
  light: [
    "lights",
    {
      ...oldLamp,
      brightness: isWithin(0, 100),
      gain: isWithin(0, 100),
      red: color,
      green: color,
      blue: color,
      white: color,
      temp: isWithin(2_700, 6_500),
      mode: isOneOf("color", "white"),
    },
  ],
  roller: [
    "rollers",
    { go: isOneOf("open", "close", "stop", "to_pos"), roller_pos: isWithin(0, 100) },
  ],
};

/** How long blinds take for the whole way. */
const wayMs = 60;

const nameBytes = (parts: readonly string[], after: readonly number[] = [0]) =>
  Buffer.concat([
    ...parts.flatMap((part) => [Buffer.from([part.length]), Buffer.from(part)]),
    Buffer.from(after),
  ]);
const record = (whose: Buffer, type: number, data: Buffer) => {
  const how = Buffer.alloc(10);
  how.writeUInt16BE(type, 0);
  how.writeUInt16BE(1, 2);
  how.writeUInt32BE(120, 4);
  how.writeUInt16BE(data.length, 8);
  return Buffer.concat([whose, how, data]);
};
/** How a Shelly tells the whole network where it is. Real ones shorten names in the same way, by pointing to an earlier place. */
const announcement = (name: string, host: string, port: number) => {
  const list = nameBytes(["_http", "_tcp", "local"]);
  const [listAt, localAt] = [12, 12 + 11];
  const its = nameBytes([name], [0xc0, listAt]);
  const itsAt = listAt + list.length + 10;
  const target = nameBytes([name], [0xc0, localAt]);
  const where = Buffer.alloc(6);
  where.writeUInt16BE(port, 4);
  const targetAt = itsAt + its.length + 2 + 10 + where.length;
  return Buffer.concat([
    Buffer.from([0, 0, 0x84, 0, 0, 0, 0, 1, 0, 0, 0, 2]),
    record(list, 12, its),
    record(Buffer.from([0xc0, itsAt]), 33, Buffer.concat([where, target])),
    record(Buffer.from([0xc0, targetAt]), 1, Buffer.from(host.split(".").map(Number))),
  ]);
};

type Certificate = Awaited<ReturnType<typeof newCertificate>>;
const startOne = async (
  made: Made,
  {
    certificate,
    host,
    log,
    port,
    safePort,
  }: {
    readonly certificate: Certificate | undefined;
    readonly host: string;
    readonly log: (what: string) => void;
    readonly port: number;
    readonly safePort: number;
  },
) => {
  const { id, isOld, model, settings, sort, status } = made;
  const me = `${sort}-${isOld ? id : id.toLowerCase()}`;
  /** What somebody changes on it for a check. */
  const now = {
    // Nobody answers, as without power.
    isGone: false,
    // The line is open, and nobody says anything any more.
    isFrozen: false,
    // It hangs up in the middle of its next answer, but has heard everything.
    hangsUp: false,
  };
  const heard: string[] = [];
  const hear = (what: string) => {
    heard.push(what);
    log(what);
  };

  const move = (its: State, to: number | undefined, [going, open, closed]: readonly string[]) => {
    const [from, has] = [Number(its.current_pos ?? 0), its.current_pos !== undefined];
    its.state = going;
    setTimeout(
      () => {
        if (to === undefined || its.state !== going) return;
        if (has) its.current_pos = to;
        its.state = to === 100 ? open : to === 0 ? closed : isOld ? "stop" : "stopped";
      },
      wayMs * (has ? Math.max(0.2, Math.abs(from - Number(to)) / 100) : 1),
    );
  };

  const about = () => {
    const auth = made.hasPassword;
    return isOld
      ? { type: model, mac: id, auth, fw: "20230913-112234/v1.14.0-gcb84623", longid: 1 }
      : {
          name: made.name,
          id: me,
          mac: id,
          slot: 1,
          model,
          gen: sort.endsWith("g4") ? 4 : 2,
          ver: "2.0.1",
          auth_en: auth,
        };
  };
  const config = () => {
    if (isOld) return { ...settings, name: made.name };
    const sys = settings.sys as State;
    return { ...settings, sys: { ...sys, device: { name: made.name, mac: id, eco_mode: false } } };
  };

  /** A newer one. */
  const doNew = (what: string, how: State): unknown => {
    if (what === "Shelly.GetDeviceInfo") return about();
    if (made.hasPassword)
      throw new No(401, JSON.stringify({ auth_type: "digest", nonce: 1, nc: 1, realm: me }));
    if (what === "Shelly.GetConfig") return config();
    if (what === "Shelly.GetStatus") return status;
    const [part, takes] = newWords[what] ?? [];
    if (!part || !takes) throw new No(404, `No handler for ${what}`);
    hear(`${what} ${JSON.stringify(how)}`);
    const { id: place, on: wanted, ...rest } = checked(how, takes);
    const its = status[`${part}:${String(place)}`] as State | undefined;
    if (!its) throw new No(-105, `Argument 'id', value ${String(place)} not found!`);
    if (part === "cover") {
      if (what === "Cover.Stop") its.state = "stopped";
      else if (what === "Cover.GoToPosition") {
        if (!its.pos_control) throw new No(-109, "Not calibrated!");
        move(its, Number(rest.pos), ["opening", "open", "closed"]);
      } else {
        const isUp = what === "Cover.Open";
        move(its, isUp ? 100 : 0, [isUp ? "opening" : "closing", "open", "closed"]);
      }
      return null;
    }
    const before = its.output;
    const on = what.endsWith(".Toggle") ? !before : wanted;
    Object.assign(its, rest, on === undefined ? {} : { output: on });
    const { auto_off: goesOff, auto_off_delay: afterS } = (settings[`${part}:${String(place)}`] ??
      {}) as State;
    if (on && goesOff) setTimeout(() => (its.output = false), Number(afterS) * 1_000);
    return part === "switch" ? { was_on: before } : null;
  };

  /** An old one. */
  const doOld = (path: string, query: URLSearchParams): unknown => {
    if (made.hasPassword) throw new No(401, "401 Unauthorized");
    if (path === "settings") return config();
    if (path === "status") return status;
    const [what = "", place] = path.split("/");
    const [list, takes] = oldWords[what] ?? [];
    const its = list && (status[list] as readonly State[] | undefined)?.[Number(place)];
    if (!its || !takes || (what !== "light" && list === "lights" && settings.mode !== what))
      throw new No(404, "Not Found");
    const how = Object.fromEntries(
      [...query].map(([name, value]) => [name, /^\d+$/.test(value) ? Number(value) : value]),
    );
    if (query.size) hear(`/${path}?${query}`);
    const { go, roller_pos: to, turn, ...rest } = checked(how, takes);
    if (go === "stop") its.state = "stop";
    else if (go) {
      const goal = go === "to_pos" ? Number(to) : go === "open" ? 100 : 0;
      move(its, goal, [goal > Number(its.current_pos) ? "open" : "close", "stop", "stop"]);
    }
    const on = turn === "toggle" ? !its.ison : turn === "on";
    Object.assign(its, rest, turn === undefined ? {} : { ison: on });
    return its;
  };

  const lines = new Set<ServerWebSocket>();
  const websocket = {
    open: (line: ServerWebSocket) => void lines.add(line),
    close: (line: ServerWebSocket) => void lines.delete(line),
    message: (line: ServerWebSocket, text: string | Buffer) => {
      if (now.isFrozen) return;
      const { id: number, method, params = {}, src } = JSON.parse(String(text)) as State;
      const answer = { id: number, src: me, dst: src };
      try {
        const result = doNew(String(method), params as State);
        if (now.hangsUp && !String(method).startsWith("Shelly.")) {
          now.hangsUp = false;
          return line.close();
        }
        line.send(JSON.stringify({ ...answer, result }));
      } catch (error) {
        const { code, message } = error as No;
        line.send(JSON.stringify({ ...answer, error: { code, message } }));
      }
    },
  };
  const answer = (request: Request, server: Bun.Server<undefined>): Response | undefined => {
    const { pathname, searchParams } = new URL(request.url);
    const path = pathname.slice(1);
    if (path === "shelly") return Response.json(about());
    if (!isOld) {
      if (path !== "rpc") return new Response("Not Found", { status: 404 });
      // Its first word is that somebody else is new here, and no answer to anything.
      return server.upgrade(request) ? undefined : new Response("", { status: 400 });
    }
    try {
      const result = doOld(path, searchParams);
      if (!now.hangsUp || !searchParams.size) return Response.json(result);
      now.hangsUp = false;
      return new Response('{"ison":', { headers: { "content-length": "900" } });
    } catch (error) {
      const { code, message } = error as No;
      return new Response(message, { status: code < 0 ? 400 : code });
    }
  };

  const open = (at: number, safeAt: number) => {
    const how = { hostname: host, development: false, websocket } as const;
    const safe =
      certificate && Bun.serve({ ...how, port: safeAt, tls: certificate, fetch: answer });
    const door = Bun.serve({
      ...how,
      port: at,
      fetch: safe
        ? ({ url }) =>
            Response.redirect(`https://${host}:${safe.port}${new URL(url).pathname}`, 301)
        : answer,
    });
    return { door, safe };
  };
  let served: ReturnType<typeof open> | undefined = open(port, safePort);
  let at = served.door.port!;
  const close = () => {
    void served?.door.stop(true);
    void served?.safe?.stop(true);
    served = undefined;
  };

  return {
    made,
    now,
    heard,
    name: me,
    port: () => at,
    lines: () => lines.size,
    /** The power is gone, or back. */
    leave: () => {
      now.isGone = true;
      close();
    },
    /** With another port, as with another address after a new start of the router. */
    comeBack: (newPort = at) => {
      close();
      now.isGone = false;
      served = open(newPort, 0);
      at = served.door.port!;
    },
    /** Somebody presses the switch on the wall. */
    press: () => {
      const lists = [status.relays, status.lights, status.rollers].flat() as (State | undefined)[];
      const parts = isOld
        ? lists
        : Object.keys(status)
            .filter((one) => /^(?:switch|cover)/.test(one))
            .map((one) => status[one] as State);
      for (const its of parts.filter((one) => one !== undefined).slice(0, 1))
        if ("ison" in its) its.ison = !its.ison;
        else if ("output" in its) its.output = !its.output;
        else its.state = isOld ? "close" : "closing";
    },
    stop: close,
  };
};
export type MadeUpShelly = Awaited<ReturnType<typeof startOne>>;

export const startShellys = async ({
  home = madeUpHome(),
  hosts,
  // Any free ones, as many as there are Shellys. Real ones have 80, and 443 with encryption.
  ports = [],
  safePort = 0,
  findPort = 0,
  log = () => undefined,
}: {
  readonly home?: readonly Made[];
  // For a network: the address of each one. Without them, they're on this computer alone.
  readonly hosts?: readonly string[];
  readonly ports?: readonly number[];
  readonly safePort?: number;
  readonly findPort?: number;
  readonly log?: (what: string) => void;
} = {}) => {
  const certificate = home.some(({ isEncrypted }) => isEncrypted)
    ? await newCertificate()
    : undefined;
  const hostOf = (at: number) => hosts?.[at] ?? "127.0.0.1";
  const all = await Promise.all(
    home.map((made, at) =>
      startOne(made, {
        certificate: made.isEncrypted ? certificate : undefined,
        host: hostOf(at),
        log: (what) => log(`${made.name ?? made.id}: ${what}`),
        port: ports[at] ?? 0,
        safePort,
      }),
    ),
  );
  // Something else with a page of its own. Nobody may take it for a Shelly.
  const printer = Bun.serve({
    hostname: hostOf(home.length),
    port: ports[home.length] ?? 0,
    development: false,
    fetch: () => new Response("<h1>OfficeJet</h1>", { status: 404 }),
  });

  const group = "224.0.0.251";
  const socket = createSocket({ type: "udp4", reuseAddr: true });
  socket.on("message", (message, from) => {
    if (message.readUInt16BE(2) & 0x8000 || !message.includes("_http")) return;
    const say = (name: string, host: string, port: number) => {
      const answer = announcement(name, host, port);
      if (hosts) socket.send(answer, findPort, group);
      else socket.send(answer, from.port, from.address);
    };
    all.forEach(({ name, now, port }, at) => {
      if (!now.isGone) say(name, hostOf(at), port());
    });
    say("OfficeJet 3830", hostOf(home.length), printer.port!);
  });
  await new Promise<void>((resolve) =>
    socket.bind(findPort, hosts ? "0.0.0.0" : "127.0.0.1", resolve),
  );
  if (hosts?.[0]) {
    socket.addMembership(group, hosts[0]);
    socket.setMulticastInterface(hosts[0]);
  }

  return {
    all,
    /** The one with this name, or with the end of its number. */
    one: (name: string) => all.find(({ made }) => made.name === name || made.id.endsWith(name))!,
    findPort: socket.address().port,
    ports: [...all.map(({ port }) => port()), printer.port!],
    stop: () => {
      socket.close();
      void printer.stop(true);
      for (const { stop } of all) stop();
    },
  };
};
export type MadeUpShellys = Awaited<ReturnType<typeof startShellys>>;

if (import.meta.main) {
  const [, , ...hosts] = process.argv;
  const shellys = await startShellys({
    ...(hosts.length
      ? { hosts, ports: hosts.map(() => 80), safePort: 443, findPort: 5_353 }
      : { ...madeUpShellys, safePort: madeUpShellys.findPort - 1 }),
    log: (what) => console.log(what),
  });
  const names = shellys.all.map(({ made: { id, name } }, at) => `${at + 1} ${name ?? id}`);
  console.log(
    `Made-up: ${names.join(", ")}. A number and Enter presses its switch. Stop with Ctrl+C.`,
  );
  for await (const line of console) shellys.all[Number(line) - 1]?.press();
}
