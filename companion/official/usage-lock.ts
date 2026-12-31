import { Database } from "bun:sqlite";
import { join } from "node:path";

const waitMs = 5_000;
const retryMs = 5;

const isBusy = (error: unknown) => (error as { readonly code?: unknown }).code === "SQLITE_BUSY";

const openLock = (profileDir: string, name: string) => {
  const lock = new Database(join(profileDir, name), { create: true });
  lock.run("PRAGMA busy_timeout = 0");
  return lock;
};

const take = async (lock: Database, until: number): Promise<void> => {
  try {
    lock.run("BEGIN IMMEDIATE");
  } catch (error) {
    if (!isBusy(error) || performance.now() > until) throw error;
    await Bun.sleep(retryMs);
    await take(lock, until);
  }
};

// Runs one change of a profile's usage record while nobody else changes it, in this process or
// another. The lock is SQLite's, on an empty file: the system frees it when a process dies, so a
// crash can't leave it behind. Never open or close that file any other way: on Linux and macOS,
// closing it anywhere in the process would free the lock. The same holds for trial.lock.
export const withUsageLock = async <T>(profileDir: string, run: () => Promise<T>): Promise<T> => {
  const lock = openLock(profileDir, "usage.lock");
  try {
    await take(lock, performance.now() + waitMs);
    return await run();
  } finally {
    lock.close();
  }
};

// Makes this trial the only one on its profile until it's released or its process dies. All trials
// share one credit, so two that can't see each other's open charges could spend the same money.
export const claimTrial = (profileDir: string): { readonly release: () => void } => {
  const lock = openLock(profileDir, "trial.lock");
  try {
    lock.run("BEGIN IMMEDIATE");
  } catch (error) {
    lock.close();
    throw isBusy(error)
      ? new Error("another approved test uses this profile; end it first", { cause: error })
      : error;
  }
  return { release: () => lock.close() };
};
