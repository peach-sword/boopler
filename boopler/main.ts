import { rmSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

import { madeUpTvs } from "../shared/connections/devices/lg/find.ts";
import { madeUpShellys } from "../shared/connections/devices/shelly/find.ts";
import { createRetainedLog } from "../shared/retained-log.ts";
import { softwareRevision } from "../shared/revision.ts";
import type { MadeUpAis } from "../shared/text-ais/stand-in.ts";
import { routes } from "./app/routes.ts";
import { servePage } from "./app/server.ts";
import { hasDeviceBridgeFiles, serveDevices } from "./devices-server.ts";
import { openProgram } from "./program/program.ts";
import { runInBackground, stopInBackground } from "./program/service.ts";
import { createVisitors } from "./program/visitors.ts";
import type { Log } from "./program/voice.ts";

const usage = `The Boopler's software.

  background on|off       runs it whenever you're logged in, or not any more
  version

  --port 9000             where its page is, only for this computer
  --booplers-port 8443    where the Booplers connect
  --folder <folder>       where it keeps everything
  --only-this-computer    lets no Boopler in from the Wi-Fi, for trying things out
  --practice <file>       what the practice voice hears and says, such as scripts/pretend.json
  --calendar <file>       a made-up calendar instead of the Mac's own, only in a checkout
  --reminders <file>      made-up lists instead of the Mac's own, only in a checkout
  --messages <file>       a made-up Messages instead of the Mac's own, only in a checkout
  --made-up-google        a made-up Google with a calendar and a mailbox, only in a checkout
  --made-up-sonos         a made-up Sonos with four speakers, only in a checkout
  --made-up-ais           made-up AIs for ChatGPT, Claude and Mistral, only in a checkout
  --made-up-computer full what local AI this computer has with them: empty, slow or full
  --made-up-devices lo    takes devices from a local test home (when the optional devices bridge is installed)
  --made-up-tvs           only looks for made-up TVs, see ../shared/connections/LG.md
  --made-up-shellys       only looks for made-up Shellys, see ../shared/connections/SHELLY.md
  --made-up-updates       offers the Booplers a made-up program, only in a checkout
  --log                   prints what happens. It never has words, keys or names in it`;

/** Where programs keep their things on this system. */
function ownFolder() {
  if (process.platform === "darwin")
    return join(homedir(), "Library", "Application Support", "Boopler");
  return join(process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), "boopler");
}

function readPort(name: string, value: string) {
  let port = Number(value);
  if (Number.isInteger(port) && port > 0 && port < 65_536) return port;
  throw new Error(`--${name} has to be a number from 1 to 65535`);
}

/** Made up, and they ask for the permission like the Mac's own ones. All that they know is in the file that they get. */
const madeUp = (what: "calendar" | "reminders" | "messages", file: string) => [
  process.execPath,
  join(import.meta.dir, `../shared/connections/mac-${what}/stand-in.ts`),
  resolve(file),
];

/** It lets everybody in who clicks "Allow". */
async function madeUpGoogle() {
  let file = join(import.meta.dir, "../shared/connections/google/stand-in.ts");
  let its: typeof import("../shared/connections/google/stand-in.ts") = await import(file);
  let { app, at } = its.startGoogle();
  return { googleApp: app, google: at };
}

/** It lets everybody in who clicks "Allow". Its page shows what the speakers play. */
async function madeUpSonos() {
  let file = join(import.meta.dir, "../shared/connections/sonos/stand-in.ts");
  let its: typeof import("../shared/connections/sonos/stand-in.ts") = await import(file);
  let { address, mcpAt } = its.startSonos();
  console.log(`The made-up Sonos is on ${address}`);
  return mcpAt;
}

/** What's on the made-up computer: no local AI, none and a weak graphics card, or a lot of it. */
const computers = ["empty", "slow", "full"] as const;
type Computer = (typeof computers)[number];

async function madeUpLocal(computer: Computer, ais: MadeUpAis) {
  let from = join(import.meta.dir, "../shared/text-ais/local");
  let its: typeof import("../shared/text-ais/local/made-up.ts") = await import(
    join(from, "made-up.ts")
  );
  let { usualStores }: typeof import("../shared/text-ais/local/files.ts") = await import(
    join(from, "files.ts")
  );
  let { key, origin, programs } = ais;
  let folder = await mkdtemp(join(tmpdir(), "boopler-made-up-"));
  process.on("exit", () => rmSync(folder, { recursive: true, force: true }));
  let isFull = computer === "full";
  if (isFull) await its.madeUpHome(folder);
  let program = isFull
    ? await its.startProgram("home-llm", { key, model: "my-model", to: origin })
    : undefined;
  let gigabyte = 2 ** 30;
  return {
    ports: program ? [programs.lmStudio, programs.kobold, program.port] : [],
    stores: await usualStores(folder, {}, false),
    chips:
      computer === "slow"
        ? [{ kind: "card" as const, bytes: 8 * gigabyte }]
        : [{ kind: "inside" as const, isStrong: true }],
    memory: 32 * gigabyte,
    models: its.madeUpDownloads(folder),
    server: {
      start: async () => {
        let { promise: ended, resolve: end } = Promise.withResolvers<void>();
        return { url: origin, key, ended, stop: async () => end() };
      },
    },
  };
}

