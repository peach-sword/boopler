import type { Adding, Quarters } from "../../shared/adding/steps.ts";
import type {
  howCareful as sharedHowCareful,
  HowCareful,
} from "../../shared/connections/how-careful.ts";
import type {
  Choice,
  Connecting,
  Connection,
  ConnectionAction,
  PressProblem,
  PressThing,
  PressTo,
  Service,
} from "../../shared/connections/types.ts";
import type { presses as sharedPresses, Press, PressCount } from "../../shared/press.ts";
import type {
  lowBatteryBlink as sharedLowBatteryBlink,
  lowBatteryPercent as sharedLowBatteryPercent,
  pressShows as sharedPressShows,
  PuckLight,
} from "../../shared/puck-light.ts";
import type { Why } from "../../shared/text-ais/local/here.ts";
import type { FailureCode } from "../../shared/v3-protocol.ts";

export type {
  Adding,
  Choice,
  Connecting,
  Connection,
  HowCareful,
  Press,
  PressProblem,
  PressThing,
  PressTo,
};

/** How far it is with a new one, and how often he has shown his color. It's 0 when he doesn't, because nobody has looked for a while. */
export type NewOne = Adding & { glow: number };

/** Somebody has removed him. He forgets everything as soon as he hears it, the Wi-Fi as well. */
export interface Farewell {
  id: Boopler["id"];
  name: string;
  /** Where he was, so the page can go on showing him there. */
  room: Room;
  /** Then he hears it by himself. Whoever sleeps has to be pressed once. */
  isAwake: boolean;
  /** An older one is only new again, and can't say that he's forgotten everything. */
  says: "nothing" | "new" | "everything";
}

/** Something with a name on the page, or anything else that speaks MCP. */
export type Connectable = Service | "anything";

/**
 * A service that he can use. `forgets` says who forgets something as soon as somebody disconnects it, and since when, as an ISO time. If it
 * doesn't let him in any more, that happens by itself at the time in `forgetsAt`.
 */
export type Linked = Connection & {
  forgets: Record<string, string>;
  forgetsAt?: string | undefined;
};

/**
 * What the page shows, and what people can do on it. The program keeps all of this and sends it to every open page as soon as
 * something changes. The pages send back what people do.
 *
 * The browser loads this file, too. So it only has types and short lists in it.
 */
export interface State {
  /** In the order in which people added them. */
  booplers: Boopler[];
  /** Only while somebody adds one, or when somebody has pressed a new one. */
  adding: NewOne | null;
  /** Each one stays in here until somebody closes his farewell. He hears it later as well. */
  leaving: Farewell[];
  /** What people asked, and what he did. The newest one comes first. */
  said: Said[];
  /** What can be connected on this computer by its name. The Mac's own calendar isn't there on Linux. */
  available: Service[];
  /** What works here once Google lets our app in. */
  waiting: Service[];
  /** The services that he can use. */
  connections: Linked[];
  /** Only while somebody connects one, and in which row of the page. */
  connecting: (Connecting & { what: Connectable }) | null;
  runsOn: RunsOn;
  settings: Settings;
  about: About;
}

/** The parts of the window beside the Booplers. Each one is an address of its own, such as `/said`. */
export const views = ["said", "connections", "runs-on", "settings"] as const;
/** One of them, or the ID of the Boopler whose room is open. Empty means the first one. */
export type View = (typeof views)[number] | Boopler["id"] | "";

export const isView = (value: string): value is View =>
  value === "" || views.some((view) => view === value) || /^b-[0-9a-f]{8}$/.test(value);

/** The rooms that he can be in. There is a picture of the wall of each one. */
export const rooms = [
  "livingRoom",
  "kitchen",
  "kids",
  "office",
  "bedroom",
  "bathroom",
  "hallway",
  "workshop",
] as const;
export type Room = (typeof rooms)[number];

/** Such as `#129c6e`, always in small letters. */
export type Color = `#${string}`;

/**
 * What his ring can look like once he's ready. Green is the usual one. Peach is missing, because he would look as if he were still connecting,
 * and turquoise, because it's too close to his green.
 *
 * Both lists go around the color circle, with white at the end. That's also their order on the page.
 */
export const colors = {
  green: "#129c6e",
  lime: "#8cbf26",
  yellow: "#f2b01e",
  pink: "#f0609f",
  violet: "#8a63f2",
  blue: "#3b82f6",
  white: "#efe6d4",
} as const satisfies Record<string, Color>;

