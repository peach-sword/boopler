import { AsyncLocalStorage } from "node:async_hooks";
import { join } from "node:path";

import { SdkError, SdkErrorCode, SdkHttpError, type FetchLike } from "@modelcontextprotocol/client";

import { readPrivateJson, writePrivateJson } from "../private-file.ts";
import { addressOf, fetchFor, shown } from "./addresses.ts";
import {
  elsewhereIn,
  firstNetwork,
  onlyAtHome,
  thisNetwork,
  type AtHome,
  type Network,
} from "./network.ts";
import {
  AddingError,
  cleanName,
  nodeAt,
  openDevices,
  shellyHome,
  type NodeId,
  type DevicesOptions,
  type FoundTv,
  type Row,
  type ShellysOptions,
  type TvsOptions,
} from "./devices/devices.ts";
import { strangeFields } from "./fields.ts";
import { googleCalendar } from "./google/calendar.ts";
import { gmail } from "./google/gmail.ts";
import { googleAt, openGoogle, SwitchedOff, type Ask, type GoogleAt } from "./google/google.ts";
import type { GoogleApp } from "./google/our-app.ts";
import {
  aboutDoors,
  checkedOrder,
  isStop,
  mayBeScript,
  stopWhatMoves,
  whichWay,
  toolCalled,
  whyNotOnPress,
  withNames,
} from "./home-assistant.ts";
import { inHome, isFields } from "./home-scripts.ts";
import { isFree, type HowCareful, type ReadHowCareful } from "./how-careful.ts";
import { openKeyring, type Keyring } from "./keyring.ts";
import {
  asChoice,
  calledIn,
  deviceChoice,
  inHomeAssistant,
  inReminders,
  runOnPress,
  scriptsIn,
  type Found,
} from "./on-press.ts";
import { inParts, sendParts } from "./stays-on.ts";
import {
  calendarAt,
  findCalendar,
  openMacCalendar,
  type CalendarOptions,
} from "./mac-calendar/program.ts";
import { findMessages, messagesAt, openMacMessages } from "./mac-messages/program.ts";
import type { Program } from "./mac-program/run.ts";
import { findReminders, openMacReminders, remindersAt } from "./mac-reminders/program.ts";
import {
  openService,
  SignInNeeded,
  type Ability,
  type HasYes,
  type Talk,
  type LastAsked,
  type Words,
  type JsonSchema,
  type OpenService,
} from "./service.ts";
import {
  giveBack,
  SignInError,
  startGoogleSignIn,
  startSignIn,
  wantsSignIn,
  type Keys,
  type SignIn,
} from "./sign-in.ts";
import {
  services,
  type Choice,
  type Connecting,
  type ConnectingFailure,
  type Connection,
  type ConnectionAction,
  type DeviceKind,
  type PressProblem,
  type PressThing,
  type Service,
} from "./types.ts";
import { fieldsOf, orderIn, staysAsItIs } from "./wanted.ts";

// Home Assistant's own address for the lamps and everything else at home. Its other one would also let him
// change Home Assistant itself, and only works for its administrators.
const lampsAt = "/api/mcp/assist";
const isHomeAssistant = ({ pathname }: URL) => pathname.startsWith("/api/mcp");
// Whoever types in the other one gets this one.
const forLamps = (url: URL) => (isHomeAssistant(url) ? new URL(lampsAt, url) : url);
/**
 * The same for a list from an earlier version. Home Assistant can only let an AI look at the other address, and this one
 * doesn't know of that. So he only looks here, too, until somebody allows more on the page.
 */
const withoutAdministrator = (kept: Kept): Kept => {
  const url = forLamps(new URL(kept.url)).href;
  return url === kept.url ? kept : { ...kept, url, mayOnlyRead: true };
};
// What the Mac itself has, and what he can't do any more if somebody takes the permission away.
const onMac = {
  calendar: "into the calendars",
  reminders: "into the reminders",
  messages: "send messages",
} as const;
const isOnMac = (service: Service | undefined): service is keyof typeof onMac =>
  service !== undefined && service in onMac;

const known: Readonly<Record<Service, { readonly name: string; readonly at: string }>> = {
  "home-assistant": {
    name: "Home Assistant",
    at: `http://homeassistant.local:8123${lampsAt}`,
  },
  sonos: { name: "Sonos", at: "https://mcp.ws.sonos.com/mcp" },
  shelly: { name: "Shelly", at: shellyHome },
  calendar: { name: "Calendar", at: calendarAt },
  reminders: { name: "Reminders", at: remindersAt },
  messages: { name: "Messages", at: messagesAt },
  "google-calendar": { name: "Google Calendar", at: "google:calendar" },
  gmail: { name: "Gmail", at: "google:mail" },
  notion: { name: "Notion", at: "https://mcp.notion.com/mcp" },
  todoist: { name: "Todoist", at: "https://ai.todoist.net/mcp" },
  devices: { name: "Devices", at: "device:" },
  "lg-tv": { name: "LG TV", at: "lg:" },
};

// He may look at emails, but not send any. So he can't be talked into it by an email either.
const googleServices = {
  "google:calendar": {
    address: "calendar.google.com",
    api: "calendar",
    skills: (ask: Ask, howCareful: ReadHowCareful) => googleCalendar(ask, { howCareful }),
    permissions: ["calendar.events", "calendar.calendarlist.readonly"],
  },
  "google:mail": {
    address: "mail.google.com",
    api: "mail",
    skills: gmail,
    // `openid` only gives him a number for the account. Google shows people one more page for it, so the calendar goes
    // without.
    permissions: ["openid", "gmail.readonly"],
  },
} as const;
const googleServiceAt = (url: URL) =>
  googleServices[url.href as keyof typeof googleServices] as
    | (typeof googleServices)[keyof typeof googleServices]
    | undefined;

// Also when somebody typed in the address.
const serviceAt = (url: URL) =>
  isHomeAssistant(url) ? "home-assistant" : services.find((one) => known[one].at === url.href);

/**
 * What people can do at a service that still changes, or can end at any time. Sonos forbids to go by an older list of its
 * tools ([SONOS.md](SONOS.md)). So he asks for it in every conversation, never keeps it in a file, and calls nothing before
 * it's there. The voice always hears it in these words of ours, and the AI for as long as there's no list.
 */
const inOurWords: Readonly<
  Partial<Record<Service, { readonly all: string; readonly onlyRead: string }>>
> = {
  sonos: {
    all: "play and stop music and radio on the speakers at home, tell what's playing, change the volume, and pick the rooms",
    onlyRead: "tell what's playing on the speakers at home, and how loud they are",
  },
};
const ourWordsFor = ({ mayOnlyRead, service }: Kept) => {
  const words = service && inOurWords[service];
  return words && (mayOnlyRead ? words.onlyRead : words.all);
};
/** Without a list, the AI has this one. So it can find out what's wrong there, and tell people. */
const firstLook = "see_what_it_can_do";
const lookFirst = (kept: Kept): readonly Ability[] => {
  const words = ourWordsFor(kept);
  if (!words) return [];
  return [
    {
      name: firstLook,
      does: `It can ${words}. Its other tools aren't here yet. Call this one first, and they come.`,
      mayChange: false,
      schema: { type: "object", properties: {} },
    },
  ];
};

// People use other words than a service does, such as "Leselampe" for the "Reading lamp". A small AI gives up
// then, unless somebody tells it not to.
const otherNames =
  "Maybe it has another name here, or a name in another language. Look up what's there before you answer the user.";

const signInMs = 10 * 60_000;
// How long a list of what he can do somewhere counts as new.
const freshMs = 5 * 60_000;
// Google doesn't tell him when somebody takes away there what he may do. So he asks once a day, also if nobody
// needs him. He looks every hour whether it's time, because the computer may have slept.
const askAgainMs = 24 * 60 * 60_000;
const hourMs = 60 * 60_000;
// What a service doesn't offer any more has no row on the page for so long. It can also be a mistake there.
const withdrawnMs = 24 * hourMs;
const longestAnswer = 60_000;
const longestName = 64;
// How many routers and computers of one home he remembers.
const mostMarks = 8;
const withMarks = (marks: Iterable<string>, before: Entry | undefined) =>
  [...new Set([...marks, ...(before?.kept.network ?? [])])].slice(0, mostMarks);
// A device can be gone for a moment, for example while the Wi-Fi starts again. The page only says so after this.
const usualPatienceMs = 10_000;
const longestDeviceName = 40;
// All devices together are one thing for the AI, so it doesn't need two tools for each lamp.
const deviceTools = "mcp__devices__";

const deviceTool = (tool: string) =>
  tool.startsWith(deviceTools) ? tool.slice(deviceTools.length) : undefined;
const allDevices = (): Connection => ({
  id: "devices",
  name: known.devices.name,
  service: "devices",
  address: "",
  isOn: true,
  mayOnlyRead: false,
  status: "ready",
  can: [],
});

