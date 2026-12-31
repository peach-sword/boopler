import { lstat, opendir, realpath } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";
import { homedir } from "node:os";

import {
  linuxFolderBackend,
  type EntryStat,
  type FolderBackend,
  type FolderDir,
} from "./workspace-backend.ts";
import { createMacosFolderBackend } from "./workspace-macos.ts";

export const maxFileBytes = 32 * 1024;
const maxMatches = 12;
const maxListEntries = 100;
const maxSearchMatches = 25;
const maxSearchDepth = 4;
const maxScannedEntries = 2_000;

export const isProtectedName = (name: string) =>
  name.startsWith(".") ||
  /(?:^|[-_.\s])(?:credentials?|secrets?|tokens?|auth(?:entication|orization)?|oauth|sessions?|cookies?|logins?|passwords?|passwd|shadow|keyrings?|keychains?|keystores?|private[-_\s]?key|ssh|gpg|sudoers|env|pairing|paired[-_\s]?devices?|authorized[-_\s]?keys|known[-_\s]?hosts)(?:$|[-_.\s])/i.test(
    name,
  ) ||
  /^(?:devices\.(?:json(?:\..+)?|lock)|journal\.(?:json(?:\..+)?|lock)|control\.sock|chatgpt-(?:host|client|auth)\.(?:json(?:\..+)?|lock))$/i.test(
    name,
  ) ||
  /(?:^id_(?:rsa|dsa|ecdsa|ed25519)|\.(?:pem|key|crt|cer|csr|der|p12|pfx|kdbx|jks|sqlite|db|sock)$)/i.test(
    name,
  );

const profileMarkers = async (hasEntry: (name: string) => Promise<boolean>) => {
  const [devices, lock, control, cert, key, ca, caKey, host, client, chatgptAuth, journal] =
    await Promise.all([
      hasEntry("devices.json"),
      hasEntry("devices.lock"),
      hasEntry("control.sock"),
      hasEntry("companion.crt"),
      hasEntry("companion.key"),
      hasEntry("ca.crt"),
      hasEntry("ca.key"),
      hasEntry("chatgpt-host.json"),
      hasEntry("chatgpt-client.json"),
      hasEntry("chatgpt-auth.json"),
      hasEntry("journal.json"),
    ]);
  return (
    (cert && key) ||
    (ca && caKey) ||
    ((devices || lock || control) && (ca || cert || key || lock || control)) ||
    (chatgptAuth && (host || client)) ||
    (host && client) ||
    (journal && (await hasEntry("backups")))
  );
};

export const isProfileDirectory = (dir: string) =>
  profileMarkers((name) =>
    lstat(join(dir, name)).then(
      () => true,
      (error: NodeJS.ErrnoException) => error.code !== "ENOENT",
    ),
  );

// The selected root's own test at startup: a marker the system won't let us
// look up is no answer either way, so the error goes to the caller, which
// keeps the root unavailable instead of calling it a profile.
const isProfileRoot = (dir: string) =>
  profileMarkers((name) =>
    lstat(join(dir, name)).then(
      () => true,
      (error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return false;
        throw error;
      },
    ),
  );

// What the startup check reads about a selected root. Each step can fail for
// lack of access, which keeps the root unavailable; the probe repeats them.
const reachRoot = async (path: string) => {
  const stat = await lstat(path);
  if (!stat.isDirectory()) return { stat, real: undefined, profile: false };
  const real = await realpath(path);
  return { stat, real, profile: await isProfileRoot(path) };
};

// The same test through an open directory handle. An entry that can't be
// checked counts as present, so doubt keeps a folder protected.
const isProfileHandle = (dir: FolderDir) =>
  profileMarkers((name) =>
    dir.lstat(name).then(
      (stat) => stat !== undefined,
      () => true,
    ),
  );

const isProfileChild = async (dir: FolderDir, name: string) => {
  const child = await dir.openDir(name).catch(() => undefined);
  if (!child) return true;
  try {
    return await isProfileHandle(child);
  } finally {
    await child.close();
  }
};

let macosBackend: FolderBackend | undefined;

// Linux anchors through /proc/self/fd; macOS through the compiled helper.
// Any other system has no boundary, so its folders stay unavailable.
export const platformFolderBackend = (platform: string = process.platform) => {
  if (platform === "linux") return linuxFolderBackend;
  if (platform === "darwin") return (macosBackend ??= createMacosFolderBackend());
  return undefined;
};