/** What it can look like until then, and while he thinks. Peach is the usual one. Green is missing, because it says that he's ready. */
export const thinkingColors = {
  lime: colors.lime,
  yellow: colors.yellow,
  peach: "#ff7d52",
  pink: colors.pink,
  violet: colors.violet,
  blue: colors.blue,
  white: colors.white,
} as const satisfies Record<string, Color>;

export interface Boopler {
  /** Such as `b-1a2b3c4d`. */
  id: string;
  /** Empty until somebody gives him one. Until then he's called like his room. */
  name: string;
  room: Room;
  /** Whether somebody has picked his room. Until then it's only the first one that was free, so his AI hears nothing about it. */
  isRoomPicked: boolean;
  /** What his ring shows once he hears somebody. */
  color: Color;
  /** What it shows until then, and while he thinks. */
  thinkingColor: Color;
  /** What his ring shows now. */
  light: PuckLight;
  /** What it does about a press right now, if somebody has put something on one. Missing nearly all the time. */
  pressed?: Pressed | undefined;
  /** Whether he has a connection right now. Without one, he sleeps until somebody presses him. */
  isConnected: boolean;
  /** When he had a connection last, as an ISO time. Missing if he never had one. */
  seenAt?: string | undefined;
  /** A real one that hasn't come for days. Maybe nobody needed him, but maybe he can't come any more. */
  isMissing: boolean;
  /** Missing until he has told it, and if he can't measure it. */
  battery?: Battery | undefined;
  /** Incremented each time an open conversation ends with battery <= 5% and not charging, so open pages play the 3x red blink once. */
  lowBatteryBlink?: number | undefined;
  /** Missing if nobody has given him one. */
  picture?: OwnPicture | undefined;
  shortcuts: Shortcuts;
}

/** It counts them, turns while something runs, and says what came of it. */
export type Pressed = Exclude<PressCount, "empty"> | "runs" | "done" | "failed";
export const pressShowMs = { done: 900, failed: 840 } as const satisfies {
  [Result in keyof typeof sharedPressShows]: (typeof sharedPressShows)[Result]["ms"];
};

/** What people have put on two presses, three, and a long one. One press always talks to the AI. */
export type Shortcuts = Partial<Record<Press, Shortcut>>;
export type Shortcut =
  /** At the same time, such as all lamps off and the blinds down. */
  | { do: "home"; things: PressThing[] }
  /** One thing for one list. */
  | { do: "add"; list: Pick<Choice, "id" | "name">; item: string }
  /** He answers it aloud, as if somebody had just said it. */
  | { do: "ask"; says: string };
export const presses = ["twice", "three-times", "held"] as const satisfies typeof sharedPresses;

/** People's own picture, such as a photo of the place where he really is. He hangs in it instead of in one of our rooms. */
export interface OwnPicture {
  /** For its address at `routes.picture`. Every new picture has a new one. */
  name: string;
  /** Its width, compared with its height. */
  ratio: number;
  /** How bright it is, from 0 to 1. In the evening, a bright one gets darker. */
  light: number;
  spot: Spot;
  /** Not any more once somebody has picked a room. It's still there for a week, in case they change their mind. */
  isUsed: boolean;
}

/** Which spot of a picture is right behind him, and how large the picture is. */
export interface Spot {
  /** From the left and from the top, from 0 to 1. */
  x: number;
  y: number;
  /** At 1, it's as small as it can be while it covers everything. */
  zoom: number;
}

export interface Battery {
  /** From 0 to 100. A real one leaves it out while he charges, because the number would be too high. */
  percent?: number;
  isCharging: boolean;
}

/** Kept in sync with `shared/puck-light.ts` by `satisfies`, because the browser loads this file directly. */
export const lowBatteryPercent = 5 satisfies typeof sharedLowBatteryPercent;
export const lowBatteryBlink = {
  color: "#e0301e",
  pulses: 3,
  pulseOnMs: 180,
  pulseOffMs: 180,
  edgeMs: 25,
  totalMs: 1_080,
  reducedMs: 900,
} as const satisfies typeof sharedLowBatteryBlink;

export const isLowBattery = (battery?: {
  readonly percent?: number | undefined;
  readonly isCharging?: boolean | undefined;
}): boolean =>
  battery !== undefined &&
  battery.percent !== undefined &&
  battery.percent <= lowBatteryPercent &&
  !battery.isCharging;

export const lowBatteryBlinkMs = (isReduced = false) =>
  isReduced ? lowBatteryBlink.reducedMs : lowBatteryBlink.totalMs;

