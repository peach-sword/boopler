import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

// The second process of our program: a server that talks to the devices which people add with a code. It's the
// one of the Open Home Foundation: https://github.com/matter-js/matterjs-server/blob/main/docs/websockets_api.md

export type DevicesOptions = {
  // What starts it. After that come the folder for its things, and where it has to listen.
  readonly command: readonly string[];
  // All of the following only for the check: what comes after those, how long he looks for a device, and how long
  // one may be gone before the page says so.
  readonly more?: readonly string[];
  readonly searchSeconds?: number;
  readonly patienceMs?: number;
};

/**
 * Where our program reaches it: in a folder that only the user of this computer can open, so no website and nobody
 * in the network gets in. Bun can't open a path with a space, and on a Mac the profile's folder has one.
 */
export const newDoor = async () => {
  const place = /^[\w./-]+$/.test(tmpdir()) ? tmpdir() : "/tmp";
  return join(await mkdtemp(join(place, "boopler-")), "devices");
};

/** A number for a device with a code, and something like `lg:…` for one that talks another way. */
export type NodeId = number | string;
/** A device, or a bridge with many behind it. Each value is at `part/cluster/attribute`, as in the standard. */
export type Node = {
  readonly node_id: NodeId;
  // It has told everything since the last start, so what's here is true right now.
  readonly available: boolean;
  readonly attributes: Readonly<Record<string, unknown>>;
  // Which of its parts belongs to which.
  readonly endpoint_parents?: Readonly<Record<string, number>>;
};

/** The server said no. Its codes and reasons are in its guide. */
export class ServerError extends Error {
  constructor(
    message: string,
    readonly code: number,
    readonly reason: string | undefined,
  ) {
    super(message);
  }
}
/** Nobody answered in time. For a change, nobody knows then whether it happened. */
export class NoAnswer extends Error {}
/** It didn't work, and the message says why, in words for the AI. */
export class Explained extends Error {}

export type Asking = { readonly ms?: number; readonly signal?: AbortSignal | undefined };
type Message = {
  readonly message_id?: string;
  readonly result?: unknown;
  readonly error_code?: number;
  readonly details?: string;
  readonly reason?: string;
  readonly event?: string;
  readonly data?: unknown;
};
type Line = {
  readonly ask: (command: string, args?: object, asking?: Asking) => Promise<unknown>;
  readonly close: () => Promise<void>;
};

const startMs = 30_000;
const answerMs = 4_000;
const endMs = 5_000;
// After a crash, he starts it again at once. If it ends again and again, he waits longer each time.
const waitMs = [0, 2_000, 10_000, 60_000, 600_000];
const isWellMs = 60_000;
// Names, rooms, and which parts there are. Everything else changes all the time, and the page doesn't show it.
const isAboutItself = (path: string) => /^\d+\/(?:29|37|40|57)\//.test(path);

const dial = (door: string) =>
  new Promise<WebSocket>((resolve, reject) => {
    const socket = new WebSocket(`ws+unix://${door}:/ws`);
    const fail = () => reject(new Error("the server for devices isn't there"));
    socket.addEventListener("open", () => resolve(socket), { once: true });
    socket.addEventListener("error", fail, { once: true });
    socket.addEventListener("close", fail, { once: true });
  });

type Held = Node & { readonly node_id: number; readonly attributes: Record<string, unknown> };

