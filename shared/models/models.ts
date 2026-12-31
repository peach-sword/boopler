import { mkdir, open, readFile, rename, rm, stat, statfs } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

import { readPrivateJson, writePrivateJson } from "../private-file.ts";

// The models that run on somebody's own computer, and the programs that run them. They're large, so they come only once somebody wants
// them: with a progress, going on after a break, and checked before anybody uses them.

export type ModelFile = {
  /** At a fixed revision, never at one that can change, such as `main`. */
  readonly url: string;
  readonly sha256: string;
  readonly bytes: number;
  /** Where it goes in the folder, such as `gemma/model.gguf`. For an archive, that's the folder with everything in it. */
  readonly path: string;
  /** A `.tar.gz` that gets unpacked. */
  readonly isArchive?: true;
};

/** Nobody answers, the disk is too full, or what came isn't what we wanted. */
export type DownloadProblem = "offline" | "no-room" | "wrong-sum" | "failed";
export class DownloadError extends Error {
  constructor(
    readonly why: DownloadProblem,
    message: string,
  ) {
    super(message);
    this.name = "DownloadError";
  }
}

/** In bytes, for all files together. */
export type Progress = { readonly done: number; readonly all: number };

type Checked = { readonly sha256: string; readonly bytes: number; readonly changedMs: number };

/** So much stays free on the disk. */
const spareBytes = 1_000_000_000;
/** Without a single byte for so long, he tries it again. */
const silentMs = 30_000;
/** So often in a row without a single new byte. */
const mostTries = 5;
const progressEveryMs = 200;
/** So much he checks at once. */
const pieceBytes = 512 * 1024;

const sizeOf = async (path: string) => (await stat(path).catch(() => undefined))?.size ?? 0;
const isRunning = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** An archive gets unpacked beside itself, and that can take three times its room. */
const roomOf = ({ bytes, isArchive }: ModelFile) => (isArchive ? 4 * bytes : bytes);

/** What works in each folder right now. Hearing and local AI can both ask for the same one. */
const working = new Map<string, Promise<unknown>>();

export type ModelsOptions = {
  /** How long he waits before he tries it again. It gets longer each time. */
  readonly againMs?: number;
  readonly silentMs?: number;
  /** How much is free on the disk. */
  readonly freeBytes?: (folder: string) => Promise<number>;
};