/** One thing that somebody said to him, and what came of it. */
export interface Said {
  id: string;
  /** Who heard it. He can be gone by now. */
  boopler: Boopler["id"];
  /** When somebody began to say it, as an ISO time. */
  at: string;
  said: string;
  /** What he answered. Empty for as long as he hasn't. */
  done: string;
  /** What he used for it. */
  used: Used[];
  /** He's still at it. */
  isRunning: boolean;
}

/** Such as the calendar, and whether it worked. */
export interface Used {
  tool: string;
  /** Such as "Home Assistant", if it's something that somebody has connected. */
  connection?: string | undefined;
  /** The page has a name of its own for it in every language. */
  service?: Service | undefined;
  isDone: boolean;
}

/** The ways to give him an AI. The page has them in this order, with the plans that most people have first. */
export const ais = [
  "chatgpt",
  "google",
  "claude",
  "mistral",
  "local",
  "openai",
  "otherKey",
  "practice",
] as const;
export type Ai = (typeof ais)[number];

/** What works today for everybody. */
export const workingAis: ReadonlySet<Ai> = new Set<Ai>([
  "openai",
  "chatgpt",
  "claude",
  "mistral",
  "local",
  "otherKey",
  "practice",
]);
/** The voice of these runs somewhere else. For all the others, this computer hears and speaks. */
export const onlyKnowsText = (ai: Ai) => ai !== "openai" && ai !== "practice";

/**
 * The voices that he can have, in the order of the page. The first one counts until somebody picks another one. OpenAI makes its own, and has
 * more: https://developers.openai.com/api/docs/guides/live-conversations#voice-options. This computer's are in
 * `shared/computer-voice/program/voices`. Every one needs its words in `locales`, and OpenAI's also two sounds in `public/voices`.
 */
export const voices = {
  openai: ["marin", "cedar", "juni", "nuri", "flitz", "gleam", "meridian"],
  computer: ["jonas", "lea", "vera"],
} as const;
export type VoicesOf = keyof typeof voices;
/** Somebody's own file, see `shared/computer-voice/README.md`. It comes first, because they have put it there themselves. */
export const ownVoice = "own";

/** The voices for the AI that he runs on. */
export interface Voices {
  of: VoicesOf;
  chosen: string;
  /** What their own one is called. Missing if they have none. */
  own?: string | undefined;
}

/** ChatGPT, or OpenRouter for any other AI. */
export type SignInAi = "chatgpt" | "otherKey";

/** How far somebody is with a sign-in for an AI. */
export type SigningIn = { ai: SignInAi } & (
  | /** The page opens this address in the person's browser and waits. */
    { step: "page"; url: string }
  /** Somebody said no, or signed in without giving away the plan, or something didn't work. */
  | { step: "failed"; why: "refused" | "incomplete" | "failed" }
);

/** His first words with a new AI, so everybody sees that it works. */
export type Hello =
  | { ai: Ai; step: "asking" }
  /**
   * `seconds` is the time to the first word, and `isSlow` means that this computer is too slow for its AI. An AI that we don't know also has
   * to do a few small things, and `test` says how many of them it really did. Many small ones only claim it.
   */
  | {
      ai: Ai;
      step: "said";
      says: string;
      seconds: number;
      isSlow: boolean;
      test?: "running" | { right: number; all: number } | undefined;
    }
  | { ai: Ai; step: "failed"; code: FailureCode };

/** An AI that somebody already has on this computer. */
export interface FoundAi {
  id: string;
  /** Such as `Gemma 4 E4B`. */
  name: string;
  /** The one that it belongs to, such as "Ollama". Empty if nobody can tell. */
  program: string;
  /** Its program has it in memory, or only knows it. For a `file`, that program isn't open, so he runs it himself. */
  is: "running" | "known" | "file";
  /** Everything that somebody says to it stays on this computer, and he checks that each time. */
  staysHere: boolean;
  /** By its own words, it runs its models itself. The others could also be a way to a cloud. */
  runsThem: boolean;
  /** With LM Link, LM Studio also uses other computers of the same person, and doesn't say so. */
  canLink: boolean;
  bytes?: number | undefined;
}

/** What there is on this computer, without anybody else. */
export interface LocalAis {
  /** What somebody already has. Missing until he has looked. */
  found?: FoundAi[] | undefined;
  /** The one of them that he suggests, and why. Missing if none of them would do. */
  pick?: { id: string; why: Why } | undefined;
  /** Programs that aren't open, with models that only they can run. */
  asleep: string[];
  /** What he can bring himself, and what suits this computer best comes first. None, if it's too small for all of them. */
  own: OwnAi[];
  /** What he still has to get for one of all these, such as its large file. */
  getting?: { id: string; done: number; bytes: number } | undefined;
  /** The one that he runs on, or did the last time. */
  used?: UsedLocalAi | undefined;
  problem?: LocalProblem | undefined;
}
export type UsedLocalAi =
  | { kind: "own"; id: string; name: string }
  | ({ kind: "found" } & Pick<FoundAi, "canLink" | "id" | "is" | "name" | "program" | "staysHere">);