/** They let everybody in who clicks "Allow", or who has the key that this prints. */
async function madeUpAis(computer: Computer) {
  let standIn = join(import.meta.dir, "../shared/text-ais/stand-in.ts");
  let its: typeof import("../shared/text-ais/stand-in.ts") = await import(standIn);
  let ais = its.startMadeUpAis();
  let { chatGpt, key, now, openRouter, origin } = ais;
  // About as fast as the real ones.
  Object.assign(now, { firstMs: 400, wordMs: 40 });
  console.log(`Every made-up AI takes the key ${key}. Any other AI is at ${origin}/v1`);
  return {
    chatGpt,
    openAi: `${origin}/v1`,
    claude: origin,
    mistral: `${origin}/v1`,
    openRouter,
    local: await madeUpLocal(computer, ais),
  };
}

/** It has one new program, signed with a made-up key. A real Boopler would refuse it. */
async function madeUpUpdates() {
  let file = join(import.meta.dir, "../shared/updates/stand-in.ts");
  let its: typeof import("../shared/updates/stand-in.ts") = await import(file);
  let { bringOut, source } = its.startMadeUpUpdates();
  bringOut("1.2.3");
  return source;
}

/** What starts this program again: one file in a package, or Bun with this file in a checkout. */
const isPackage = import.meta.dir.startsWith("/$bunfs/");
const command = isPackage ? [process.execPath] : [process.execPath, import.meta.path];

declare const BOOPLER_HAS_DEVICES: boolean | undefined;

/** What talks to devices with a code is optional, and in a checkout it's only there once installed. */
const hasDevices = isPackage ? BOOPLER_HAS_DEVICES !== false : hasDeviceBridgeFiles();

async function start() {
  let { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      port: { type: "string", default: "9000" },
      "booplers-port": { type: "string", default: "8443" },
      folder: { type: "string", default: ownFolder() },
      "only-this-computer": { type: "boolean", default: false },
      practice: { type: "string" },
      calendar: { type: "string" },
      reminders: { type: "string" },
      messages: { type: "string" },
      "made-up-google": { type: "boolean", default: false },
      "made-up-sonos": { type: "boolean", default: false },
      "made-up-ais": { type: "boolean", default: false },
      "made-up-computer": { type: "string", default: "full" },
      "made-up-devices": { type: "string" },
      "made-up-tvs": { type: "boolean", default: false },
      "made-up-shellys": { type: "boolean", default: false },
      "made-up-updates": { type: "boolean", default: false },
      log: { type: "boolean", default: false },
      help: { type: "boolean", default: false },
    },
  });
  if (values.help) return console.log(usage);
  let [what, way] = positionals;
  if (what === "version") return console.log(softwareRevision());
  // Only this program itself asks for that.
  if (what === "devices") {
    if (!hasDevices)
      throw new Error("Direct pairing-code device bridge is not included in this build.");
    return serveDevices(...positionals.slice(1));
  }
  // Whatever else is asked for here counts for the program in the background, too.
  if (what === "background" && way === "on")
    return runInBackground([
      ...command,
      ...process.argv.slice(2).filter((part) => !positionals.includes(part)),
    ]);
  if (what === "background" && way === "off") return stopInBackground();
  if (what) throw new Error(usage);

  let profileDir = resolve(values.folder);
  let keep: ReturnType<typeof createRetainedLog>["write"] | undefined;
  let log: Log = (event, fields) => {
    let line = { at: new Date().toISOString(), event, ...fields };
    if (values.log) console.log(JSON.stringify(line));
    keep?.(line);
  };
  let pagePort = readPort("port", values.port);
  let computer = computers.find((one) => one === values["made-up-computer"]);
  if (!computer) throw new Error(usage);
  let program = await openProgram({
    profileDir,
    backTo: `http://127.0.0.1:${pagePort}${routes.connected.href()}`,
    port: readPort("booplers-port", values["booplers-port"]),
    isLocal: values["only-this-computer"],
    ...(values.practice ? { practice: await Bun.file(values.practice).json() } : {}),
    ...(values.calendar ? { calendar: { program: madeUp("calendar", values.calendar) } } : {}),
    ...(values.reminders ? { reminders: madeUp("reminders", values.reminders) } : {}),
    ...(values.messages ? { messages: madeUp("messages", values.messages) } : {}),
    ...(values["made-up-google"] ? { google: await madeUpGoogle() } : {}),
    ...(values["made-up-sonos"] ? { sonosAt: await madeUpSonos() } : {}),
    ...(values["made-up-ais"]
      ? {
          madeUpAis: await madeUpAis(computer),
          tries: ["chatgpt", "claude", "mistral", "local", "otherKey"],
        }
      : {}),
    ...(values["made-up-tvs"] ? { tvs: { madeUp: madeUpTvs } } : {}),
    ...(values["made-up-shellys"] ? { shellys: { madeUp: madeUpShellys } } : {}),
    ...(values["made-up-updates"] ? { updatesFrom: await madeUpUpdates() } : {}),
    ...(hasDevices
      ? {
          devices: {
            command: [...command, "devices"],
            more: values["made-up-devices"] ? [values["made-up-devices"]] : [],
          },
        }
      : {}),
    log,
  });
  keep = createRetainedLog(profileDir, "boopler.jsonl").write;
  let page = servePage({
    software: program,
    port: pagePort,
    visitors: createVisitors,
  });
  console.log(`The Boopler's software is on ${page.url}`);

  let isStopping = false;
  async function stop() {
    if (isStopping) return;
    isStopping = true;
    await page.stop();
    await program.close();
    process.exit(0);
  }
  process.on("SIGINT", () => void stop());
  process.on("SIGTERM", () => void stop());
}

start().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
