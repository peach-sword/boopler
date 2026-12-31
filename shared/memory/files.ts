import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { chmod, lstat, mkdir, open, readdir, rm } from "node:fs/promises";
import { join } from "node:path";

import { posixPermissions } from "../desktop.ts";
import { writePrivateJson } from "../private-file.ts";
import type { ConversationOwner } from "../v2-conversations.ts";
import {
  isMemoryRecord,
  isTimestamp,
  leaveOut,
  memoryLimits,
  memoryVersion,
  type MemoryRecord,
  type Stretch,
} from "./record.ts";
import { fromFirstVersion } from "./record-v1.ts";

export const memoryFolderName = "memory";
export const memoryEditions = ["official", "private"] as const;
export type MemoryEdition = (typeof memoryEditions)[number];

// Whose memory it is: the pairing with its credential generation (the credential's digest, as in
// devices.json), and the provider account as the opaque ID its connectors are bound to.
export type MemoryOwner = ConversationOwner & { readonly account: string };

// unsafe: a folder or file that someone else could read or change, or that isn't a plain file.
// unreadable: damaged, too large, from another version, or the disk refused the read.
export type MemoryProblem = "unsafe" | "unreadable";

export type LoadedMemory =
  | {
      readonly ok: true;
      readonly revision: string;
      readonly record?: MemoryRecord;
      readonly clearedAt?: string;
    }
  | { readonly ok: false; readonly problem: MemoryProblem };

export type StoredSave = "saved" | "cleared" | "failed";
export type ClearOutcome =
  | { readonly ok: true; readonly clearedAt: string }
  // forgotten: the old memory can't be loaded any more, but a file of it couldn't be deleted.
  | { readonly ok: false; readonly forgotten: boolean };

class MemoryFault extends Error {
  readonly problem: MemoryProblem;
  constructor(problem: MemoryProblem) {
    super(`the conversation memory is ${problem}`);
    this.problem = problem;
  }
}

const errorCode = (error: unknown) => (error as NodeJS.ErrnoException | undefined)?.code;
const problemOf = (error: unknown): MemoryProblem =>
  error instanceof MemoryFault ? error.problem : "unreadable";

const digest = (...parts: readonly string[]) =>
  createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 32);

const firstRevision = "first";
const clearedName = "cleared.json";
const recordPrefix = (revision: string) => `memory-${revision}.json`;

const ownedByMe = (uid: number) => uid === process.getuid?.();
const openToOthers = (mode: number) => (mode & 0o077) !== 0;

// True for a folder only its owner can use, false when there is none.
const isPrivateFolder = async (path: string) => {
  const info = await lstat(path).catch((error: unknown) => {
    if (errorCode(error) === "ENOENT") return undefined;
    throw error;
  });
  if (!info) return false;
  if (!info.isDirectory() || !ownedByMe(info.uid) || openToOthers(info.mode))
    throw new MemoryFault("unsafe");
  return true;
};

// Reads a private file without following a link, and never more than the limit.
const readBounded = async (path: string): Promise<unknown> => {
  const handle = await open(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  ).catch((error: unknown) => {
    if (errorCode(error) === "ENOENT") return undefined;
    throw errorCode(error) === "ELOOP" ? new MemoryFault("unsafe") : error;
  });
  if (!handle) return undefined;
  try {
    const info = await handle.stat();
    if (!info.isFile() || !ownedByMe(info.uid) || openToOthers(info.mode))
      throw new MemoryFault("unsafe");
    const buffer = Buffer.alloc(memoryLimits.fileBytes + 1);
    let length = 0;
    while (length < buffer.byteLength) {
      const { bytesRead } = await handle.read(buffer, length, buffer.byteLength - length, length);
      if (bytesRead === 0) break;
      length += bytesRead;
    }
    if (length > memoryLimits.fileBytes) throw new MemoryFault("unreadable");
    return JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, length)),
    ) as unknown;
  } finally {
    await handle.close();
  }
};

// The first version's marker has the same form, and a memory cleared back then still counts.
const clearedVersions: readonly unknown[] = [1, memoryVersion];