export interface OwnAi {
  id: string;
  name: string;
  maker: string;
  /** It's a small one, and those make more mistakes than ChatGPT. */
  isSmall: boolean;
  bytes: number;
  isHere: boolean;
  /** Before it's here, that's only an estimate. */
  isQuick: boolean;
}
/** `cant-run` means that our server can't do anything with somebody else's file. */
export type LocalProblem = "offline" | "no-room" | "no-memory" | "cant-run" | "failed";

/** Any other AI, such as `llama-4` at `openrouter.ai`. */
export interface OtherAi {
  address: string;
  /** Without encryption, he only uses it at home, and this computer is somewhere else. */
  isElsewhere: boolean;
  model: string;
}

export type HearingProblem = "offline" | "no-room" | "failed";

/** How far this computer is with hearing and speaking. The AIs that only know text need that. */
export type ComputerVoice =
  /** `bytes` is what it takes. */
  | { step: "missing"; bytes: number; problem?: HearingProblem | undefined }
  | { step: "getting"; bytes: number; done: number }
  /** He says a sentence that nobody hears, and understands himself. */
  | { step: "trying" }
  /** `seconds` is about how long an answer takes. */
  | { step: "ready"; seconds: number; better?: BetterEars | undefined }
  | { step: "too-weak" };

/** Better ears for a computer that's fast enough. He understands more with them, from across the room and while others talk. */
export type BetterEars =
  | { step: "offered"; bytes: number; problem?: HearingProblem | undefined }
  | { step: "getting"; bytes: number; done: number }
  | { step: "trying" }
  | { step: "in-use" }
  /** The test has found that he'd be too slow with them, so they're gone again. */
  | { step: "too-slow" };

/** Which AI he runs on, where, and what it has cost. */
export interface RunsOn {
  ai: Ai;
  /** What works here today. All the others are promised for the release. */
  working: Ai[];
  /** Whose key or sign-in is saved on this computer. They themselves never reach the page. */
  keys: Ai[];
  /**
   * The account that he runs on, as a mark that gives nothing away. Only if its AI may train with what it gets, so nothing from Google goes there
   * until somebody says that it doesn't.
   */
  mayTrain?: string | undefined;
  /** Who has signed in to ChatGPT, such as `ada@example.com`. */
  account?: string | undefined;
  /** Whether somebody ever has. Then the next sign-in is for the same account, or the person says that it's another one. */
  wasSignedIn: boolean;
  /** Only while somebody signs in. */
  signingIn?: SigningIn | undefined;
  hello?: Hello | undefined;
  local: LocalAis;
  other?: OtherAi | undefined;
  /** Missing if this computer can't hear and speak for him, such as an old Mac. */
  hearing?: ComputerVoice | undefined;
  /** Missing while there's nothing to choose: for practice, and until this computer can speak. */
  voices?: Voices | undefined;
  /** Why no key can be saved here, such as a keyring that's closed. */
  keyProblem?: string | undefined;
  /** The name of the computer. */
  computer: string;
  /** This month, in US dollars. */
  cost: Cost;
  /** Why the last conversation didn't work. It's gone with the next one that does. */
  trouble?: { code: FailureCode; at: string } | undefined;
}

export interface Cost {
  dollars: number;
  /** At the end of a few conversations nobody said what they cost, so it is a bit more. */
  isMore: boolean;
  minutes: number;
  /** He stops for the rest of the month at this amount. */
  limit: number;
  isOver: boolean;
}

/** What counts for all of them. Every Boopler is told the first two, because he has no screen of his own. */
export interface Settings {
  /** He goes off by himself once nobody has talked to him for this long. */
  offAfterSeconds: number;
  /** How much quieter he gets as soon as somebody talks over him, in dB. 0 means not at all. */
  quieterDb: (typeof quieterSteps)[number];
  /** How careful he is before he does something that's hard to undo. */
  howCareful: HowCareful;
  /** What people want from him, in their own words. */
  instructions: string;
  /** Null means: the language of the browser. */
  language: Language | null;
  /** Null means: like the computer. */
  theme: "light" | "dark" | null;
}

