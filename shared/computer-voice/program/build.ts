import { homedir } from "node:os";
import { join } from "node:path";

import { speechProgramName, speechTarget } from "../speech-program.ts";

// Compiles the small program that speaks for him and hears whether somebody is done, for the computer that this runs on. The Rust for it
// comes from mise. It takes two minutes the first time: `mise exec -- bun program/build.ts`.

const folder = join(import.meta.dir, "build");

const rust = async (...command: readonly string[]) => {
  const remap = [
    `--remap-path-prefix=${import.meta.dir}=/src`,
    `--remap-path-prefix=${homedir()}=/build`,
  ].join(" ");
  const rustflags = [process.env.RUSTFLAGS, remap].filter(Boolean).join(" ");
  const child = Bun.spawn(["mise", "exec", "rust@1.99.0", "--", ...command], {
    cwd: import.meta.dir,
    // A small part is written for the processor itself, and any C compiler can translate that.
    env: { ...process.env, TARGET_CC: "cc", RUSTFLAGS: rustflags },
    stdout: "inherit",
    stderr: "inherit",
  });
  if ((await child.exited) !== 0) throw new Error("The program for his voice can't be compiled.");
};

/** Where it is afterwards. */
export const buildSpeechProgram = async () => {
  if (speechTarget) await rust("rustup", "target", "add", speechTarget);
  const target = speechTarget ? ["--target", speechTarget] : [];
  await rust("cargo", "build", "--release", "--locked", "--target-dir", folder, ...target);
  return join(folder, speechTarget, "release", speechProgramName);
};

if (import.meta.main) console.log(await buildSpeechProgram());
