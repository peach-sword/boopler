import { constants } from "node:fs";
import { lstat, mkdir, open, readdir, readFile, realpath, rename, unlink } from "node:fs/promises";
import { basename, isAbsolute, join, resolve } from "node:path";

import { sha256Hex } from "./desktop.ts";
import { insideGitCheckout } from "./revision.ts";
import {
  isProtectedRoot,
  isUnderDirectory,
  maxFileBytes,
  sameFileTarget,
  sameIdentity,
  type FileTarget,
  type Workspace,
} from "./workspace.ts";

export type JournalAction = "write" | "delete" | "copy" | "move" | "rename";
export type JournalStatus =
  | "pending"
  | "committed"
  | "failed"
  | "uncertain"
  | "undo-pending"
  | "undone"
  | "undo-uncertain";

export type JournalBackup = {
  readonly name: string;
  readonly sha256: string;
  readonly bytes: number;
  readonly mode: number;
};

export type JournalEntry = {
  readonly id: string;
  readonly version: 1;
  readonly action: JournalAction;
  readonly status: JournalStatus;
  readonly turnId: number;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly before: FileTarget;
  readonly destinationBefore?: FileTarget;
  readonly after?: FileTarget;
  readonly sourceAfter?: FileTarget;
  readonly expectedSha256?: string;
  readonly backup?: JournalBackup;
  readonly reversible: boolean;
  readonly note?: string;
};

export type JournalOptions = {
  readonly directory: string;
  readonly workspace: Workspace;
  readonly maxEntries?: number;
  readonly maxBackupBytes?: number;
  readonly now?: () => number;
};

export type JournalStatusSummary = {
  readonly directory: string;
  readonly total: number;
  readonly reversible: number;
  readonly pending: number;
  readonly uncertain: number;
  readonly undone: number;
  readonly failed: number;
  readonly backupBytes: number;
  readonly needsReconciliation: boolean;
};

export type ReconcileOutcome = {
  readonly id: string;
  readonly action: JournalAction;
  readonly previousStatus: JournalStatus;
  readonly status: JournalStatus;
  readonly detail: string;
};

export type ReconcileReport = {
  readonly checked: number;
  readonly applied: number;
  readonly unchanged: number;
  readonly undone: number;
  readonly reverted: number;
  readonly uncertain: number;
  readonly outcomes: readonly ReconcileOutcome[];
};

export type UndoSnapshot = {
  readonly entryId: string;
  readonly action: JournalAction;
  readonly label: string;
  readonly labelDe: string;
  readonly targetPath: string;
  readonly currentAfter?: FileTarget;
  readonly currentBefore?: FileTarget;
};

const journalVersion = 1;
const defaultMaxEntries = 64;
const hardMaxEntries = 256;
const defaultMaxBackupBytes = 4 * 1024 * 1024;
const hardMaxBackupBytes = 16 * 1024 * 1024;
const maxJournalFileBytes = 512 * 1024;
const backupNamePattern = /^[0-9a-f-]{36}\.bak$/;
const uuidPattern = /^[0-9a-f-]{36}$/;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isFiniteNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

const validIdentity = (value: unknown): value is { readonly dev: number; readonly ino: number } =>
  isRecord(value) && isFiniteNumber(value.dev) && isFiniteNumber(value.ino);

const validFileTarget = (value: unknown): value is FileTarget => {
  if (!isRecord(value)) return false;
  if (typeof value.root !== "string" || typeof value.path !== "string") return false;
  if (!validIdentity(value.parent)) return false;
  if (value.file !== undefined) {
    if (
      !isRecord(value.file) ||
      !isFiniteNumber(value.file.dev) ||
      !isFiniteNumber(value.file.ino) ||
      !isFiniteNumber(value.file.mtimeMs) ||
      !isFiniteNumber(value.file.ctimeMs) ||
      !isFiniteNumber(value.file.size) ||
      !isFiniteNumber(value.file.mode)
    )
      return false;
  }
  return true;
};

const validBackup = (value: unknown): value is JournalBackup =>
  isRecord(value) &&
  typeof value.name === "string" &&
  backupNamePattern.test(value.name) &&
  typeof value.sha256 === "string" &&
  /^[0-9a-f]{64}$/.test(value.sha256) &&
  isFiniteNumber(value.bytes) &&
  value.bytes >= 0 &&
  value.bytes <= maxFileBytes &&
  isFiniteNumber(value.mode);

