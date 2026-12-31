import { spawnSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { insideApp } from "./run.ts";

// Makes one of the Boopler's small programs for the Mac, with the Swift from the Xcode Command Line Tools
// (`xcode-select --install`).

export type MacProgram = {
  // Such as "Boopler Calendar". People never see it.
  readonly name: string;
  readonly id: string;
  readonly source: string;
  // What the Mac tells people when it asks them, such as `NSContactsUsageDescription`.
  readonly reasons: Readonly<Record<string, string>>;
};

const run = (command: string, ...args: readonly string[]) => {
  const { status, stderr, error } = spawnSync(command, args, { encoding: "utf8" });
  if (status !== 0) throw new Error(`${command} didn't work: ${error?.message ?? stderr}`);
};
const writeInfo = async (plist: string, info: Readonly<Record<string, unknown>>) => {
  await writeFile(plist, JSON.stringify(info));
  run("plutil", "-convert", "xml1", plist);
};
const common = join(import.meta.dir, "common.swift");
const compile = async (source: string, sdk: string, target: string, program: string) => {
  const folder = await mkdtemp(join(tmpdir(), "boopler-swift-"));
  try {
    // Swift only runs a file from its top if it's called main.
    const main = join(folder, "main.swift");
    await writeFile(main, `${await readFile(common, "utf8")}\n${await readFile(source, "utf8")}`);
    const as = ["-O", "-swift-version", "5", "-target", target, "-o", program];
    run("xcrun", "-sdk", sdk, "swiftc", main, ...as);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
};

/** Puts the app into this folder and returns its path. */
export const buildForMac = async (
  { name, id, source, reasons }: MacProgram,
  folder: string,
  { icon, arch = process.arch }: { readonly icon?: string; readonly arch?: string } = {},
) => {
  if (process.platform !== "darwin") throw new Error(`${name} needs a Mac.`);
  const app = join(folder, `${name}.app`);
  await rm(app, { recursive: true, force: true });
  await mkdir(join(app, "Contents", "MacOS"), { recursive: true });
  await mkdir(join(app, "Contents", "Resources"), { recursive: true });
  // What the Mac shows when it asks the person: the name, the picture, and the reason.
  await writeInfo(join(app, "Contents", "Info.plist"), {
    CFBundleIdentifier: id,
    CFBundleName: "Boopler",
    CFBundleDisplayName: "Boopler",
    CFBundleExecutable: name,
    CFBundlePackageType: "APPL",
    CFBundleShortVersionString: "1.0",
    LSMinimumSystemVersion: "14.0",
    // It never gets a window or a place in the Dock.
    LSUIElement: true,
    ...reasons,
    ...(icon ? { CFBundleIconFile: "icon.icns" } : {}),
  });
  if (icon) await copyFile(icon, join(app, "Contents", "Resources", "icon.icns"));
  const target = `${arch === "arm64" ? "arm64" : "x86_64"}-apple-macos14.0`;
  await compile(source, "macosx", target, join(folder, insideApp(name)));
  run("codesign", "--force", "--sign", "-", app);
  return app;
};

/** The same program for the simulator of the iPhone, to try it out. */
export const buildForSimulator = async (
  { id, source, reasons }: MacProgram,
  folder: string,
): Promise<{ readonly app: string; readonly id: string }> => {
  const app = join(folder, "Boopler.app");
  await mkdir(app, { recursive: true });
  await writeInfo(join(app, "Info.plist"), {
    CFBundleIdentifier: id,
    CFBundleName: "Boopler",
    CFBundleExecutable: "Boopler",
    CFBundlePackageType: "APPL",
    CFBundleVersion: "1",
    CFBundleShortVersionString: "1.0",
    MinimumOSVersion: "17.0",
    LSRequiresIPhoneOS: true,
    ...reasons,
  });
  const target = "arm64-apple-ios17.0-simulator";
  await compile(source, "iphonesimulator", target, join(app, "Boopler"));
  run("codesign", "--force", "--sign", "-", app);
  return { app, id };
};
