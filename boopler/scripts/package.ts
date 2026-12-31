import { existsSync } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { basename, join } from "node:path";

import { packager } from "@electron/packager";

import { calendarOnMac } from "../../shared/connections/mac-calendar/build.ts";
import { messagesOnMac } from "../../shared/connections/mac-messages/build.ts";
import { buildForMac } from "../../shared/connections/mac-program/build.ts";
import { remindersOnMac } from "../../shared/connections/mac-reminders/build.ts";
import { buildSpeechProgram } from "../../shared/computer-voice/program/build.ts";

import manifest from "../package.json" with { type: "json" };
import { collectPackageLicenses } from "./licenses.ts";

/*
 * Makes the software as people get it, for the system it runs on: `out/Boopler-linux-x64/` or `out/Boopler-darwin-arm64/Boopler.app`.
 * The window is Electron, and the program lies beside it as one file.
 */
let { arch, platform } = process;
if ((platform !== "linux" && platform !== "darwin") || (arch !== "x64" && arch !== "arm64"))
  throw new Error("The Boopler's software is for Linux and the Mac.");

const root = join(import.meta.dir, "..");
const made = join(root, "build");
const shell = join(made, "window");

async function run(...command: string[]) {
  let child = Bun.spawn(command, { cwd: root, stdout: "inherit", stderr: "inherit" });
  if ((await child.exited) !== 0) throw new Error(`${command.join(" ")} failed`);
}

await run(process.execPath, "run", "build");
await rm(shell, { recursive: true, force: true });
await mkdir(shell, { recursive: true });
let result = await Bun.build({
  entrypoints: [join(root, "window", "main.ts")],
  outdir: shell,
  target: "node",
  format: "cjs",
  naming: "[name].cjs",
  external: ["electron"],
});
if (!result.success) throw new AggregateError(result.logs, "The window can't be built");
await Bun.write(join(shell, "icon.png"), Bun.file(join(root, "window", "icon.png")));
await Bun.write(
  join(shell, "package.json"),
  JSON.stringify({
    name: "boopler",
    productName: "Boopler",
    version: manifest.version,
    main: "main.cjs",
  }),
);

const icon = join(root, "window", platform === "darwin" ? "icon.icns" : "icon.png");
/**
 * What lies beside the window. A Mac only lets a program at the calendar, the reminders or Messages that says what for, so those are
 * programs of their own. And his voice needs a language that's faster than ours.
 */
const forMac = platform === "darwin" ? [calendarOnMac, remindersOnMac, messagesOnMac] : [];
const beside = [
  join(made, "boopler"),
  await buildSpeechProgram(),
  ...(await Promise.all(forMac.map((one) => buildForMac(one, made, { icon })))),
];
const licenses = await collectPackageLicenses(root, made);

let [folder] = await packager({
  dir: shell,
  out: join(root, "out"),
  overwrite: true,
  quiet: true,
  platform,
  arch,
  name: "Boopler",
  executableName: platform === "linux" ? "boopler" : "Boopler",
  electronVersion: manifest.devDependencies.electron,
  appBundleId: "app.boopler",
  icon,
  extraResource: [...beside, licenses],
  extendInfo: {
    NSLocalNetworkUsageDescription: "Your Booplers talk to this computer over your home network.",
    NSCameraUsageDescription: "It looks for the code of the device that you want to add.",
  },
});
if (!folder) throw new Error("There is no package");

if (platform === "darwin") {
  // A Mac only starts what is signed. This signature comes from nobody, so people have to allow the first start themselves.
  let bundle = join(folder, "Boopler.app");
  let resources = join(bundle, "Contents", "Resources");
  for (let part of beside)
    await run("codesign", "--force", "--sign", "-", join(resources, basename(part)));
  await run("codesign", "--force", "--deep", "--sign", "-", bundle);
}
console.log(folder);
if (existsSync(join(root, "../devices/README.md"))) {
  console.log(
    "Before anybody outside of the team gets this: read what has to be true first, in ../devices/README.md.",
  );
}
