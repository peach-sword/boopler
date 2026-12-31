import { spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { buildForSimulator, type MacProgram } from "./build.ts";
import type { Program } from "./run.ts";

export const simctl = (...args: readonly string[]) => {
  const { status, stdout, stderr } = spawnSync("xcrun", ["simctl", ...args], { encoding: "utf8" });
  if (status !== 0) throw new Error(`simctl ${args[0]} didn't work: ${stderr}`);
  return stdout.trim();
};

/**
 * One of the Mac's own programs in the simulator of a new iPhone, which is only there for this and gone afterwards.
 * It has the same calendar and contacts as a Mac, both empty, and nobody has to click "Allow".
 *
 * Starting one takes a minute and keeps the whole Mac busy. With `BOOPLER_PHONE=<its id>`, several tries share one that's
 * up already, and it stays.
 */
export const openSimulator = async (
  program: MacProgram,
  permission: "calendar" | "contacts" | "reminders",
): Promise<{
  readonly program: Program;
  readonly phone: string;
  readonly end: () => Promise<void>;
}> => {
  const folder = await mkdtemp(join(tmpdir(), "boopler-simulator-"));
  const { app, id } = await buildForSimulator(program, folder);
  // Not every iPhone runs with the system that's there, so the system says which ones do.
  type Runtime = {
    readonly identifier: string;
    readonly name: string;
    readonly supportedDeviceTypes: readonly {
      readonly identifier: string;
      readonly name: string;
    }[];
  };
  const { runtimes } = JSON.parse(simctl("list", "runtimes", "available", "--json")) as {
    runtimes: readonly Runtime[];
  };
  const system = runtimes.findLast(({ name }) => name.startsWith("iOS"));
  const type = system?.supportedDeviceTypes.find(({ name }) => name.startsWith("iPhone"));
  if (!system || !type)
    throw new Error("The simulator has no iPhone yet. `xcodebuild -downloadPlatform iOS` gets it.");
  const shared = process.env.BOOPLER_PHONE;
  const phone = shared ?? simctl("create", "Boopler check", type.identifier, system.identifier);
  const end = async () => {
    if (!shared) {
      simctl("shutdown", phone);
      simctl("delete", phone);
    }
    await rm(folder, { recursive: true, force: true });
  };
  try {
    simctl("bootstatus", phone, "-b");
    simctl("install", phone, app);
    simctl("privacy", phone, "grant", permission, id);
  } catch (error) {
    await end();
    throw error;
  }
  // It gives a program no input, so the request is an argument.
  const start = `xcrun simctl launch --console-pty ${phone} ${id} "$(cat)"`;
  return { program: ["sh", "-c", start], phone, end };
};