/** Runs the server for as long as somebody needs it, and knows all devices as they are right now. */
export const openServer = ({
  command,
  more = [],
  folder,
  onNews,
  log,
}: Pick<DevicesOptions, "command" | "more"> & {
  readonly folder: string;
  // There's a new device, one is gone, has another name, or can be reached again.
  readonly onNews: () => void;
  readonly log: (event: string, fields: Readonly<Record<string, unknown>>) => void;
}) => {
  const nodes = new Map<number, Held>();
  let line: Promise<Line> | undefined;
  // Two servers in the same folder would take each other's devices. So a new one waits until the last one is gone, also
  // if that one has only been asked for so far.
  let isGone: Promise<unknown> = Promise.resolve();
  let lastLaunch: Promise<unknown> = Promise.resolve();
  let ends = 0;
  let nextTry: ReturnType<typeof setTimeout> | undefined;

  const hear = ({ event, data }: Message) => {
    if (event === "node_added" || event === "node_updated") {
      const node = data as Held;
      nodes.set(node.node_id, node);
      onNews();
    } else if (event === "node_removed") {
      nodes.delete(data as number);
      onNews();
    } else if (event === "attribute_updated") {
      const [id, path, value] = data as [number, string, unknown];
      const node = nodes.get(id);
      if (!node) return;
      // A bridge has thousands of these, and some change every second.
      node.attributes[path] = value;
      if (isAboutItself(path)) onNews();
    }
  };

  /** It has ended by itself, or didn't start. Whoever needs it before the next try calls `begin`, and doesn't wait. */
  const tryAgain = (event: string) => {
    line = undefined;
    const ms = waitMs[Math.min(ends, waitMs.length - 1)];
    ends += 1;
    log(event, { ends });
    nextTry = setTimeout(() => void begin().catch(() => undefined), ms);
    onNews();
  };

  const launch = async (isNeeded: () => boolean) => {
    if (!isNeeded()) throw new Error("nobody needs the server for devices any more");
    const its = join(folder, "devices");
    await mkdir(its, { recursive: true, mode: 0o700 });
    const door = await newDoor();
    // It ends as soon as nobody holds the other end of its input, also when our program crashes.
    const child = Bun.spawn([...command, its, door, ...more], {
      stdin: "pipe",
      stdout: "ignore",
      stderr: "ignore",
    });
    isGone = child.exited.then(() => rm(dirname(door), { recursive: true, force: true }));
    return { child, door };
  };

  const start = async (isNeeded: () => boolean): Promise<Line> => {
    const launched = lastLaunch.then(() => isGone).then(() => launch(isNeeded));
    lastLaunch = launched.catch(() => undefined);
    const { child, door } = await launched;
    const from = performance.now();
    const hasGone = isGone;
    const end = async () => {
      child.stdin.end();
      const timer = setTimeout(() => child.kill("SIGKILL"), endMs);
      await hasGone;
      clearTimeout(timer);
    };
    const hasEnded = () => child.exitCode !== null || child.signalCode !== null;
    let socket: WebSocket | undefined;
    while (!(socket = await dial(door).catch(() => undefined))) {
      if (!isNeeded() || hasEnded() || performance.now() - from > startMs) {
        await end();
        throw new Error("the server for devices didn't start");
      }
      await Bun.sleep(50);
    }

    const waiting = new Map<string, (message: Message) => void>();
    let count = 0;
    socket.addEventListener("message", ({ data }) => {
      const message = JSON.parse(String(data)) as Message;
      if (message.message_id === undefined) return hear(message);
      waiting.get(message.message_id)?.(message);
      waiting.delete(message.message_id);
    });
    const ask: Line["ask"] = (what, args = {}, { ms = answerMs, signal } = {}) => {
      const { promise, resolve, reject } = Promise.withResolvers<unknown>();
      const id = String((count += 1));
      const limit = AbortSignal.timeout(ms);
      const both = signal ? AbortSignal.any([signal, limit]) : limit;
      const stop = () => {
        waiting.delete(id);
        reject(signal?.aborted ? signal.reason : new NoAnswer("nobody answered in time"));
      };
      if (both.aborted) {
        stop();
        return promise;
      }
      both.addEventListener("abort", stop, { once: true });
      waiting.set(id, ({ error_code: code, details = "", reason, result }) => {
        both.removeEventListener("abort", stop);
        if (code === undefined) resolve(result);
        else reject(new ServerError(details, code, reason));
      });
      socket.send(JSON.stringify({ message_id: id, command: what, args }));
      return promise;
    };

    socket.addEventListener(
      "close",
      () => {
        for (const answer of waiting.values())
          answer({ error_code: 0, details: "the server for devices has ended" });
        void end();
        // Somebody has ended it, and maybe the next one runs already.
        if (!isNeeded()) return;
        for (const [id, node] of nodes) nodes.set(id, { ...node, available: false });
        if (performance.now() - from > isWellMs) ends = 0;
        tryAgain("devices-ended");
      },
      { once: true },
    );
    try {
      const all = (await ask("start_listening", {}, { ms: startMs })) as readonly Held[];
      nodes.clear();
      for (const node of all) nodes.set(node.node_id, node);
      log("devices-started", { devices: all.length, ms: Math.round(performance.now() - from) });
    } catch (error) {
      socket.close();
      throw error;
    }
    onNews();
    return {
      ask,
      close: async () => {
        socket.close();
        await end();
      },
    };
  };
  const begin = async (): Promise<Line> => {
    if (!command.length) throw new Error("there's no server for devices here");
    clearTimeout(nextTry);
    if (line) return line;
    const isNeeded = () => line === mine;
    const mine: Promise<Line> = start(isNeeded).catch((error: unknown) => {
      if (isNeeded()) tryAgain("devices-not-started");
      throw error;
    });
    line = mine;
    return mine;
  };

  return {
    /** All that the server knows, with what each one said last. */
    nodes: (): readonly Node[] => [...nodes.values()],
    node: (id: number): Node | undefined => nodes.get(id),
    /** Starts it if it isn't running. */
    begin,
    ask: async (what: string, args?: object, asking?: Asking) =>
      (await begin()).ask(what, args, asking),
    /** Ends it. The next question starts it again. */
    end: async () => {
      clearTimeout(nextTry);
      const running = line;
      line = undefined;
      await running?.then(
        ({ close }) => close(),
        () => undefined,
      );
    },
  };
};
/** Whatever understands the words of the standard: the server, or somebody who translates them for a TV. */
export type Speaks = {
  readonly node: (id: NodeId) => Node | undefined;
  readonly ask: (what: string, args: object, asking?: Asking) => Promise<unknown>;
  /** The names of doors at home that he may not open. Somebody can still mean one of them. */
  readonly doorsOff?: () => readonly string[];
  /** Whether somebody explicitly allowed this plug or switch on the page (so it isn't only on via the level). */
  readonly isAllowed?: (node: NodeId) => boolean;
};