type Cleared = {
  readonly version: 1 | typeof memoryVersion;
  readonly revision: string;
  readonly clearedAt: string;
};

const isCleared = (value: unknown): value is Cleared => {
  if (typeof value !== "object" || value === null) return false;
  const { version, revision, clearedAt, ...rest } = value as Record<string, unknown>;
  return (
    clearedVersions.includes(version) &&
    typeof revision === "string" &&
    /^[0-9a-f-]{36}$/.test(revision) &&
    isTimestamp(clearedAt) &&
    Object.keys(rest).length === 0
  );
};

const readCleared = async (folder: string) => {
  const value = await readBounded(join(folder, clearedName));
  if (value === undefined) return undefined;
  if (!isCleared(value)) throw new MemoryFault("unreadable");
  return value;
};

const revisionIn = async (folder: string) => (await readCleared(folder))?.revision ?? firstRevision;

const readRecord = async (folder: string, revision: string) => {
  const value = await readBounded(join(folder, recordPrefix(revision)));
  const record = isMemoryRecord(value) ? value : fromFirstVersion(value);
  if (value !== undefined && !record) throw new MemoryFault("unreadable");
  return record;
};

// Every remembered text sits in a file named after the revision it was saved under. Clearing
// first writes a new revision, so no older file counts any more, and then deletes those files.
// The desktop clears and the companion saves without a lock between them: a save that crosses a
// clear finds the new revision afterwards and deletes what it wrote.
const sweep = async (folder: string, revision: string) => {
  const old = (await readdir(folder)).filter(
    (name) => name.startsWith("memory-") && !name.startsWith(recordPrefix(revision)),
  );
  await Promise.all(old.map((name) => rm(join(folder, name), { force: true })));
};