/** One thing that he can do, for any AI. */
export type Tool = {
  readonly name: string;
  readonly description: string;
  readonly parameters: JsonSchema;
  /** Without fields that only confuse a small AI on this computer. */
  readonly forSmall?: JsonSchema;
  readonly mayChange: boolean;
  // What its service is good for, instead of the names of all its tools.
  readonly inShort?: string;
};

/** With `questions`, he has to ask the person first. If it's done all the same, that's about a part of it. */
export type ToolResult = {
  readonly isDone: boolean;
  readonly text: string;
  readonly questions?: readonly string[];
};

type Kept = {
  readonly id: string;
  readonly name: string;
  readonly service?: Service;
  readonly url: string;
  readonly needsKeys: boolean;
  readonly isOn: boolean;
  readonly mayOnlyRead: boolean;
  readonly mayOpenDoors?: boolean;
  // With a code: what moved like blinds in there when somebody allowed it.
  readonly moves?: readonly string[];
  readonly allowed?: readonly string[];
  readonly abilities: readonly Ability[];
  readonly signedOutAt?: string;
  readonly connectedAt?: string;
  readonly account?: string;
  // Without encryption: the marks of the network in which somebody connected it.
  readonly network?: readonly string[];
  readonly kinds?: readonly DeviceKind[];
};

type Entry = {
  kept: Kept;
  status: Connection["status"];
  readonly line: OpenService;
  // When he got the list of what he can do there. At the beginning of a conversation, an old one can stop counting.
  lookedAt: number;
  // What went wrong with it, if anything did.
  looking?: Promise<unknown> | undefined;
  // When the service last said whether the sign-in still counts.
  askedAt: number;
  // Without encryption, he only talks to it in the network in which somebody connected it.
  readonly atHome: AtHome;
  isElsewhere: boolean;
};

/** What the AI means with the name of a tool. */
type Named = { readonly entry: Entry; readonly ability: Ability };

type Attempt = {
  readonly to: { readonly service?: Service | undefined; readonly url?: URL };
  signIn?:
    | { readonly isAnswer: SignIn["isAnswer"]; readonly finish: (back: URL) => Promise<boolean> }
    | undefined;
  timer?: ReturnType<typeof setTimeout>;
  readonly stopping: AbortController;
  // Without encryption, the whole sign-in happens in one network, and later he only talks to it there.
  readonly where: ReturnType<typeof firstNetwork>;
  isOver: boolean;
};

/** Somebody can sign in with another account than before. The mark is the same for the same one, and shows no address. */
const markOf = (account: string) =>
  new Bun.CryptoHasher("sha256").update(account).digest("hex").slice(0, 8);
const markFrom = async (line: OpenService) => {
  const account = await line.account?.().catch(() => undefined);
  return account === undefined ? {} : { account: markOf(account) };
};

/** Whether the service itself has ended the sign-in. */
const endsSignIn = (error: unknown) =>
  error instanceof SignInNeeded || (error instanceof SignInError && error.why === "signed-out");

/** Somebody answers there, but this address doesn't exist any more. */
const isNoAddress = (error: unknown) =>
  (error instanceof SdkHttpError || error instanceof SignInError) &&
  (error.status === 404 || error.status === 410);

const isRefusal = ({ status }: SdkHttpError) =>
  status !== undefined && [401, 403, 404, 410].includes(status);

/** The computer's keyring is closed, or doesn't take the keys. */
class KeyringError extends Error {}

const whyOf = (error: unknown): ConnectingFailure => {
  if (error instanceof KeyringError) return "keyring";
  if (error instanceof AddingError) return error.why;
  const why = error instanceof SignInError ? error.why : undefined;
  return why === "refused" || why === "not-open" || why === "incomplete" ? why : "failed";
};
// For the log. An error of the MCP package can hold what the service answered, so only its kind counts.
const reasonOf = (error: unknown) => {
  const strange = elsewhereIn(error);
  if (strange) return strange.message;
  if (error instanceof SignInError || error instanceof KeyringError || error instanceof AddingError)
    return error.message;
  if (error instanceof SwitchedOff) return "our app or the service is off in our project at Google";
  if (error instanceof SdkHttpError) return `the service answered ${error.status}`;
  return error instanceof Error ? error.name : "unknown";
};

const plain = (text: string) =>
  text
    .normalize("NFKD")
    .replace(/[^A-Za-z0-9_-]+/g, "_")
    .replace(/^_+|_+$/g, "");

// Every AI takes names of up to 64 of these signs.
const nameOf = (kept: Kept, ability: Ability, taken: ReadonlyMap<string, unknown>) => {
  const own = `mcp__${plain(kept.name).toLowerCase() || "service"}__${plain(ability.name) || "tool"}`;
  // A service can call itself "Devices". What the AI wants from it never reaches a lamp at home.
  const whole = deviceTool(own) === undefined ? own : own.replace("mcp__", "mcp__other_");
  if (whole.length <= longestName && !taken.has(whole)) return whole;
  const mark = new Bun.CryptoHasher("sha256").update(`${kept.id} ${ability.name}`).digest("hex");
  return `${whole.slice(0, longestName - 7)}_${mark.slice(0, 6)}`;
};

const textOf = (result: Awaited<ReturnType<OpenService["call"]>>) => {
  const parts = result.content.flatMap((part) => {
    if (part.type === "text") return [part.text];
    if (part.type === "resource" && "text" in part.resource) return [part.resource.text];
    if (part.type === "resource_link") return [`${part.name}: ${part.uri}`];
    return [`(${part.type})`];
  });
  const text =
    parts.join("\n").trim() ||
    (result.structuredContent === undefined ? "" : JSON.stringify(result.structuredContent));
  return text.length > longestAnswer ? `${text.slice(0, longestAnswer)}\n(There is more.)` : text;
};

/**
 * The services that he can use for people, such as Home Assistant or Notion. Somebody signs in once in the
 * browser. After that, the AI sees what he can do there and uses it by itself. It works with every AI,
 * because an ability is only a name, a description and a schema.
 */
