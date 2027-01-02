import { mkdir } from "node:fs/promises";
import { hostname } from "node:os";
import { join } from "node:path";

import { openHiddenNotes } from "../../companion/official/hidden-notes.ts";
import { usageProfile, liveUsageProvider } from "../../companion/official/usage-file.ts";
import { monthAllowance, monthLimits } from "../../companion/official/month-allowance.ts";
import { homeAddresses, watchAddress } from "../../shared/adding/address.ts";
import { announce } from "../../shared/adding/announce.ts";
import { addingLimits } from "../../shared/adding/messages.ts";
import { createAdding } from "../../shared/adding/program.ts";
import type {
  DevicesOptions,
  ShellysOptions,
  TvsOptions,
} from "../../shared/connections/devices/devices.ts";
import type { DeviceStatus, Quarters } from "../../shared/adding/steps.ts";
import type { CalendarOptions } from "../../shared/connections/mac-calendar/program.ts";
import { openConnections } from "../../shared/connections/connections.ts";
import { findGoogleApp } from "../../shared/connections/google/our-app.ts";
import type { Connection } from "../../shared/connections/types.ts";
import { createMemoryFiles } from "../../shared/memory/files.ts";
import type { Stretch } from "../../shared/memory/record.ts";
import { openModels } from "../../shared/models/models.ts";
import { authorizationDigest, checkProfileDir, matchDevice } from "../../shared/pairing.ts";
import { createLogHandler } from "../../shared/phone-log-route.ts";
import { createPhoneLogStore } from "../../shared/phone-log-store.ts";
import { phoneLogPath } from "../../shared/phone-log.ts";
import { isPress, type Press } from "../../shared/press.ts";
import { removeHalfWritten } from "../../shared/private-file.ts";
import { isLowBattery } from "../../shared/puck-light.ts";
import { softwareRevision } from "../../shared/revision.ts";
import { openUpdates, updatesPath } from "../../shared/updates/offer.ts";
import { ourSource, type Source } from "../../shared/updates/source.ts";
import { startV2Server } from "../../shared/v2-session-server.ts";
import type { PressOutcome } from "../../shared/v3-session.ts";
import type { ConversationOwner } from "../../shared/v2-conversations.ts";
import { encodePcmWav } from "../../shared/wav.ts";
import { monthOf, officialSummary } from "../../shared/usage.ts";
import {
  ais,
  onlyKnowsText,
  workingAis,
  type Action,
  type Ai,
  type Answer,
  type Battery,
  type Connectable,
  type Cost,
  type Farewell,
  type Language,
  type Refusal,
  type RunsOn,
  type State,
  type Voices,
} from "../app/state.ts";
import { openBooplers } from "./booplers.ts";
import { readAction } from "./actions.ts";
import { ensureCertificate } from "./certificates.ts";
import { openHearing } from "./hearing.ts";
import { openKeys } from "./keys.ts";
import { openOwnPictures } from "./own-pictures.ts";
import { notWhileItTrains, openFromGoogle } from "./from-google.ts";
import { openSaid } from "./said.ts";
import { openPressed } from "./pressed.ts";
import { openShortcuts, readShortcut } from "./shortcuts.ts";
import { checkSettings, openSettings } from "./settings.ts";
import { openLocalAi, type LocalAiAt } from "./local-ai.ts";
import { openOtherAi } from "./other-ai.ts";
import { openTextAis, type TextAisAt } from "./text-ais.ts";
import { openTextVoice } from "./text-voice.ts";
import { openVoice, type Log, type VoiceOptions } from "./voice.ts";
import { watched } from "./watched.ts";

export interface ProgramOptions {
  profileDir: string;
  /** Where the Booplers connect. */
  port: number;
  /** Only from this computer, for trying things out. */
  isLocal: boolean;
  /** Where the browser comes back to after somebody has signed in to a service. */
  backTo: string;
  practice?: VoiceOptions["practice"];
  /** A made-up calendar instead of the Mac's own, for trying things out. */
  calendar?: CalendarOptions;
  /** Made-up lists and a made-up Messages instead of the Mac's own, for trying things out. */
  reminders?: readonly string[];
  messages?: readonly string[];
  /** A made-up Google instead of the real one, for trying things out. */
  google?: Pick<Parameters<typeof openConnections>[0], "google" | "googleApp">;
  /** Where a made-up Sonos is instead of the real one, for trying things out. */
  sonosAt?: string;
  /** Made-up AIs instead of the real ones, for trying things out. */
  madeUpAis?: TextAisAt & { local: LocalAiAt };
  /** AIs that nobody else can pick yet, for trying things out. */
  tries?: Ai[];
  /** How to start what talks to the devices that people add with a code. Missing where it isn't installed. */
  devices?: DevicesOptions;
  /** Made-up TVs and Shellys instead of the real ones, for trying things out. */
  tvs?: TvsOptions;
  shellys?: ShellysOptions;
  /** Where the sign-ins of the connections are, only for the check. Otherwise, it's the keyring of this computer. */
  keyring?: Parameters<typeof openConnections>[0]["keyring"];
  /** Where his new programs come from. Nowhere yet, so this is only for trying things out. */
  updatesFrom?: Source;
  log: Log;
}

type Change = Partial<State>;

/** How many of the last questions the page gets. */
const saidOnPage = 100;
const day = 86_400_000;