/** For people who want to know how it works. */
export interface About {
  version: string;
  /** Where the Booplers connect, such as `192.168.1.20:8443`. */
  address: string;
  folder: string;
  /** What we tell him ourselves, before anything that people add. */
  instructions: string;
}

export const quieterSteps = [0, 6, 12, 20] as const;
export const offAfterSteps = [15, 30, 60, 120] as const;
export const howCareful = [
  "careful",
  "relaxed",
  "without-asking",
] as const satisfies typeof sharedHowCareful;
export const languages = ["en", "de"] as const;
export type Language = (typeof languages)[number];

export const limits = {
  name: 40,
  instructions: 2_000,
  item: 80,
  says: 1_000,
  things: 20,
} as const;

/** What people can do on the page. */
export type Action =
  /** Also "Add another one", and "Yes, he's mine". */
  | { do: "add" }
  /** Also "Done", and "No, he isn't". */
  | { do: "stop-adding" }
  /** Somebody comes back to the page while it asks about the new one. */
  | { do: "look" }
  /** How much of his ring is lit, in quarters. 0 means nothing of that. Only the program knows whether it's right. */
  | { do: "looks-like"; quarters: Quarters | 0 }
  | ({ do: "change"; id: Boopler["id"] } & Partial<
      Pick<Boopler, "name" | "room" | "color" | "thinkingColor">
    >)
  /** In his own picture. He hangs in it until somebody picks a room again. */
  | { do: "place"; id: Boopler["id"]; spot: Spot }
  | { do: "remove"; id: Boopler["id"] }
  /** What he could do for a press right now. The answer has it. */
  | { do: "find-choices"; id: Boopler["id"] }
  /** Whether a scene would also move a door, before somebody puts it on a press. */
  | { do: "look-into"; id: Boopler["id"]; choice: Choice["id"] }
  /** `null` takes it off. */
  | { do: "set-shortcut"; id: Boopler["id"]; press: Press; shortcut: Shortcut | null }
  | { do: "try-shortcut"; id: Boopler["id"]; press: Press }
  /** "Later", or "Done" once he has heard it. */
  | { do: "close-farewell"; id: Boopler["id"] }
  | { do: "forget-said"; id?: string }
  | ConnectionAction
  | { do: "run-on"; ai: Ai }
  /** That the AI of this account doesn't train. It's the one that the page showed when somebody clicked. */
  | { do: "say-untrained"; account: string }
  /** Checks the key with its provider first, which costs nothing, and only then saves it. */
  | { do: "save-key"; ai: Ai; key: string }
  /** Also signs out. */
  | { do: "remove-key"; ai: Ai }
  /** `isOther` is for another account at ChatGPT than the last time. */
  | { do: "sign-in"; ai: SignInAi; isOther?: boolean }
  | { do: "stop-signing-in" }
  /** Looks for everything that's on this computer already. */
  | { do: "find-local" }
  /** One of those, or one that he brings himself. If something for it is still missing, he gets that first, and it can take a while. */
  | { do: "use-local"; id: string }
  | { do: "stop-getting-local" }
  /** Asks any other AI for its models. The answer has them, and only then somebody can use it. */
  | { do: "find-models"; address: string; key: string }
  | { do: "use-other"; address: string; model: string }
  /** The network that this computer is in now is also at home. */
  | { do: "know-network" }
  /** Downloads what this computer needs to hear and speak, and tries it out. */
  | { do: "get-hearing" }
  | { do: "get-better-ears" }
  | { do: "leave-better-ears" }
  | { do: "stop-getting-hearing" }
  /** Gives the room on the disk back. */
  | { do: "remove-hearing" }
  /** It counts from the next conversation. */
  | { do: "choose-voice"; of: VoicesOf; voice: string }
  | { do: "set"; settings: Partial<Settings> };

/** What came of it. The page has the words for each reason. */
export type Answer =
  | {
      ok: true;
      models?: string[];
      choices?: Choice[];
    }
  | { ok: false; why: Refusal; problems?: PressProblem[] };

export type Refusal =
  | "not-allowed"
  | "unknown-boopler"
  | "not-yet"
  | "key-shape"
  | "key-refused"
  | "key-no-credit"
  | "key-missing"
  | "key-store"
  | "address-wrong"
  | "elsewhere"
  | "shortcut-door"
  | "shortcut-unseen"
  | "shortcut-gone"
  | "shortcut-failed"
  | "picture-format"
  | "picture-unreadable"
  | "picture-too-large"
  | "offline"
  | "failed";
