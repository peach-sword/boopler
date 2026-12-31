import { spawn, type ChildProcessByStdio } from "node:child_process";
import { constants as fsConstants } from "node:fs";
import { access, lstat } from "node:fs/promises";
import { constants as osConstants } from "node:os";
import { dirname, join } from "node:path";
import type { Readable, Writable } from "node:stream";

import { isCompiled } from "./assets.ts";
import type { EntryKind, EntryStat, FolderBackend, FolderDir } from "./workspace-backend.ts";

// macOS has no /proc/self/fd, and a path check can't stop a renamed or linked
// ancestor between the check and the use. The compiled helper in
// shared/native/folder-helper.c holds the directory handles instead and runs
// each operation relative to one of them (openat, fstatat, renameat, linkat,
// unlinkat). It speaks only the fixed protocol below.
export const folderHelperName = "butler-folder-helper";
export const folderHelperProtocol = "butler-folder-helper 1";

// The checkout builds it with `bun run folder-helper`; a package ships it
// beside the companion executable, in assets/native/.
export const folderHelperPath = (sourceDir: string = import.meta.dir) =>
  isCompiled(sourceDir)
    ? join(dirname(process.execPath), "assets", "native", folderHelperName)
    : join(sourceDir, "native", "build", `darwin-${process.arch}`, folderHelperName);

const op = {
  hello: 0,
  openRoot: 1,
  openDir: 2,
  close: 3,
  fstat: 4,
  getPath: 5,
  names: 6,
  lstat: 7,
  read: 8,
  create: 9,
  rename: 10,
  link: 11,
  unlink: 12,
} as const;

const errnoNames = new Map(
  Object.entries(osConstants.errno).map(([name, value]) => [value, name] as const),
);

export const helperError = (errno: number, operation: string) => {
  const code = errnoNames.get(errno) ?? `E${errno}`;
  return Object.assign(new Error(`${code}: folder helper ${operation} failed`), { code, errno });
};

export const helperUnavailable = (reason: string) =>
  Object.assign(new Error(`Native folder helper unavailable: ${reason}`), {
    code: "EHELPER",
  });

const encoder = new TextEncoder();
const utf8 = new TextDecoder("utf-8", { fatal: false });

const frame = (parts: readonly (number | string | Uint8Array)[], opcode: number) => {
  const chunks: Uint8Array[] = [Uint8Array.of(opcode)];
  for (const part of parts) {
    if (typeof part === "number") {
      const bytes = new Uint8Array(4);
      new DataView(bytes.buffer).setUint32(0, part >>> 0, true);
      chunks.push(bytes);
      continue;
    }
    const bytes = typeof part === "string" ? encoder.encode(part) : part;
    const size = new Uint8Array(4);
    new DataView(size.buffer).setUint32(0, bytes.length, true);
    chunks.push(size, bytes);
  }
  const length = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const out = new Uint8Array(4 + length);
  new DataView(out.buffer).setUint32(0, length, true);
  let offset = 4;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
};

type Cursor = { readonly view: DataView; readonly bytes: Uint8Array; offset: number };

const need = (c: Cursor, bytes: number) => {
  if (c.offset + bytes > c.bytes.length) throw helperUnavailable("it sent a short reply");
};
const takeU8 = (c: Cursor) => {
  need(c, 1);
  return c.view.getUint8(c.offset++);
};
const takeU32 = (c: Cursor) => {
  need(c, 4);
  const value = c.view.getUint32(c.offset, true);
  c.offset += 4;
  return value;
};
const takeI64 = (c: Cursor) => {
  need(c, 8);
  const value = c.view.getBigInt64(c.offset, true);
  c.offset += 8;
  return Number(value);
};
const takeBytes = (c: Cursor) => {
  const length = takeU32(c);
  need(c, length);
  const bytes = c.bytes.slice(c.offset, c.offset + length);
  c.offset += length;
  return bytes;
};

const kindOf = (mode: number): EntryKind => {
  const type = mode & 0o170000;
  return type === 0o100000
    ? "file"
    : type === 0o040000
      ? "dir"
      : type === 0o120000
        ? "symlink"
        : "other";
};

