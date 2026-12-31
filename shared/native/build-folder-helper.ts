import { spawnSync } from "node:child_process";
import { mkdir, rm, stat } from "node:fs/promises";
import { dirname, join } from "node:path";

import { folderHelperPath } from "../workspace-macos.ts";

// Compiles the macOS folder helper with the system compiler from the Xcode
// Command Line Tools (`xcode-select --install`). It links only the system
// library, so it needs no SDK download, package or account.
export const folderHelperSource = join(import.meta.dir, "folder-helper.c");

const clangArch = (arch: string) => {
  if (arch === "arm64") return "arm64";
  if (arch === "x64") return "x86_64";
  throw new Error(`the folder helper builds for arm64 or x64, not ${arch}`);
};

export const buildFolderHelper = async (outfile: string, arch: string = process.arch) => {
  if (process.platform !== "darwin")
    throw new Error("the folder helper builds on macOS only; Linux needs none");
  await mkdir(dirname(outfile), { recursive: true });
  await rm(outfile, { force: true });
  const compile = spawnSync(
    "cc",
    [
      "-std=c11",
      "-O2",
      "-Wall",
      "-Wextra",
      "-Werror",
      "-arch",
      clangArch(arch),
      "-mmacosx-version-min=11.0",
      "-o",
      outfile,
      folderHelperSource,
    ],
    { encoding: "utf8" },
  );
  if (compile.status !== 0)
    throw new Error(
      `the folder helper didn't compile (is the Xcode Command Line Tools' cc installed?): ${compile.error?.message ?? compile.stderr}`,
    );
  return outfile;
};

// From the checkout, the checks and `bun run start` use a helper built from
// the current source; it is rebuilt when the source is newer.
export const ensureCheckoutFolderHelper = async () => {
  if (process.platform !== "darwin") return undefined;
  const outfile = folderHelperPath(join(import.meta.dir, ".."));
  const [built, source] = await Promise.all([
    stat(outfile).catch(() => undefined),
    stat(folderHelperSource),
  ]);
  if (built && built.mtimeMs >= source.mtimeMs) return outfile;
  return buildFolderHelper(outfile);
};

if (import.meta.main)
  console.log((await ensureCheckoutFolderHelper()) ?? "Linux needs no folder helper");
