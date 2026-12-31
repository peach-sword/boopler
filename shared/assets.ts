import { dirname, join } from "node:path";

// A companion compiled with `bun build --compile` runs its code from Bun's
// embedded file system, where data files next to the source don't exist. The
// desktop package puts them in an assets folder beside the executable.
export const isCompiled = (sourceDir: string) =>
  sourceDir.startsWith("/$bunfs/") || /^[A-Z]:\\~BUN\\/i.test(sourceDir);

// A helper process the checks start: from the checkout its script, in a
// compiled executable the same executable's command.
export const selfCommand = (sourceDir: string, script: string, command: string) =>
  isCompiled(sourceDir) ? [process.execPath, command] : [process.execPath, join(sourceDir, script)];

export const assetDir = (sourceDir: string, name: string) =>
  isCompiled(sourceDir) ? join(dirname(process.execPath), "assets", name) : join(sourceDir, name);
