import { assertPrivateFile } from "../../shared/desktop.ts";
import { checkBind, localAddresses } from "../../shared/listener.ts";
import { createRetainedLog } from "../../shared/retained-log.ts";
import { phoneLogPath } from "../../shared/phone-log.ts";
import { createLogHandler } from "../../shared/phone-log-route.ts";
import { createPhoneLogStore } from "../../shared/phone-log-store.ts";
import { turnPath } from "../../shared/protocol.ts";
import { softwareRevision } from "../../shared/revision.ts";
import { lastTurnWaitMs, type TurnObserver } from "../../shared/turn-words.ts";
import type { EngineFactory } from "../../shared/v2-protocol.ts";
import type { ConversationOwner } from "../../shared/v2-conversations.ts";
import { startV2Server } from "../../shared/v2-session-server.ts";
import type { ConversationEngine } from "../../shared/v3-engine.ts";
import { createRouter, type LogLine } from "../../shared/router.ts";
import { openControl } from "./control.ts";
import {
  checkProfileDir,
  matchDevice,
  readDevices,
  type DeviceList,
  type ProfilePaths,
} from "./profile.ts";
import type { AudioTurnProvider } from "./provider.ts";
import { createTurnDesk } from "./turns.ts";

export const retainedLogName = "companion.jsonl";

let retained: ((record: Record<string, unknown>) => void) | undefined;

// Every line also goes to the profile folder's retained log once the listener
// knows the folder, without this computer's paths: the desktop app reads only
// status lines from the output.
export const log: LogLine = (event, fields) => {
  const record = { at: new Date().toISOString(), app: "official", event, ...fields };
  console.log(JSON.stringify(record));
  retained?.(record);
};

export const retainLog = (profileDir: string) => {
  retained = createRetainedLog(profileDir, retainedLogName).write;
};

export const wholeNumber = (name: string, value: string, low: number, high: number) => {
  const number = Number(value);
  if (!Number.isInteger(number) || number < low || number > high)
    throw new Error(`--${name} must be a whole number from ${low} to ${high}`);
  return number;
};

export const required = (value: string | undefined, message: string) => {
  if (!value) throw new Error(message);
  return value;
};

export const profileOption = { "profile-dir": { type: "string" } } as const;
export const profileMissing = "--profile-dir is required: the companion's own folder, outside Git";

export const listenOptions = {
  ...profileOption,
  mode: { type: "string", default: "loopback" },
  bind: { type: "string" },
  port: { type: "string", default: "8443" },
  "turn-seconds": { type: "string", default: "18" },
} as const;

export type ListenValues = {
  readonly "profile-dir"?: string;
  readonly mode: string;
  readonly bind?: string;
  readonly port: string;
  readonly "turn-seconds": string;
};

export type ListenSettings = {
  readonly paths: ProfilePaths;
  readonly mode: "loopback" | "private";
  readonly bind: string;
  readonly port: number;
  readonly turnDeadlineMs: number;
};

export type ChosenProvider = {
  readonly facts: Record<string, unknown>;
  // Continuous conversations, which is what an ordinary start serves.
  readonly conversations?: {
    readonly engine: ConversationEngine;
    // Told once the listener knows its paired buttons.
    readonly paired: (isPaired: (owner: ConversationOwner) => boolean) => void;
  };
  // The older question turns, only for this repository's own measurements.
  readonly turns?: {
    readonly provider: AudioTurnProvider;
    readonly createEngine: EngineFactory;
  };
  readonly close: () => void | Promise<void>;
};

const updateRequired = async () =>
  Response.json(
    { error: "update-required" },
    { status: 426, headers: { "cache-control": "no-store" } },
  );