// The memory folder inside a profile folder the caller has already checked: its owner's own,
// mode 700, outside Git.
export const createMemoryFiles = ({
  profileDir,
  edition,
  now = () => new Date(),
}: {
  readonly profileDir: string;
  readonly edition: MemoryEdition;
  readonly now?: () => Date;
}) => {
  const root = join(profileDir, memoryFolderName);
  const pairingName = ({ deviceId, credential }: ConversationOwner) =>
    `${edition}-${digest(deviceId, credential)}`;
  const foldersOf = (owner: MemoryOwner) => {
    const pairing = join(root, pairingName(owner));
    return [root, pairing, join(pairing, digest(owner.account))] as const;
  };

  const existing = async (owner: MemoryOwner) => {
    if (!posixPermissions) throw new MemoryFault("unsafe");
    const folders = foldersOf(owner);
    for (const folder of folders) if (!(await isPrivateFolder(folder))) return undefined;
    return folders[2];
  };

  const load = async (owner: MemoryOwner): Promise<LoadedMemory> => {
    try {
      const folder = await existing(owner);
      if (!folder) return { ok: true, revision: firstRevision };
      const cleared = await readCleared(folder);
      const revision = cleared?.revision ?? firstRevision;
      await sweep(folder, revision);
      const record = await readRecord(folder, revision);
      return {
        ok: true,
        revision,
        ...(record ? { record } : {}),
        ...(cleared ? { clearedAt: cleared.clearedAt } : {}),
      };
    } catch (error) {
      return { ok: false, problem: problemOf(error) };
    }
  };

  const makeFolders = async (owner: MemoryOwner) => {
    if (!posixPermissions) throw new MemoryFault("unsafe");
    const folders = foldersOf(owner);
    for (const folder of folders) {
      await mkdir(folder, { mode: 0o700 }).catch((error: unknown) => {
        if (errorCode(error) !== "EEXIST") throw error;
      });
      await isPrivateFolder(folder);
    }
    return folders[2];
  };

  // Makes the folders a later save needs, and deletes what a save left when the computer stopped
  // in the middle of it. Only the one companion that saves here may call it. A save itself never
  // makes a folder, so it can't bring back the memory of a pairing whose folder was deleted.
  const prepare = async (owner: MemoryOwner): Promise<MemoryProblem | undefined> => {
    try {
      const folder = await makeFolders(owner);
      const partial = (await readdir(folder)).filter((name) => /^memory-.*\.tmp$/.test(name));
      await Promise.all(partial.map((name) => rm(join(folder, name), { force: true })));
      return undefined;
    } catch (error) {
      return problemOf(error);
    }
  };

  const revision = async (owner: MemoryOwner) => {
    const folder = await existing(owner);
    return folder === undefined ? undefined : revisionIn(folder);
  };

  const save = async (
    owner: MemoryOwner,
    expected: string,
    record: MemoryRecord,
  ): Promise<StoredSave> => {
    try {
      if ((await revision(owner)) !== expected) return "cleared";
      const file = join(foldersOf(owner)[2], recordPrefix(expected));
      const written = await writePrivateJson(file, record).then(
        () => true,
        () => false,
      );
      if ((await revision(owner)) === expected) return written ? "saved" : "failed";
      await rm(file, { force: true });
      return "cleared";
    } catch {
      return "failed";
    }
  };

  // Also repairs a damaged memory or one open to other users: its content goes either way.
  const clear = async (owner: MemoryOwner): Promise<ClearOutcome> => {
    const clearedAt = now().toISOString();
    const next = randomUUID();
    let forgotten = false;
    try {
      for (const each of foldersOf(owner)) {
        const info = await lstat(each).catch(() => undefined);
        if (info?.isDirectory() && ownedByMe(info.uid)) await chmod(each, 0o700);
      }
      const folder = await makeFolders(owner);
      await writePrivateJson(join(folder, clearedName), {
        version: memoryVersion,
        revision: next,
        clearedAt,
      } satisfies Cleared);
      forgotten = true;
      await sweep(folder, next);
      return { ok: true, clearedAt };
    } catch {
      return { ok: false, forgotten };
    }
  };

  // Whether anything was ever kept for this pairing, under any account.
  const known = async (pairing: ConversationOwner) => {
    if (!posixPermissions || !(await isPrivateFolder(root))) return false;
    return isPrivateFolder(join(root, pairingName(pairing)));
  };

  // Forgets what was said in this stretch, under every account. The rest gets a new revision,
  // so a conversation that still holds the old one ends, as after a clear.
  const forget = async (pairing: ConversationOwner, stretch: Stretch) => {
    const home = join(root, pairingName(pairing));
    try {
      if (!(await known(pairing))) return;
      for (const name of await readdir(home)) {
        const folder = join(home, name);
        await isPrivateFolder(folder);
        const record = await readRecord(folder, await revisionIn(folder));
        const rest = record && leaveOut(record, stretch);
        const next = randomUUID();
        if (rest) await writePrivateJson(join(folder, recordPrefix(next)), rest);
        await writePrivateJson(join(folder, clearedName), {
          version: memoryVersion,
          revision: next,
          clearedAt: now().toISOString(),
        } satisfies Cleared);
        await sweep(folder, next);
      }
    } catch {
      // Nobody can say what in it is from when, so all of it goes.
      await rm(home, { recursive: true, force: true, maxRetries: 3 });
    }
  };

  // Deletes what this edition kept for pairings that were removed or renewed. Nobody can open or
  // clear that memory any more.
  const keepOnly = async (pairings: readonly ConversationOwner[]) => {
    if (!posixPermissions || !(await isPrivateFolder(root))) return;
    const current = new Set(pairings.map(pairingName));
    const gone = (await readdir(root)).filter(
      (name) => name.startsWith(`${edition}-`) && !current.has(name),
    );
    for (const name of gone)
      await rm(join(root, name), { recursive: true, force: true, maxRetries: 3 });
  };

  // An opaque name for one owner's memory, so a clear hits exactly the one that was shown.
  const nameOf = (owner: MemoryOwner) => digest(edition, ...foldersOf(owner).slice(1));

  return { load, prepare, revision, save, clear, known, forget, keepOnly, nameOf };
};

export type MemoryFiles = ReturnType<typeof createMemoryFiles>;
