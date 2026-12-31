import { readdir, readFile, readlink } from "node:fs/promises";
import { basename, join } from "node:path";

import type { Way } from "../ask-once.ts";
import { socketsInLinux, tablesInLinux, wordsOf } from "./listening.ts";

// "Your words stay there" has to be true for every single request. But what answers at a port proves nothing: at the end of a tunnel to another
// computer, everything looks the same. So a request first only opens its connection. Then the system says which program is at the other end, and
// the words only go out if that's the real Ollama of this computer. From there on, Ollama itself keeps them here, see `onlyHere` in `ollama.ts`.
//
// No other program can promise that. LM Studio also uses other computers with LM Link, vLLM with several machines, and llama.cpp with RPC, and none
// of them says so in its answer.
//
// This protects people from what happens without any bad intent: a tunnel to a stronger computer, a container, or another program at Ollama's port.
// It doesn't protect them from somebody who already controls this computer. Such a person could put a wrong program into a file called `ollama`, or
// start one as the user of Ollama's service. But they could also read everything that he remembers, so a stricter check would change nothing.

/** Undefined means that nobody has taken the connection yet, so one has to look again. */
type Answer = boolean | undefined;

/** After an update, the old one goes on for a while without its file. */
const isOllama = (file: string) => basename(file.replace(/ \(deleted\)$/, "")) === "ollama";

/** The files that a program has open. Undefined if it belongs to somebody else, because Linux doesn't show these. */
const filesOf = async (at: string) => {
  const names = await readdir(join(at, "fd")).catch(() => undefined);
  if (!names) return undefined;
  const all = names.map((name) => readlink(join(at, "fd", name)).catch(() => ""));
  return new Set(await Promise.all(all));
};

/**
 * As a service on Linux, Ollama has a user of its own, and the system doesn't show anybody else which ports its programs have. So there, he goes by the
 * name of that user, because any other service could also call its programs Ollama, and by the paths of all its programs. If they're all Ollama's, it's
 * Ollama that has the port. A program that spreads questions over several computers can also lie in a folder called `ollama`, so only Ollama itself and
 * what it brings in `lib/ollama` count.
 */
const isService = async (user: string, programs: readonly string[], accounts: string) => {
  if (!(Number(user) > 0 && Number(user) < 1_000)) return false;
  const names = await readFile(accounts, "utf8").catch(() => "");
  if (!new RegExp(`^ollama:[^:]*:${user}:`, "m").test(names)) return false;
  const its = programs.map(async (at) => {
    const status = await readFile(join(at, "status"), "utf8").catch(() => "");
    if (/^Uid:\s+\d+\s+(\d+)/m.exec(status)?.[1] !== user) return undefined;
    const [path = ""] = (await readFile(join(at, "cmdline"), "utf8").catch(() => "")).split("\0");
    return /\/ollama$|\/lib\/ollama\/[^/]+$/.test(path);
  });
  const all = (await Promise.all(its)).filter((one) => one !== undefined);
  return all.length > 0 && all.every(Boolean);
};

const has = (files: ReadonlySet<string>, { id }: { readonly id: string }) =>
  files.has(`socket:[${id}]`);
const runsOllama = async (at: string) => isOllama(await readlink(join(at, "exe")).catch(() => ""));

/** The one from the last time, so he doesn't have to look into every program again. */
let lastInLinux = "";

