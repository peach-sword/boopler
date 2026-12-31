import { mkdir, open, readFile, rename, rm } from "node:fs/promises";
import { join } from "node:path";

import { isNewer, isVersion, mostBytes, readProgram, type Program } from "./program.ts";
import type { Source } from "./source.ts";

// Our software brings his new programs: it fetches the newest one, keeps it, and offers it to every Boopler that asks. They
// ask at the same address and with the same certificate as for everything else, so they talk to nobody but this computer.
export type Offer = {
  readonly version: string;
  // On the host where this came from.
  readonly url: string;
  readonly size: number;
};

export const updatesPath = "/boopler/";
export const offerPath = `${updatesPath}manifest.json`;
const pathOf = (version: string) => `${updatesPath}${version}.bin`;
// He has no room for more.
const [mostOfferBytes, mostUrlBytes] = [511, 159];

// Undefined for everything that he wouldn't understand either.
export const readOffer = (text: string): Offer | undefined => {
  let given: unknown;
  try {
    given = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof given !== "object" || given === null) return undefined;
  const { version, url, size } = given as Readonly<Record<string, unknown>>;
  return isVersion(version) &&
    typeof url === "string" &&
    url.length <= mostUrlBytes &&
    /^\/boopler\/[\w-]+(?:\.[\w-]+)*\.bin$/.test(url) &&
    typeof size === "number" &&
    Number.isSafeInteger(size) &&
    size > 0 &&
    size <= mostBytes
    ? { version, url, size }
    : undefined;
};

export type UpdatesDeps = {
  // Where the newest one is kept.
  readonly folder: string;
  // Without a key, nobody gets asked and nothing gets offered.
  readonly source: Source;
  readonly log: (event: string, fields: Readonly<Record<string, unknown>>) => void;
};

const [hour, day] = [3_600_000, 86_400_000];
const [offerMs, programMs] = [20_000, 300_000];

const notThere = () => new Response(null, { status: 404 });
const problemOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

const ask = (url: string, ms: number) =>
  fetch(url, { redirect: "error", signal: AbortSignal.timeout(ms) });
// Never more than expected, whatever the other side says.
const download = async (response: Response, most: number) => {
  if (!response.ok || !response.body) throw new Error(`the answer was ${response.status}`);
  const parts: Uint8Array[] = [];
  let size = 0;
  for await (const part of response.body) {
    size += part.length;
    if (size > most) throw new Error("the answer was too long");
    parts.push(part);
  }
  return Buffer.concat(parts);
};

export const openUpdates = async ({ folder, source, log }: UpdatesDeps) => {
  if (source.keys.length === 0)
    return { answer: notThere, look: async () => undefined, close: () => undefined };
  const { from, keys } = source;
  const file = join(folder, "program.bin");
  // It stays in the memory, so nobody can swap the file after the check.
  let kept: Program | undefined;
  try {
    kept = readProgram(await readFile(file), keys);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT")
      log("update-dropped", { problem: problemOf(error) });
  }

  const keep = async (program: Program) => {
    await mkdir(folder, { recursive: true, mode: 0o700 });
    const partial = `${file}.partial`;
    await rm(partial, { force: true });
    const handle = await open(partial, "wx", 0o600);
    try {
      await handle.writeFile(program.bytes);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(partial, file);
    kept = program;
  };

  let lookedAt = 0;
  // The last good one stays until the next one is here as a whole and checked.
  const fetchNewest = async () => {
    // Many a computer is offline now and then, and our address may not answer yet. Nobody has to read about that in the log.
    const answer = await ask(`${from}${offerPath}`, offerMs).catch(() => undefined);
    if (!answer) return;
    // Only now, because many a computer has no Wi-Fi yet when this starts, and it's off again before the day is over.
    lookedAt = Date.now();
    // There's nothing, or not right now.
    if (!answer.ok) return;
    const offer = readOffer((await download(answer, mostOfferBytes)).toString("utf8"));
    if (!offer) throw new Error("nobody can read what's offered");
    if (kept && !isNewer(offer.version, kept.version)) return;
    const bytes = await download(await ask(`${from}${offer.url}`, programMs), offer.size);
    if (bytes.length !== offer.size) throw new Error("the program isn't as long as it should be");
    const program = readProgram(bytes, keys);
    if (program.version !== offer.version) throw new Error("the program has another version");
    await keep(program);
    log("update-kept", { version: program.version, bytes: bytes.length });
  };

  let looking: Promise<void> | undefined;
  // Once a day, and every hour until somebody has answered. A laptop sleeps in between, so this counts the time by the clock.
  const look = async () => {
    if (Math.abs(Date.now() - lookedAt) < day) return looking;
    looking ??= fetchNewest()
      .catch((error: unknown) => log("update-not-kept", { problem: problemOf(error) }))
      .finally(() => (looking = undefined));
    return looking;
  };
  void look();
  const waiting = setInterval(look, hour);
  waiting.unref();

  return {
    // Nobody signs in for it. It's the same file that everybody can have from us.
    answer: (request: Request): Response => {
      if (request.method !== "GET")
        return new Response(null, { status: 405, headers: { allow: "GET" } });
      if (!kept) return notThere();
      const { version, bytes } = kept;
      const headers = { "cache-control": "no-store" };
      switch (new URL(request.url).pathname) {
        case offerPath: {
          const offer: Offer = { version, url: pathOf(version), size: bytes.length };
          return Response.json(offer, { headers });
        }
        case pathOf(version):
          return new Response(bytes, {
            headers: { ...headers, "content-type": "application/octet-stream" },
          });
        default:
          return notThere();
      }
    },
    look,
    close: () => clearInterval(waiting),
  };
};
export type Updates = Awaited<ReturnType<typeof openUpdates>>;
