import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";

import type { DeviceStatus } from "../../shared/adding/steps.ts";
import {
  addDevice,
  changeDevices,
  checkProfileDir,
  newCredential,
  readDevices,
} from "../../shared/pairing.ts";
import { openDesktopClient } from "../../shared/v3-desktop-client.ts";
import { readPrivateJson } from "../../shared/private-file.ts";
import { v3Limits } from "../../shared/v3-protocol.ts";

/*
 * Stands in for a few Booplers while nobody has a real one. It adds them to a program that runs on this computer, and presses one of
 * them after the other. They talk to it over the same connection as the real ones. Only for trying things out with the practice voice,
 * so they stop as soon as somebody gives him a real AI, where every press costs money:
 *
 *   bun scripts/pretend.ts --folder <folder of the program> [--booplers-port 8443] [--every 20] [--names "Living room,Kitchen"]
 */
let { values } = parseArgs({
  options: {
    folder: { type: "string" },
    host: { type: "string", default: "127.0.0.1" },
    "booplers-port": { type: "string", default: "8443" },
    every: { type: "string", default: "20" },
    names: { type: "string", default: "Living room,Kitchen,Office" },
    /** Optional comma-separated battery readings per Boopler, e.g. "82,4,charging". */
    batteries: { type: "string" },
  },
});
if (!values.folder) throw new Error("--folder is the folder of the program that they connect to");

let paths = await checkProfileDir(values.folder);
let secrets = join(paths.dir, "pretend");
await mkdir(secrets, { recursive: true, mode: 0o700 });

/** Everybody is only added once. His secret stays in the folder, so he is still there after a restart. */
async function tokenOf(name: string) {
  let file = Bun.file(join(secrets, name.replaceAll(/\W/g, "-")));
  let isPaired = (await readDevices(paths)).some(({ label }) => label === name);
  if (isPaired && (await file.exists())) return (await file.text()).trim();
  let token = newCredential();
  await Bun.write(file, token, { mode: 0o600 });
  await changeDevices(paths, (devices) =>
    addDevice(devices, name, token, new Date().toISOString()),
  );
  return token;
}

/** The settings are in the folder of the program. Until somebody changes something, there are none. */
async function isPractice() {
  let { ai = "practice" } = (await readPrivateJson(join(paths.dir, "settings.json"))) ?? {};
  return ai === "practice";
}

const frameMs = 20;
/** Somebody talks from half a second on for a moment, and once more after the answer. The practice voice only hears that. */
const isTalking = (ms: number) => (ms > 500 && ms < 2_000) || (ms > 6_500 && ms < 7_600);

function voice() {
  let ms = 0;
  return () => {
    ms += frameMs;
    if (!isTalking(ms)) return undefined;
    let samples = Int16Array.from({ length: v3Limits.frameBytes / 2 }, (_, n) =>
      Math.round(7_000 * Math.sin(n / 6)),
    );
    return new Uint8Array(samples.buffer);
  };
}

const parseBattery = (raw: string | undefined): DeviceStatus | undefined => {
  let trimmed = raw?.trim().toLowerCase();
  if (!trimmed) return undefined;
  if (trimmed === "charging") return { isCharging: true, firmware: "pretend" };
  let percent = Number(trimmed);
  if (Number.isInteger(percent) && percent >= 0 && percent <= 100)
    return { battery: percent, isCharging: false, firmware: "pretend" };
  return undefined;
};

let ca = await Bun.file(paths.ca).text();
let batterySpecs = values.batteries?.split(",") ?? [];
let everybody: { name: string; token: string; status?: DeviceStatus | undefined }[] = [];
// One after the other, because only one can change the list of the paired ones at a time.
for (let [index, name] of values.names.split(",").entries())
  everybody.push({ name, token: await tokenOf(name), status: parseBattery(batterySpecs[index]) });
console.log(`Pretending to be: ${everybody.map(({ name }) => name).join(", ")}`);

for (let turn = 0; await isPractice(); turn += 1) {
  let { name, status, token } = everybody[turn % everybody.length]!;
  let next = voice();
  let isOpen = false;
  let client = openDesktopClient({
    companion: { url: `https://${values.host}:${values["booplers-port"]}`, token, ca },
    microphone: () => (isOpen ? next() : undefined),
    ...(status ? { status: () => status } : {}),
    onView: ({ light }) => {
      isOpen = light === "listening";
    },
  });
  console.log(`${new Date().toLocaleTimeString("de-CH")} ${name} is pressed`);
  client.tap();
  await Bun.sleep(12_000);
  // If the talk is over already, a tap would begin a new one.
  if (client.view().phase !== "off") client.tap();
  await client.until(() => !client.busy(), 5_000);
  client.dispose();
  await Bun.sleep(Math.max(0, Number(values.every) * 1_000 - 13_000));
}
console.log(
  "He has a real AI now, and every press would cost money. So nobody presses him any more.",
);