const takeStat = (c: Cursor): EntryStat => {
  const dev = takeI64(c);
  const ino = takeI64(c);
  const mode = takeU32(c);
  const nlink = takeU32(c);
  const size = takeI64(c);
  const mtimeSec = takeI64(c);
  const mtimeNsec = takeI64(c);
  const ctimeSec = takeI64(c);
  const ctimeNsec = takeI64(c);
  return {
    kind: kindOf(mode),
    dev,
    ino,
    nlink,
    size,
    mode,
    mtimeMs: mtimeSec * 1e3 + mtimeNsec / 1e6,
    ctimeMs: ctimeSec * 1e3 + ctimeNsec / 1e6,
  };
};

type Helper = {
  readonly call: (
    opcode: number,
    name: string,
    parts: readonly (number | string | Uint8Array)[],
  ) => Promise<Cursor>;
  readonly alive: () => boolean;
};

// One helper process per companion. Requests go out in order and the helper
// answers them in order, so a queue pairs each reply with its request. The
// process doesn't keep the companion running while nothing waits for it.
const startHelper = (path: string): Helper => {
  const child: ChildProcessByStdio<Writable, Readable, null> = spawn(path, [], {
    stdio: ["pipe", "pipe", "ignore"],
    env: {},
  });
  const pending: {
    readonly name: string;
    readonly resolve: (reply: Cursor) => void;
    readonly reject: (error: Error) => void;
  }[] = [];
  let stopped: Error | undefined;
  let buffered = Buffer.alloc(0);
  // Ref and unref only when the helper turns busy or idle: Bun counts
  // repeated calls, so a second ref would outlive the matching unref.
  let held: boolean | undefined;
  const refs = () => {
    const busy = pending.length > 0;
    if (held === busy) return;
    held = busy;
    const streams = [child.stdin, child.stdout] as unknown as {
      ref?: () => void;
      unref?: () => void;
    }[];
    if (busy) {
      child.ref();
      for (const stream of streams) stream.ref?.();
    } else {
      child.unref();
      for (const stream of streams) stream.unref?.();
    }
  };
  const stop = (error: Error) => {
    if (stopped) return;
    stopped = error;
    for (const request of pending.splice(0)) request.reject(error);
    child.kill("SIGKILL");
    refs();
  };
  child.on("error", (error) => stop(helperUnavailable(error.message)));
  child.on("exit", (code, signal) =>
    stop(helperUnavailable(`it stopped (${signal ?? `exit ${code}`})`)),
  );
  child.stdin.on("error", (error) =>
    stop(helperUnavailable(`it stopped reading requests (${error.message})`)),
  );
  child.stdout.on("data", (chunk: Buffer) => {
    buffered = Buffer.concat([buffered, chunk]);
    while (buffered.length >= 4) {
      const length = buffered.readUInt32LE(0);
      if (buffered.length < 4 + length) break;
      const body = new Uint8Array(buffered.subarray(4, 4 + length));
      buffered = buffered.subarray(4 + length);
      const request = pending.shift();
      if (!request) {
        stop(helperUnavailable("it answered a request nobody made"));
        return;
      }
      const cursor: Cursor = { view: new DataView(body.buffer), bytes: body, offset: 1 };
      if (body[0] === 0) request.resolve(cursor);
      else if (body.length === 5)
        request.reject(helperError(cursor.view.getUint32(1, true), request.name));
      else request.reject(helperUnavailable("it sent a malformed error"));
    }
    refs();
  });
  refs();
  return {
    alive: () => !stopped,
    call: (opcode, name, parts) =>
      new Promise((resolve, reject) => {
        if (stopped) return reject(stopped);
        pending.push({ name, resolve, reject });
        refs();
        child.stdin.write(frame(parts, opcode));
      }),
  };
};

