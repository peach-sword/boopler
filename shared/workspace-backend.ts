import { constants, type Stats } from "node:fs";
import {
  link,
  lstat,
  open,
  opendir,
  realpath,
  rename,
  unlink,
  type FileHandle,
} from "node:fs/promises";

// The directory-handle operations the workspace boundary needs. Every name is
// one plain path component looked up relative to an open directory, so a
// renamed or symlinked ancestor can't redirect a later operation.
export type EntryKind = "file" | "dir" | "symlink" | "other";

export type EntryStat = {
  readonly kind: EntryKind;
  readonly dev: number;
  readonly ino: number;
  readonly nlink: number;
  readonly size: number;
  readonly mode: number;
  readonly mtimeMs: number;
  readonly ctimeMs: number;
};

export type FolderDir = {
  readonly stat: () => Promise<EntryStat>;
  // The directory's real path, as the system reports it for the open handle.
  readonly path: () => Promise<string>;
  readonly openDir: (name: string) => Promise<FolderDir>;
  readonly names: () => Promise<readonly string[]>;
  // Undefined when the entry doesn't exist.
  readonly lstat: (name: string) => Promise<EntryStat | undefined>;
  // Opens the entry without following a link and reads at most maxBytes; bytes
  // is undefined when the opened entry isn't a regular file.
  readonly read: (
    name: string,
    maxBytes: number,
  ) => Promise<{ readonly stat: EntryStat; readonly bytes: Uint8Array | undefined }>;
  // Creates a new mode-600 file, writes it, applies mode if given and syncs it.
  readonly createExclusive: (
    name: string,
    content: string | Uint8Array,
    mode: number | undefined,
  ) => Promise<void>;
  readonly rename: (name: string, to: FolderDir, toName: string) => Promise<void>;
  readonly link: (name: string, to: FolderDir, toName: string) => Promise<void>;
  readonly unlink: (name: string) => Promise<void>;
  readonly close: () => Promise<void>;
};

export type FolderBackend = {
  readonly id: "linux-proc-fd" | "macos-helper";
  readonly openRoot: (path: string) => Promise<FolderDir>;
};

export const entryKind = (stat: Pick<Stats, "isFile" | "isDirectory" | "isSymbolicLink">) =>
  stat.isFile() ? "file" : stat.isDirectory() ? "dir" : stat.isSymbolicLink() ? "symlink" : "other";

const fromStats = (stat: Stats): EntryStat => ({
  kind: entryKind(stat),
  dev: stat.dev,
  ino: stat.ino,
  nlink: stat.nlink,
  size: stat.size,
  mode: stat.mode,
  mtimeMs: stat.mtimeMs,
  ctimeMs: stat.ctimeMs,
});

const missing = (error: NodeJS.ErrnoException) => {
  if (error.code === "ENOENT") return undefined;
  throw error;
};

// Linux reaches a name relative to an open directory through /proc/self/fd.
const linuxHandles = new WeakMap<FolderDir, FileHandle>();

const linuxAt = (dir: FolderDir, name: string) => {
  const handle = linuxHandles.get(dir);
  if (!handle) throw new Error("Folder handle from another backend");
  return `/proc/self/fd/${handle.fd}/${name}`;
};

const linuxDir = (handle: FileHandle): FolderDir => {
  const self = `/proc/self/fd/${handle.fd}`;
  const at = (name: string) => `${self}/${name}`;
  const dir: FolderDir = {
    stat: async () => fromStats(await handle.stat()),
    path: () => realpath(self),
    openDir: async (name) =>
      linuxDir(
        await open(at(name), constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW),
      ),
    names: async () => {
      const names: string[] = [];
      for await (const entry of await opendir(self)) names.push(entry.name);
      return names;
    },
    lstat: (name) => lstat(at(name)).then(fromStats, missing),
    read: async (name, maxBytes) => {
      const file = await open(
        at(name),
        constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
      );
      try {
        const stat = fromStats(await file.stat());
        if (stat.kind !== "file") return { stat, bytes: undefined };
        const buffer = Buffer.alloc(maxBytes);
        const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
        return { stat, bytes: buffer.subarray(0, bytesRead) };
      } finally {
        await file.close();
      }
    },
    createExclusive: async (name, content, mode) => {
      const file = await open(
        at(name),
        constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
        0o600,
      );
      try {
        await file.writeFile(content);
        if (mode !== undefined) await file.chmod(mode & 0o777);
        await file.sync();
      } finally {
        await file.close();
      }
    },
    rename: (name, to, toName) => rename(at(name), linuxAt(to, toName)),
    link: (name, to, toName) => link(at(name), linuxAt(to, toName)),
    unlink: (name) => unlink(at(name)),
    close: () => handle.close(),
  };
  linuxHandles.set(dir, handle);
  return dir;
};

export const linuxFolderBackend: FolderBackend = {
  id: "linux-proc-fd",
  openRoot: async (path) =>
    linuxDir(await open(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW)),
};
