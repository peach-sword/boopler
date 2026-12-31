import { open, readdir, readFile, rename, rm, stat } from "node:fs/promises";
import { dirname, join } from "node:path";

import { posixPermissions } from "./desktop.ts";

// Windows can't open a folder to flush it; there the rename itself is durable
// once the file's own data is flushed.
const flushFolder = async (folder: string) => {
  if (process.platform === "win32") return;
  const handle = await open(folder, "r");
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
};

// The new content reaches the disk before the rename, and the rename before
// the call returns, so a crash leaves either the old or the new file.
export const writePrivateJson = async (path: string, value: unknown) => {
  const temporary = `${path}.${process.pid}.${crypto.randomUUID().slice(0, 8)}.tmp`;
  const handle = await open(temporary, "wx", 0o600);
  try {
    try {
      await handle.writeFile(`${JSON.stringify(value, null, 2)}\n`);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(temporary, path);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
  await flushFolder(dirname(path));
};

// A crash in the middle of writing leaves the new content behind under this name, and nobody would
// ever delete it. Only for a folder in which no other program writes right now.
export const removeHalfWritten = async (folder: string) => {
  const names = (await readdir(folder)).filter((name) => /\.\d+\.[\da-f]{8}\.tmp$/.test(name));
  await Promise.all(names.map((name) => rm(join(folder, name), { force: true })));
};

const ownUid = () => (posixPermissions ? process.getuid?.() : undefined);

export const readPrivateJson = async (
  path: string,
): Promise<Record<string, unknown> | undefined> => {
  const info = await stat(path).catch(() => undefined);
  if (!info) return undefined;
  if (posixPermissions && (info.mode & 0o077) !== 0)
    throw new Error(`${path} is readable by other users; run chmod 600 on it`);
  const uid = ownUid();
  if (uid !== undefined && info.uid !== uid) throw new Error(`${path} belongs to another user`);
  const value: unknown = JSON.parse(await readFile(path, "utf8"));
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new Error(`${path} is not a JSON object`);
  return value as Record<string, unknown>;
};