export const hasProtectedAncestor = async (path: string) => {
  let current = path;
  for (;;) {
    if (await isProfileDirectory(current)) return true;
    const parent = dirname(current);
    if (parent === current) return false;
    current = parent;
  }
};

export const isAllowedRelativePath = (path: string) =>
  path.length > 0 &&
  !isAbsolute(path) &&
  !path.includes("\\") &&
  path
    .split("/")
    .every(
      (part) =>
        part && part !== "." && part !== ".." && !isProtectedName(part) && !/[\p{Cc}]/u.test(part),
    );

export const isUnderDirectory = (root: string, path: string) =>
  path === root || path.startsWith(root + sep);

export const isProtectedRoot = (path: string) =>
  path === "/" ||
  path === homedir() ||
  [
    "/etc",
    "/usr",
    "/bin",
    "/sbin",
    "/lib",
    "/lib64",
    "/var",
    "/proc",
    "/sys",
    "/dev",
    "/run",
    "/root",
    "/private/etc",
    "/private/var/db",
    "/private/var/root",
    "/System",
    "/Library",
    "/Windows",
    "/Program Files",
  ].some((root) => isUnderDirectory(root, path));

export type Identity = { readonly dev: number; readonly ino: number };
export const sameIdentity = (a: Identity, b: Identity) => a.dev === b.dev && a.ino === b.ino;

export type FileMetadata = Identity & {
  readonly mtimeMs: number;
  readonly ctimeMs: number;
  readonly size: number;
  readonly mode: number;
};

export type FileTarget = {
  readonly root: string;
  readonly path: string;
  readonly parent: Identity;
  readonly file?: FileMetadata;
};

export type WorkspaceRoot = { readonly name: string; readonly directory: string };

export type WorkspaceListEntry = {
  readonly path: string;
  readonly name: string;
  readonly type: "file" | "dir";
  readonly size?: number;
};

export type WorkspaceSearchMatch = {
  readonly path: string;
  readonly match: "name" | "content";
};

export type RawFileInspection = {
  readonly exists: boolean;
  readonly isFile: boolean;
  readonly isSymlink: boolean;
  readonly dev?: number;
  readonly ino?: number;
  readonly nlink?: number;
  readonly size?: number;
  readonly mode?: number;
  readonly mtimeMs?: number;
  readonly ctimeMs?: number;
};

export type ProtectedMaskEntry = {
  readonly relativePath: string;
  readonly kind: "file" | "dir";
};

export const sameFileMetadata = (a: FileMetadata | undefined, b: FileMetadata | undefined) => {
  if (!a && !b) return true;
  if (!a || !b) return false;
  return (
    sameIdentity(a, b) &&
    a.mtimeMs === b.mtimeMs &&
    a.ctimeMs === b.ctimeMs &&
    a.size === b.size &&
    a.mode === b.mode
  );
};

export const sameFileTarget = (a: FileTarget | undefined, b: FileTarget | undefined) => {
  if (!a || !b) return false;
  return (
    a.root === b.root &&
    a.path === b.path &&
    sameIdentity(a.parent, b.parent) &&
    sameFileMetadata(a.file, b.file)
  );
};

export type WorkspaceStatus =
  | { readonly usable: true; readonly backend: FolderBackend["id"] }
  | { readonly usable: false; readonly reason: string };

const unusableReason = (error: unknown) => {
  const { code, message } = error as NodeJS.ErrnoException;
  if (code === "EHELPER") return message;
  if (code === "EPERM" || code === "EACCES")
    return "The system denied access to the selected folder";
  if (code === "ENOENT" || code === "ENOTDIR") return "The selected folder no longer exists";
  if (code === "ELOOP") return "The selected folder is now a link";
  if (message === "Workspace root changed")
    return "The selected folder was replaced since Boopler opened it";
  if (message === "Protected path" || message === "Workspace path changed")
    return "The selected folder is no longer eligible";
  return `The selected folder can't be opened safely (${code ?? "error"})`;
};

const sameEligibleFile = (stat: EntryStat, file: FileMetadata) =>
  stat.kind === "file" &&
  stat.nlink === 1 &&
  sameIdentity(stat, file) &&
  stat.mtimeMs === file.mtimeMs &&
  stat.ctimeMs === file.ctimeMs &&
  stat.mode === file.mode &&
  stat.size === file.size;