/** It takes 1.6 seconds, and then he's dark for a moment. */
const glowEveryMs = 2_400;
/** Whoever is awake hears by himself that he's removed. If he hasn't by then, he may have just fallen asleep, and somebody has to press him. */
const hearsWithinMs = 4_000;
/** A real one needs a moment for each question, and he asks up to four of them until he knows that he's removed. */
const asksWithinMs = 10_000;
/** A page that loads again is back within a moment. After that, nobody waits any more for the one that they wanted to add. */
const awayMs = 10_000;
/** While he charges, he says no number, and without one or the other, nobody knows it. Then the last one doesn't count any more. */
function batteryIn({ battery: percent, isCharging = false }: DeviceStatus): Battery | undefined {
  if (percent === undefined) return isCharging ? { isCharging } : undefined;
  return { percent, isCharging };
}
/** People look at him right away. Later, it would only cost him battery. */
const glowForMs = 120_000;

/** What people call this computer. A Mac has a name with spaces, such as "Anna's Mac mini". */
function computerName() {
  let onMac =
    process.platform === "darwin" &&
    Bun.spawnSync(["scutil", "--get", "ComputerName"]).stdout.toString().trim();
  return onMac || hostname().replace(/\.(local|lan|home)$/, "");
}

const problemOf = (error: unknown) => (error instanceof Error ? error.message : String(error));
const refused = (why: Refusal): Answer => ({ ok: false, why });
const done: Answer = { ok: true };
const atOnce: ReadonlySet<Action["do"]> = new Set(["find-choices", "look-into", "try-shortcut"]);