export const isOllamaInLinux = async (
  port: number,
  root = "/proc",
  accounts = "/etc/passwd",
): Promise<Answer> => {
  const sockets = socketsInLinux(await tablesInLinux(root)).filter((one) => one.port === port);
  if (sockets.length === 0) return false;
  if (sockets.some(({ id }) => id === "0")) return undefined;
  const last = lastInLinux ? await filesOf(lastInLinux) : undefined;
  if (last && sockets.every((one) => has(last, one))) return runsOllama(lastInLinux);

  const open: { readonly at: string; readonly files: ReadonlySet<string> }[] = [];
  const closed: string[] = [];
  for (const name of (await readdir(root)).filter((one) => /^\d+$/.test(one))) {
    const at = join(root, name);
    const files = await filesOf(at);
    if (files) open.push({ at, files });
    else closed.push(at);
  }
  // Whoever listens there, and the other end of each connection: all of it has to be Ollama's.
  const checked = sockets.map(async (one) => {
    const holders = open.filter(({ files }) => has(files, one)).map(({ at }) => at);
    if (holders.length === 0) return isService(one.user, closed, accounts);
    lastInLinux = holders[0]!;
    return (await Promise.all(holders.map(runsOllama))).every(Boolean);
  });
  return (await Promise.all(checked)).every(Boolean);
};

/**
 * From `lsof -Fpn`, such as `n127.0.0.1:11434->127.0.0.1:50000` below the number of its program: who has something at this port. Undefined if one of
 * our own connections has no other end there.
 */
export const othersOnMac = (listed: string, port: number, us: number) => {
  let id = 0;
  const ends = listed.split("\n").flatMap((line) => {
    if (line.startsWith("p")) id = Number(line.slice(1));
    const [from = "", to = ""] = line.startsWith("n") ? line.slice(1).split("->") : [];
    return from ? [{ id, from, to }] : [];
  });
  const theirs = ends.filter(({ from }) => from.endsWith(`:${port}`));
  const ours = ends.filter((one) => one.id === us && one.to.endsWith(`:${port}`));
  const isWhole = ours.every(({ from, to }) =>
    theirs.some((one) => one.from === to && one.to === from),
  );
  return ours.length > 0 && isWhole ? [...new Set(theirs.map((one) => one.id))] : undefined;
};
/** The file that a program really runs, whatever it calls itself. */
const fileOnMac = async (id: number) => {
  const listed = await wordsOf(["/usr/sbin/lsof", "-a", "-p", `${id}`, "-d", "txt", "-Fn"]);
  return /^n(.+)$/m.exec(listed)?.[1] ?? "";
};
/** Looking into two programs takes 10 ms, and into all of them 70. */
let lastOnMac = 0;

/** A Mac doesn't mention the programs of other people. Then our own end of the connection is alone. */
const isOllamaOnMac = async (port: number): Promise<Answer> => {
  const look = async (...only: readonly string[]) => {
    const listed = await wordsOf(["/usr/sbin/lsof", "-nP", ...only, `-iTCP:${port}`, "-Fpn"]);
    return othersOnMac(listed, port, process.pid);
  };
  if (lastOnMac) {
    const [ids, file] = await Promise.all([
      look("-a", "-p", `${process.pid},${lastOnMac}`),
      fileOnMac(lastOnMac),
    ]);
    if (ids && isOllama(file)) return true;
  }
  const ids = await look();
  if (!ids) return undefined;
  lastOnMac = ids[0]!;
  return (await Promise.all(ids.map(fileOnMac))).every(isOllama);
};

const isOllamaAt = process.platform === "darwin" ? isOllamaOnMac : isOllamaInLinux;

/** A program takes a connection at once. If it doesn't, it won't. */
const longestMs = 1_000;

/** Bun opens the connection, sends the head without a word of anybody in it, and only then asks for the rest. */
export const onlyToOllama =
  (look: (port: number) => Promise<Answer> = isOllamaAt): Way =>
  async (to, { body: words, ...init } = {}) => {
    const port = Number(new URL(to).port);
    const body = new ReadableStream(
      {
        async pull(controller) {
          const from = performance.now();
          let its = await look(port);
          while (its === undefined && performance.now() - from < longestMs) {
            await Bun.sleep(2);
            its = await look(port);
          }
          if (!its) throw new Error("something else is at the other end");
          controller.enqueue(new TextEncoder().encode(String(words)));
          controller.close();
        },
      },
      { highWaterMark: 0 },
    );
    // Always a new connection. An old one can be gone, and then nobody could send these words a second time.
    return [to, { ...init, body, keepalive: false }];
  };