export const createWorkspace = async (
  configured: readonly WorkspaceRoot[],
  protectedDirectories: readonly string[] = [],
  // null leaves the roots without a boundary, so they report unavailable.
  boundary: FolderBackend | null | undefined = platformFolderBackend(),
) => {
  const backend = boundary ?? undefined;
  const deniedDirs = await Promise.all(
    protectedDirectories.map(async (dir) => {
      if (!isAbsolute(dir)) throw new Error("Invalid protected directory");
      const resolved = resolve(dir);
      return realpath(resolved).catch(() => resolved);
    }),
  );
  const inDeniedDir = (path: string) => deniedDirs.some((dir) => isUnderDirectory(dir, path));
  const roots = new Map<string, { path: string; identity: Identity }>();
  // A saved root the system can't reach at startup, such as a moved folder or
  // denied access, stays configured but unavailable until the next start; it
  // is never opened and never takes a new identity.
  const unreachable = new Map<string, { path: string; error: unknown }>();
  const names: string[] = [];
  for (const { name, directory } of configured) {
    if (!/^[\w-]+$/.test(name) || names.includes(name) || !isAbsolute(directory))
      throw new Error("Invalid workspace root");
    const path = resolve(directory);
    if (
      isProtectedRoot(path) ||
      inDeniedDir(path) ||
      path.split(sep).slice(1).some(isProtectedName)
    )
      throw new Error("Protected workspace root");
    names.push(name);
    const checked = await (async () => {
      const { stat, real, profile } = await reachRoot(path);
      return {
        stat,
        eligible:
          stat.isDirectory() &&
          real === path &&
          !profile &&
          !(await hasProtectedAncestor(dirname(path))),
      };
    })().catch((error: unknown) => {
      if (typeof (error as NodeJS.ErrnoException).code !== "string") throw error;
      unreachable.set(name, { path, error });
      return undefined;
    });
    if (!checked) continue;
    if (!checked.eligible) throw new Error("Protected workspace root");
    roots.set(name, { path, identity: { dev: checked.stat.dev, ino: checked.stat.ino } });
  }

  const withDirectory = async <T>(
    rootName: string,
    relativeDir: string,
    fn: (
      dir: FolderDir,
      dirPath: string,
      rootInfo: { path: string; identity: Identity },
    ) => Promise<T>,
  ) => {
    const missing = unreachable.get(rootName);
    if (missing) throw missing.error;
    const root = roots.get(rootName);
    const normalizedDir = relativeDir === "." ? "" : relativeDir;
    if (!root || (normalizedDir && !isAllowedRelativePath(normalizedDir)))
      throw new Error("Protected or unconfigured path");
    // Anchor every lookup to an open directory; a renamed or symlinked ancestor
    // cannot redirect a later file operation to a different directory.
    if (!backend) throw new Error("Anchored workspace operations unavailable");
    let current = await backend.openRoot(root.path);
    try {
      if (!sameIdentity(await current.stat(), root.identity))
        throw new Error("Workspace root changed");
      if (await isProfileHandle(current)) throw new Error("Protected path");
      const parts = normalizedDir ? normalizedDir.split("/") : [];
      for (const part of parts) {
        const next = await current.openDir(part);
        if ((await next.stat()).dev !== root.identity.dev) {
          await next.close();
          throw new Error("Workspace mount boundary");
        }
        if (await isProfileHandle(next)) {
          await next.close();
          throw new Error("Protected path");
        }
        await current.close();
        current = next;
      }
      const dirPath = normalizedDir ? join(root.path, normalizedDir) : root.path;
      if ((await current.path()) !== dirPath) throw new Error("Workspace path changed");
      if (inDeniedDir(dirPath)) throw new Error("Protected path");
      return await fn(current, dirPath, root);
    } finally {
      await current.close();
    }
  };

  const withParent = async <T>(
    rootName: string,
    path: string,
    fn: (parent: FolderDir, name: string) => Promise<T>,
  ) => {
    if (!isAllowedRelativePath(path)) throw new Error("Protected or unconfigured path");
    const dirPart = dirname(path);
    const name = basename(path);
    return withDirectory(rootName, dirPart, async (parent, parentPath) => {
      if (inDeniedDir(join(parentPath, name))) throw new Error("Protected path");
      return fn(parent, name);
    });
  };

  const inspect = async (root: string, path: string, allowMissing = false): Promise<FileTarget> =>
    withParent(root, path, async (parent, name) => {
      const parentStat = await parent.stat();
      const stat = await parent.lstat(name);
      if (!stat && !allowMissing)
        throw Object.assign(new Error("ENOENT: no such document"), { code: "ENOENT" });
      if (stat && (stat.kind !== "file" || stat.nlink !== 1 || stat.size > maxFileBytes))
        throw new Error("File is not an eligible regular document");
      return {
        root,
        path,
        parent: { dev: parentStat.dev, ino: parentStat.ino },
        ...(stat
          ? {
              file: {
                dev: stat.dev,
                ino: stat.ino,
                mtimeMs: stat.mtimeMs,
                ctimeMs: stat.ctimeMs,
                size: stat.size,
                mode: stat.mode,
              },
            }
          : {}),
      };
    });

  const inspectRaw = async (root: string, path: string): Promise<RawFileInspection> =>
    withParent(root, path, async (parent, name) => {
      const stat = await parent.lstat(name);
      if (!stat) return { exists: false, isFile: false, isSymlink: false };
      return {
        exists: true,
        isFile: stat.kind === "file",
        isSymlink: stat.kind === "symlink",
        dev: stat.dev,
        ino: stat.ino,
        nlink: stat.nlink,
        size: stat.size,
        mode: stat.mode,
        mtimeMs: stat.mtimeMs,
        ctimeMs: stat.ctimeMs,
      };
    });

  const parseRootSelector = (selector?: string) => {
    const trimmed = selector?.trim() ?? "";
    if (!trimmed || trimmed === ".") return { selected: [...names], rel: "" };
    const clean = trimmed.replace(/\/+$/, "");
    const [prefix, ...rest] = clean.split("/");
    if (names.includes(prefix!)) {
      return { selected: [prefix!], rel: rest.join("/") };
    }
    return { selected: [...names], rel: clean };
  };

  const list = async (selector?: string): Promise<readonly WorkspaceListEntry[]> => {
    const { selected, rel } = parseRootSelector(selector);
    if (rel && !isAllowedRelativePath(rel)) throw new Error("Protected path");
    const results: WorkspaceListEntry[] = [];
    for (const rootName of selected) {
      let foundDir = true;
      await withDirectory(rootName, rel, async (dirHandle, dirPath, rootInfo) => {
        for (const name of await dirHandle.names()) {
          if (results.length >= maxListEntries) break;
          if (!isAllowedRelativePath(name)) continue;
          const full = join(dirPath, name);
          if (inDeniedDir(full)) continue;
          const stat = await dirHandle.lstat(name);
          if (!stat || stat.kind === "symlink" || stat.dev !== rootInfo.identity.dev) continue;
          const relEntry = rel ? `${rel}/${name}` : name;
          if (stat.kind === "dir") {
            if (await isProfileChild(dirHandle, name)) continue;
            results.push({ path: `${rootName}/${relEntry}`, name, type: "dir" });
          } else if (stat.kind === "file" && stat.nlink === 1 && stat.size <= maxFileBytes) {
            results.push({
              path: `${rootName}/${relEntry}`,
              name,
              type: "file",
              size: stat.size,
            });
          }
        }
      }).catch((error: NodeJS.ErrnoException) => {
        if (rel && error.code === "ENOENT" && selected.length > 1) {
          foundDir = false;
          return;
        }
        throw error;
      });
      if (!foundDir) continue;
    }
    results.sort((a, b) => a.path.localeCompare(b.path));
    return results;
  };

  const search = async (
    query: string,
    rootSelector?: string,
  ): Promise<readonly WorkspaceSearchMatch[]> => {
    const needle = query.trim().toLowerCase();
    if (!needle) throw new Error("Missing search query");
    const { selected, rel } = parseRootSelector(rootSelector);
    if (rel && !isAllowedRelativePath(rel)) throw new Error("Protected path");
    const matches: WorkspaceSearchMatch[] = [];
    let scanned = 0;

    const walk = async (rootName: string, currentRel: string, depth: number) => {
      if (depth > maxSearchDepth || matches.length >= maxSearchMatches) return;
      const subdirs: string[] = [];
      await withDirectory(rootName, currentRel, async (dirHandle, dirPath, rootInfo) => {
        for (const name of await dirHandle.names()) {
          if (matches.length >= maxSearchMatches) break;
          if (++scanned > maxScannedEntries) throw new Error("Workspace search is too broad");
          if (!isAllowedRelativePath(name)) continue;
          const full = join(dirPath, name);
          if (inDeniedDir(full)) continue;
          const stat = await dirHandle.lstat(name);
          if (!stat || stat.kind === "symlink" || stat.dev !== rootInfo.identity.dev) continue;
          const relEntry = currentRel ? `${currentRel}/${name}` : name;
          if (stat.kind === "dir") {
            if (await isProfileChild(dirHandle, name)) continue;
            subdirs.push(relEntry);
            continue;
          }
          if (stat.kind !== "file" || stat.nlink !== 1 || stat.size > maxFileBytes) continue;
          if (name.toLowerCase().includes(needle)) {
            matches.push({ path: `${rootName}/${relEntry}`, match: "name" });
            continue;
          }
          const opened = await dirHandle.read(name, maxFileBytes + 1).catch(() => undefined);
          if (!opened?.bytes) continue;
          if (
            opened.stat.kind !== "file" ||
            opened.stat.nlink !== 1 ||
            opened.stat.size > maxFileBytes ||
            opened.bytes.length > maxFileBytes
          )
            continue;
          const text = new TextDecoder("utf-8", { fatal: false }).decode(opened.bytes);
          if (text.toLowerCase().includes(needle)) {
            matches.push({ path: `${rootName}/${relEntry}`, match: "content" });
          }
        }
      });
      for (const subdir of subdirs) {
        if (matches.length >= maxSearchMatches) break;
        await walk(rootName, subdir, depth + 1);
      }
    };

    for (const rootName of selected) {
      await walk(rootName, rel, 0);
    }
    return matches;
  };

  const listProtectedEntries = async (rootName: string): Promise<readonly ProtectedMaskEntry[]> => {
    const maxMaskDepth = 16;
    const masked: ProtectedMaskEntry[] = [];
    let scanned = 0;
    const walk = async (currentRel: string, depth: number) => {
      if (depth > maxMaskDepth) throw new Error("Workspace tree too deep for scoped shell masking");
      const subdirs: string[] = [];
      await withDirectory(rootName, currentRel, async (dirHandle, dirPath, rootInfo) => {
        for (const name of await dirHandle.names()) {
          if (++scanned > maxScannedEntries) throw new Error("Workspace scan limit exceeded");
          const relEntry = currentRel ? `${currentRel}/${name}` : name;
          const full = join(dirPath, name);
          const stat = await dirHandle.lstat(name);
          if (!stat || stat.kind === "symlink") continue;
          const denied =
            isProtectedName(name) ||
            inDeniedDir(full) ||
            stat.dev !== rootInfo.identity.dev ||
            (stat.kind === "dir" && (await isProfileChild(dirHandle, name))) ||
            (stat.kind === "file" && stat.nlink !== 1);
          if (denied) {
            if (stat.kind === "dir") masked.push({ relativePath: relEntry, kind: "dir" });
            else if (stat.kind === "file") masked.push({ relativePath: relEntry, kind: "file" });
            continue;
          }
          if (stat.kind === "dir") subdirs.push(relEntry);
        }
      });
      for (const subdir of subdirs) await walk(subdir, depth + 1);
    };
    await walk("", 0);
    return masked;
  };

  const find = async (selector: string, allowMissing: boolean): Promise<readonly FileTarget[]> => {
    const trimmed = selector.trim();
    if (!trimmed) throw new Error("Missing file target");
    const [prefix, ...rest] = trimmed.split("/");
    const selected = rest.length && names.includes(prefix!) ? [prefix!] : [...names];
    const path = rest.length && names.includes(prefix!) ? rest.join("/") : trimmed;
    if (!isAllowedRelativePath(path)) throw new Error("Protected path");
    const exact = await Promise.all(
      selected.map((root) =>
        inspect(root, path, allowMissing).catch((error: NodeJS.ErrnoException) => {
          if (error.code === "ENOENT") return undefined;
          throw error;
        }),
      ),
    );
    const found = exact.filter((target): target is FileTarget => !!target);
    if (found.length || allowMissing || path.includes("/")) return found;
    const matches: FileTarget[] = [];
    for (const root of selected) {
      const missing = unreachable.get(root);
      if (missing) throw missing.error;
      const directory = roots.get(root)!;
      if (!sameIdentity(await lstat(directory.path), directory.identity))
        throw new Error("Workspace root changed");
      const entries = await opendir(directory.path);
      let scanned = 0;
      for await (const entry of entries) {
        if (++scanned > maxScannedEntries) throw new Error("Workspace search is too broad");
        if (!entry.isFile() || !isAllowedRelativePath(entry.name)) continue;
        if (
          basename(entry.name, "." + entry.name.split(".").at(-1)).toLowerCase() !==
          path.toLowerCase()
        )
          continue;
        const candidate = await lstat(join(directory.path, entry.name)).catch(
          (error: NodeJS.ErrnoException) => {
            if (error.code === "ENOENT") return undefined;
            throw error;
          },
        );
        if (!candidate?.isFile() || candidate.nlink !== 1 || candidate.size > maxFileBytes)
          continue;
        matches.push(await inspect(root, entry.name));
        if (matches.length > maxMatches) throw new Error("Too many matching documents");
      }
    }
    return matches;
  };

  const resolveRenameDestination = async (
    target: FileTarget,
    newName: string,
  ): Promise<FileTarget> => {
    const clean = newName.trim();
    if (!clean || clean.includes("/") || clean.includes("\\") || !isAllowedRelativePath(clean))
      throw new Error("Invalid or protected destination filename");
    const parentRel = dirname(target.path);
    const destPath = parentRel === "." ? clean : `${parentRel}/${clean}`;
    if (destPath === target.path) throw new Error("Destination matches source");
    const dest = await inspect(target.root, destPath, true);
    if (dest.file) throw new Error("Destination already exists");
    return dest;
  };

  const verify = async (target: FileTarget, parent: FolderDir, name: string) => {
    const root = roots.get(target.root);
    if (
      !root ||
      !sameIdentity(await lstat(root.path), root.identity) ||
      (await parent.path()) !==
        (dirname(target.path) === "." ? root.path : join(root.path, dirname(target.path))) ||
      !sameIdentity(await parent.stat(), target.parent)
    )
      throw new Error("Target changed");
    const stat = await parent.lstat(name);
    if (!target.file && !stat) return;
    if (!target.file || !stat || !sameEligibleFile(stat, target.file))
      throw new Error("Target changed");
  };

  const read = async (target: FileTarget, parent: FolderDir, name: string, signal: AbortSignal) => {
    await verify(target, parent, name);
    const { stat, bytes } = await parent.read(name, maxFileBytes + 1);
    if (!target.file || !bytes || !sameEligibleFile(stat, target.file))
      throw new Error("Target changed");
    signal.throwIfAborted();
    if (bytes.length > maxFileBytes) throw new Error("File too large");
    return bytes;
  };

  const readBytes = async (target: FileTarget, signal: AbortSignal): Promise<Uint8Array> =>
    withParent(target.root, target.path, (parent, name) => read(target, parent, name, signal));

  const write = async (
    target: FileTarget,
    parent: FolderDir,
    name: string,
    content: string | Uint8Array,
    signal: AbortSignal,
    modeOverride?: number,
  ) => {
    if (Buffer.byteLength(content) > maxFileBytes) throw new Error("Content too large");
    const scratch = `.butler-${crypto.randomUUID()}`;
    try {
      await parent.createExclusive(scratch, content, modeOverride ?? target.file?.mode);
      await verify(target, parent, name);
      signal.throwIfAborted();
      if (target.file) await parent.rename(scratch, parent, name);
      else await parent.link(scratch, parent, name);
    } finally {
      await parent.unlink(scratch).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error;
      });
    }
  };

  const run = async (
    action: "read" | "write" | "delete" | "copy" | "move" | "rename",
    target: FileTarget,
    signal: AbortSignal,
    content?: string,
    destination?: FileTarget,
  ) =>
    withParent(target.root, target.path, async (parent, name) => {
      signal.throwIfAborted();
      await verify(target, parent, name);
      signal.throwIfAborted();
      if (action === "delete") {
        await parent.unlink(name);
        return "Deleted";
      }
      if (action === "read") {
        return new TextDecoder("utf-8", { fatal: true }).decode(
          await read(target, parent, name, signal),
        );
      }
      if (action === "write") {
        if (content === undefined) throw new Error("Missing content");
        await write(target, parent, name, content, signal);
        return "Written";
      }
      if (!destination || destination.file) throw new Error("Destination must be a new document");
      if (
        action === "rename" &&
        (destination.root !== target.root || dirname(destination.path) !== dirname(target.path))
      )
        throw new Error("Rename destination must stay in the same folder");
      return withParent(destination.root, destination.path, async (destParent, dest) => {
        await verify(destination, destParent, dest);
        if (action === "copy") {
          await write(
            destination,
            destParent,
            dest,
            await read(target, parent, name, signal),
            signal,
          );
          return "Copied";
        }
        await verify(target, parent, name);
        signal.throwIfAborted();
        await parent.link(name, destParent, dest);
        try {
          await parent.unlink(name);
        } catch (error) {
          await destParent.unlink(dest).catch(() => undefined);
          throw error;
        }
        return action === "rename" ? "Renamed" : "Moved";
      });
    });

  const restoreContent = async (
    expectedCurrent: FileTarget,
    content: Uint8Array,
    originalMode: number,
    signal: AbortSignal,
  ): Promise<FileTarget> => {
    await withParent(expectedCurrent.root, expectedCurrent.path, async (parent, name) => {
      signal.throwIfAborted();
      await verify(expectedCurrent, parent, name);
      await write(expectedCurrent, parent, name, content, signal, originalMode);
    });
    return inspect(expectedCurrent.root, expectedCurrent.path);
  };

  const restoreUnlink = async (expectedCurrent: FileTarget, signal: AbortSignal): Promise<void> => {
    if (!expectedCurrent.file) throw new Error("Target changed");
    await withParent(expectedCurrent.root, expectedCurrent.path, async (parent, name) => {
      signal.throwIfAborted();
      await verify(expectedCurrent, parent, name);
      signal.throwIfAborted();
      await parent.unlink(name);
    });
  };

  const restoreMove = async (
    expectedCurrentAtAfter: FileTarget,
    expectedEmptyAtBefore: FileTarget,
    signal: AbortSignal,
  ): Promise<FileTarget> => {
    if (!expectedCurrentAtAfter.file || expectedEmptyAtBefore.file)
      throw new Error("Target changed");
    await withParent(
      expectedCurrentAtAfter.root,
      expectedCurrentAtAfter.path,
      async (afterParent, afterName) => {
        signal.throwIfAborted();
        await verify(expectedCurrentAtAfter, afterParent, afterName);
        await withParent(
          expectedEmptyAtBefore.root,
          expectedEmptyAtBefore.path,
          async (beforeParent, beforeName) => {
            await verify(expectedEmptyAtBefore, beforeParent, beforeName);
            await verify(expectedCurrentAtAfter, afterParent, afterName);
            signal.throwIfAborted();
            await afterParent.link(afterName, beforeParent, beforeName);
            try {
              await afterParent.unlink(afterName);
            } catch (error) {
              await beforeParent.unlink(beforeName).catch(() => undefined);
              throw error;
            }
          },
        );
      },
    );
    return inspect(expectedEmptyAtBefore.root, expectedEmptyAtBefore.path);
  };

  // Whether every configured root opens through the live boundary right now.
  // A missing helper, denied access or a changed root makes the folder
  // unavailable, with the reason the tools and the availability list report.
  const probe = async (): Promise<WorkspaceStatus> => {
    if (!names.length) return { usable: false, reason: "No workspace roots configured" };
    for (const { path } of unreachable.values()) {
      const now = await reachRoot(path).catch((error: unknown) => error);
      return {
        usable: false,
        reason:
          now instanceof Error
            ? unusableReason(now)
            : "The selected folder was unavailable when Boopler started; restart Boopler to use it",
      };
    }
    if (!backend)
      return {
        usable: false,
        reason: `Anchored workspace boundary unavailable on ${process.platform}`,
      };
    try {
      for (const name of roots.keys()) await withDirectory(name, "", async () => undefined);
      return { usable: true, backend: backend.id };
    } catch (error) {
      return { usable: false, reason: unusableReason(error) };
    }
  };
  let status = await probe();

  return {
    status: () => status,
    refreshStatus: async () => (status = await probe()),
    find,
    inspect,
    inspectRaw,
    list,
    search,
    readBytes,
    resolveRenameDestination,
    run,
    restoreContent,
    restoreUnlink,
    restoreMove,
    listProtectedEntries,
    rootNames: () => [...names],
    rootPath: (name: string) => roots.get(name)?.path ?? unreachable.get(name)?.path,
    rootIdentity: (name: string) => roots.get(name)?.identity,
    enabled: names.length > 0,
    label: (target: FileTarget) => `${target.root}/${target.path}`,
  };
};

export type Workspace = Awaited<ReturnType<typeof createWorkspace>>;