export const openConnections = async ({
  folder,
  backTo,
  howCareful = () => "careful",
  keyring = openKeyring(folder),
  calendar = findCalendar(),
  messages = findMessages(),
  devices,
  shellys,
  tvs,
  reminders = findReminders(),
  googleApp,
  google = googleAt,
  onChange = () => undefined,
  onUse = () => undefined,
  log = () => undefined,
  fetch: anyFetch = globalThis.fetch,
  now = Date.now,
  addresses = {},
  callMs,
  everyMs = hourMs,
  network = thisNetwork,
}: {
  // The profile's folder. What isn't secret goes into a file there.
  readonly folder: string;
  // Where the browser comes back to after a sign-in, such as `http://127.0.0.1:9000/connected`.
  readonly backTo: string;
  // How careful he is before he does something that's hard to undo. Read at each call, so a change counts at once.
  readonly howCareful?: ReadHowCareful;
  // Our app at Google, from `findGoogleApp()`. Without it, Google's services have to wait.
  readonly googleApp?: GoogleApp | undefined;
  // How to start what talks to the devices with a code. Without it, nobody can add one here.
  readonly devices?: DevicesOptions | undefined;
  // Only for trying it out: where a made-up TV is, or made-up Shellys.
  readonly tvs?: TvsOptions | undefined;
  readonly shellys?: ShellysOptions | undefined;
  // Called as soon as something changes that the page shows.
  readonly onChange?: () => void;
  // Called once per call: when its first request goes out to a service, or if he gets something that came from there
  // earlier. What's refused on this computer doesn't count.
  readonly onUse?: (boopler: string, service: Service | undefined) => void;
  readonly log?: (event: string, fields: Readonly<Record<string, unknown>>) => void;
  // All of the following only for the check.
  readonly keyring?: Keyring;
  // `false` is a computer without the Mac's programs.
  readonly calendar?: CalendarOptions | false | undefined;
  readonly messages?: Program | false | undefined;
  readonly reminders?: Program | false | undefined;
  readonly google?: GoogleAt;
  readonly fetch?: FetchLike;
  readonly now?: () => number;
  // Other addresses for the known services.
  readonly addresses?: Partial<Record<Service, string>>;
  // How long one thing may take at a service.
  readonly callMs?: number;
  // How often he looks whether it's time to ask Google again.
  readonly everyMs?: number;
  readonly network?: Network;
}) => {
  // What a call wants to hear as soon as a request of it goes out. A request for a new key isn't one.
  const calls = new AsyncLocalStorage<() => void>();
  // Nobody has said it: it's on a press. Then he asks before everything that he'd ask for at "careful".
  const pressed = new AsyncLocalStorage<boolean>();
  const howCarefulNow = () => (pressed.getStore() ? "careful" : howCareful());
  const fetchTo = (service: URL, atHome: AtHome): FetchLike =>
    fetchFor(service, async (to, init) => {
      const isCall = new URL(to).href === service.href;
      const [where, how] = await atHome(to, init);
      if (isCall) calls.getStore()?.();
      return anyFetch(where, how);
    });
  const lineTo = (
    url: URL,
    {
      keys,
      keep = async () => undefined,
      atHome,
      ...rest
    }: Pick<Parameters<typeof openService>[0], "keys" | "keep" | "callMs"> & {
      readonly atHome: AtHome;
    },
  ): OpenService => {
    if (url.href === calendarAt) return openMacCalendar(calendar || { program: [] }, howCarefulNow);
    if (url.href === messagesAt) return openMacMessages(messages || [], howCarefulNow);
    const node = nodeAt(url.href);
    if (node !== undefined) return house.lineTo(node);
    if (url.href === remindersAt) return openMacReminders(reminders || []);
    const its = googleServiceAt(url);
    if (!its)
      return withNames(openService({ url, keys, keep, fetch: fetchTo(url, atHome), ...rest }));
    const at = google[its.api];
    return openGoogle({
      at,
      skills: (ask) => its.skills(ask, howCarefulNow),
      keys,
      keep,
      fetch: fetchTo(new URL(at), atHome),
      ...rest,
    });
  };
  const house = await openDevices({
    // Without a command, it never starts. Whoever has a device in the list keeps it.
    ...(devices ?? { command: [] }),
    folder,
    howCareful,
    howCarefulNow,
    shellys,
    tvs,
    onNews: () => lookAtDevices(),
    log,
  });
  const file = join(folder, "connections.json");
  const entries = new Map<string, Entry>();
  let connecting: Connecting | undefined;
  let attempt: Attempt | undefined;
  let saving: Promise<unknown> = Promise.resolve();
  // Until the keys could be read, none are written. Otherwise those in the keyring would be lost.
  let hasRead = false;
  let reading: Promise<boolean> | undefined;
  let hasNewKeys = false;
  let isOpen = false;
  const changed = () => {
    if (isOpen) onChange();
  };

  const inOrder = (work: () => Promise<void>) => {
    const mine = saving.then(work);
    saving = mine.catch(() => undefined);
    return mine;
  };
  const saveList = () =>
    inOrder(() =>
      writePrivateJson(file, {
        version: 1,
        connections: [...entries.values()].map(({ kept }) =>
          ourWordsFor(kept) ? { ...kept, abilities: [] } : kept,
        ),
      }),
    );
  const saveKeys = () => {
    hasNewKeys = true;
    return inOrder(async () => {
      if (!(await hasKeys())) throw new KeyringError("the keyring is closed");
      const keys = [...entries].flatMap(([id, { line }]) => {
        const its = line.keys();
        return its ? [[id, its] as const] : [];
      });
      await keyring
        .write(keys.length ? JSON.stringify(Object.fromEntries(keys)) : undefined)
        .catch((error: unknown) => {
          log("keys-not-saved", { reason: reasonOf(error) });
          throw new KeyringError("the keyring takes nothing");
        });
      hasNewKeys = false;
    });
  };

  const change = (entry: Entry, kept: Partial<Kept>) => {
    entry.kept = { ...entry.kept, ...kept };
  };
  /** What's in somebody's home goes as soon as he may not or can't ask for it any more, also out of the file. */
  const forgetWhatsThere = (entry: Entry) => {
    const { abilities } = entry.kept;
    if (!abilities.some((one) => one.there ?? one.thereWithDoors)) return;
    change(entry, {
      abilities: abilities.map(({ does, mayChange, name, schema }) => ({
        does,
        mayChange,
        name,
        schema,
      })),
    });
    void saveList().catch((error: unknown) => log("not-saved", { reason: reasonOf(error) }));
    changed();
  };
  // Since when a sign-in is over is in the file, too. Google wants that nothing from there stays after that.
  const setStatus = (entry: Entry, status: Connection["status"], hasEnded = false) => {
    if (hasEnded) forgetWhatsThere(entry);
    const { signedOutAt, ...rest } = entry.kept;
    // It stays over until something works there again. Without a network, nobody knows more than before.
    if (signedOutAt !== undefined && status !== "ready") return;
    if (signedOutAt !== undefined || hasEnded) {
      entry.kept = hasEnded ? { ...rest, signedOutAt: new Date(now()).toISOString() } : rest;
      void saveList().catch((error: unknown) => log("not-saved", { reason: reasonOf(error) }));
    } else if (entry.status === status) return;
    entry.status = status;
    log("connection", { status });
    changed();
  };

  const addEntry = (kept: Kept, keys: Keys | undefined): Entry => {
    const atHome = onlyAtHome({
      network,
      now,
      known: () => entry.kept.network ?? [],
      // There can be a new router or a new computer for it, as long as the other one is still the same.
      learn: (marks) => {
        if (marks.every((one) => entry.kept.network?.includes(one))) return;
        change(entry, { network: withMarks(marks, entry) });
        void saveList().catch((error: unknown) => log("not-saved", { reason: reasonOf(error) }));
      },
      note: (isElsewhere) => {
        if (entry.isElsewhere === isElsewhere) return;
        entry.isElsewhere = isElsewhere;
        changed();
      },
    });
    const line = lineTo(new URL(kept.url), {
      keys,
      atHome,
      // If that fails, he tries again later. Until then he has them.
      keep: () => saveKeys().catch(() => undefined),
      ...(callMs === undefined ? {} : { callMs }),
    });
    // For a device, the server knows them, and it starts later.
    const abilities = (nodeAt(kept.url) === undefined && line.fixed) || kept.abilities;
    const entry: Entry = {
      kept: { ...kept, abilities },
      status: kept.signedOutAt === undefined ? "ready" : "signed-out",
      line,
      lookedAt: 0,
      askedAt: 0,
      atHome,
      isElsewhere: false,
    };
    entries.set(kept.id, entry);
    return entry;
  };

  // The devices.

  const deviceEntries = () =>
    [...entries.values()].flatMap((entry) => {
      const node = nodeAt(entry.kept.url);
      return node === undefined ? [] : [{ entry, node }];
    });
  /** Only what has a code needs the server. */
  const needServer = () => deviceEntries().some(({ node }) => typeof node === "number");
  let patience: ReturnType<typeof setTimeout> | undefined;
  let lastItems = "";
  /** There's a new lamp behind a bridge, a device can't be reached any more, or a Shelly has gone on. */
  const lookAtDevices = (hasWaited = false) => {
    const mine = deviceEntries();
    let isNew = false;
    const items = JSON.stringify(mine.map(({ node }) => house.itemsIn(node)));
    if (items !== lastItems) changed();
    lastItems = items;
    let isAway = false;
    for (const { entry, node } of mine) {
      const { kinds, abilities } = entry.kept;
      const about = house.about(node);
      if (
        about &&
        JSON.stringify([about.kinds, about.can]) !== JSON.stringify([kinds, abilities])
      ) {
        change(entry, { kinds: about.kinds, abilities: about.can });
        isNew = true;
      }
      if (house.hasForgotten(node)) setStatus(entry, "signed-out", true);
      else if (house.isThere(node)) setStatus(entry, "ready");
      else if (hasWaited) setStatus(entry, "unreachable");
      else isAway ||= entry.status === "ready";
    }
    if (isAway) {
      patience ??= setTimeout(() => {
        patience = undefined;
        lookAtDevices(true);
      }, devices?.patienceMs ?? usualPatienceMs);
      patience.unref();
    }
    if (!isNew) return;
    void saveList().catch(() => undefined);
    changed();
  };
  /** Somebody can take a device off the list while it's away. It's let go as soon as that's possible. */
  const tidyDevices = () => {
    const mine = new Set(deviceEntries().map(({ node }) => node));
    for (const node of house.all()) if (!mine.has(node)) void house.remove(node);
  };
  const startDevices = async () => {
    if (!devices) return;
    await house.begin();
    tidyDevices();
  };
  /** Without a device, and while nobody adds one, nothing has to run for them. */
  const endDevices = async () => {
    if (!needServer() && attempt?.to.service !== "devices") await house.end();
  };

  // Which services don't offer any more what he needs, and since when he knows.
  const withdrawnAt = new Map<Service | undefined, number>();
  const isWithdrawn = (service: Service | undefined) =>
    now() - (withdrawnAt.get(service) ?? -Infinity) < withdrawnMs;

  const problemWith = (entry: Entry, error: unknown) => {
    const { service } = entry.kept;
    // Somebody answers there, and doesn't let an AI in any more.
    if (error instanceof SdkHttpError && isRefusal(error)) forgetWhatsThere(entry);
    const isOver = isNoAddress(error) && ourWordsFor(entry.kept) !== undefined;
    if (isOver && !isWithdrawn(service)) {
      withdrawnAt.set(service, now());
      changed();
    }
    if (endsSignIn(error)) setStatus(entry, "signed-out", true);
    else if (error instanceof SignInError && error.why === "incomplete")
      setStatus(entry, "signed-out");
    else if (isOver || !entry.line.isThere()) setStatus(entry, "unreachable");
  };

  // What isn't in the newest list as it was in the last one. For a moment, the AI can still see that and want it.
  const outdated = new Map<string, Named>();
  const noteOutdated = (entry: Entry, abilities: readonly Ability[]) => {
    const all = new Set(abilities.map((one) => JSON.stringify(one)));
    for (const [name, its] of named())
      if (its.entry === entry && entry.kept.abilities.includes(its.ability))
        if (!all.has(JSON.stringify(its.ability))) outdated.set(name, its);
  };

  // What he can do at a service changes, for example with a new lamp. So he asks again now and then.
  const lookAgain = async (entry: Entry): Promise<unknown> => {
    try {
      if (entry.kept.needsKeys && !(await hasKeys()))
        return new KeyringError("the keyring is closed");
      const abilities = await entry.line.abilities();
      entry.lookedAt = now();
      withdrawnAt.delete(entry.kept.service);
      const isNew = JSON.stringify(abilities) !== JSON.stringify(entry.kept.abilities);
      if (isNew) {
        const isForOneTalk = ourWordsFor(entry.kept) !== undefined;
        if (isForOneTalk) noteOutdated(entry, abilities);
        change(entry, { abilities });
        if (!isForOneTalk) await saveList();
        changed();
      }
      setStatus(entry, "ready");
      return undefined;
    } catch (error) {
      forgetWhatsThere(entry);
      problemWith(entry, error);
      return error;
    }
  };
  const look = (entry: Entry) =>
    (entry.looking ??= lookAgain(entry).finally(() => {
      entry.looking = undefined;
    }));

  const isDue = ({ askedAt, line }: Entry) =>
    now() - Math.max(askedAt, line.keys()?.until ?? 0) > askAgainMs;
  const askAgain = async (entry: Entry) => {
    const { renewed } = entry.line;
    if (!renewed || !isDue(entry)) return;
    const askedAt = now();
    if (!(await hasKeys())) {
      // The computer may have asked for a password just now, so he doesn't try that every hour.
      entry.askedAt = askedAt;
      return;
    }
    // Only now he knows how old his key is.
    if (!isDue(entry)) return;
    try {
      if (!(await renewed())) return;
      entry.askedAt = askedAt;
      // The last time, the service said no. Now it takes the same sign-in, so that was a mistake there.
      if (entry.kept.signedOutAt !== undefined) await look(entry);
      // At the sign-in, Google didn't say whose account it is. It's still the same one.
      if (entry.kept.account !== undefined) return;
      const its = await markFrom(entry.line);
      if (!its.account) return;
      change(entry, its);
      await saveList();
      changed();
    } catch (error) {
      // Without an answer, he tries again in an hour.
      if (!endsSignIn(error)) return;
      entry.askedAt = askedAt;
      setStatus(entry, "signed-out", true);
    }
  };
  // Also what's switched off, because it's still allowed at Google.
  const askAll = () => {
    for (const entry of entries.values()) void askAgain(entry);
  };

  // Once our app at Google has a new secret, the old one stops working. Nobody has to sign in again for that.
  const withOurSecret = (keys: Keys): Keys =>
    keys.client.id === googleApp?.id ? { ...keys, client: googleApp } : keys;

  // Right after the start of the computer, the keyring may still be closed. So he tries again whenever he
  // needs the keys.
  const readKeys = async () => {
    const mine = [...entries.values()].filter(({ kept }) => kept.needsKeys);
    try {
      const keys = JSON.parse((await keyring.read()) ?? "{}") as Record<string, Keys>;
      hasRead = true;
      for (const entry of mine) {
        const its = keys[entry.kept.id];
        if (its) entry.line.use(withOurSecret(its));
        if (!its) setStatus(entry, "signed-out", true);
        else if (entry.kept.signedOutAt === undefined) setStatus(entry, "ready");
      }
    } catch (error) {
      log("keyring-closed", { reason: reasonOf(error) });
      for (const entry of mine) setStatus(entry, "unreachable");
    }
    return hasRead;
  };
  const hasKeys = async () =>
    hasRead ||
    (await (reading ??= readKeys().finally(() => {
      reading = undefined;
    })));

  const saved = (await readPrivateJson(file))?.connections as readonly Kept[] | undefined;
  // Whatever has no time yet gets one now, so it's never missing on both sides when somebody compares it.
  const today = new Date(now()).toISOString();
  for (const kept of saved ?? [])
    addEntry({ connectedAt: today, ...withoutAdministrator(kept) }, undefined);
  if (saved?.some(({ connectedAt }) => !connectedAt))
    await saveList().catch((error: unknown) => log("not-saved", { reason: reasonOf(error) }));
  if (saved?.some(({ needsKeys }) => needsKeys)) await hasKeys();
  // It takes a few seconds, and nobody has to wait for it.
  if (needServer()) void startDevices().catch(() => undefined);

  const shownTo = ({ service, url }: Attempt["to"]) =>
    service ? known[service].name : url ? shown(url) : "";
  const show = (step: Connecting | undefined) => {
    connecting = step;
    onChange();
  };
  const stop = () => {
    if (attempt) {
      attempt.isOver = true;
      attempt.stopping.abort();
      clearTimeout(attempt.timer);
    }
    attempt = undefined;
  };
  const fail = (mine: Attempt, why: ConnectingFailure) => {
    if (mine.isOver) return;
    stop();
    log("connecting-failed", { why });
    const { service } = mine.to;
    show({ step: "failed", to: shownTo(mine.to), why, ...(service ? { service } : {}) });
    void endDevices();
  };

  // Google takes back everything that our app may do for somebody, at once. So the keys stay as long as
  // another of Google's services uses the app.
  const giveBackKeys = async (keys: Keys, url: URL, atHome: AtHome) => {
    const isShared = [...entries.values()].some(
      ({ line }) => line.keys()?.client.id === keys.client.id && line.keys() !== keys,
    );
    const at = googleServiceAt(url) ? new URL(google.keys) : url;
    if (!isShared) await giveBack(keys, fetchTo(at, atHome));
  };

  // True once it works and is in the list.
  const finishWith = async (mine: Attempt, url: URL, keys: Keys | undefined) => {
    const service = mine.to.service ?? serviceAt(url);
    const { atHome, marks } = mine.where;
    const line = lineTo(url, { keys, atHome });
    const abilities = await line.abilities().catch(async (error: unknown) => {
      const unused = line.keys();
      if (unused) await giveBackKeys(unused, url, atHome);
      throw error;
    });
    const name = service ? known[service].name : ((await line.name()) ?? url.hostname);
    const its = await markFrom(line);
    const used = line.keys();
    await line.close();
    if (mine.isOver) {
      if (used) await giveBackKeys(used, url, atHome);
      return false;
    }
    withdrawnAt.delete(service);
    // Somebody who signs in again keeps the switches, and the other networks, such as a VPN to their home.
    const before = [...entries.values()].find(({ kept }) => kept.url === url.href);
    const entry = addEntry(
      {
        id: before?.kept.id ?? `c-${crypto.randomUUID().slice(0, 8)}`,
        name,
        ...(service ? { service } : {}),
        url: url.href,
        needsKeys: used !== undefined,
        isOn: before?.kept.isOn ?? true,
        mayOnlyRead: before?.kept.mayOnlyRead ?? false,
        ...(before?.kept.mayOpenDoors === undefined
          ? {}
          : { mayOpenDoors: before.kept.mayOpenDoors }),
        ...(before?.kept.allowed ? { allowed: before.kept.allowed } : {}),
        abilities,
        connectedAt: new Date(now()).toISOString(),
        ...its,
        ...(marks.size ? { network: withMarks(marks, before) } : {}),
      },
      used,
    );
    entry.lookedAt = now();
    try {
      if (used || before?.kept.needsKeys) await saveKeys();
      await saveList();
    } catch (error) {
      // After the next start, it would be gone.
      if (before) entries.set(before.kept.id, before);
      else entries.delete(entry.kept.id);
      throw error;
    }
    await before?.line.close();
    stop();
    log("connected", { abilities: abilities.length });
    show(undefined);
    return true;
  };

  // Somebody rarely types in the whole address, so the usual places at it are tried, too.
  const placesOf = ({ service, url }: Attempt["to"]): readonly URL[] => {
    if (service) {
      const usual = new URL(addresses[service] ?? known[service].at);
      return [url ? new URL(usual.pathname, url) : usual];
    }
    if (!url) return [];
    return url.pathname === "/"
      ? [new URL("/mcp", url), new URL(lampsAt, url), url]
      : [forLamps(url)];
  };

  // Whether he can use this place right away, or somebody has to sign in first.
  const lookAt = async (
    place: URL,
    { atHome }: Attempt["where"],
  ): Promise<"open" | "not-mcp" | "no-address" | "nobody" | SignInNeeded> => {
    const line = lineTo(place, { atHome });
    try {
      await line.abilities();
      // Google shows what one can do there to everybody, and asks for a sign-in later.
      const wants = await wantsSignIn(place, fetchTo(place, atHome));
      return wants ? new SignInNeeded(undefined, undefined) : "open";
    } catch (error) {
      if (error instanceof SignInNeeded) return error;
      if (elsewhereIn(error)) throw error;
      if (!line.isThere()) return "nobody";
      return isNoAddress(error) ? "no-address" : "not-mcp";
    } finally {
      await line.close();
    }
  };

  const connect = async (service: Service | undefined, address: string | undefined) => {
    stop();
    const isDevice = service === "devices" || service === "lg-tv" || service === "shelly";
    const url = address === undefined || isDevice ? undefined : addressOf(address);
    const mine: Attempt = {
      to: { service, ...(url ? { url } : {}) },
      stopping: new AbortController(),
      where: firstNetwork(network, now),
      isOver: false,
    };
    attempt = mine;
    if (service === "devices") return address ? addDevice(mine, address) : waitForCode(mine);
    void endDevices();
    if (service === "lg-tv") return addTv(mine, address);
    if (service === "shelly") return addShellys(mine);
    if (address !== undefined && !url) return fail(mine, "not-found");
    show({ step: "looking", to: shownTo(mine.to) });
    try {
      if (isOnMac(service)) return await askTheMac(mine, service);
      if (service === "gmail" || service === "google-calendar") return await askGoogle(mine);
      if (!(await hasKeys())) throw new KeyringError("the keyring is closed");
      for (const place of placesOf(mine.to)) {
        const found = await lookAt(place, mine.where);
        if (mine.isOver) return;
        if (found === "no-address" && service && inOurWords[service]) {
          withdrawnAt.set(service, now());
          return fail(mine, "withdrawn");
        }
        if (found === "not-mcp" || found === "no-address") continue;
        if (found === "nobody") {
          if (service !== "home-assistant" || url) return fail(mine, "not-found");
          return show({ step: "address", service });
        }
        if (found === "open") return void (await finishWith(mine, place, undefined));
        return await askToSignIn(mine, place, found);
      }
      fail(mine, "not-mcp");
    } catch (error) {
      log("connecting-stopped", { reason: reasonOf(error) });
      fail(mine, whyOf(error));
    }
  };

  /** The page opens the camera now, and what talks to devices starts meanwhile. */
  const waitForCode = async (mine: Attempt) => {
    if (!devices) return fail(mine, "not-found");
    show({ step: "code", to: shownTo(mine.to) });
    // Somebody can close the page and forget about it.
    mine.timer = setTimeout(() => fail(mine, "too-late"), signInMs);
    await startDevices().catch((error: unknown) => {
      if (mine.isOver) return;
      log("connecting-stopped", { reason: reasonOf(error) });
      fail(mine, "failed");
    });
  };
  // Pictures come faster than he can read them, so he takes the next one once he's done.
  let isReading = false;
  const lookForCode = async (picture: string) => {
    const mine = attempt;
    if (isReading || !mine || connecting?.step !== "code") return;
    isReading = true;
    try {
      const code = await house.read(picture);
      if (code && attempt === mine) await connect("devices", code);
    } catch (error) {
      log("picture-not-read", { reason: reasonOf(error) });
    } finally {
      isReading = false;
    }
  };
  const freeName = (name: string, except?: Entry) => {
    const taken = new Set(
      [...entries.values()].flatMap((one) => (one === except ? [] : one.kept.name.toLowerCase())),
    );
    let free = name;
    for (let count = 2; taken.has(free.toLowerCase()); count += 1) free = `${name} ${count}`;
    return free;
  };
  /** It's in the list from now on. A TV can be there already, and then it keeps its name and its switches. */
  const keepDevice = async (
    service: "devices" | "lg-tv" | "shelly",
    {
      address,
      name,
      node,
    }: { readonly address: string; readonly name: string; readonly node: NodeId },
  ) => {
    const about = house.about(node);
    const before = [...entries.values()].find(({ kept }) => kept.url === address);
    const { signedOutAt: _over, ...keptBefore } = before?.kept ?? {};
    const entry = addEntry(
      {
        id: `c-${crypto.randomUUID().slice(0, 8)}`,
        name: freeName(name.slice(0, longestDeviceName) || "Device"),
        service,
        url: address,
        needsKeys: false,
        isOn: true,
        mayOnlyRead: false,
        ...keptBefore,
        abilities: about?.can ?? [],
        kinds: about?.kinds ?? [],
      },
      undefined,
    );
    try {
      await saveList();
    } catch (error) {
      if (before) entries.set(before.kept.id, before);
      else {
        entries.delete(entry.kept.id);
        void house.remove(node);
      }
      throw error;
    }
    stop();
    log("connected", { kinds: about?.kinds.length ?? 0 });
    show(undefined);
  };
  /** While somebody chooses, he doesn't search again. */
  let foundTvs: readonly FoundTv[] = [];
  const choiceOf = ({ id, model, name }: FoundTv) => {
    const isAlone = foundTvs.filter((one) => one.name === name).length === 1;
    return { id, name: isAlone || !model ? name : `${name} ${model}` };
  };
  /**
   * He looks which TVs are there, except for those that somebody has added already. With one, it's that one, and with
   * several, somebody picks. Then the TV asks. With an `id`, it's that one, also if it's in the list and has forgotten him.
   */
  const addTv = async (mine: Attempt, id: string | undefined) => {
    const to = shownTo(mine.to);
    show({ step: "looking", to });
    try {
      const { signal } = mine.stopping;
      let tv = foundTvs.find((one) => one.id === id);
      if (!tv) {
        const all = await house.findTvs(signal, id);
        const others = all.filter((one) => deviceEntries().every(({ node }) => node !== one.id));
        foundTvs = others.length ? others : all;
        tv = id ? all.find((one) => one.id === id) : foundTvs[0];
        if (!id && foundTvs.length > 1) {
          mine.timer = setTimeout(() => fail(mine, "too-late"), signInMs);
          return show({ step: "choose", to, from: foundTvs.map(choiceOf) });
        }
      }
      foundTvs = [];
      if (!tv) return fail(mine, "no-tv");
      const { name } = tv;
      const onQuestion = () => show({ step: "permission", to: name });
      await keepDevice("lg-tv", await house.addTv(tv, onQuestion, signal));
    } catch (error) {
      if (mine.isOver) return;
      log("connecting-stopped", { reason: reasonOf(error) });
      fail(mine, whyOf(error));
    }
  };
  /** All of them at once, because many homes have twenty. Whoever has connected them already gets the new ones. */
  const addShellys = async (mine: Attempt) => {
    const to = shownTo(mine.to);
    show({ step: "looking", to });
    try {
      const found = await house.findShellys(mine.stopping.signal);
      if (!found.all.length) return fail(mine, found.locked ? "locked" : "no-shelly");
      await house.keepShellys(found);
      await keepDevice("shelly", { address: shellyHome, name: to, node: shellyHome });
    } catch (error) {
      if (mine.isOver) return;
      log("connecting-stopped", { reason: reasonOf(error) });
      fail(mine, whyOf(error));
    }
  };
  const addDevice = async (mine: Attempt, code: string) => {
    if (!devices) return fail(mine, "not-found");
    show({ step: "looking", to: shownTo(mine.to) });
    try {
      await startDevices();
      await keepDevice("devices", await house.add(code, mine.stopping.signal));
    } catch (error) {
      if (mine.isOver) return;
      log("connecting-stopped", { reason: reasonOf(error) });
      fail(mine, whyOf(error));
    }
  };

  // Nobody signs in for what the Mac itself has. The Mac asks the person, once and for all.
  const askTheMac = async (mine: Attempt, service: keyof typeof onMac) => {
    const line = {
      calendar: () => calendar && openMacCalendar(calendar),
      reminders: () => reminders && openMacReminders(reminders),
      messages: () => messages && openMacMessages(messages),
    }[service]();
    if (!line) return fail(mine, "not-found");
    if ((await line.access(false)) === "not-asked")
      show({ step: "permission", to: shownTo(mine.to) });
    const access = await line.access(true, mine.stopping.signal);
    if (access !== "full") return fail(mine, "refused");
    await finishWith(mine, new URL(known[service].at), undefined);
  };

  const askToSignIn = async (mine: Attempt, url: URL, { metadataAt, scope }: SignInNeeded) => {
    const signIn = await startSignIn(url, {
      backTo,
      fetch: fetchTo(url, mine.where.atHome),
      metadataAt,
      scope,
      isHomeAssistant: isHomeAssistant(url),
    });
    waitForSignIn(mine, url, signIn);
  };

  const askGoogle = async (mine: Attempt) => {
    if (!googleApp) return fail(mine, "not-open");
    if (!(await hasKeys())) throw new KeyringError("the keyring is closed");
    const url = new URL(known[mine.to.service!].at);
    const signIn = await startGoogleSignIn({
      client: googleApp,
      at: google,
      permissions: googleServiceAt(url)!.permissions.map((one) =>
        one === "openid" ? one : `https://www.googleapis.com/auth/${one}`,
      ),
      backTo,
      fetch: fetchTo(new URL(google.keys), mine.where.atHome),
    });
    waitForSignIn(mine, url, signIn);
  };

  const waitForSignIn = (mine: Attempt, url: URL, signIn: SignIn) => {
    if (mine.isOver) return;
    mine.signIn = {
      isAnswer: signIn.isAnswer,
      finish: async (back) => finishWith(mine, url, await signIn.finish(back)),
    };
    mine.timer = setTimeout(() => fail(mine, "too-late"), signInMs);
    show({ step: "sign-in", to: shownTo(mine.to), url: signIn.page });
  };

  const abilitiesOf = ({ kept, line }: Entry) => line.abilitiesNow?.() ?? kept.abilities;
  const named = () => {
    const all = new Map<string, Named>();
    for (const entry of entries.values())
      if (nodeAt(entry.kept.url) === undefined)
        for (const ability of [...lookFirst(entry.kept), ...abilitiesOf(entry)])
          all.set(nameOf(entry.kept, ability, all), { entry, ability });
    return all;
  };
  /** The devices that are on. For the AI, they're one connection with everything in it. */
  const rows = (isOn = true): readonly Row[] =>
    deviceEntries().flatMap(({ entry: { kept }, node: whole }) =>
      kept.isOn === isOn
        ? house.devicesIn(whole, kept.name).map(({ name, node }) => ({
            node,
            name,
            mayOnlyRead: kept.mayOnlyRead,
            allowed: kept.allowed,
            mayMove: house.mayMoveIn(node, kept.name, kept.moves),
          }))
        : [],
    );
  // Also while it's signed out. The AI tells people then what they can do about it.
  const isHome = ({ kept }: Entry) => kept.service === "home-assistant";
  const isOffered = ({ kept }: Entry, { mayChange, name }: Ability) =>
    kept.isOn &&
    !(kept.mayOnlyRead && mayChange) &&
    !(name === firstLook && ourWordsFor(kept) && kept.abilities.length);

  const addressFor = ({ service, url }: Kept) => {
    if (isOnMac(service) || service === "devices" || service === "shelly") return "";
    // The page only needs it to add the same one again.
    if (service === "lg-tv") return url;
    return googleServiceAt(new URL(url))?.address ?? shown(new URL(url));
  };
  /** Home Assistant's own switch beats the level; untouched follows the level. */
  const mayOpenDoorsIn = (kept: Kept) => kept.mayOpenDoors ?? isFree(howCareful(), "doors");
  const mayRunScriptsIn = (kept: Kept) => kept.mayOpenDoors ?? isFree(howCareful(), "scripts");
  /** Whether he may move doors or blinds there. Missing if there are none that people can allow. */
  const mayMove = (kept: Kept) => {
    const { moves, name, service, url } = kept;
    if (service === "home-assistant") return { mayOpenDoors: mayOpenDoorsIn(kept) };
    const may = house.mayMoveIn(nodeAt(url), name, moves);
    return may === undefined ? {} : { mayOpenDoors: may };
  };
  const pageView = (entry: Entry): Connection => {
    const { kept, status, isElsewhere } = entry;
    const node = nodeAt(kept.url);
    const live = node === undefined ? undefined : house.about(node);
    const kinds = live ? live.kinds : kept.kinds;
    const can = live ? live.can : abilitiesOf(entry);
    return {
      id: kept.id,
      name: kept.name,
      ...(kept.service ? { service: kept.service } : {}),
      address: addressFor(kept),
      ...(kinds ? { kinds: [...kinds] } : {}),
      ...house.itemsIn(node ?? ""),
      isOn: kept.isOn,
      mayOnlyRead: kept.mayOnlyRead,
      ...mayMove(kept),
      ...(kept.allowed ? { allowed: [...kept.allowed] } : {}),
      status,
      ...(status === "unreachable" && isElsewhere ? { isElsewhere: true } : {}),
      ...(status !== "ready" && isWithdrawn(kept.service) ? { isWithdrawn: true } : {}),
      ...(kept.signedOutAt === undefined ? {} : { signedOutAt: kept.signedOutAt }),
      ...(kept.connectedAt === undefined ? {} : { connectedAt: kept.connectedAt }),
      ...(kept.account === undefined ? {} : { account: kept.account }),
      // What comes after the first sentence is mostly for the AI.
      can: can.map(({ name, does, mayChange }) => ({
        name,
        does: does.split(/\.\s/)[0]!,
        mayChange,
      })),
    };
  };

  const wordsFor = (
    { kept, line, isElsewhere }: Entry,
    { mayChange }: Pick<Ability, "mayChange">,
    error: unknown,
  ): string => {
    const { name } = kept;
    if (isWithdrawn(kept.service))
      return `It looks as if ${name} has stopped letting AIs in for good. Tell the user that in one friendly sentence, and that they can take ${name} off the list on the Boopler's page, under Connections.`;
    if (isOnMac(kept.service) && error instanceof SignInError)
      return `This Mac doesn't let Boopler ${onMac[kept.service]} any more. The Boopler's page shows under Connections where to switch that on.`;
    if (error instanceof SignInNeeded || (error instanceof SignInError && error.why !== "failed"))
      return `${name} wants a new sign-in. The user can do that on the Boopler's page, under Connections.`;
    if (error instanceof SdkError && error.code === SdkErrorCode.RequestTimeout)
      return mayChange
        ? `${name} didn't answer in time, so it isn't known whether that worked.`
        : `${name} didn't answer in time.`;
    if (!line.isThere())
      return isElsewhere
        ? `${name} only works at home, in the network where somebody connected it, and this computer is in another one right now. Say in one friendly sentence that ${name} can't be reached from here. Only if they say that they're at home: they can connect it again on the Boopler's page, under Connections.`
        : `${name} can't be reached right now.`;
    return `${name} said: ${error instanceof Error ? error.message.slice(0, 500) : "that didn't work"}`;
  };

  /** Home Assistant's own list of everything in a home. Nothing if it doesn't give that out. */
  const everythingAt = async ({ atHome, kept, line }: Entry, stopped: AbortSignal) => {
    const list = new URL("/api/states", kept.url);
    const answer = await fetchTo(list, atHome)(list, {
      headers: { authorization: `Bearer ${line.keys()?.access}` },
      redirect: "error",
      signal: AbortSignal.any([stopped, AbortSignal.timeout(10_000)]),
    });
    return answer.ok ? ((await answer.json()) as unknown) : undefined;
  };

  /** Stops exactly this one, also if nobody has shown it to assistants. `stopWhatMoves` knows when that's all right. */
  const stopAt = async ({ atHome, kept, line }: Entry, id: string, stopped: AbortSignal) => {
    const [domain] = id.split(".");
    const to = new URL(`/api/services/${domain}/stop_${domain}`, kept.url);
    const answer = await fetchTo(to, atHome)(to, {
      method: "POST",
      headers: {
        authorization: `Bearer ${line.keys()?.access}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ entity_id: id }),
      redirect: "error",
      signal: AbortSignal.any([stopped, AbortSignal.timeout(10_000)]),
    });
    return answer.ok;
  };

  /** The same way as every request, so without encryption the key only goes out at home. */
  const wayInto = async ({ atHome, kept, line }: Entry, stopped: AbortSignal) => {
    const [url, how] = await atHome(new URL("/api/websocket", kept.url), {});
    return {
      url: new URL(url),
      headers: Object.fromEntries(new Headers(how?.headers)),
      key: line.keys()?.access ?? "",
      signal: AbortSignal.any([stopped, AbortSignal.timeout(callMs ?? 10_000)]),
    };
  };

  const callDevices = async (
    name: string,
    args: Readonly<Record<string, unknown>>,
    {
      boopler,
      signal,
      hasYes,
      lastAsked,
      words,
    }: {
      readonly boopler: string;
      readonly signal: AbortSignal;
      readonly hasYes?: HasYes | undefined;
      readonly lastAsked?: LastAsked | undefined;
      readonly words?: Words | undefined;
    },
  ): Promise<ToolResult> => {
    const mine = rows();
    const ability = house.skills.abilities(mine, boopler).find((one) => one.name === name);
    // Before the server has started, nobody knows what has a code.
    if (!ability && !house.all().length && mine.some(({ node }) => typeof node === "number"))
      return { isDone: false, text: "The devices can't be reached right now. Try again soon." };
    if (!ability) return { isDone: false, text: "Boopler has no such tool." };
    const strange = strangeFields(ability.schema, args);
    if (strange.length)
      return {
        isDone: false,
        text: `Nothing has happened, because none of these devices has ${strange.join(", ")}.`,
      };
    onUse(boopler, "devices");
    try {
      const how = { boopler, signal, hasYes, lastAsked, words, off: rows(false) };
      const result = await house.skills.call(mine, name, args, how);
      const { isError, questions } = result;
      return { isDone: !isError, text: textOf(result), ...(questions ? { questions } : {}) };
    } catch (error) {
      if (signal.aborted) return { isDone: false, text: "This work was stopped." };
      log("devices-failed", { reason: reasonOf(error) });
      return { isDone: false, text: "The devices can't be reached right now." };
    }
  };

  // A Mac knows people's Google Calendar already.
  const notHere: readonly (Service | undefined)[] = [
    calendar ? "google-calendar" : "calendar",
    messages ? undefined : "messages",
    devices ? undefined : "devices",
    reminders ? undefined : "reminders",
  ];
  const onThisComputer = services.filter((service) => !notHere.includes(service));
  const hasToWait = (service: Service) =>
    !googleApp && googleServiceAt(new URL(known[service].at)) !== undefined;

  isOpen = true;
  // If the keyring is still closed, he has just tried it. It's often open an hour later.
  if (hasRead) {
    askAll();
    // The page shows what he can do there, and that isn't in the file.
    for (const entry of entries.values())
      if (entry.kept.isOn && ourWordsFor(entry.kept)) void look(entry);
  }
  const asking = setInterval(askAll, everyMs);
  asking.unref();
  type How = {
    readonly boopler: string;
    readonly signal: AbortSignal;
    readonly hasYes?: HasYes;
    readonly talk?: Talk;
    readonly lastAsked?: LastAsked;
    readonly words?: Words;
    /** Nobody has said it right now. So no door moves, and nobody's words count. */
    readonly isPress?: boolean;
    /** Only whether it would go out. Nothing happens. */
    readonly isTrial?: boolean;
  };
  const callTool = async (
    tool: string,
    args: Readonly<Record<string, unknown>>,
    { boopler, signal, hasYes, talk, lastAsked, words, isTrial }: How,
  ): Promise<ToolResult> => {
    const forDevices = deviceTool(tool);
    if (forDevices)
      return callDevices(forDevices, args, { boopler, signal, hasYes, lastAsked, words });
    const found = named().get(tool) ?? outdated.get(tool);
    if (!found) return { isDone: false, text: "Boopler has no such tool." };
    const { entry, ability } = found;
    const { name, isOn, allowed, needsKeys } = entry.kept;
    if (!isOn) return { isDone: false, text: `${name} is switched off on the Boopler's page.` };
    if (allowed && !allowed.includes(boopler))
      return { isDone: false, text: `This Boopler may not use ${name}.` };
    if (entry.kept.mayOnlyRead && ability.mayChange)
      return { isDone: false, text: `Boopler may only look things up in ${name}.` };
    if (needsKeys && !(await hasKeys()))
      return {
        isDone: false,
        text: `${name} can't be used, because this computer's keyring is closed.`,
      };
    const given = isHome(entry) ? orderIn(ability, args) : args;
    if (!given) return { isDone: false, text: staysAsItIs };
    const strange = strangeFields(ability.schema, given);
    if (strange.length)
      return {
        isDone: false,
        text: `Nothing has happened, because ${ability.name} has no field ${strange.join(", ")} in this place. Look where it belongs, and make the call again.`,
      };
    // Somebody can disconnect it while it's still answering. Whatever comes then goes nowhere.
    const isGone = () => !entries.has(entry.kept.id);
    const gone = { isDone: false, text: `${name} isn't connected any more.` };
    const stopped = { isDone: false, text: "This work was stopped." };
    // Where a list counts for one conversation, nothing goes out before it's there. And if this tool is different in it, the AI has
    // to see that first.
    if (ourWordsFor(entry.kept)) {
      const problem = entry.lookedAt ? undefined : await look(entry);
      if (signal.aborted) return stopped;
      if (isGone()) return gone;
      if (problem) return { isDone: false, text: wordsFor(entry, { mayChange: false }, problem) };
      if (ability.name === firstLook || outdated.delete(tool))
        return {
          isDone: false,
          text: `Nothing has happened yet, because your tools for ${name} are new. Look at them again, and go on with the one that fits.`,
        };
    }
    let hasAsked = false;
    const asks = () => {
      if (!hasAsked) onUse(boopler, entry.kept.service);
      hasAsked = true;
    };
    // At Home Assistant, he first asks what's there. If that fails, nothing has happened.
    let isOut = false;
    let order = given;
    const said = async () => (await words?.().catch(() => undefined)) ?? "";
    try {
      if (isHome(entry) && isStop(ability)) {
        const done = await calls.run(asks, () =>
          stopWhatMoves(order, {
            abilities: entry.kept.abilities,
            ask: (question) => entry.line.call(question, {}, signal),
            everythingThere: () => everythingAt(entry, signal),
            inHome: async (work) => inHome(await wayInto(entry, signal), work),
            said,
            stop: (each) => entry.line.call(ability.name, each, signal),
            stopById: (id) => stopAt(entry, id, signal),
          }),
        );
        if (isGone()) return gone;
        if (signal.aborted) return stopped;
        if (done) {
          setStatus(entry, "ready");
          return done;
        }
      }
      if (isHome(entry)) {
        const { abilities } = entry.kept;
        const level = howCarefulNow();
        const mayOpenDoors = !pressed.getStore() && mayOpenDoorsIn(entry.kept);
        // A cushion can press, too. So he looks into each scene then, at every level.
        const mayRunScripts = !pressed.getStore() && mayRunScriptsIn(entry.kept);
        const mayOpenUnnamed = mayOpenDoors && isFree(level, "unnamedDoors");
        // He looks once for each order, also if it goes out in parts.
        let seen: ReturnType<OpenService["call"]> | undefined;
        const ask = (question: string) => (seen ??= entry.line.call(question, {}, signal));
        const check = (its: typeof order) =>
          checkedOrder(ability, its, {
            abilities,
            mayOpenDoors,
            mayOpenUnnamed,
            mayRunScripts,
            said,
            ask,
            everythingThere: () => everythingAt(entry, signal),
            inHome: async (work) => inHome(await wayInto(entry, signal), work),
          });
        // "Turn everything off" doesn't mean the freezer. Without this, every order goes out as it is, so this is the place for people to decide that.
        const parts = isFree(level, "staysOn")
          ? undefined
          : await calls.run(asks, () =>
              inParts(ability, order, { abilities, ask, lastAsked, said }),
            );
        if (isGone()) return gone;
        if (parts) {
          isOut = true;
          const its = await calls.run(asks, () =>
            sendParts(parts, async (part) => {
              const checked = await check(part);
              if (typeof checked === "string") return { isError: true };
              return entry.line.call(ability.name, checked, signal);
            }),
          );
          if (isGone()) return gone;
          setStatus(entry, "ready");
          return its;
        }
        const checked = await calls.run(asks, () => check(order));
        if (isGone()) return gone;
        if (typeof checked === "string") return { isDone: false, text: checked };
        order = checked;
      }
      if (isTrial) return { isDone: true, text: "" };
      isOut = true;
      const result = await calls.run(asks, () =>
        entry.line.call(ability.name, order, signal, hasYes, talk, lastAsked),
      );
      if (isGone()) return gone;
      setStatus(entry, "ready");
      const text = textOf(result);
      if (result.questions) {
        asks();
        return { isDone: false, text, questions: result.questions };
      }
      return result.isError
        ? { isDone: false, text: `${text || `${name} couldn't do that.`} ${otherNames}` }
        : { isDone: true, text: text || "Done." };
    } catch (error) {
      if (signal.aborted) return stopped;
      if (isGone()) return gone;
      problemWith(entry, error);
      return {
        isDone: false,
        text: isOut
          ? wordsFor(entry, ability, error)
          : `Nothing has happened, because ${wordsFor(entry, { ...ability, mayChange: false }, error)}`,
      };
    }
  };
  const call = (tool: string, args: Readonly<Record<string, unknown>>, how: How) => {
    const { isPress = false, words, ...rest } = how;
    return pressed.run(isPress, () =>
      callTool(tool, args, isPress || !words ? rest : { ...rest, words }),
    );
  };

  /** The names that people have given their scripts. Without them, only the inner ones are there. */
  const scriptTitles = async (entry: Entry, signal: AbortSignal) => {
    const states = await everythingAt(entry, signal).catch(() => undefined);
    return new Map(
      (Array.isArray(states) ? states : []).flatMap((one) => {
        const attributes = isFields(one) && one.attributes;
        const title = isFields(attributes) && attributes.friendly_name;
        const script = isFields(one) && /^script\.(.+)$/.exec(String(one.entity_id))?.[1];
        return script && typeof title === "string" ? [[script, title] as const] : [];
      }),
    );
  };
  /** Everything that this Boopler can have on a press right now. */
  const foundFor = async (boopler: string, signal: AbortSignal): Promise<readonly Found[]> => {
    const all = [...named()];
    const each = [...entries.values()].map(async (entry): Promise<readonly Found[]> => {
      const { abilities, allowed, id, isOn, mayOnlyRead, service } = entry.kept;
      if (!isOn || mayOnlyRead || (allowed && !allowed.includes(boopler))) return [];
      const nameFor = (ability: Ability | undefined) =>
        all.find(([, its]) => its.entry === entry && its.ability === ability)?.[0];
      const toolFor = (name: string) => nameFor(toolCalled(abilities, name));
      const textFrom = async (tool: string | undefined) => {
        if (tool === undefined) return "";
        const { isDone, text } = await call(tool, {}, { boopler, signal, isPress: true });
        return isDone ? text : "";
      };
      if (service === "reminders")
        return inReminders(id, await textFrom(toolFor("find_reminders")), toolFor("add_reminders"));
      if (!isHome(entry)) return [];
      const text = await textFrom(toolFor("GetLiveContext"));
      if (!text) return [];
      // An order that somebody has written in a file takes the kind of a thing, and another program's tools can be anything.
      const scripts = abilities.flatMap((ability) => {
        const { name, schema } = ability;
        const tool = nameFor(ability);
        return tool && mayBeScript(ability) && !name.startsWith("intent_script__")
          ? [{ name, tool, schema }]
          : [];
      });
      return [
        ...inHomeAssistant(id, text, {
          on: toolFor("HassTurnOn"),
          off: toolFor("HassTurnOff"),
          add: toolFor("HassListAddItem"),
        }),
        ...(scripts.length ? scriptsIn(id, scripts, await scriptTitles(entry, signal)) : []),
      ];
    });
    const own = house.skills.onPress(rows(), boopler);
    return [
      ...own.map(({ id, kind, name }) => deviceChoice(id, name, kind)),
      ...(await Promise.all(each)).flat(),
    ];
  };

  return {
    connections: () => [...entries.values()].map(pageView),
    connecting: () => connecting,
    /** The services with a name to click that work on this computer. */
    available: (): readonly Service[] =>
      onThisComputer.filter((service) => !hasToWait(service) && !isWithdrawn(service)),
    /** The ones that will work here once we have our app at Google. */
    waiting: (): readonly Service[] => onThisComputer.filter(hasToWait),

    /** What somebody did on the page. */
    act: async (action: ConnectionAction): Promise<void> => {
      if (action.do === "connect") return connect(action.service, action.address);
      if (action.do === "show-code") return lookForCode(action.picture);
      if (action.do === "stop-connecting") {
        stop();
        show(undefined);
        await endDevices();
        return;
      }
      const entry = entries.get(action.id);
      if (!entry) return;
      if (action.do === "look-at-items") return house.lookAtItems();
      if (action.do === "change-item") return house.setItem(action.item, action);
      if (action.do === "disconnect") {
        // Otherwise, a search for new Shellys would bring all of them back.
        if (entry.kept.url === shellyHome && attempt?.to.service === "shelly") {
          stop();
          show(undefined);
        }
        if (entry.kept.needsKeys) await hasKeys();
        const keys = entry.line.keys();
        entries.delete(action.id);
        onChange();
        await saveList();
        if (entry.kept.needsKeys) await saveKeys().catch(() => undefined);
        await entry.line.close();
        if (keys) await giveBackKeys(keys, new URL(entry.kept.url), entry.atHome);
        const node = nodeAt(entry.kept.url);
        if (node !== undefined) await house.remove(node);
        await endDevices();
        return;
      }
      const { isOn, mayOnlyRead, mayOpenDoors, allowed } = action;
      const name = cleanName(action.name).slice(0, longestDeviceName);
      // Only a device can have another name. All others are called what they are.
      if (name && nodeAt(entry.kept.url) !== undefined)
        change(entry, { name: freeName(name, entry) });
      change(entry, {
        ...(isOn === undefined ? {} : { isOn }),
        ...(mayOnlyRead === undefined ? {} : { mayOnlyRead }),
        ...(mayOpenDoors === undefined || !isHome(entry) ? {} : { mayOpenDoors }),
      });
      const node = nodeAt(entry.kept.url);
      if (mayOpenDoors !== undefined && typeof node === "number")
        change(entry, { moves: mayOpenDoors ? house.slidesIn(node, entry.kept.name) : [] });
      if (allowed !== undefined) {
        const { allowed: _old, ...rest } = entry.kept;
        entry.kept = allowed === null ? rest : { ...rest, allowed };
      }
      onChange();
      await saveList();
      if (isOn) void look(entry);
    },

    /** The browser came back from a sign-in, with this whole address. True if it worked. */
    finish: async (address: string): Promise<boolean> => {
      const back = URL.parse(address);
      const mine = attempt;
      const signIn = mine?.signIn;
      if (!back || !mine || !signIn?.isAnswer(back)) return false;
      // Each sign-in counts once.
      mine.signIn = undefined;
      try {
        return await signIn.finish(back);
      } catch (error) {
        log("sign-in-failed", { reason: reasonOf(error) });
        fail(mine, whyOf(error));
        return false;
      }
    },

    /**
     * What the AI can use right now. The names of what somebody has are in there. So a conversation says which Boopler
     * it's with, and nobody hears there about a door that only another one may look at. Without that, whatever only some
     * of them may use isn't in there.
     */
    tools: (boopler?: string): readonly Tool[] => [
      ...house.skills.abilities(rows(), boopler).map(({ does, mayChange, name, schema }) => ({
        name: `${deviceTools}${name}`,
        description: does,
        parameters: schema,
        mayChange,
      })),
      ...[...named()].flatMap(([name, { entry, ability }]) => {
        const { allowed, name: service } = entry.kept;
        // A tool can already tell what somebody has, such as all of their lists. So a Boopler that may not use the service has none of its tools.
        const mayUse = !allowed || (boopler !== undefined && allowed.includes(boopler));
        if (!isOffered(entry, ability) || !mayUse) return [];
        const inShort = ourWordsFor(entry.kept);
        // The names of what's in a home are only for as long as it lets him in.
        const { there: names, thereWithDoors } = ability;
        const mayOpenDoors = mayOpenDoorsIn(entry.kept);
        const there = entry.status === "ready" && (mayOpenDoors ? thereWithDoors : names);
        // The sentence about doors comes last. In front of the names, it held much less.
        const parts = [
          ability.does,
          there,
          isHome(entry) && whichWay(ability),
          isHome(entry) && aboutDoors(ability, mayOpenDoors),
        ];
        const words = parts.filter(Boolean).join(" ");
        const parameters = isHome(entry) ? fieldsOf(ability) : ability.schema;
        return [
          {
            name,
            description: words ? `${service}: ${words}` : service,
            parameters,
            ...(parameters !== ability.schema ? { forSmall: ability.schema } : {}),
            mayChange: ability.mayChange,
            ...(inShort ? { inShort } : {}),
          },
        ];
      }),
    ],
    /** Which service a tool belongs to, also when it's off right now. */
    connectionOf: (tool: string): Connection | undefined => {
      if (deviceTool(tool)) return deviceEntries().length ? allDevices() : undefined;
      const found = named().get(tool) ?? outdated.get(tool);
      return found && pageView(found.entry);
    },
    /**
     * A conversation begins, so he asks every service that's on what he can do there now, unless he knows it from a moment
     * ago. For some, only what he hears in this conversation counts.
     */
    look: async () => {
      for (const entry of entries.values()) if (ourWordsFor(entry.kept)) entry.lookedAt = 0;
      outdated.clear();
      if (hasNewKeys) await saveKeys().catch(() => undefined);
      await Promise.all(
        [...entries.values()]
          .filter(
            ({ kept, line, lookedAt }) => kept.isOn && !line.fixed && now() - lookedAt > freshMs,
          )
          .map(look),
      );
    },

    /** Does what the AI asked for, and says what came of it. */
    call,
    /** What people can put on a press, see `on-press.ts`. */
    onPress: {
      choices: async (boopler: string, signal: AbortSignal): Promise<Choice[]> =>
        (await foundFor(boopler, signal)).map(asChoice),
      find: async (boopler: string, names: readonly string[], signal: AbortSignal) => {
        const all = await foundFor(boopler, signal);
        return {
          all: all.map(asChoice),
          found: calledIn(all, names).map((those) => those.map(asChoice)),
        };
      },
      /** Whether a scene also moves a door, or nobody can see what's in it. He looks into it, and starts nothing. */
      problemWith: async (
        boopler: string,
        id: string,
        signal: AbortSignal,
      ): Promise<PressProblem["why"] | undefined> => {
        const its = (await foundFor(boopler, signal)).find((one) => one.id === id);
        if (!its) return "gone";
        if (its.kind !== "scene") return undefined;
        const { args, tool } = its.order(true);
        const how = { boopler, signal, isPress: true, isTrial: true };
        const { isDone, text } = await call(tool, args, how);
        return isDone ? undefined : whyNotOnPress(text);
      },
      run: async (boopler: string, things: readonly PressThing[], signal: AbortSignal) =>
        runOnPress(
          things,
          await foundFor(boopler, signal),
          (tool, args, how) => call(tool, args, { boopler, isPress: true, ...how }),
          signal,
        ),
      /** Puts something on one of the lists. True once it's there. */
      add: async (boopler: string, list: string, item: string, signal: AbortSignal) => {
        const its = (await foundFor(boopler, signal)).find(({ id }) => id === list);
        if (!its) return false;
        const { args, tool } = its.order(true);
        const field = tool.endsWith("add_reminders") ? { titles: [item] } : { item };
        const how = { boopler, signal, isPress: true };
        const { isDone, questions } = await call(tool, { ...args, ...field }, how);
        return isDone && !questions;
      },
    },

    /** How careful he is right now, as set under Settings. */
    howCareful: (): HowCareful => howCareful(),
    close: async () => {
      clearInterval(asking);
      stop();
      clearTimeout(patience);
      await saving;
      await Promise.all([house.close(), ...[...entries.values()].map(({ line }) => line.close())]);
    },
  };
};

export type Connections = Awaited<ReturnType<typeof openConnections>>;