const validEntry = (value: unknown): value is JournalEntry => {
  if (!isRecord(value)) return false;
  if (
    typeof value.id !== "string" ||
    !uuidPattern.test(value.id) ||
    value.version !== journalVersion ||
    !["write", "delete", "copy", "move", "rename"].includes(String(value.action)) ||
    ![
      "pending",
      "committed",
      "failed",
      "uncertain",
      "undo-pending",
      "undone",
      "undo-uncertain",
    ].includes(String(value.status)) ||
    !isFiniteNumber(value.turnId) ||
    typeof value.createdAt !== "string" ||
    typeof value.updatedAt !== "string" ||
    !validFileTarget(value.before) ||
    typeof value.reversible !== "boolean"
  )
    return false;
  if (value.destinationBefore !== undefined && !validFileTarget(value.destinationBefore))
    return false;
  if (value.after !== undefined && !validFileTarget(value.after)) return false;
  if (value.sourceAfter !== undefined && !validFileTarget(value.sourceAfter)) return false;
  if (
    value.expectedSha256 !== undefined &&
    (typeof value.expectedSha256 !== "string" || !/^[0-9a-f]{64}$/.test(value.expectedSha256))
  )
    return false;
  if (value.backup !== undefined && !validBackup(value.backup)) return false;
  if (value.note !== undefined && typeof value.note !== "string") return false;
  return true;
};

const assertPrivateDirectory = async (dir: string) => {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const stat = await lstat(dir);
  if (stat.isSymbolicLink() || !stat.isDirectory())
    throw new Error("Journal directory must be a private real directory");
  if ((await realpath(dir)) !== dir) throw new Error("Journal directory path contains a symlink");
  const uid = process.getuid?.();
  if (uid !== undefined && stat.uid !== uid)
    throw new Error("Journal directory belongs to another user");
  if ((stat.mode & 0o077) !== 0)
    throw new Error("Journal directory is accessible by other users; chmod 700 required");
};

const assertPrivateRegularFile = async (filePath: string, maxBytes: number) => {
  const stat = await lstat(filePath);
  if (stat.isSymbolicLink() || !stat.isFile() || stat.nlink !== 1)
    throw new Error("Journal file must be a regular unlinked file");
  const uid = process.getuid?.();
  if (uid !== undefined && stat.uid !== uid)
    throw new Error("Journal file belongs to another user");
  if ((stat.mode & 0o077) !== 0)
    throw new Error("Journal file is accessible by other users; chmod 600 required");
  if (stat.size > maxBytes) throw new Error("Journal file exceeds size limit");
  return stat;
};