const checkHelperFile = async (path: string) => {
  const stat = await lstat(path).catch(() => undefined);
  if (!stat)
    throw helperUnavailable(
      isCompiled(import.meta.dir)
        ? `${folderHelperName} is missing from the package`
        : `${folderHelperName} isn't built; run \`bun run folder-helper\``,
    );
  if (!stat.isFile()) throw helperUnavailable(`${folderHelperName} isn't a regular file`);
  if (process.getuid && stat.uid !== process.getuid() && stat.uid !== 0)
    throw helperUnavailable(`${folderHelperName} belongs to another user`);
  if (stat.mode & 0o022) throw helperUnavailable(`others can change ${folderHelperName}`);
  await access(path, fsConstants.X_OK).catch(() => {
    throw helperUnavailable(`${folderHelperName} isn't executable`);
  });
};

export const createMacosFolderBackend = (path: string = folderHelperPath()): FolderBackend => {
  let helper: Helper | undefined;
  let starting: Promise<Helper> | undefined;

  const current = async () => {
    if (helper?.alive()) return helper;
    starting ??= (async () => {
      await checkHelperFile(path);
      const started = startHelper(path);
      const hello = await started.call(op.hello, "hello", []);
      const protocol = utf8.decode(takeBytes(hello));
      if (protocol !== folderHelperProtocol)
        throw helperUnavailable(`it speaks "${protocol}", not "${folderHelperProtocol}"`);
      helper = started;
      return started;
    })().finally(() => {
      starting = undefined;
    });
    return starting;
  };

  const dirs = new WeakMap<FolderDir, { readonly helper: Helper; readonly handle: number }>();

  const own = (dir: FolderDir) => {
    const found = dirs.get(dir);
    if (!found) throw new Error("Folder handle from another backend");
    if (!found.helper.alive()) throw helperUnavailable("it stopped while a folder was open");
    return found;
  };

  const wrap = (owner: Helper, handle: number): FolderDir => {
    let closed = false;
    const call = (
      opcode: number,
      name: string,
      parts: readonly (number | string | Uint8Array)[],
    ) => {
      if (closed) return Promise.reject(new Error("Folder handle closed"));
      if (!owner.alive())
        return Promise.reject(helperUnavailable("it stopped while a folder was open"));
      return owner.call(opcode, name, [handle, ...parts]);
    };
    const dir: FolderDir = {
      stat: async () => takeStat(await call(op.fstat, "stat", [])),
      path: async () => utf8.decode(takeBytes(await call(op.getPath, "path", []))),
      openDir: async (name) => {
        const reply = await call(op.openDir, "openDir", [name]);
        return wrap(owner, takeU32(reply));
      },
      names: async () => {
        const reply = await call(op.names, "names", []);
        const count = takeU32(reply);
        return Array.from({ length: count }, () => utf8.decode(takeBytes(reply)));
      },
      lstat: async (name) => {
        try {
          return takeStat(await call(op.lstat, "lstat", [name]));
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
          throw error;
        }
      },
      read: async (name, maxBytes) => {
        const reply = await call(op.read, "read", [name, maxBytes]);
        const stat = takeStat(reply);
        const regular = takeU8(reply) === 1;
        const bytes = takeBytes(reply);
        return { stat, bytes: regular ? bytes : undefined };
      },
      createExclusive: async (name, content, mode) => {
        await call(op.create, "create", [
          name,
          mode === undefined ? 0xffffffff : mode & 0o777,
          typeof content === "string" ? encoder.encode(content) : content,
        ]);
      },
      rename: async (name, to, toName) => {
        const target = own(to);
        if (target.helper !== owner)
          throw helperUnavailable("it restarted while a folder was open");
        await call(op.rename, "rename", [name, target.handle, toName]);
      },
      link: async (name, to, toName) => {
        const target = own(to);
        if (target.helper !== owner)
          throw helperUnavailable("it restarted while a folder was open");
        await call(op.link, "link", [name, target.handle, toName]);
      },
      unlink: async (name) => {
        await call(op.unlink, "unlink", [name]);
      },
      close: async () => {
        if (closed) return;
        closed = true;
        if (owner.alive()) await owner.call(op.close, "close", [handle]);
      },
    };
    dirs.set(dir, { helper: owner, handle });
    return dir;
  };

  return {
    id: "macos-helper",
    openRoot: async (rootPath) => {
      const owner = await current();
      const reply = await owner.call(op.openRoot, "openRoot", [rootPath]);
      return wrap(owner, takeU32(reply));
    },
  };
};
