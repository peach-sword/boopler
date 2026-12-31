import type { Quarters } from "../../shared/adding/steps.ts";
import type { Battery, Color, Room } from "../app/state.ts";

/**
 * What the app shows, and what people can do in it. It's made like the software's page (`app/state.ts`): the program keeps all of this, and the
 * page only shows it. In the app, both run on the phone.
 */
export interface PhoneState {
  /** In the order in which people added them. */
  booplers: PhoneBoopler[];
  /** Only while somebody sets one up, or refreshes one's battery. */
  step: Step | null;
  /** Booplers whose last battery refresh couldn't reach them, until a refresh succeeds. */
  unreachable?: readonly PhoneBoopler["id"][];
  /** ISO deadline until which a paired Boopler may still be awake in 3-minute setup mode (where a second hold resets him). */
  awakeUntil?: Readonly<Record<PhoneBoopler["id"], string>>;
}

/** One that works without a computer. He sleeps until somebody presses him, so the app only knows what it gave him. */
export interface PhoneBoopler {
  /** Such as `b-1a2b3c4d`. */
  id: string;
  /** The number on his back. */
  number: string;
  room: Room;
  color: Color;
  thinkingColor: Color;
  /** Last battery reading heard from him over Bluetooth. Missing until he has told it, or if he couldn't measure it. */
  battery?: Battery | undefined;
  /** When that reading was heard, as an ISO time. */
  batteryAt?: string | undefined;
}

/** How far it is with a new one, or when refreshing an already-paired one's battery. */
export type Step =
  /** He needs a key for his AI. It comes first, because it takes the longest, and he's only awake for three minutes. */
  | { is: "key"; isChecking: boolean; problem?: KeyProblem }
  /** Somebody has to press (or hold, when checking) him, so that the phone finds him. If it isn't looking, it needs another tap. */
  | {
      is: "press";
      for?: "check";
      room?: Room;
      isLooking: boolean;
      /** True when a paired Boopler may already be awake in setup mode, so the UI must never ask for another hold. */
      mayBeAwake?: boolean;
      problem?: PressProblem;
    }
  /** Guides the user to tap an awake paired Boopler once briefly so his ring goes dark safely before any fresh hold. */
  | { is: "sleep"; room: Room }
  /** The two agree on an encryption, and the phone plays its sound. */
  | { is: "connecting"; for?: "check"; room?: Room }
  /** Which picture looks like him? The page doesn't know which one is right, because it mustn't give it away. */
  | { is: "which"; for?: "check"; room?: Room }
  /** What he sees himself, the strongest one first. The phone still has the password of the one in `known`. With `joins`, he's trying that one right now. */
  | {
      is: "wifi";
      networks: readonly string[];
      known?: string;
      joins?: string;
      problem?: WifiProblem;
    }
  /** Where does he live? Once somebody has said it, he gets everything. */
  | { is: "room"; room?: Room };

export type KeyProblem = "shape" | "refused" | "no-credit" | "offline" | "failed";

export type PressProblem =
  /** Somebody has closed the phone's sheet, either early or after it found nobody. */
  | "closed"
  /** Nobody was there for a while. */
  | "nobody"
  /** He was gone in the middle of it. */
  | "lost"
  /** He didn't hear the phone's sound. */
  | "unheard"
  /** The sound would come out of somebody's headphones, and not out of the phone. */
  | "headphones"
  /** None of the pictures looked like him, so the phone was connected to somebody else's. */
  | "stranger"
  /** He belongs to somebody whose key this phone doesn't know. */
  | "taken"
  /** Another Boopler answered instead of the one being checked. */
  | "wrong-one"
  | "no-bluetooth"
  | "failed";

export type WifiProblem = "wrong-password" | "not-there" | "no-internet" | "failed";

/** What people can do in the app. */
export type PhoneAction =
  | { do: "add" }
  /** Reconnects over Bluetooth to refresh an already-paired Boopler's battery reading. */
  | { do: "check"; id: PhoneBoopler["id"] }
  | { do: "stop" }
  /** After something went wrong, or after exiting setup mode safely. */
  | { do: "again" }
  /** Shows the safe short-press exit guide before asking for another hold on a paired Boopler. */
  | { do: "exit-setup" }
  | { do: "use-key"; key: string }
  /** How much of his ring is lit, in quarters. 0 means none of the pictures. */
  | { do: "looks-like"; quarters: Quarters | 0 }
  /** An empty password for the one that the phone knows means the same as before. */
  | { do: "join"; name: string; password: string }
  | { do: "live-in"; room: Room };