/** The software itself. It works without any page: the Booplers connect to it, and it holds their conversations. */
export async function openProgram(options: ProgramOptions) {
  let { backTo, calendar, devices, google, isLocal, log, messages, port, practice, profileDir } =
    options;
  let {
    madeUpAis,
    reminders,
    shellys,
    sonosAt,
    tries = [],
    tvs,
    updatesFrom = ourSource,
  } = options;
  await mkdir(profileDir, { recursive: true, mode: 0o700 });
  let paths = await checkProfileDir(profileDir);
  await removeHalfWritten(paths.dir);

  // Whoever watches gets only what has changed, and everything that changes at the same moment together.
  let watchers = new Set<(change: Change) => void>();
  /** When the last page was closed. */
  let leftAt = 0;
  let changed = new Set<keyof State>();
  function tell(...names: (keyof State)[]) {
    if (changed.size === 0) queueMicrotask(send);
    for (let name of names) changed.add(name);
  }
  function send() {
    let names = [...changed];
    changed.clear();
    // While the program starts, a lot changes that nobody can see yet.
    if (watchers.size === 0) return;
    let all = state();
    let change = Object.fromEntries(names.map((name) => [name, all[name]])) as Change;
    for (let watcher of watchers) watcher(change);
  }

  const onProblem = (error: unknown) => log("not-saved", { problem: problemOf(error) });
  const failed = (action: string, error: unknown) => {
    log("action-failed", { action, problem: problemOf(error) });
    return refused("failed");
  };
  let settings = await openSettings(paths.dir, () => tell("settings", "runsOn"), onProblem);
  let booplers = await openBooplers(paths, () => tell("booplers"), onProblem);
  let ownPictures = await openOwnPictures(paths.dir, () => tell("booplers"), onProblem);
  /** A picture only stays for as long as its Boopler, and a week after somebody has picked a room instead. */
  const tidyPictures = () => ownPictures.tidy(booplers.list().map(({ id }) => id));
  tidyPictures();
  let fromGoogle = await openFromGoogle(paths.dir, onProblem);
  let hiddenNotes = await openHiddenNotes(paths.dir, onProblem);
  let said = await openSaid(paths.dir, () => tell("said"), onProblem);
  /** Missing until he has a voice. */
  let prepareVoice: (() => void) | undefined;
  let connections = await openConnections({
    folder: paths.dir,
    backTo,
    howCareful: () => settings.all().howCareful,
    ...(options.keyring ? { keyring: options.keyring } : {}),
    ...(calendar ? { calendar } : {}),
    ...(reminders ? { reminders } : {}),
    ...(messages ? { messages } : {}),
    ...(google ?? { googleApp: await findGoogleApp() }),
    ...(sonosAt ? { addresses: { sonos: sonosAt } } : {}),
    devices,
    shellys,
    tvs,
    // What he can do now is also in what we tell him, and that's on the page. And a service can stop offering it.
    onChange() {
      tell("connections", "connecting", "available", "about");
      prepareVoice?.();
    },
    onUse(boopler, service) {
      let one = connections.connections().find((it) => it.service === service);
      if (one) fromGoogle.uses(one, boopler, said.beganAt(boopler));
      // The first time, it's new who would have to forget something.
      tell("connections");
    },
    log,
  });
  let shortcuts = openShortcuts(connections.onPress);
  /** Where on the page somebody connects something. */
  let connectingWhat: Connectable = "anything";
  let keys = openKeys(paths.dir, madeUpAis?.openAi.replace(/\/v1$/, ""));
  let savedKeys = await keys.saved();
  let localAi = await openLocalAi({
    folder: paths.dir,
    models: openModels(join(paths.dir, "models")),
    at: madeUpAis?.local,
    isTalking: () => booplers.list().some(({ light }) => light !== "off"),
    onChange: () => tell("runsOn"),
    onLeave: () => textAis.endGreeting(),
    onReady: (id) =>
      void inTurn(async () => {
        // Somebody can have picked another one while this waited for its turn.
        if (localAi.isAwaited(id)) await act({ do: "use-local", id });
      }).catch((error: unknown) => failed("use-local", error)),
    log,
  });
  let otherAi = await openOtherAi({
    folder: paths.dir,
    keys,
    // OpenRouter takes every port of `localhost`, and ChatGPT only this computer's number.
    backTo: backTo.replace("127.0.0.1", "localhost"),
    openRouter: madeUpAis?.openRouter,
    onChange: () => tell("runsOn"),
    log,
  });
  let textAis = await openTextAis({
    folder: paths.dir,
    keys,
    local: localAi,
    other: otherAi,
    backTo,
    at: madeUpAis,
    onChange: () => tell("runsOn"),
    log,
  });
  let hearing = await openHearing({
    folder: paths.dir,
    models: openModels(join(paths.dir, "models")),
    language: settings.language,
    voiceFile: process.env.BOOPLER_VOICE?.trim() || settings.voiceFile(),
    voice: (hasOwn) => settings.voice("computer", hasOwn),
    onChange: () => tell("runsOn"),
    onReady: () => void inTurn(hearAnew).catch(onProblem),
    log,
  });
  let working = ais.filter(
    (ai) =>
      (workingAis.has(ai) && (!onlyKnowsText(ai) || hearing !== undefined)) || tries.includes(ai),
  );
  let trouble: RunsOn["trouble"];

  // The AI.

  let door: Awaited<ReturnType<typeof startV2Server>> | undefined;
  const isPaired = (owner: ConversationOwner) => door?.isPaired(owner) ?? false;

  /** The AIs that somebody has given him a key for, or has signed in to, or that are on this computer. */
  const ready = (): Ai[] => [
    ...savedKeys.keys,
    ...(textAis.isSignedIn() ? (["chatgpt"] as const) : []),
    ...(localAi.isUsed() ? (["local"] as const) : []),
    ...(otherAi.isUsed() ? (["otherKey"] as const) : []),
  ];
  const hasWhatItNeeds = (ai: Ai) => ai === "practice" || ready().includes(ai);

  let opened: Awaited<ReturnType<typeof textAis.open>>;
  /** The AI that he runs on, if it may train with what it gets. Once somebody has said that it doesn't, that counts for this account. */
  const trainer = () =>
    opened?.mayTrain && !settings.isUntrained(opened.account)
      ? { account: opened.account, name: opened.mayTrain }
      : undefined;
  const whyNot = (connection: Connection) => {
    let its = trainer();
    return its && notWhileItTrains(connection, its.name);
  };

  /** Without its key, or without what this computer needs to hear and speak, he goes on with the practice voice, and the page says why. */
  async function voiceFor(ai: Ai) {
    let shared = {
      profileDir: paths.dir,
      isPaired,
      hides: (owner) => [...seenNow().hides(owner.deviceId), ...hiddenNotes.hides(owner)],
      isOutdated: (owner) => seenNow().isOutdated(owner.deviceId),
      defaultLanguage: settings.language,
      onNotesFiltered: (owner, stretch) => hiddenNotes.hide(owner, stretch),
      instructions: () => settings.all().instructions,
      placeOf: booplers.placeOf,
      connections,
      shortcuts: {
        now: (id) => booplers.list().find((one) => one.id === id)?.shortcuts ?? {},
        find: shortcuts.find,
        lookInto: shortcuts.lookInto,
        save(id, which, its) {
          if (!booplers.setShortcut(id, which, its)) return false;
          door?.tellSettings(id);
          return true;
        },
      },
      record: said.record,
      onTool(conversation, used) {
        let { name: connection, service } = connections.connectionOf(used.tool) ?? {};
        said.used(conversation, { ...used, connection, service });
      },
      log,
    } satisfies Partial<VoiceOptions>;
    let parts = onlyKnowsText(ai) && hasWhatItNeeds(ai) ? hearing?.parts() : undefined;
    // Also before this computer can hear and speak, so the page can already ask whether it trains.
    opened = onlyKnowsText(ai) ? await textAis.open(ai) : undefined;
    if (parts && opened) return openTextVoice({ ...shared, ...parts, ...opened, whyNot });
    if (!onlyKnowsText(ai)) await hearing?.rest();
    let key = ai === "openai" ? await keys.read(ai).catch(() => undefined) : undefined;
    return openVoice({
      ...shared,
      key,
      practice,
      speak: hearing?.speak,
      voice: () => settings.voice("openai"),
    });
  }
  let voice = await voiceFor(settings.ai());
  // An AI on this computer reads what he can do and what people want from him ahead of time.
  prepareVoice = () => {
    if ("prepare" in voice) voice.prepare();
  };

  /** With an AI that only knows text, he says hello on the page, so everybody sees that it works. */
  async function runOn(ai: Ai) {
    settings.runOn(ai);
    await changeVoice(ai);
    if (ai !== "local") void localAi.rest();
    if (ai !== "practice" && ai !== "openai") void textAis.greet(ai, settings.language());
  }

  /** Whoever is talking right now has to begin again. */
  async function changeVoice(ai: Ai) {
    let before = voice;
    await before.close();
    voice = await voiceFor(ai);
    trouble = undefined;
    tell("runsOn");
  }

  /** This computer can hear and speak now, or it can't any more. With a voice that runs somewhere else, that changes nothing. */
  async function hearAnew() {
    if (onlyKnowsText(settings.ai())) await changeVoice(settings.ai());
  }

  function costOf(): Cost {
    let nothing = { dollars: 0, isMore: false, minutes: 0, isOver: false };
    // Only the live voice is counted so far. A plan pays for itself.
    if (settings.ai() !== "openai" || !("ledger" in voice))
      return { ...nothing, limit: monthLimits.limitUsd };
    let now = new Date();
    let { timeZone } = Intl.DateTimeFormat().resolvedOptions();
    let summary = officialSummary(voice.ledger(), {
      profile: usageProfile,
      liveProvider: voice.provider,
      realtimeProvider: liveUsageProvider,
      currency: "USD",
      month: monthOf(now.toISOString(), timeZone),
      timeZone,
    });
    if (!summary.ok) return { ...nothing, limit: monthLimits.limitUsd };
    let { conversations, spend } = summary.value;
    return {
      dollars: Number(spend.known),
      isMore: spend.incomplete > 0,
      minutes: conversations.reduce((sum, { seconds }) => sum + (seconds ?? 0), 0) / 60,
      limit: monthLimits.limitUsd,
      isOver: "hold" in monthAllowance(voice.ledger(), { provider: voice.provider, now, timeZone }),
    };
  }

  /** What somebody can choose from for the AI that he runs on. */
  function voicesNow(): Voices | undefined {
    let ai = settings.ai();
    if (ai === "openai") return { of: "openai", chosen: settings.voice("openai") };
    if (!onlyKnowsText(ai) || hearing?.state().step !== "ready") return undefined;
    return { of: "computer", chosen: hearing.voice(), own: hearing.ownVoice() };
  }

  // The Booplers.

  /** Which conversations are going on, and whose they are. */
  let talking = new Map<string, string>();
  let { engine, hangUp } = watched(() => voice.engine, {
    // While the page asks which one looks like him, he may be somebody else's. Talking costs money, and he could ask for appointments.
    mayTalk: (id) => !adding.isDoubtful(id),
    light(id, light, meta) {
      let before = booplers.list().find((one) => one.id === id);
      let isLowEnd =
        light === "off" &&
        meta?.wasOpened === true &&
        before !== undefined &&
        isLowBattery(before.battery);
      booplers.note(id, {
        light,
        ...(isLowEnd ? { lowBatteryBlink: (before?.lowBatteryBlink ?? 0) + 1 } : {}),
      });
      if (light !== "listening" || !trouble) return;
      trouble = undefined;
      tell("runsOn");
    },
    begins(id, conversation) {
      talking.set(conversation, id);
      said.begins(id, conversation);
    },
    goodbye(conversation) {
      // He also ends one by himself, once he may not use any more what he knows in it. Then the last words weren't a goodbye.
      if (!seenNow().isOutdated(talking.get(conversation) ?? "")) said.goodbye(conversation);
    },
    ends(conversation) {
      talking.delete(conversation);
      said.ends(conversation);
      tell("runsOn");
      forgetInTime();
    },
    failed(_, code) {
      trouble = { code, at: new Date().toISOString() };
      tell("runsOn");
    },
  });

  /** Without a home network, only this computer itself can reach the program. */
  const ownOnly = "127.0.0.1";
  let address = (isLocal ? undefined : homeAddresses()[0]) ?? ownOnly;
  await ensureCertificate(paths, address);

  let adding = createAdding({
    ca: await Bun.file(paths.ca).text(),
    add: booplers.add,
    remove,
    onChange() {
      tell("adding");
      letGlow();
      saveDecided();
      // He can already be in the middle of a conversation. It ends, and then his ring can show how it looks.
      let now = adding.state();
      if (now?.step === "which") hangUp(now.id);
    },
    log,
  });

  /** Nobody gets saved while the page still asks about him. So if the program ends in the middle of it, a stranger's is out again. */
  function saveDecided() {
    booplers.saveAllBut(adding.undecided()).catch(onProblem);
  }

  /** Who was just added. While the page asks where he lives, he shows his color again and again, and so does the one on the page. */
  let newOne: string | undefined;
  /** Or he only lights up so many quarters of his ring, while the page asks which picture looks like him. The page isn't told how many. */
  let part: Quarters | undefined;
  let glow = 0;
  let glowsUntil = 0;
  let glowing: ReturnType<typeof setInterval> | undefined;
  /** If somebody else's had sneaked in, the one in people's hands would stay dark. */
  function letGlow() {
    let now = adding.state();
    let id = now?.step === "connected" || now?.step === "which" ? now.id : undefined;
    let quarters = adding.quarters();
    if (id === newOne && quarters === part) return;
    let isNew = id !== newOne;
    stopGlowing();
    newOne = id;
    part = quarters;
    if (!id) return;
    goOnGlowing();
    // The first time, he shows his color by himself.
    if (isNew && !part) glow = 1;
    else glowAgain();
  }
  function goOnGlowing() {
    glowsUntil = performance.now() + glowForMs;
    glowing ??= setInterval(glowAgain, glowEveryMs);
  }
  function stopGlowing() {
    clearInterval(glowing);
    glowing = undefined;
    glow = 0;
  }
  function glowAgain() {
    // As long as somebody compares him with the pictures, his ring stays lit.
    if (watchers.size === 0 || (!part && performance.now() > glowsUntil)) {
      stopGlowing();
      tell("adding");
    } else if (booplers.list().find(({ id }) => id === newOne)?.isConnected) {
      door?.tellSettings(newOne, part ?? true);
      // The page doesn't glow along then, because it would give the answer away.
      if (part) return;
      glow += 1;
      tell("adding");
    }
  }
  /** Somebody opens the page or comes back to it, and wants to see which one it is. */
  function look() {
    if (!newOne) return;
    goOnGlowing();
    if (glow === 0) glowAgain();
  }

  let revision = softwareRevision();
  let computer = computerName();
  // The phone that stands in for a Boopler writes down times, counts and codes, never words or sound. With them, one sees both sides of
  // a conversation when something goes wrong.
  let takeLog = createLogHandler({
    authorize: (authorization) => matchDevice(booplers.paired(), authorization) !== undefined,
    store: createPhoneLogStore(paths.dir, revision),
    log,
    revision,
    now: () => performance.now(),
  });

  let memories = createMemoryFiles({ profileDir: paths.dir, edition: "official" });
  const owners = () =>
    booplers
      .paired()
      .map(({ credentialSha256, id }) => ({ deviceId: id, credential: credentialSha256 }));

  /** Whom somebody has just removed on the page. The program knows each of them by his digest when he comes. */
  type Leaving = { shown: Farewell; digest: string; wait?: ReturnType<typeof setTimeout> };
  let leaving = new Map<Farewell["id"], Leaving>();
  const leavingWith = (digest: string) =>
    [...leaving.values()].find((one) => one.digest === digest);
  /** If he hasn't said anything by then, the page shows the other thing. */
  function showLeaving(shown: Farewell, digest: string, ms = 0, otherwise?: Partial<Farewell>) {
    clearTimeout(leaving.get(shown.id)?.wait);
    let wait = otherwise && setTimeout(() => showLeaving({ ...shown, ...otherwise }, digest), ms);
    leaving.set(shown.id, { shown, digest, ...(wait && { wait }) });
    tell("leaving");
  }
  function closeFarewell(id: Farewell["id"]) {
    clearTimeout(leaving.get(id)?.wait);
    if (leaving.delete(id)) tell("leaving");
  }

  /** Somebody says goodbye to him on the page. He has to hear it, because only he can forget the Wi-Fi. */
  async function sayGoodbye(id: string) {
    // Another page was faster.
    if (leaving.has(id)) return true;
    let him = booplers.list().find((one) => one.id === id);
    let digest = booplers.paired().find((one) => one.id === id)?.credentialSha256;
    if (!him || !digest) return false;
    // If he's awake, he hears it before everything else here is done.
    let { isConnected: isAwake, name, room } = him;
    showLeaving(
      { id, name, room, isAwake, says: "nothing" },
      digest,
      hearsWithinMs,
      isAwake ? { isAwake: false } : undefined,
    );
    let isRemoved = await remove(id, true).catch(() => false);
    if (!isRemoved) closeFarewell(id);
    return isRemoved;
  }

  /** Somebody adds one right now. Then they may want him back, so he only hears that nobody knows him, and keeps the Wi-Fi. */
  function isWantedBack() {
    let step = adding.state()?.step;
    return step === "looking" || step === "found";
  }

  /** Everything about him goes, because he may get sold. He may also have said it himself, because somebody has made him new with his button. */
  async function remove(id: string, isGoodbye = false) {
    if (!(await booplers.remove(id, isGoodbye))) return false;
    said.forget(new Map([[id, { from: "" }]]));
    fromGoogle.dropBoopler(id);
    hiddenNotes.forget(id);
    ownPictures.remove(id);
    await door?.reloadDevices();
    await memories.keepOnly(owners());
    return true;
  }

  /**
   * Everything, or only what these have heard and said in this time. They also remember earlier conversations by themselves, and that goes,
   * too. If somebody is talking to one of them right now, that conversation ends, because he still knows the old ones in it.
   */
  async function forget(stretches?: ReadonlyMap<string, Stretch>) {
    said.forget(stretches);
    if (!stretches) await memories.keepOnly([]);
    for (let owner of owners()) {
      let stretch = stretches?.get(owner.deviceId);
      if (stretch) await memories.forget(owner, stretch);
    }
    await voice.checkMemory();
    await said.saved();
  }

  /** Somebody has pressed him twice, three times or for long. His ring shows what came of it. */
  let pressed = openPressed((id, now) => booplers.note(id, { pressed: now }));
  const press = (id: string, which: Press) =>
    pressed.runs(id, which, doShortcut(id, which), (outcome) =>
      typeof outcome === "string" ? outcome : "talk",
    );
  async function doShortcut(id: string, which: Press): Promise<PressOutcome> {
    // While the page asks which one looks like him, he may be somebody else's.
    let its = adding.isDoubtful(id) ? undefined : booplers.shortcut(id, which);
    if (!its) return "failed";
    if (its.do === "ask") return { asks: its.says };
    let problems = await shortcuts.run(id, its);
    if (problems.length > 0)
      log("press-failed", { press: which, why: problems.map(({ why }) => why) });
    return problems.length > 0 ? "failed" : "done";
  }

  /** One after the other, so two pages can't get in each other's way. */
  let queue: Promise<unknown> = Promise.resolve();
  function inTurn<Result>(run: () => Promise<Result>) {
    let work = queue.then(run);
    queue = work.catch(() => undefined);
    return work;
  }

  /** What came from Google, seen with what's connected right now. */
  function seenNow() {
    fromGoogle.follow(connections.connections());
    return fromGoogle;
  }
  /** What somebody wants gone, and what nobody has allowed again in time. */
  async function forgetWhatIsDue() {
    let due = seenNow().due();
    for (let { source, stretches } of due) {
      await forget(stretches);
      fromGoogle.drop(source);
    }
    if (due.length > 0) tell("connections");
  }
  /** That ends the conversations of those who have to forget something. So it waits until none of them talks. */
  function forgetInTime() {
    let whose = seenNow()
      .due()
      .flatMap(({ stretches }) => [...stretches.keys()]);
    if ([...talking.values()].some((id) => whose.includes(id))) return;
    void inTurn(forgetWhatIsDue).catch((error: unknown) => failed("forget", error));
  }
  // What was due while the computer was off, and what a crash has left undone. Nobody can talk to him before that.
  await forgetWhatIsDue().catch((error: unknown) => failed("forget", error));

  let updates = await openUpdates({ folder: join(paths.dir, "updates"), source: updatesFrom, log });

  async function openDoor() {
    door = await startV2Server({
      mode: address === ownOnly ? "loopback" : "private",
      bind: address,
      port,
      profileDir: paths.dir,
      createConversation: engine,
      readList: booplers.read,
      legacyFetch(request) {
        let { pathname } = new URL(request.url);
        if (pathname === phoneLogPath) return takeLog(request);
        if (pathname.startsWith(updatesPath)) return updates.answer(request);
        return new Response("Not Found", { status: 404 });
      },
      adding,
      // Somebody has made him new with his button. If the page still asks where he lives, that's over.
      remove: async (id) => {
        await remove(id);
        adding.gone(id);
      },
      leaving: {
        has: (authorization) =>
          booplers.isLeaving(authorizationDigest(authorization)) && !isWantedBack(),
        refused(authorization) {
          let digest = authorizationDigest(authorization);
          let shown = leavingWith(digest)?.shown;
          if (shown?.says !== "nothing") return;
          // He only hears that nobody knows him. If they don't add him after all, he's new, but he still knows the Wi-Fi.
          if (isWantedBack()) return showLeaving({ ...shown, says: "new" }, digest);
          // He's here. An older one doesn't ask why, so he's new now, but nobody knows if he's forgotten the Wi-Fi. Then the page has to say that.
          showLeaving({ ...shown, isAwake: true }, digest, asksWithinMs, { says: "new" });
        },
        left(authorization) {
          let digest = authorizationDigest(authorization);
          if (!booplers.left(digest)) return false;
          let shown = leavingWith(digest)?.shown;
          if (shown) showLeaving({ ...shown, says: "everything" }, digest);
          return true;
        },
      },
      settingsOf: (id) => booplers.settingsOf(id, settings.all(), settings.language()),
      onPress: press,
      onCount: pressed.counts,
      onDevice(id, event) {
        if (event.type === "status") {
          booplers.note(id, { battery: batteryIn(event.status) });
          // It's the first thing that he says once he's connected. So he doesn't show anything else before.
          if (id === newOne && part) glowAgain();
        } else if (event.type === "thinking") {
          let light = booplers.list().find((one) => one.id === id)?.light;
          if (light === "listening" || light === "thinking")
            booplers.note(id, { light: event.isThinking ? "thinking" : "listening" });
        } else booplers.note(id, { isConnected: event.type === "connected" });
      },
      log,
      revision,
    });
    log("open-for-booplers", { address, port: door.port });
  }
  await openDoor();
  // Every Boopler in the home network finds the program by itself.
  let announced = isLocal ? undefined : announce({ program: adding.program, port, log });

  /** The computer moved to another network, or its certificate gets old. Then the door is closed and opened again. */
  let isMoving = false;
  async function moveTo(next: string) {
    if (isMoving) return;
    isMoving = true;
    try {
      let isNewCertificate = await ensureCertificate(paths, next);
      if (next === address && !isNewCertificate) return;
      await door?.stop();
      address = next;
      await openDoor();
      tell("about");
    } catch (error) {
      log("move-failed", { problem: problemOf(error) });
    } finally {
      isMoving = false;
    }
  }
  let watching = isLocal ? undefined : watchAddress((next) => void moveTo(next ?? ownOnly));
  // A new certificate can wait until nobody talks.
  let renewing = setInterval(() => talking.size === 0 && void moveTo(address), day / 4);
  // A command on the terminal can add or remove one, too.
  let checking = setInterval(() => {
    // Without a page, nobody says any more where he lives. That's like closing the question. As long as one is open, it waits.
    let goneMs = watchers.size === 0 ? performance.now() - leftAt : 0;
    let step = adding.state()?.step;
    if (goneMs > addingLimits.pressMs && step === "connected") void adding.stop();
    // Otherwise, the next one that's pressed would be added, whoever he is. And one that's removed would think that somebody wants him back.
    if (goneMs > awayMs && (step === "looking" || step === "found")) void adding.stop();
    if (goneMs > addingLimits.pressMs) for (let id of leaving.keys()) closeFarewell(id);
    // If saving has failed, this tries again.
    saveDecided();
    void booplers.follow().then(tidyPictures, () => undefined);
  }, 2_000);
  let nowAndThen = setInterval(() => {
    // A new month begins at zero.
    tell("runsOn");
    forgetInTime();
  }, 600_000);

  function state(): State {
    let { problem } = savedKeys;
    let connecting = connections.connecting();
    let step = adding.state();
    return {
      booplers: booplers.list().map((one) => ({ ...one, picture: ownPictures.of(one.id) })),
      adding: step ? { ...step, glow } : null,
      leaving: [...leaving.values()].map(({ shown }) => shown),
      said: said.list().slice(0, saidOnPage),
      available: [...connections.available()],
      waiting: [...connections.waiting()],
      connections: connections.connections().map((one) => ({
        ...one,
        forgets: Object.fromEntries(seenNow().since(one.service)),
        forgetsAt: seenNow().forgetsAt(one),
      })),
      connecting: connecting ? { ...connecting, what: connectingWhat } : null,
      runsOn: {
        ai: settings.ai(),
        working,
        keys: ready(),
        mayTrain: trainer()?.account,
        ...textAis.state(),
        ...(otherAi.signingIn() ? { signingIn: otherAi.signingIn() } : {}),
        local: localAi.state(),
        other: otherAi.state(),
        hearing: hearing?.state(),
        voices: voicesNow(),
        ...(problem ? { keyProblem: problem } : {}),
        computer,
        cost: costOf(),
        ...(trouble ? { trouble } : {}),
      },
      settings: settings.all(),
      about: {
        version: revision,
        address: `${address}:${door?.port ?? port}`,
        folder: paths.dir,
        // With several of them, it's the same for each one but for the room.
        instructions: voice.told(booplers.list()[0]?.id),
      },
    };
  }

  async function act(action: Action): Promise<Answer> {
    switch (action.do) {
      case "change":
        if (!booplers.change(action.id, action)) return refused("unknown-boopler");
        // His AI hears where he is and what he's called.
        if (action.room || action.name !== undefined) tell("about");
        if (action.room) {
          ownPictures.putAway(action.id);
          adding.placed(action.id);
          saveDecided();
        }
        // He shows a color for a moment while somebody picks it.
        door?.tellSettings(
          action.id,
          action.thinkingColor === undefined ? action.color !== undefined : "thinking",
        );
        return done;
      case "place":
        ownPictures.place(action.id, action.spot);
        return done;
      case "remove":
        return (await sayGoodbye(action.id)) ? done : refused("unknown-boopler");
      case "find-choices":
        return { ok: true, choices: await shortcuts.choices(action.id) };
      case "look-into":
        return shortcuts.lookInto(action.id, String(action.choice));
      case "set-shortcut": {
        let its = action.shortcut === null ? undefined : readShortcut(action.shortcut);
        if (!isPress(action.press) || (action.shortcut !== null && !its)) return refused("failed");
        if (!booplers.setShortcut(action.id, action.press, its)) return refused("unknown-boopler");
        door?.tellSettings(action.id);
        return done;
      }
      case "try-shortcut": {
        let its = booplers.shortcut(action.id, action.press);
        if (!its) return refused("unknown-boopler");
        let problems = await shortcuts.run(action.id, its);
        return problems.length > 0
          ? { ok: false, why: "shortcut-failed", problems: [...problems] }
          : done;
      }
      case "close-farewell":
        closeFarewell(action.id);
        return done;
      case "forget-said": {
        if (action.id !== undefined) {
          let forgotten = said.forgetOne(String(action.id));
          if (!forgotten) return done;
          let owner = owners().find(({ deviceId }) => deviceId === forgotten.boopler);
          if (owner) await memories.forget(owner, forgotten.stretch);
          await voice.checkMemory();
          await said.saved();
          return done;
        }
        fromGoogle.end();
        hiddenNotes.forget();
        await forget();
        await forgetWhatIsDue();
        return done;
      }
      case "set":
        settings.set(checkSettings(action.settings));
        if (action.settings.howCareful !== undefined) tell("connections", "about");
        door?.tellSettings();
        prepareVoice?.();
        return done;
      case "run-on": {
        if (!working.includes(action.ai)) return refused("not-yet");
        if (!hasWhatItNeeds(action.ai)) return refused("key-missing");
        if (action.ai !== settings.ai()) await runOn(action.ai);
        return done;
      }
      case "say-untrained":
        // Somebody can have changed to another one in the meantime, also in another window.
        if (action.account === opened?.account) settings.sayUntrained(action.account);
        tell("runsOn");
        return done;
      case "save-key": {
        if (!working.includes(action.ai)) return refused("not-yet");
        let refusal = await keys.save(action.ai, String(action.key));
        if (refusal) return refused(refusal);
        savedKeys = await keys.saved();
        await runOn(action.ai);
        return done;
      }
      case "remove-key": {
        if (action.ai === "chatgpt") await textAis.signOut();
        else if (action.ai === "local") await localAi.forget();
        else {
          let isOther = action.ai === "otherKey";
          let refusal = await (isOther ? otherAi.forget() : keys.remove(action.ai));
          if (refusal) return refused(refusal);
          savedKeys = await keys.saved();
        }
        if (settings.ai() === action.ai) {
          settings.runOn("practice");
          await changeVoice("practice");
        }
        tell("runsOn");
        return done;
      }
      case "sign-in":
        if (!working.includes(action.ai)) return refused("not-yet");
        if (action.ai === "chatgpt") await textAis.signIn(action.isOther === true);
        else otherAi.signIn();
        return done;
      case "stop-signing-in":
        textAis.stopSigningIn();
        otherAi.stopSigningIn();
        return done;
      case "find-local":
        if (!working.includes("local")) return refused("not-yet");
        await localAi.find();
        return done;
      case "use-local": {
        if (!working.includes("local")) return refused("not-yet");
        let how = await localAi.use(String(action.id));
        // If something still has to come, he says so once it's here.
        if (how === "ready") await runOn("local");
        return how === "unknown" ? refused("failed") : done;
      }
      case "stop-getting-local":
        localAi.stopGetting();
        return done;
      case "find-models": {
        if (!working.includes("otherKey")) return refused("not-yet");
        let models = await otherAi.find({
          address: String(action.address),
          key: String(action.key),
        });
        return typeof models === "string" ? refused(models) : { ok: true, models };
      }
      case "know-network": {
        let refusal = await otherAi.knowNetwork();
        if (refusal) return refused(refusal);
        await runOn("otherKey");
        return done;
      }
      case "use-other": {
        if (!working.includes("otherKey")) return refused("not-yet");
        let refusal = await otherAi.use({
          address: String(action.address),
          model: String(action.model),
        });
        if (refusal) return refused(refusal);
        await runOn("otherKey");
        return done;
      }
      case "get-hearing":
        hearing?.get("small");
        return done;
      case "get-better-ears":
        hearing?.get("large");
        return done;
      case "leave-better-ears":
        void hearing?.leaveBetter().catch(onProblem);
        return done;
      case "stop-getting-hearing":
        hearing?.stop();
        return done;
      case "remove-hearing":
        await hearing?.remove(hearAnew);
        return done;
      case "choose-voice": {
        let hasOwn = hearing?.ownVoice() !== undefined;
        let isThere = settings.chooseVoice(action.of, String(action.voice), hasOwn);
        return isThere ? done : refused("failed");
      }
      case "add":
        adding.start();
        return done;
      case "stop-adding":
        await adding.stop();
        return done;
      case "look":
        look();
        return done;
      case "looks-like":
        await adding.looksLike(action.quarters);
        return done;
      // Finding a service can take 10 seconds, and people can stop it meanwhile. So nobody waits for it.
      case "connect":
        connectingWhat = action.service ?? "anything";
        void connections.act(action).catch((error: unknown) => failed(action.do, error));
        return done;
      case "stop-connecting":
      case "show-code":
      case "change-connection":
      case "change-item":
      case "look-at-items":
        void connections.act(action).catch((error: unknown) => failed(action.do, error));
        return done;
      case "disconnect": {
        let one = connections.connections().find(({ id }) => id === action.id);
        const forgets = async () => {
          if (!one?.service) return;
          fromGoogle.end(one.service);
          await forgetWhatIsDue();
        };
        // It can take a while until the service is really gone, and nobody waits for that. If he uses it once more until then, that goes, too.
        void connections
          .act(action)
          .finally(() => inTurn(forgets))
          .catch((error: unknown) => failed(action.do, error));
        await forgets();
        return done;
      }
      default:
        return refused("not-allowed");
    }
  }

  hearing?.begin();
  return {
    paths,
    state,
    address: () => address,
    port: () => door?.port ?? port,
    /** Somebody opens the page with a browser in this language. A Boopler without a name of his own is called like his room, in the same words. */
    showsIn(language: Language) {
      if (settings.show(language)) door?.tellSettings();
    },
    /** The browser came back from the sign-in at a service, or for an AI. */
    async finishConnecting(url: string) {
      for (let [ai, its] of [["chatgpt", textAis] as const, ["otherKey", otherAi] as const]) {
        let isIn = await its.finish(url);
        if (isIn === undefined) continue;
        if (isIn) await inTurn(() => runOn(ai));
        return isIn;
      }
      return connections.finish(url);
    },
    /** `given` comes from outside, so it can be anything. */
    async do(given: Action): Promise<Answer> {
      let action = readAction(given);
      if (!action) return refused("failed");
      // A lamp can take a while to answer, and nothing else waits for it.
      return (atOnce.has(action.do) ? act(action) : inTurn(() => act(action))).catch(
        (error: unknown) => failed(action.do, error),
      );
    },
    /** Somebody gives him a picture of their own. It can take a moment, and nothing else waits for it. */
    async takePicture(id: string, photo: Uint8Array): Promise<Answer> {
      let isHere = () => booplers.list().some((one) => one.id === id);
      if (!isHere()) return refused("unknown-boopler");
      let answer = await ownPictures
        .give(id, photo)
        .catch((error: unknown) => failed("take-picture", error));
      if (isHere()) return answer;
      // Somebody has removed him meanwhile.
      ownPictures.remove(id);
      return refused("unknown-boopler");
    },
    picture: ownPictures.read,
    async sayAs(name: string, text: string, language: Language) {
      let samples = await hearing?.sayAs(name, text, language).catch((error: unknown) => {
        log("no-sample", { problem: problemOf(error) });
        return undefined;
      });
      return samples && encodePcmWav({ sampleRate: 16_000, channels: 1, samples });
    },
    watch(watcher: (change: Change) => void) {
      watchers.add(watcher);
      look();
      return () => {
        watchers.delete(watcher);
        leftAt = performance.now();
      };
    },
    async close() {
      for (let timer of [renewing, checking, nowAndThen, glowing]) clearInterval(timer);
      for (let { wait } of leaving.values()) clearTimeout(wait);
      watching?.close();
      await announced?.close();
      adding.close();
      updates.close();
      await door?.stop();
      await voice.close();
      textAis.close();
      await hearing?.close();
      await localAi.close();
      await connections.close();
      await Promise.all(
        [said, booplers, fromGoogle, hiddenNotes, ownPictures, settings].map((one) => one.saved()),
      );
    },
  };
}

export type Program = Awaited<ReturnType<typeof openProgram>>;
