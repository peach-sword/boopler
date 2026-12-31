import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

declare const BUTLER_BUILD_REVISION: string | undefined;

// A machine without git, such as an installed package's, makes the spawn throw.
const git = (cwd: string, args: readonly string[]) => {
  try {
    const result = Bun.spawnSync(["git", ...args], { cwd, stdout: "pipe", stderr: "ignore" });
    return result.exitCode === 0 ? result.stdout.toString().trim() : undefined;
  } catch {
    return undefined;
  }
};

// A packaged companion carries the commit it was built from and never runs
// git: on a Mac without developer tools, git opens an install dialog.
export const softwareRevision = (directory = import.meta.dir) => {
  if (typeof BUTLER_BUILD_REVISION === "string") return BUTLER_BUILD_REVISION;
  const head = git(directory, ["rev-parse", "--short=12", "HEAD"]);
  if (head === undefined) return "unknown";
  const changes = git(directory, ["status", "--porcelain", "--", dirname(directory)]);
  return changes ? `${head}-dirty` : head;
};

const ancestors = (directory: string): readonly string[] => {
  const parent = dirname(directory);
  return parent === directory ? [directory] : [directory, ...ancestors(parent)];
};

export const insideGitCheckout = (directory: string) =>
  ancestors(resolve(directory)).some((folder) => existsSync(join(folder, ".git")));