export const checkListen = async (values: ListenValues): Promise<ListenSettings> => {
  const paths = await checkProfileDir(required(values["profile-dir"], profileMissing));
  const { mode } = values;
  if (mode !== "loopback" && mode !== "private") throw new Error("--mode is loopback or private");
  const bind = values.bind ?? (mode === "loopback" ? "127.0.0.1" : undefined);
  if (bind === undefined)
    throw new Error("private mode needs --bind with this machine's private-network address");
  const bindProblem = checkBind(mode, bind, localAddresses());
  if (bindProblem) throw new Error(bindProblem);
  const port = wholeNumber("port", values.port, 1, 65_535);
  const turnDeadlineMs = wholeNumber("turn-seconds", values["turn-seconds"], 1, 60) * 1000;
  await assertPrivateFile(paths.key, "TLS key").catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    throw new Error(
      `the profile folder has no TLS key yet (${paths.dir}); create its CA and server certificate for 127.0.0.1 and your private address first`,
      { cause: error },
    );
  });
  return { paths, mode, bind, port, turnDeadlineMs };
};

export const listen = async (
  { paths, mode, bind, port, turnDeadlineMs }: ListenSettings,
  chosen: ChosenProvider,
  observe?: TurnObserver,
) => {
  retainLog(paths.dir);
  let devices: DeviceList = await readDevices(paths);
  const revision = softwareRevision();

  const { conversations, turns } = chosen;
  const desk =
    turns &&
    createTurnDesk({
      devices: () => devices,
      provider: turns.provider,
      log,
      now: () => performance.now(),
      turnDeadlineMs,
      revision,
      ...(observe === undefined ? {} : { observe }),
    });

  let streams: Awaited<ReturnType<typeof startV2Server>> | undefined;
  const reload = async () => {
    const next = await readDevices(paths);
    const kept = new Set(next.map(({ id }) => id));
    const removed = new Set(devices.map(({ id }) => id).filter((id) => !kept.has(id)));
    devices = next;
    const streamed = streams ? await streams.reloadDevices() : { cancelled: 0 };
    const cancelled = (desk?.cancelDevices(removed) ?? 0) + streamed.cancelled;
    log("devices-reloaded", { devices: devices.length, removed: removed.size, cancelled });
    return { devices: devices.length, cancelled };
  };
  const control = await openControl(paths, reload);
  const phoneLogStore = createPhoneLogStore(paths.dir, revision);
  const phoneLogs = createLogHandler({
    authorize: (authorization) => matchDevice(devices, authorization) !== undefined,
    store: phoneLogStore,
    log,
    revision,
    now: () => performance.now(),
  });

  // /v3/session serves conversations. An app that still asks single questions, on /v2/session or
  // /v1/turn, is told to update.
  const server = await startV2Server({
    mode,
    bind,
    port,
    profileDir: paths.dir,
    ...(conversations === undefined ? {} : { createConversation: conversations.engine }),
    ...(turns === undefined ? {} : { createEngine: turns.createEngine }),
    idleTimeoutSeconds: Math.ceil(turnDeadlineMs / 1000) + 10,
    legacyFetch: createRouter({
      [turnPath]: desk?.handle ?? updateRequired,
      [phoneLogPath]: phoneLogs,
    }),
    log,
    revision,
  });
  streams = server;
  conversations?.paired(server.isPaired);

  let stopping = false;
  const stop = () => {
    if (stopping) return;
    stopping = true;
    log("stopping", {});
    desk?.stopAll();
    void Promise.all([server.stop(), control.close()])
      .then(() => desk?.drained(lastTurnWaitMs))
      .then(() => chosen.close())
      .then(() => process.exit(0));
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);

  log("listening", {
    mode,
    url: `https://${bind.includes(":") ? `[${bind}]` : bind}:${server.port}`,
    wsUrl: conversations === undefined ? server.wsUrl : server.conversationUrl,
    devices: devices.length,
    ...chosen.facts,
    turnSeconds: turnDeadlineMs / 1000,
    revision,
    phoneLogs: phoneLogStore.directory,
    bun: Bun.version,
  });
};