const fsyncDirectory = async (dir: string) => {
  if (process.platform !== "linux" && process.platform !== "darwin") return;
  const handle = await open(dir, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
};

const writeAtomicPrivateFile = async (
  dir: string,
  filename: string,
  content: string | Uint8Array,
) => {
  const tempPath = join(dir, `.${filename}.${crypto.randomUUID()}.tmp`);
  const targetPath = join(dir, filename);
  const handle = await open(
    tempPath,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
    0o600,
  );
  try {
    try {
      await handle.writeFile(content);
      await handle.chmod(0o600);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(tempPath, targetPath);
    await fsyncDirectory(dir);
  } catch (error) {
    await unlink(tempPath).catch(() => undefined);
    throw error;
  }
};

const actionSummary = (entry: JournalEntry, workspace: Workspace, de: boolean) => {
  const beforeLabel = workspace.label(entry.before);
  const afterLabel = entry.after ? workspace.label(entry.after) : undefined;
  if (entry.action === "delete")
    return de ? `Löschen von ${beforeLabel} rückgängig machen` : `restore deleted ${beforeLabel}`;
  if (entry.action === "write")
    return entry.before.file
      ? de
        ? `Änderung an ${beforeLabel} rückgängig machen`
        : `restore previous contents of ${beforeLabel}`
      : de
        ? `Erstellen von ${beforeLabel} rückgängig machen`
        : `remove newly created ${beforeLabel}`;
  if (entry.action === "copy")
    return de
      ? `Kopie ${afterLabel ?? beforeLabel} entfernen`
      : `remove copied ${afterLabel ?? beforeLabel}`;
  if (entry.action === "rename")
    return de
      ? `Umbenennen von ${afterLabel ?? beforeLabel} zurück zu ${beforeLabel}`
      : `rename ${afterLabel ?? beforeLabel} back to ${beforeLabel}`;
  return de
    ? `Verschieben von ${afterLabel ?? beforeLabel} zurück zu ${beforeLabel}`
    : `move ${afterLabel ?? beforeLabel} back to ${beforeLabel}`;
};

const isUnsettledStatus = (status: JournalStatus) =>
  status === "pending" ||
  status === "uncertain" ||
  status === "undo-pending" ||
  status === "undo-uncertain";

export const openWorkspaceJournal = async (options: JournalOptions) => {
  if (!isAbsolute(options.directory)) throw new Error("Journal directory must be an absolute path");
  const dir = resolve(options.directory);
  if (isProtectedRoot(dir)) throw new Error("Protected journal directory");
  for (const name of options.workspace.rootNames()) {
    const rootPath = options.workspace.rootPath(name);
    if (rootPath && (isUnderDirectory(rootPath, dir) || isUnderDirectory(dir, rootPath)))
      throw new Error("Journal directory must stay outside workspace roots");
  }
  const backupsDir = join(dir, "backups");
  await assertPrivateDirectory(dir);
  if (insideGitCheckout(dir)) throw new Error("Journal directory must stay outside a Git checkout");
  await assertPrivateDirectory(backupsDir);

  const maxEntries = Math.max(1, Math.min(options.maxEntries ?? defaultMaxEntries, hardMaxEntries));
  const maxBackupBytes = Math.max(
    maxFileBytes,
    Math.min(options.maxBackupBytes ?? defaultMaxBackupBytes, hardMaxBackupBytes),
  );
  const now = options.now ?? Date.now;
  const journalPath = join(dir, "journal.json");

  // Clean up orphaned atomic temp files from prior interrupted writes.
  for (const folder of [dir, backupsDir]) {
    const names = await readdir(folder);
    for (const name of names) {
      if (name.startsWith(".") && name.endsWith(".tmp")) {
        await unlink(join(folder, name)).catch(() => undefined);
      }
    }
  }

  let entries: JournalEntry[] = [];
  const existing = await lstat(journalPath).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return undefined;
    throw error;
  });
  if (existing) {
    await assertPrivateRegularFile(journalPath, maxJournalFileBytes);
    const parsed: unknown = JSON.parse(await readFile(journalPath, "utf8"));
    if (!isRecord(parsed) || parsed.version !== journalVersion || !Array.isArray(parsed.entries))
      throw new Error("Unreadable workspace journal");
    const validated: JournalEntry[] = [];
    for (const item of parsed.entries) {
      if (!validEntry(item)) throw new Error("Invalid workspace journal entry");
      validated.push(item);
    }
    entries = validated;
  }

  const removeBackup = async (backup?: JournalBackup) => {
    if (!backup || !backupNamePattern.test(backup.name)) return;
    await unlink(join(backupsDir, backup.name)).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
    });
  };

  const totalBackupBytes = () =>
    entries.reduce((sum, entry) => sum + (entry.backup?.bytes ?? 0), 0);

  const persist = async (protectedId?: string) => {
    const removedBackups: JournalBackup[] = [];
    const pruneOne = () => {
      const inactiveIndex = entries.findIndex(
        (entry) =>
          entry.id !== protectedId && (entry.status === "failed" || entry.status === "undone"),
      );
      if (inactiveIndex >= 0) {
        const [removed] = entries.splice(inactiveIndex, 1);
        if (removed?.backup) removedBackups.push(removed.backup);
        return true;
      }
      const committedIndex = entries.findIndex(
        (entry) => entry.id !== protectedId && entry.status === "committed",
      );
      if (committedIndex >= 0) {
        const [removed] = entries.splice(committedIndex, 1);
        if (removed?.backup) removedBackups.push(removed.backup);
        return true;
      }
      return false;
    };
    while (entries.length > maxEntries || totalBackupBytes() > maxBackupBytes) {
      if (!pruneOne()) break;
    }
    const payload = JSON.stringify({ version: journalVersion, entries }, null, 2);
    await writeAtomicPrivateFile(dir, "journal.json", payload);
    for (const backup of removedBackups) await removeBackup(backup);
  };

  const ensureCapacityForMutation = (incomingBackupBytes: number) => {
    const unsettled = entries.filter((entry) => isUnsettledStatus(entry.status));
    const unsettledBackupBytes = unsettled.reduce(
      (sum, entry) => sum + (entry.backup?.bytes ?? 0),
      0,
    );
    if (
      unsettled.length + 1 > maxEntries ||
      unsettledBackupBytes + incomingBackupBytes > maxBackupBytes
    ) {
      throw new Error(
        "Workspace journal has no safe capacity while unsettled entries remain; reconcile before mutating",
      );
    }
  };

  const writeBackup = async (
    id: string,
    bytes: Uint8Array,
    mode: number,
  ): Promise<JournalBackup> => {
    if (bytes.byteLength > maxFileBytes) throw new Error("Backup exceeds file size limit");
    const name = `${id}.bak`;
    await writeAtomicPrivateFile(backupsDir, name, bytes);
    return {
      name,
      sha256: sha256Hex(bytes),
      bytes: bytes.byteLength,
      mode: mode & 0o777,
    };
  };

  const readBackup = async (backup: JournalBackup): Promise<Uint8Array> => {
    if (!backupNamePattern.test(backup.name)) throw new Error("Invalid backup reference");
    const backupPath = join(backupsDir, backup.name);
    const stat = await assertPrivateRegularFile(backupPath, maxFileBytes);
    if (stat.size !== backup.bytes) throw new Error("Backup size mismatch");
    const handle = await open(backupPath, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const opened = await handle.stat();
      if (!opened.isFile() || opened.nlink !== 1 || opened.size !== backup.bytes)
        throw new Error("Backup changed");
      const bytes = new Uint8Array(await handle.readFile());
      if (sha256Hex(bytes) !== backup.sha256) throw new Error("Backup integrity check failed");
      return bytes;
    } finally {
      await handle.close();
    }
  };

  const updateEntry = async (id: string, patch: Partial<JournalEntry>): Promise<JournalEntry> => {
    const index = entries.findIndex((entry) => entry.id === id);
    if (index < 0) throw new Error("Journal entry not found");
    const next: JournalEntry = {
      ...entries[index]!,
      ...patch,
      updatedAt: new Date(now()).toISOString(),
    };
    entries[index] = next;
    await persist(id);
    return next;
  };

  const markUndoneAndAdvanceChain = async (
    id: string,
    note: string,
    restoredTarget?: FileTarget,
  ) => {
    const index = entries.findIndex((entry) => entry.id === id);
    if (index < 0) throw new Error("Journal entry not found");
    const undoneEntry = entries[index]!;
    const nowIso = new Date(now()).toISOString();
    entries[index] = {
      ...undoneEntry,
      status: "undone",
      note,
      updatedAt: nowIso,
    };
    if (restoredTarget && undoneEntry.before.file) {
      // Advance the immediately preceding committed entry on the same verified file
      // chain so successive undos of Boopler's own changes match the restored identity,
      // while any independent external edit breaks the chain and stays refused.
      for (let i = index - 1; i >= 0; i -= 1) {
        const candidate = entries[i]!;
        if (
          candidate.status === "committed" &&
          candidate.reversible &&
          candidate.after &&
          sameFileTarget(candidate.after, undoneEntry.before)
        ) {
          entries[i] = {
            ...candidate,
            after: restoredTarget,
            updatedAt: nowIso,
          };
          break;
        }
      }
    }
    await persist(id);
  };

  const shaOfLiveFile = async (target: FileTarget, signal: AbortSignal) => {
    const bytes = await options.workspace.readBytes(target, signal);
    return sha256Hex(bytes);
  };

  const reconcileEntry = async (
    entry: JournalEntry,
    signal: AbortSignal,
  ): Promise<ReconcileOutcome> => {
    const previousStatus = entry.status;
    if (entry.status === "pending" || entry.status === "uncertain") {
      if (entry.action === "write") {
        const live = await options.workspace
          .inspect(entry.before.root, entry.before.path, true)
          .catch(() => undefined);
        if (live && sameFileTarget(live, entry.before)) {
          await updateEntry(entry.id, { status: "failed", note: "reconciled-unchanged" });
          await removeBackup(entry.backup);
          return {
            id: entry.id,
            action: entry.action,
            previousStatus,
            status: "failed",
            detail: "unchanged",
          };
        }
        if (live?.file && sameIdentity(live.parent, entry.before.parent) && entry.expectedSha256) {
          const digest = await shaOfLiveFile(live, signal).catch(() => undefined);
          if (digest === entry.expectedSha256) {
            await updateEntry(entry.id, {
              status: "committed",
              after: live,
              note: "reconciled-applied",
            });
            return {
              id: entry.id,
              action: entry.action,
              previousStatus,
              status: "committed",
              detail: "applied",
            };
          }
        }
        await updateEntry(entry.id, { status: "uncertain", note: "reconciled-diverged" });
        return {
          id: entry.id,
          action: entry.action,
          previousStatus,
          status: "uncertain",
          detail: "diverged",
        };
      }
      if (entry.action === "delete") {
        const live = await options.workspace
          .inspect(entry.before.root, entry.before.path, true)
          .catch(() => undefined);
        if (live && sameFileTarget(live, entry.before)) {
          await updateEntry(entry.id, { status: "failed", note: "reconciled-unchanged" });
          await removeBackup(entry.backup);
          return {
            id: entry.id,
            action: entry.action,
            previousStatus,
            status: "failed",
            detail: "unchanged",
          };
        }
        if (live && !live.file && sameIdentity(live.parent, entry.before.parent)) {
          await updateEntry(entry.id, {
            status: "committed",
            after: undefined,
            note: "reconciled-applied",
          });
          return {
            id: entry.id,
            action: entry.action,
            previousStatus,
            status: "committed",
            detail: "applied",
          };
        }
        await updateEntry(entry.id, { status: "uncertain", note: "reconciled-diverged" });
        return {
          id: entry.id,
          action: entry.action,
          previousStatus,
          status: "uncertain",
          detail: "diverged",
        };
      }
      if (entry.action === "copy" && entry.destinationBefore) {
        const dest = await options.workspace
          .inspect(entry.destinationBefore.root, entry.destinationBefore.path, true)
          .catch(() => undefined);
        if (dest && !dest.file && sameIdentity(dest.parent, entry.destinationBefore.parent)) {
          await updateEntry(entry.id, { status: "failed", note: "reconciled-unchanged" });
          return {
            id: entry.id,
            action: entry.action,
            previousStatus,
            status: "failed",
            detail: "unchanged",
          };
        }
        if (
          dest?.file &&
          sameIdentity(dest.parent, entry.destinationBefore.parent) &&
          entry.expectedSha256
        ) {
          const digest = await shaOfLiveFile(dest, signal).catch(() => undefined);
          if (digest === entry.expectedSha256) {
            await updateEntry(entry.id, {
              status: "committed",
              after: dest,
              note: "reconciled-applied",
            });
            return {
              id: entry.id,
              action: entry.action,
              previousStatus,
              status: "committed",
              detail: "applied",
            };
          }
        }
        await updateEntry(entry.id, { status: "uncertain", note: "reconciled-diverged" });
        return {
          id: entry.id,
          action: entry.action,
          previousStatus,
          status: "uncertain",
          detail: "diverged",
        };
      }
      if ((entry.action === "move" || entry.action === "rename") && entry.destinationBefore) {
        const srcRaw = await options.workspace
          .inspectRaw(entry.before.root, entry.before.path)
          .catch(() => undefined);
        const dstRaw = await options.workspace
          .inspectRaw(entry.destinationBefore.root, entry.destinationBefore.path)
          .catch(() => undefined);
        if (srcRaw?.exists && dstRaw && !dstRaw.exists) {
          const srcLive = await options.workspace
            .inspect(entry.before.root, entry.before.path, true)
            .catch(() => undefined);
          const dstAbsent = await options.workspace
            .inspect(entry.destinationBefore.root, entry.destinationBefore.path, true)
            .catch(() => undefined);
          if (
            srcLive &&
            sameFileTarget(srcLive, entry.before) &&
            dstAbsent &&
            !dstAbsent.file &&
            sameIdentity(dstAbsent.parent, entry.destinationBefore.parent)
          ) {
            await updateEntry(entry.id, { status: "failed", note: "reconciled-unchanged" });
            return {
              id: entry.id,
              action: entry.action,
              previousStatus,
              status: "failed",
              detail: "unchanged",
            };
          }
        }
        if (srcRaw && !srcRaw.exists && dstRaw?.exists && dstRaw.isFile && dstRaw.nlink === 1) {
          const dstLive = await options.workspace
            .inspect(entry.destinationBefore.root, entry.destinationBefore.path, true)
            .catch(() => undefined);
          const srcAbsent = await options.workspace
            .inspect(entry.before.root, entry.before.path, true)
            .catch(() => undefined);
          if (
            dstLive?.file &&
            sameIdentity(dstLive.parent, entry.destinationBefore.parent) &&
            srcAbsent &&
            !srcAbsent.file &&
            sameIdentity(srcAbsent.parent, entry.before.parent) &&
            entry.before.file &&
            sameIdentity(dstLive.file, entry.before.file)
          ) {
            await updateEntry(entry.id, {
              status: "committed",
              after: dstLive,
              sourceAfter: srcAbsent,
              note: "reconciled-applied",
            });
            return {
              id: entry.id,
              action: entry.action,
              previousStatus,
              status: "committed",
              detail: "applied",
            };
          }
        }
        if (
          srcRaw?.exists &&
          dstRaw?.exists &&
          srcRaw.isFile &&
          dstRaw.isFile &&
          entry.before.file &&
          srcRaw.dev === entry.before.file.dev &&
          srcRaw.ino === entry.before.file.ino &&
          dstRaw.dev === entry.before.file.dev &&
          dstRaw.ino === entry.before.file.ino
        ) {
          await updateEntry(entry.id, {
            status: "uncertain",
            note: "reconciled-partial-link-both-present",
          });
          return {
            id: entry.id,
            action: entry.action,
            previousStatus,
            status: "uncertain",
            detail: "partial-link-both-present",
          };
        }
        await updateEntry(entry.id, { status: "uncertain", note: "reconciled-diverged" });
        return {
          id: entry.id,
          action: entry.action,
          previousStatus,
          status: "uncertain",
          detail: "diverged",
        };
      }
    }

    if (entry.status === "undo-pending" || entry.status === "undo-uncertain") {
      if (entry.action === "write") {
        const live = await options.workspace
          .inspect(entry.before.root, entry.before.path, true)
          .catch(() => undefined);
        if (entry.after && live && sameFileTarget(live, entry.after)) {
          await updateEntry(entry.id, {
            status: "committed",
            note: "reconciled-undo-not-applied",
          });
          return {
            id: entry.id,
            action: entry.action,
            previousStatus,
            status: "committed",
            detail: "undo-reverted-to-committed",
          };
        }
        if (
          !entry.before.file &&
          live &&
          !live.file &&
          sameIdentity(live.parent, entry.before.parent)
        ) {
          await updateEntry(entry.id, { status: "undone", note: "reconciled-undone" });
          await removeBackup(entry.backup);
          return {
            id: entry.id,
            action: entry.action,
            previousStatus,
            status: "undone",
            detail: "undone",
          };
        }
      } else if (entry.action === "delete") {
        const live = await options.workspace
          .inspect(entry.before.root, entry.before.path, true)
          .catch(() => undefined);
        if (live && !live.file && sameIdentity(live.parent, entry.before.parent)) {
          await updateEntry(entry.id, {
            status: "committed",
            note: "reconciled-undo-not-applied",
          });
          return {
            id: entry.id,
            action: entry.action,
            previousStatus,
            status: "committed",
            detail: "undo-reverted-to-committed",
          };
        }
      } else if (entry.action === "copy" && entry.after) {
        const live = await options.workspace
          .inspect(entry.after.root, entry.after.path, true)
          .catch(() => undefined);
        if (live && sameFileTarget(live, entry.after)) {
          await updateEntry(entry.id, {
            status: "committed",
            note: "reconciled-undo-not-applied",
          });
          return {
            id: entry.id,
            action: entry.action,
            previousStatus,
            status: "committed",
            detail: "undo-reverted-to-committed",
          };
        }
        if (live && !live.file && sameIdentity(live.parent, entry.after.parent)) {
          await updateEntry(entry.id, { status: "undone", note: "reconciled-undone" });
          return {
            id: entry.id,
            action: entry.action,
            previousStatus,
            status: "undone",
            detail: "undone",
          };
        }
      } else if ((entry.action === "move" || entry.action === "rename") && entry.after) {
        const beforeLive = await options.workspace
          .inspect(entry.before.root, entry.before.path, true)
          .catch(() => undefined);
        const afterLive = await options.workspace
          .inspect(entry.after.root, entry.after.path, true)
          .catch(() => undefined);
        if (
          beforeLive &&
          !beforeLive.file &&
          sameIdentity(beforeLive.parent, entry.before.parent) &&
          afterLive &&
          sameFileTarget(afterLive, entry.after)
        ) {
          await updateEntry(entry.id, {
            status: "committed",
            note: "reconciled-undo-not-applied",
          });
          return {
            id: entry.id,
            action: entry.action,
            previousStatus,
            status: "committed",
            detail: "undo-reverted-to-committed",
          };
        }
        if (
          beforeLive?.file &&
          sameIdentity(beforeLive.parent, entry.before.parent) &&
          afterLive &&
          !afterLive.file &&
          sameIdentity(afterLive.parent, entry.after.parent) &&
          entry.after.file &&
          sameIdentity(beforeLive.file, entry.after.file)
        ) {
          await updateEntry(entry.id, { status: "undone", note: "reconciled-undone" });
          return {
            id: entry.id,
            action: entry.action,
            previousStatus,
            status: "undone",
            detail: "undone",
          };
        }
      }
      await updateEntry(entry.id, { status: "undo-uncertain", note: "reconciled-undo-diverged" });
      return {
        id: entry.id,
        action: entry.action,
        previousStatus,
        status: "undo-uncertain",
        detail: "undo-diverged",
      };
    }

    return {
      id: entry.id,
      action: entry.action,
      previousStatus,
      status: entry.status,
      detail: "unchanged",
    };
  };

  const reconcile = async (
    signal: AbortSignal = new AbortController().signal,
  ): Promise<ReconcileReport> => {
    const unsettled = entries.filter((entry) => isUnsettledStatus(entry.status));
    const outcomes: ReconcileOutcome[] = [];
    for (const entry of unsettled) {
      outcomes.push(await reconcileEntry(entry, signal));
    }
    return {
      checked: outcomes.length,
      applied: outcomes.filter((o) => o.detail === "applied").length,
      unchanged: outcomes.filter((o) => o.detail === "unchanged").length,
      undone: outcomes.filter((o) => o.detail === "undone").length,
      reverted: outcomes.filter((o) => o.detail === "undo-reverted-to-committed").length,
      uncertain: outcomes.filter((o) => o.status === "uncertain" || o.status === "undo-uncertain")
        .length,
      outcomes,
    };
  };

  const status = (): JournalStatusSummary => {
    const pending = entries.filter(
      (entry) => entry.status === "pending" || entry.status === "undo-pending",
    ).length;
    const uncertain = entries.filter(
      (entry) => entry.status === "uncertain" || entry.status === "undo-uncertain",
    ).length;
    return {
      directory: dir,
      total: entries.length,
      reversible: entries.filter((entry) => entry.status === "committed" && entry.reversible)
        .length,
      pending,
      uncertain,
      undone: entries.filter((entry) => entry.status === "undone").length,
      failed: entries.filter((entry) => entry.status === "failed").length,
      backupBytes: totalBackupBytes(),
      needsReconciliation: pending > 0 || uncertain > 0,
    };
  };

  const hasUnsettledForPath = (root: string, path: string) =>
    entries.some(
      (entry) =>
        isUnsettledStatus(entry.status) &&
        ((entry.before.root === root && entry.before.path === path) ||
          (entry.destinationBefore?.root === root && entry.destinationBefore.path === path) ||
          (entry.after?.root === root && entry.after.path === path)),
    );

  const runMutation = async (params: {
    readonly action: JournalAction;
    readonly turnId: number;
    readonly target: FileTarget;
    readonly destination?: FileTarget;
    readonly content?: string;
    readonly signal: AbortSignal;
  }): Promise<{ readonly result: string; readonly entry: JournalEntry }> => {
    const { action, turnId, target, destination, content, signal } = params;
    signal.throwIfAborted();
    if (
      hasUnsettledForPath(target.root, target.path) ||
      (destination && hasUnsettledForPath(destination.root, destination.path))
    ) {
      throw new Error("Target has an unsettled journal entry; reconcile before mutating");
    }

    const id = crypto.randomUUID();
    const timestamp = new Date(now()).toISOString();
    const incomingBackupBytes =
      (action === "write" || action === "delete") && target.file ? target.file.size : 0;
    ensureCapacityForMutation(incomingBackupBytes);
    let expectedSha256: string | undefined;
    let backup: JournalBackup | undefined;

    if (action === "write") {
      if (content === undefined) throw new Error("Missing content");
      expectedSha256 = sha256Hex(content);
      if (target.file) {
        const original = await options.workspace.readBytes(target, signal);
        ensureCapacityForMutation(original.byteLength);
        backup = await writeBackup(id, original, target.file.mode);
      }
    } else if (action === "delete") {
      if (!target.file) throw new Error("Target file missing");
      const original = await options.workspace.readBytes(target, signal);
      ensureCapacityForMutation(original.byteLength);
      backup = await writeBackup(id, original, target.file.mode);
    } else if (action === "copy" || action === "move" || action === "rename") {
      if (!target.file || !destination || destination.file)
        throw new Error("Invalid source or destination");
      const original = await options.workspace.readBytes(target, signal);
      expectedSha256 = sha256Hex(original);
    }

    const pendingEntry: JournalEntry = {
      id,
      version: journalVersion,
      action,
      status: "pending",
      turnId,
      createdAt: timestamp,
      updatedAt: timestamp,
      before: target,
      ...(destination ? { destinationBefore: destination } : {}),
      ...(expectedSha256 ? { expectedSha256 } : {}),
      ...(backup ? { backup } : {}),
      reversible: true,
    };

    entries.push(pendingEntry);
    try {
      await persist(id);
    } catch (error) {
      entries = entries.filter((entry) => entry.id !== id);
      await removeBackup(backup);
      throw error;
    }

    let result: string;
    try {
      result = await options.workspace.run(action, target, signal, content, destination);
    } catch (error) {
      await reconcileEntry(pendingEntry, new AbortController().signal).catch(() => undefined);
      throw error;
    }

    let after: FileTarget | undefined;
    let sourceAfter: FileTarget | undefined;
    try {
      if (action === "write") {
        after = await options.workspace.inspect(target.root, target.path);
      } else if (action === "copy" && destination) {
        after = await options.workspace.inspect(destination.root, destination.path);
      } else if ((action === "move" || action === "rename") && destination) {
        after = await options.workspace.inspect(destination.root, destination.path);
        sourceAfter = await options.workspace.inspect(target.root, target.path, true);
      }
      const committed = await updateEntry(id, {
        status: "committed",
        after,
        sourceAfter,
      });
      return { result, entry: committed };
    } catch (error) {
      await updateEntry(id, { status: "uncertain", note: "post-commit-inspection-failed" }).catch(
        () => undefined,
      );
      throw error;
    }
  };

  const verifyEntryForUndo = async (entry: JournalEntry): Promise<UndoSnapshot> => {
    if (entry.status !== "committed" || !entry.reversible)
      throw new Error("Journal entry is not reversible");
    let currentAfter: FileTarget | undefined;
    let currentBefore: FileTarget | undefined;

    if (entry.action === "write") {
      if (!entry.after?.file) throw new Error("Missing post-write identity");
      currentAfter = await options.workspace.inspect(entry.after.root, entry.after.path, true);
      if (!sameFileTarget(currentAfter, entry.after))
        throw new Error("Stale undo target: file changed since Boopler wrote it");
      if (entry.before.file) {
        if (!entry.backup) throw new Error("Missing backup for overwrite undo");
        await readBackup(entry.backup);
      }
    } else if (entry.action === "delete") {
      if (!entry.backup || !entry.before.file) throw new Error("Missing backup for delete undo");
      currentBefore = await options.workspace.inspect(entry.before.root, entry.before.path, true);
      if (!sameIdentity(currentBefore.parent, entry.before.parent))
        throw new Error("Stale undo target: original parent directory changed");
      if (currentBefore.file)
        throw new Error("Undo collision: a file already exists at the original path");
      await readBackup(entry.backup);
    } else if (entry.action === "copy") {
      if (!entry.after?.file) throw new Error("Missing copied file identity");
      currentAfter = await options.workspace.inspect(entry.after.root, entry.after.path, true);
      if (!sameFileTarget(currentAfter, entry.after))
        throw new Error("Stale undo target: copied file changed since Boopler created it");
    } else if (entry.action === "move" || entry.action === "rename") {
      if (!entry.after?.file) throw new Error("Missing moved file identity");
      currentAfter = await options.workspace.inspect(entry.after.root, entry.after.path, true);
      if (!sameFileTarget(currentAfter, entry.after))
        throw new Error("Stale undo target: moved file changed since Boopler moved it");
      currentBefore = await options.workspace.inspect(entry.before.root, entry.before.path, true);
      if (!sameIdentity(currentBefore.parent, entry.before.parent))
        throw new Error("Stale undo target: original parent directory changed");
      if (currentBefore.file)
        throw new Error("Undo collision: a file already exists at the original path");
    }

    return {
      entryId: entry.id,
      action: entry.action,
      label: actionSummary(entry, options.workspace, false),
      labelDe: actionSummary(entry, options.workspace, true),
      targetPath: options.workspace.label(entry.before),
      ...(currentAfter ? { currentAfter } : {}),
      ...(currentBefore ? { currentBefore } : {}),
    };
  };

  const prepareUndo = async (selector?: string): Promise<readonly UndoSnapshot[]> => {
    const summary = status();
    if (summary.needsReconciliation)
      throw new Error("Workspace journal has unsettled entries; reconcile before undo");
    const committed = entries
      .filter((entry) => entry.status === "committed" && entry.reversible)
      .toReversed();
    if (!committed.length) return [];

    const trimmed = selector?.trim().toLowerCase() ?? "";
    const matched = !trimmed
      ? [committed[0]!]
      : committed.filter((entry) => {
          const beforeFull = options.workspace.label(entry.before).toLowerCase();
          const beforePath = entry.before.path.toLowerCase();
          const beforeBase = basename(entry.before.path).toLowerCase();
          const afterFull = entry.after ? options.workspace.label(entry.after).toLowerCase() : "";
          const afterPath = entry.after ? entry.after.path.toLowerCase() : "";
          const afterBase = entry.after ? basename(entry.after.path).toLowerCase() : "";
          return (
            entry.id.toLowerCase() === trimmed ||
            beforeFull === trimmed ||
            beforePath === trimmed ||
            beforeBase === trimmed ||
            afterFull === trimmed ||
            afterPath === trimmed ||
            afterBase === trimmed
          );
        });

    if (!matched.length) return [];
    if (matched.length === 1) return [await verifyEntryForUndo(matched[0]!)];
    const verified: UndoSnapshot[] = [];
    let newestError: unknown;
    for (const entry of matched) {
      try {
        verified.push(await verifyEntryForUndo(entry));
      } catch (error) {
        newestError ??= error;
      }
    }
    if (!verified.length && newestError) throw newestError;
    return verified;
  };

  const executeUndo = async (
    snapshot: UndoSnapshot,
    signal: AbortSignal,
  ): Promise<{
    readonly restored: string;
    readonly entryId: string;
    readonly action: JournalAction;
  }> => {
    signal.throwIfAborted();
    if (status().needsReconciliation)
      throw new Error("Workspace journal has unsettled entries; reconcile before undo");
    const entry = entries.find((item) => item.id === snapshot.entryId);
    if (!entry) throw new Error("Journal entry not found");
    const fresh = await verifyEntryForUndo(entry);
    if (
      (snapshot.currentAfter && !sameFileTarget(fresh.currentAfter, snapshot.currentAfter)) ||
      (snapshot.currentBefore && !sameFileTarget(fresh.currentBefore, snapshot.currentBefore))
    )
      throw new Error("Stale undo target: file changed during confirmation");

    await updateEntry(entry.id, { status: "undo-pending" });
    let restoredTarget: FileTarget | undefined;
    try {
      if (entry.action === "write") {
        if (entry.before.file) {
          const bytes = await readBackup(entry.backup!);
          restoredTarget = await options.workspace.restoreContent(
            fresh.currentAfter!,
            bytes,
            entry.backup!.mode,
            signal,
          );
        } else {
          await options.workspace.restoreUnlink(fresh.currentAfter!, signal);
        }
      } else if (entry.action === "delete") {
        const bytes = await readBackup(entry.backup!);
        restoredTarget = await options.workspace.restoreContent(
          fresh.currentBefore!,
          bytes,
          entry.backup!.mode,
          signal,
        );
      } else if (entry.action === "copy") {
        await options.workspace.restoreUnlink(fresh.currentAfter!, signal);
      } else if (entry.action === "move" || entry.action === "rename") {
        restoredTarget = await options.workspace.restoreMove(
          fresh.currentAfter!,
          fresh.currentBefore!,
          signal,
        );
      }
    } catch (error) {
      await reconcileEntry(
        entries.find((item) => item.id === entry.id)!,
        new AbortController().signal,
      ).catch(() => undefined);
      throw error;
    }

    await markUndoneAndAdvanceChain(entry.id, "undone", restoredTarget);
    await removeBackup(entry.backup);
    return {
      restored: snapshot.targetPath,
      entryId: entry.id,
      action: entry.action,
    };
  };

  return {
    directory: dir,
    status,
    entries: () => entries.map((entry) => structuredClone(entry)),
    runMutation,
    prepareUndo,
    executeUndo,
    reconcile,
  };
};

export type WorkspaceJournal = Awaited<ReturnType<typeof openWorkspaceJournal>>;