export const openModels = (
  folder: string,
  {
    againMs = 1_000,
    freeBytes = async (at) => {
      const { bavail, bsize } = await statfs(at);
      return bavail * bsize;
    },
    silentMs: waitMs = silentMs,
  }: ModelsOptions = {},
) => {
  const listFile = join(folder, "checked.json");
  const at = ({ path }: Pick<ModelFile, "path">) => join(folder, path);
  const partOf = (file: Pick<ModelFile, "path">) => `${at(file)}.part`;
  const list = async () =>
    ((await readPrivateJson(listFile).catch(() => undefined)) ?? {}) as Record<string, Checked>;

  /** Reading gigabytes at each start would take too long. So a file that was right once is right for as long as nobody touches it. */
  const isHere = async (file: ModelFile, checked: Readonly<Record<string, Checked>>) => {
    const its = checked[file.path];
    const info = await stat(at(file)).catch(() => undefined);
    if (!info || its?.sha256 !== file.sha256) return false;
    // A program can write something into its own folder, so the time of that says nothing.
    if (file.isArchive) return info.isDirectory();
    return its.changedMs === info.mtimeMs && info.size === file.bytes;
  };

  const note = async (file: ModelFile) => {
    const { mtimeMs: changedMs } = await stat(at(file));
    const { bytes, sha256 } = file;
    await writePrivateJson(listFile, {
      ...(await list()),
      [file.path]: { sha256, bytes, changedMs },
    });
  };

  /** Only one program at a time downloads into this folder. A lock from one that crashed doesn't count. */
  const lock = async () => {
    const path = join(folder, "downloading.lock");
    for (let count = 0; count < 2; count += 1) {
      const handle = await open(path, "wx", 0o600).catch(() => undefined);
      if (handle) {
        await handle.writeFile(String(process.pid));
        await handle.close();
        return () => rm(path, { force: true });
      }
      const pid = Number(await readFile(path, "utf8").catch(() => ""));
      if (pid && pid !== process.pid && isRunning(pid))
        throw new DownloadError("failed", "another program is downloading into this folder");
      await rm(path, { force: true });
    }
    throw new DownloadError("failed", "the folder stays locked");
  };

  /** Goes on where the last try ended. */
  const load = async (file: ModelFile, signal: AbortSignal, onBytes: (done: number) => void) => {
    const part = partOf(file);
    await mkdir(dirname(part), { recursive: true });
    let failures = 0;
    let furthest = await sizeOf(part);
    for (let done = await sizeOf(part); done < file.bytes; done = await sizeOf(part)) {
      signal.throwIfAborted();
      const quiet = new AbortController();
      let timer = setTimeout(() => quiet.abort(), waitMs);
      const handle = await open(part, "a", 0o600);
      let status = 0;
      try {
        const answer = await fetch(file.url, {
          headers: done > 0 ? { range: `bytes=${done}-` } : {},
          signal: AbortSignal.any([signal, quiet.signal]),
        });
        status = answer.status;
        if (!answer.ok || !answer.body) throw new Error(`the answer was ${status}`);
        // Somebody who can't go on begins again.
        if (done > 0 && status !== 206) {
          await handle.truncate(0);
          done = 0;
        }
        for await (const bytes of answer.body) {
          clearTimeout(timer);
          timer = setTimeout(() => quiet.abort(), waitMs);
          await handle.appendFile(bytes);
          done += bytes.byteLength;
          onBytes(done);
        }
      } catch (error) {
        signal.throwIfAborted();
        if ((error as NodeJS.ErrnoException).code === "ENOSPC")
          throw new DownloadError("no-room", "the disk is full");
        // The old part is longer than all of it.
        if (status === 416) await handle.truncate(0);
        // It isn't there any more, or we may not have it. Asking again doesn't change that.
        else if (status >= 400 && status < 500 && status !== 408 && status !== 429)
          throw new DownloadError("failed", `nobody has ${file.path} (${status})`);
      } finally {
        clearTimeout(timer);
        await handle.close();
      }
      // Only what nobody had before counts. Otherwise a server with a shorter file would keep him busy for ever.
      failures = done > furthest ? 0 : failures + 1;
      furthest = Math.max(furthest, done);
      if (failures >= mostTries)
        throw new DownloadError("offline", `nobody answers for ${file.path}`);
      if ((await sizeOf(part)) < file.bytes) await Bun.sleep(againMs * 2 ** failures);
    }
  };

  const isRight = async (file: ModelFile, signal: AbortSignal) => {
    const sum = new Bun.CryptoHasher("sha256");
    // Not as a stream. Right after a download, the whole file is still in memory, so a stream never waits for it, and nobody else got a turn
    // until the end: for 13 seconds with 14 GB, he heard no press, and the page stood still. This way, others only wait for one piece.
    const handle = await open(partOf(file));
    const piece = Buffer.allocUnsafe(pieceBytes);
    try {
      while (true) {
        const { bytesRead } = await handle.read(piece, 0, piece.length);
        signal.throwIfAborted();
        if (bytesRead === 0) return sum.digest("hex") === file.sha256;
        sum.update(piece.subarray(0, bytesRead));
      }
    } finally {
      await handle.close();
    }
  };

  const unpack = async (file: ModelFile) => {
    const place = at(file);
    const beside = `${place}.unpacking`;
    await rm(beside, { recursive: true, force: true });
    await mkdir(beside, { recursive: true });
    const tar = Bun.spawn(["tar", "-xzf", partOf(file), "-C", beside], {
      stdout: "ignore",
      stderr: "ignore",
    });
    if ((await tar.exited) !== 0)
      throw new DownloadError("failed", `${file.path} can't be unpacked`);
    await rm(place, { recursive: true, force: true });
    await rename(beside, place);
    await rm(partOf(file), { force: true });
  };

  const fetchOne = async (
    file: ModelFile,
    signal: AbortSignal,
    onBytes: (done: number) => void,
  ) => {
    const hadPart = (await sizeOf(partOf(file))) > 0;
    await load(file, signal, onBytes);
    if (!(await isRight(file, signal))) {
      await rm(partOf(file), { force: true });
      // The old part can be to blame, for example after a crash. So it gets one try from the very beginning.
      if (hadPart) await load(file, signal, onBytes);
      if (!hadPart || !(await isRight(file, signal))) {
        await rm(partOf(file), { force: true });
        throw new DownloadError("wrong-sum", `${file.path} isn't what we wanted`);
      }
    }
    if (file.isArchive) await unpack(file);
    else await rename(partOf(file), at(file));
    await note(file);
  };

  /** One after the other. Whoever wants the same thing a second time finds it there. */
  const inTurn = <T>(work: () => Promise<T>) => {
    const its = (working.get(resolve(folder)) ?? Promise.resolve()).then(work);
    working.set(
      resolve(folder),
      its.catch(() => undefined),
    );
    return its;
  };

  const have = async (files: readonly ModelFile[]) => {
    const checked = await list();
    const all = await Promise.all(files.map((file) => isHere(file, checked)));
    return all.every(Boolean);
  };

  return {
    /** The place of a file, whether it's there or not. */
    at,
    have,
    /** Gets everything that's missing. It can be stopped at any time, and goes on the next time. */
    fetch: (
      files: readonly ModelFile[],
      {
        onProgress = () => undefined,
        signal = new AbortController().signal,
      }: { readonly onProgress?: (progress: Progress) => void; readonly signal?: AbortSignal } = {},
    ) =>
      inTurn(async () => {
        signal.throwIfAborted();
        if (await have(files)) return;
        await mkdir(folder, { recursive: true, mode: 0o700 });
        const unlock = await lock();
        try {
          const checked = await list();
          const done = new Map<string, number>();
          const missing: ModelFile[] = [];
          for (const file of files) {
            const isThere = await isHere(file, checked);
            if (!isThere) missing.push(file);
            done.set(file.path, isThere ? file.bytes : await sizeOf(partOf(file)));
          }
          const all = files.reduce((sum, { bytes }) => sum + bytes, 0);
          const soFar = () => [...done.values()].reduce((sum, bytes) => sum + bytes, 0);
          const room = missing.reduce((sum, file) => sum + roomOf(file) - done.get(file.path)!, 0);
          if ((await freeBytes(folder)) < room + spareBytes)
            throw new DownloadError("no-room", "the disk is too full");
          let toldAt = 0;
          const tell = (isLast = false) => {
            if (!isLast && performance.now() - toldAt < progressEveryMs) return;
            toldAt = performance.now();
            onProgress({ done: soFar(), all });
          };
          tell(true);
          for (const file of missing) {
            await fetchOne(file, signal, (bytes) => {
              done.set(file.path, bytes);
              // Checking a large file can take half a minute, and until then, people should know that all of it is there.
              tell(bytes === file.bytes);
            });
            done.set(file.path, file.bytes);
            tell(true);
          }
        } finally {
          await unlock();
        }
      }),
    /** Also what's only half there. A program can have files of its own beside a model, and then the path is enough. */
    remove: (files: readonly Pick<ModelFile, "path">[]) =>
      inTurn(async () => {
        const checked = await list();
        for (const file of files) {
          await rm(at(file), { recursive: true, force: true });
          await rm(partOf(file), { force: true });
          delete checked[file.path];
        }
        if (await stat(folder).catch(() => undefined)) await writePrivateJson(listFile, checked);
      }),
  };
};

export type Models = ReturnType<typeof openModels>;
