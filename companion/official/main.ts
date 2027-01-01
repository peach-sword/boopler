import { AsyncLocalStorage } from "node:async_hooks";
import { rm, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { parseArgs } from "node:util";

import { connectorUsage, runConnectorCli } from "../../shared/connector-cli.ts";
import { createConversationMemory } from "../../shared/memory/conversations.ts";
import { createMemoryFiles } from "../../shared/memory/files.ts";
import { insideGitCheckout } from "../../shared/revision.ts";
import type { TurnObserver } from "../../shared/turn-words.ts";
import type { ConversationOwner } from "../../shared/v2-conversations.ts";
import type { ConversationObserver } from "../../shared/v3-parts.ts";
import type { AskBackend } from "./backend-work.ts";
import { fixtureKey, officialAccount } from "./account.ts";
import { notifyCompanion } from "./control.ts";
import { createOfficialConversationEngine } from "./conversation-engine.ts";
import { openHiddenNotes } from "./hidden-notes.ts";
import { earlyAnswerSetting } from "./early-answer.ts";
import { fixturePrices, startLiveFixture } from "./live-fixture.ts";
import {
  connectionFor,
  liveEagerness,
  liveModel,
  liveUrl,
  type LiveEndpoint,
} from "./live-protocol.ts";
import { monthAllowance } from "./month-allowance.ts";
import {
  addDevice,
  changeDevices,
  checkLabel,
  checkProfileDir,
  newCredential,
  readDevices,
  removeDevice,
} from "./profile.ts";
import {
  describeEntry,
  findKey,
  isKeyShaped,
  keyEntry,
  keyPrompt,
  promptHidden,
  readHandedKey,
  readKey,
  removeKey,
  storeKey,
} from "./key-store.ts";
import {
  checkListen,
  listen,
  listenOptions,
  log,
  profileMissing,
  profileOption,
  required,
  wholeNumber,
  type ChosenProvider,
} from "./listen.ts";
import {
  createRealtimeProvider,
  realtimeModel,
  realtimeUrl,
  type WordsOptions,
} from "./realtime.ts";
import {
  createOfficialEngineFactory,
  providerVadModes,
  type ProviderVadMode,
  type TurnRecorder,
} from "./realtime-engine.ts";
import { startRealtimeFixture } from "./realtime-fixture.ts";
import { createResponses, responsesUrl, textModel } from "./responses.ts";
import { googleSignIn, googleSignOut, googleStatus, openOfficialTools } from "./tools.ts";
import { createTrialBudget, type TrialBudget } from "./trial-budget.ts";
import { trialEntries, trialHold, trialStanding } from "./trial-usage.ts";
import {
  fixtureUsageProvider,
  liveUsageProvider,
  openUsageStore,
  type UsageSink,
  type UsageStore,
} from "./usage-store.ts";
import { createProjectKeySearch } from "./web-search.ts";
import {
  createSimulatedProvider,
  loadAnswers,
  loadScripts,
  providerFixtureNames,
} from "./simulated-provider.ts";

const usageText = `Usage:
  bun run companion:official start --profile-dir <folder> [--mode loopback|private] [--bind <address>] [--port 8443]
      [--provider fixture | --provider live [--key-stdin]]
      [--workspace <folder> [--workspace-changes]] [--calendar-device <id> [--calendar-mode trial|bound]]
      one tap opens a continuous conversation (puck protocol v3). fixture runs on this computer, without an account or cost.
  Only for this repository's measurements of the older question turns, which no app uses any more:
      --old-turns [--turn-seconds 18] [--early-answer] [--provider-fixtures healthy[,delay,...]]
      --old-turns --provider live --live-turns <trial cap> [--provider-vad server_vad|semantic_vad]
  bun run companion:official key set|status|remove --profile-dir <folder>
  bun run companion:official google sign-in --profile-dir <folder> --client-file <file> --calendar-id <ID> [--key-stdin]
  bun run companion:official google status|sign-out --profile-dir <folder>
  bun run companion:official pair --profile-dir <folder> --label <name> [--credential-file <new file>]
  bun run companion:official remove --profile-dir <folder> --device <id>
  bun run companion:official list --profile-dir <folder>
  bun run companion:official ${connectorUsage}
  bun run companion:official fixtures
  bun run companion:official check-tools`;

const print = (line: string) => process.stderr.write(`${line}\n`);

type ProviderValues = {
  readonly provider: string;
  readonly "old-turns"?: boolean;
  readonly "provider-fixtures"?: string;
  readonly "live-turns"?: string;
  readonly "provider-vad"?: string;
  readonly "early-answer"?: boolean;
  readonly "key-stdin"?: boolean;
  readonly workspace?: string;
  readonly "workspace-changes"?: boolean;
  readonly "calendar-device"?: string;
  readonly "calendar-mode"?: string;
};

// The streaming route's tools and engine, for a key and a Realtime URL. The
// project key reaches only the Realtime socket and the web search call.
const streamingRoute = async (
  values: ProviderValues,
  profileDir: string,
  route: { readonly key: string; readonly url: string; readonly searchUrl?: string },
  budget: TrialBudget | undefined,
  usageSink: UsageSink,
  {
    turnDetection,
    watch,
    earlyAnswer = false,
  }: { turnDetection?: ProviderVadMode; watch?: TurnWatch; earlyAnswer?: boolean } = {},
) => {
  const recorder: TurnRecorder | undefined = watch && { observe: watch.observe, ...watch.words };
  const account = officialAccount(route.key);
  const tools = await openOfficialTools({
    profileDir,
    account,
    calendarDevice: values["calendar-device"],
    ...(values["calendar-mode"] === "bound" ? { calendarMode: "bound" as const } : {}),
    workspaceDir: values.workspace,
    workspaceChanges: values["workspace-changes"] === true,
    search: createProjectKeySearch({
      responses: createResponses({ key: route.key, url: route.searchUrl ?? responsesUrl }),
      log,
    }),
    privateValues: () => [route.key],
    log,
  });
  const engines = createOfficialEngineFactory({
    key: route.key,
    url: route.url,
    toolHub: tools.hub,
    ...(budget === undefined ? {} : { budget }),
    ...(turnDetection === undefined ? {} : { turnDetection }),
    ...(recorder === undefined ? {} : { recorder }),
    ...(earlyAnswer ? { earlyAnswer } : {}),
    usage: usageSink,
    log,
  });
  return {
    createEngine: engines,
    close: async () => {
      await engines.closeAll();
      await tools.close();
    },
    facts: { ...tools.facts, searchModel: textModel },
  };
};

// The experiment is off unless the start asks for it. Where it can't run, the start goes on with
// the ordinary route and says why.
const earlyAnswers = (
  values: Pick<ProviderValues, "early-answer">,
  route: Omit<Parameters<typeof earlyAnswerSetting>[0], "asked">,
) => {
  const setting = earlyAnswerSetting({ asked: values["early-answer"] === true, ...route });
  if (setting.reason) log("early-answer-off", { reason: setting.reason });
  return {
    earlyAnswer: setting.on,
    fact: setting.on ? "on" : setting.reason ? `off: ${setting.reason}` : "off",
  };
};

// Continuous conversations for a key and the two addresses it may go to: GPT-Live for the voice, and
// the Responses API for judging, handed-over work and web searches.
const conversationRoute = async (
  values: ProviderValues,
  profileDir: string,
  route: {
    readonly key: string;
    readonly endpoint: LiveEndpoint;
    readonly responsesUrl: string;
    readonly usage: UsageStore;
  },
  record?: ConversationObserver,
): Promise<ChosenProvider> => {
  const { key, endpoint, usage } = route;
  const { provider } = connectionFor(endpoint, fixtureKey);
  const account = officialAccount(key);
  const responses = createResponses({ key, url: route.responsesUrl });
  const payers = new AsyncLocalStorage<AskBackend>();
  const tools = await openOfficialTools({
    profileDir,
    account,
    calendarDevice: values["calendar-device"],
    ...(values["calendar-mode"] === "bound" ? { calendarMode: "bound" as const } : {}),
    workspaceDir: values.workspace,
    workspaceChanges: values["workspace-changes"] === true,
    search: createProjectKeySearch({ responses, payer: () => payers.getStore(), log }),
    privateValues: () => [key],
    log,
  });
  let isPaired: ((owner: ConversationOwner) => boolean) | undefined;
  const hiddenNotes = await openHiddenNotes(profileDir, (error) =>
    log("hidden-notes-error", { reason: error instanceof Error ? error.message : String(error) }),
  );
  const engine = createOfficialConversationEngine({
    endpoint,
    responses,
    account,
    store: usage,
    allowance: () => monthAllowance(usage.ledger(), { provider, now: new Date() }),
    toolHub: tools.hub,
    payers,
    onNotesFiltered: (owner, stretch) => hiddenNotes.hide(owner, stretch),
    // The same files the desktop's Memory view shows and clears.
    memory: createConversationMemory({
      files: createMemoryFiles({ profileDir, edition: "official" }),
      owns: (owner) => isPaired?.(owner) === true && owner.account === account,
      hides: (owner) => hiddenNotes.hides(owner),
      log,
    }),
    log,
    ...(record === undefined ? {} : { record }),
  });
  return {
    conversations: {
      engine,
      paired: (listed) => {
        isPaired = listed;
      },
    },
    close: async () => {
      await engine.closeAll();
      await tools.close();
      await usage.close();
      await hiddenNotes.saved();
    },
    facts: {
      model: liveModel,
      providerHost: new URL(endpoint.kind === "openai" ? liveUrl : endpoint.url).host,
      eagerness: liveEagerness,
      textModel,
      usageProvider: provider,
      ...tools.facts,
    },
  };
};

const fixtureConversations = async (
  values: ProviderValues,
  profileDir: string,
  record?: ConversationObserver,
): Promise<ChosenProvider> => {
  const fixture = startLiveFixture();
  const usage = await openUsageStore({
    profileDir,
    provider: fixtureUsageProvider,
    model: realtimeModel,
    table: fixturePrices,
    log,
  });
  const route = await conversationRoute(
    values,
    profileDir,
    {
      key: fixtureKey,
      endpoint: { kind: "stand-in", url: fixture.url },
      responsesUrl: fixture.responsesUrl,
      usage,
    },
    record,
  );
  return {
    ...route,
    close: async () => {
      await route.close();
      await fixture.stop();
    },
    facts: { provider: "simulated", ...route.facts },
  };
};

const fixtureTurns = async (
  values: ProviderValues,
  profileDir: string,
  watch?: TurnWatch,
): Promise<ChosenProvider> => {
  const answers = await loadAnswers();
  const fixtureNames = (values["provider-fixtures"] ?? "healthy").split(",").filter(Boolean);
  const scripts = await loadScripts(fixtureNames, answers);
  const realtime = startRealtimeFixture({ key: fixtureKey });
  const usageStore = await openUsageStore({
    profileDir,
    provider: fixtureUsageProvider,
    model: realtimeModel,
    log,
  });
  const { earlyAnswer, fact } = earlyAnswers(values, {
    live: false,
    liveTurns: undefined,
    providerVad: false,
  });
  const route = await streamingRoute(
    values,
    profileDir,
    { key: fixtureKey, url: realtime.url, searchUrl: "http://127.0.0.1:9/offline" },
    undefined,
    usageStore,
    { earlyAnswer, ...(watch === undefined ? {} : { watch }) },
  );
  return {
    turns: {
      provider: createSimulatedProvider({ scripts, answers, now: () => performance.now() }),
      createEngine: route.createEngine,
    },
    close: async () => {
      await route.close();
      await realtime.stop();
      await usageStore.close();
    },
    facts: {
      provider: "simulated",
      streaming: "local Realtime fixture",
      providerFixtures: fixtureNames,
      earlyAnswer: fact,
      answers: [...answers.values()].map(({ id, durationMs }) => ({ id, durationMs })),
      ...route.facts,
    },
  };
};

const liveProvider = async (
  values: ProviderValues,
  profileDir: string,
  watch?: TurnWatch,
): Promise<ChosenProvider> => {
  const key = values["key-stdin"] ? await readHandedKey() : await readKey(keyEntry(profileDir));
  if (key === undefined)
    throw new Error(
      `no OpenAI key is stored for this profile; enter it first with: mise exec -- bun run companion:official key set --profile-dir ${profileDir}`,
    );
  if (!isKeyShaped(key))
    throw new Error(
      `the stored key doesn't look like an OpenAI API key; enter it again with: mise exec -- bun run companion:official key set --profile-dir ${profileDir}`,
    );
  if (values["old-turns"])
    return openLiveRoute(
      values,
      profileDir,
      { key, url: realtimeUrl },
      trialSettings(values),
      watch,
    );
  const usage = await openUsageStore({
    profileDir,
    provider: liveUsageProvider,
    model: realtimeModel,
    log,
  });
  const route = await conversationRoute(
    values,
    profileDir,
    { key, endpoint: { kind: "openai", key }, responsesUrl, usage },
    watch?.record,
  );
  return { ...route, facts: { provider: "gpt-live", ...route.facts } };
};

// Everything a live start of the older question turns runs with, for a key and a Realtime URL: the
// usage record, the trial's budget and holds, and both routes. The offline trial check opens it on
// its local stand-in.
export const openLiveRoute = async (
  values: ProviderValues,
  profileDir: string,
  { key, url }: { readonly key: string; readonly url: string },
  { liveTurns, turnDetection }: ReturnType<typeof trialSettings>,
  watch?: TurnWatch,
): Promise<
  ChosenProvider & {
    readonly turns: NonNullable<ChosenProvider["turns"]>;
    readonly usage: UsageStore;
  }
> => {
  const usageStore = await openUsageStore({
    profileDir,
    provider: liveUsageProvider,
    model: realtimeModel,
    log,
    trial: liveTurns !== undefined,
  });
  const { earlyAnswer, fact } = earlyAnswers(values, {
    live: true,
    liveTurns,
    providerVad: turnDetection !== undefined,
  });
  // One budget for the whole start: /v1/turn and the streaming route share it. Before each turn
  // it also checks the profile's record of every earlier trial turn, across starts.
  const hold = () =>
    usageStore.durable()
      ? trialHold(
          trialStanding(trialEntries(usageStore.ledger(), liveUsageProvider)),
          watch !== undefined,
          earlyAnswer,
        )
      : "usage-store";
  const budget =
    liveTurns === undefined
      ? undefined
      : createTrialBudget(liveTurns, { hold, charged: usageStore.charged });
  const route = await streamingRoute(values, profileDir, { key, url }, budget, usageStore, {
    earlyAnswer,
    ...(turnDetection === undefined ? {} : { turnDetection }),
    ...(watch === undefined ? {} : { watch }),
  });
  return {
    turns: {
      createEngine: route.createEngine,
      provider: createRealtimeProvider({
        key,
        url,
        usage: usageStore,
        ...(budget === undefined ? {} : { budget }),
        now: () => performance.now(),
        ...(watch === undefined ? {} : { words: watch.words }),
      }),
    },
    usage: usageStore,
    close: async () => {
      await route.close();
      await usageStore.close();
    },
    facts: {
      provider: "realtime",
      model: realtimeModel,
      providerHost: new URL(url).host,
      liveTurns: liveTurns ?? "no cap",
      providerVad: turnDetection ?? "off",
      earlyAnswer: fact,
      turnRecorder: watch === undefined ? "off" : "on",
      usageProvider: liveUsageProvider,
      ...route.facts,
    },
  };
};

// The provider's own speech detection is a measurement for a capped live trial, never the
// default: it needs --live-turns, so it can't outlast the trial's allowance.
const providerVad = (value: string | undefined, liveTurns: number | undefined) => {
  if (value === undefined) return undefined;
  if (!(providerVadModes as readonly string[]).includes(value))
    throw new Error(`--provider-vad is ${providerVadModes.join(" or ")}`);
  if (liveTurns === undefined) throw new Error("--provider-vad needs --live-turns");
  return value as ProviderVadMode;
};

export const trialSettings = (values: Pick<ProviderValues, "live-turns" | "provider-vad">) => {
  const liveTurns =
    values["live-turns"] === undefined
      ? undefined
      : wholeNumber("live-turns", values["live-turns"], 1, 100);
  return { liveTurns, turnDetection: providerVad(values["provider-vad"], liveTurns) };
};

// Options of the older question turns, which an ordinary start doesn't have any more.
const checkOptions = (values: ProviderValues) => {
  const isLive = values.provider === "live";
  if (!isLive && values.provider !== "fixture")
    throw new Error("--provider is fixture (the default) or live");
  if (!isLive && values["key-stdin"]) throw new Error("--key-stdin needs --provider live");
  const used = (
    ["provider-fixtures", "live-turns", "provider-vad", "early-answer"] as const
  ).filter((name) => values[name] !== undefined && values[name] !== false);
  if (used.length > 0 && !values["old-turns"])
    throw new Error(`--${used[0]} needs --old-turns: it measures the older question turns`);
  const misplaced = used.find((name) =>
    isLive ? name === "provider-fixtures" : name === "live-turns" || name === "provider-vad",
  );
  if (misplaced) throw new Error(`--${misplaced} needs --provider ${isLive ? "fixture" : "live"}`);
  trialSettings(values);
};

const chooseProvider = (values: ProviderValues, profileDir: string, watch?: TurnWatch) => {
  if (values.provider === "live") return liveProvider(values, profileDir, watch);
  return values["old-turns"]
    ? fixtureTurns(values, profileDir, watch)
    : fixtureConversations(values, profileDir, watch?.record);
};

export type TurnWatch = {
  readonly observe: TurnObserver;
  readonly words: WordsOptions;
  // What was said in conversations.
  readonly record?: ConversationObserver;
};

export const start = async (
  argv: readonly string[],
  watch?: (profileDir: string) => Promise<TurnWatch>,
) => {
  const { values } = parseArgs({
    args: [...argv],
    options: {
      ...listenOptions,
      provider: { type: "string", default: "fixture" },
      "old-turns": { type: "boolean", default: false },
      "provider-fixtures": { type: "string" },
      "live-turns": { type: "string" },
      "provider-vad": { type: "string" },
      "early-answer": { type: "boolean", default: false },
      "key-stdin": { type: "boolean", default: false },
      workspace: { type: "string" },
      "workspace-changes": { type: "boolean", default: false },
      "calendar-device": { type: "string" },
      "calendar-mode": { type: "string", default: "trial" },
    },
    strict: true,
  });
  if (values["calendar-mode"] !== "trial" && values["calendar-mode"] !== "bound")
    throw new Error("--calendar-mode is trial or bound");
  if (values["workspace-changes"] && !values.workspace)
    throw new Error("--workspace-changes needs --workspace");
  if (watch && values["provider-vad"] !== undefined)
    throw new Error(
      "the turn recorder runs only in the manual mode; leave out --provider-vad or the recorder",
    );
  checkOptions(values);
  const settings = await checkListen(values);
  const watching = await watch?.(settings.paths.dir);
  await listen(
    settings,
    await chooseProvider(values, settings.paths.dir, watching),
    watching?.observe,
  );
};

const saveCredential = async (path: string, credential: string) => {
  const target = resolve(path);
  if (insideGitCheckout(dirname(target)))
    throw new Error(
      `--credential-file ${target} is inside a Git checkout; use a folder outside it`,
    );
  await writeFile(target, `${credential}\n`, { mode: 0o600, flag: "wx" });
  return target;
};

const reportRunning = async (paths: Awaited<ReturnType<typeof checkProfileDir>>) => {
  const answer = await notifyCompanion(paths);
  return answer.running
    ? `The running companion reloaded ${answer.receipt.devices} paired device(s) and cancelled ${answer.receipt.cancelled} active turn(s).`
    : "No companion is running with this profile; it reads the change at its next start.";
};

const pair = async (argv: readonly string[]) => {
  const { values } = parseArgs({
    args: [...argv],
    options: {
      ...profileOption,
      label: { type: "string" },
      "credential-file": { type: "string" },
    },
    strict: true,
  });
  const paths = await checkProfileDir(required(values["profile-dir"], profileMissing));
  const label = checkLabel(required(values.label, "--label names the button, such as kitchen"));
  const credential = newCredential();
  const file = values["credential-file"];
  const saved = file === undefined ? undefined : await saveCredential(file, credential);
  const device = await changeDevices(paths, (devices) =>
    addDevice(devices, label, credential, new Date().toISOString()),
  ).catch(async (error: unknown) => {
    if (saved) await rm(saved, { force: true });
    throw error;
  });
  print(`Paired ${device.id} (${device.label}).`);
  if (saved === undefined) {
    print("Its credential, shown only now. Put it in the button's token field:");
    console.log(credential);
  } else {
    print(`Its credential is in ${saved} (mode 600), shown nowhere else.`);
  }
  print(await reportRunning(paths));
};

const remove = async (argv: readonly string[]) => {
  const { values } = parseArgs({
    args: [...argv],
    options: { ...profileOption, device: { type: "string" } },
    strict: true,
  });
  const paths = await checkProfileDir(required(values["profile-dir"], profileMissing));
  const id = required(values.device, "--device names one paired device, such as b-1a2b3c4d");
  const device = await changeDevices(paths, (devices) => removeDevice(devices, id));
  print(await reportRunning(paths));
  print(`Removed ${device.id} (${device.label}). Its credential gets 401 from now on.`);
};

const list = async (argv: readonly string[]) => {
  const { values } = parseArgs({ args: [...argv], options: profileOption, strict: true });
  const paths = await checkProfileDir(required(values["profile-dir"], profileMissing));
  const devices = await readDevices(paths);
  if (devices.length === 0) print("No paired devices.");
  for (const device of devices) console.log(`${device.id}  ${device.pairedAt}  ${device.label}`);
};

const key = async (argv: readonly string[]) => {
  const [action, ...rest] = argv;
  const { values } = parseArgs({ args: rest, options: profileOption, strict: true });
  const paths = await checkProfileDir(required(values["profile-dir"], profileMissing));
  const entry = keyEntry(paths.dir);
  if (action === "set") {
    const replacing = (await findKey(entry)).stored;
    const typed = (await promptHidden(keyPrompt)).trim();
    await storeKey(entry, typed);
    print(
      `${replacing ? "Replaced the stored key with the new one" : "Stored the key"} (${typed.length} characters) as ${describeEntry(entry)}.`,
    );
    print(
      "The companion uses it when started with --provider live. A companion that's already running keeps its old key until you restart it.",
    );
    return;
  }
  if (action === "status") {
    const found = await findKey(entry);
    print(
      found.stored
        ? `A key is stored as ${describeEntry(entry)}.${found.locked ? " Its keyring is locked: unlock it before you start live mode or remove the key." : ""}`
        : `No key is stored for this profile (${describeEntry(entry)}).`,
    );
    return;
  }
  if (action === "remove") {
    const removed = await removeKey(entry);
    print(
      removed
        ? `Removed the key ${describeEntry(entry)}. A live companion that's still running keeps it in memory until you stop it.`
        : `No key was stored for this profile (${describeEntry(entry)}).`,
    );
    return;
  }
  throw new Error("key needs set, status or remove");
};

const google = async (argv: readonly string[]) => {
  const [action, ...rest] = argv;
  const { values } = parseArgs({
    args: rest,
    options: {
      ...profileOption,
      "client-file": { type: "string" },
      "calendar-id": { type: "string" },
      "key-stdin": { type: "boolean", default: false },
    },
    strict: true,
  });
  const paths = await checkProfileDir(required(values["profile-dir"], profileMissing));
  if (action === "status") return googleStatus(paths.dir, print);
  if (action === "sign-out") return googleSignOut(paths.dir, print);
  if (action !== "sign-in") throw new Error("google needs sign-in, status or sign-out");
  const stored = values["key-stdin"] ? await readHandedKey() : await readKey(keyEntry(paths.dir));
  if (stored === undefined || !isKeyShaped(stored))
    throw new Error("store this profile's OpenAI key first: the Calendar link belongs to it");
  return googleSignIn(
    {
      profileDir: paths.dir,
      clientFile: values["client-file"],
      calendarId: values["calendar-id"],
      account: officialAccount(stored),
    },
    print,
  );
};

const main = async () => {
  const [command, ...rest] = Bun.argv.slice(2);
  if (command === "start") return start(rest);
  if (command === "pair") return pair(rest);
  if (command === "remove") return remove(rest);
  if (command === "list") return list(rest);
  if (command === "key") return key(rest);
  if (command === "google") return google(rest);
  if (command === "connectors")
    return runConnectorCli(rest, {
      currentAccount: async (dir) => {
        const stored = await readKey(keyEntry(dir));
        return stored === undefined ? undefined : officialAccount(stored);
      },
    });
  if (command === "check-tools") {
    await import("./streaming-check.ts");
    return;
  }
  if (command === "fixtures") {
    for (const name of await providerFixtureNames()) console.log(name);
    return;
  }
  print(usageText);
  process.exit(2);
};

const fail = (error: unknown) => {
  print(`companion:official: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
};

if (import.meta.main) main().catch(fail);
