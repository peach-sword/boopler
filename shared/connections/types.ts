/**
 * What the page shows of his connections to other services, and what people can do with them. The
 * browser loads this file, too, so it holds only types and short lists.
 */

/** The services that people can pick by name. Anything else that speaks MCP has a field for its address. */
export const services = [
  "home-assistant",
  "sonos",
  "shelly",
  "calendar",
  "reminders",
  "messages",
  "google-calendar",
  "gmail",
  "notion",
  "todoist",
  "devices",
  "lg-tv",
] as const;
/**
 * `calendar` is what the Mac itself knows, from iCloud, Google, Outlook and others. `reminders` and `messages` are
 * Apple's own. All three are only there on a Mac. `devices` are the ones that people add with the code on them, and
 * each of them is a connection. `lg-tv` has no code. It asks on its screen, and each TV is a connection, too. `shelly`
 * is all Shellys of a home together, because many have twenty of them. Whatever has `kinds` is a device, and all of
 * them together are one thing for the AI.
 */
export type Service = (typeof services)[number];

/** What a device is. Which kinds he may change, and which only after a yes, is in the README of `software/devices`, with the reasons. */
export type DeviceKind =
  | "lamp"
  | "plug"
  | "switch"
  | "blinds"
  | "opener"
  | "washing machine"
  | "dishwasher"
  | "dryer"
  | "lock"
  | "thermostat"
  | "water heater"
  | "air conditioner"
  | "fan"
  | "air purifier"
  | "hood"
  | "hob"
  | "oven"
  | "microwave"
  | "fridge"
  | "vacuum"
  | "tv"
  | "smoke alarm"
  | "sensor";

/** Something in a connection that people can name, and let him use or not, such as one of their Shellys. */
export interface Item {
  id: string;
  /** What somebody has called it on the page, or else its own name. */
  name: string;
  /** Nobody has given it one. So the one above is only made up, such as "Shelly 9718" or "Office strip 1". */
  hasNoName?: true;
  kind: DeviceKind;
  isUsed: boolean;
  /** The freezer or a door can hang on it. At "careful", he doesn't use it before somebody has allowed that. */
  isDelicate?: true;
  /** Whether it was on when he last asked, or moving. */
  isOn?: boolean;
}

/** A service that he can use. */
export interface Connection {
  id: string;
  /** Such as "Home Assistant", or what the service calls itself. */
  name: string;
  /** Missing if somebody typed in its address. */
  service?: Service;
  /** Such as `homeassistant.local:8123`. Empty for what the Mac itself has, and for a device with a code. For a TV, it's what `connect` needs to ask it again. */
  address: string;
  /** Only for a device: what it is, or what's behind it, such as eight lamps behind a bridge. For Shelly, it's what he may use. */
  kinds?: DeviceKind[];
  /** Only for Shelly: everything that's there, also what he may not use. */
  items?: Item[];
  /** Only for Shelly: how many more there are with a password. He can't use those. */
  locked?: number;
  isOn: boolean;
  /** He may look things up there, but change nothing. */
  mayOnlyRead: boolean;
  /** For Home Assistant: somebody has allowed doors, gates and locks. For a device with a code: what moves like blinds, and that can be a garage door. */
  mayOpenDoors?: boolean;
  /** The Booplers that may use it. Missing means all of them. */
  allowed?: string[];
  /** Whether it works right now. "signed-out" needs a new sign-in. */
  status: "ready" | "signed-out" | "unreachable";
  /**
   * Only with "unreachable": it has no encryption, and this computer isn't in the network in which somebody connected
   * it. At home, that only happens with a new router and a new computer for it at once. Then it has to be connected again.
   */
  isElsewhere?: true;
  /** Never with "ready": the service doesn't offer this any more. So it won't come back by itself, and a new sign-in doesn't help. */
  isWithdrawn?: true;
  /**
   * When he noticed that the service doesn't take his sign-in any more, as an ISO time. If he only lacks a
   * permission there, it's "signed-out" without this.
   */
  signedOutAt?: string;
  /**
   * Only for Google: a mark that's the same for the same account, also while the sign-in is over. The calendar and
   * Gmail have different ones. It's missing if he can't be certain.
   */
  account?: string;
  /**
   * When somebody connected it, or signed in again. As long as this stays the same, so does the account. What somebody
   * connected before 29 December 2026 has the time of the first start after that.
   */
  connectedAt?: string;
  /** What he can do there, in the service's own words. For a device, it's `look`, `change`, and `start` for what needs a yes first. */
  can: { name: string; does: string; mayChange: boolean }[];
}

/** How far somebody is with connecting a service. Once it works, it's in the list of connections. */
export type Connecting =
  /** Asks the service how to sign in there. */
  | { step: "looking"; to: string }
  /** Home Assistant isn't where it usually is, so somebody has to type in its address. */
  | { step: "address"; service: Service }
  /** The page opens this address in the person's browser and waits. */
  | { step: "sign-in"; to: string; url: string }
  /** The Mac itself asks the person, and the page waits. If they said no before, it doesn't ask again. A TV asks on its screen, each time. */
  | { step: "permission"; to: string }
  /** The page waits for the code of a device, from the camera or typed in. */
  | { step: "code"; to: string }
  /** He has found several TVs, and somebody picks one. */
  | { step: "choose"; to: string; from: { id: string; name: string }[] }
  | { step: "failed"; to: string; why: ConnectingFailure; service?: Service };

/**
 * Nobody is there, it doesn't speak MCP, its makers want to know us first, somebody said no, somebody left
 * out a permission, it took too long, this computer's keyring is closed, that's no code of a device, no device
 * with this code is there, he doesn't know its maker, there's no TV by this maker that's on, there's no Shelly, all of
 * them have a password, the service doesn't offer this any more, or something else went wrong.
 */
export type ConnectingFailure =
  | "not-found"
  | "not-mcp"
  | "not-open"
  | "refused"
  | "incomplete"
  | "too-late"
  | "keyring"
  | "wrong-code"
  | "no-device"
  | "unknown-maker"
  | "no-tv"
  | "no-shelly"
  | "locked"
  | "withdrawn"
  | "failed";

/** Something that people can put on a press. */
export interface Choice {
  id: string;
  name: string;
  /** Missing if nobody has said where it is. */
  room?: string;
  /** A scene or a script only starts. Something can go on a list, and everything else goes on and off, or up and down. */
  kind: "light" | "device" | "blinds" | "scene" | "list";
}
/** "over": off if it's on, and on if it isn't. A scene is always "on". */
export type PressTo = "on" | "off" | "over";
export type PressThing = Choice & { to: PressTo };
/**
 * Why something on a press didn't work. It isn't there any more, it also moves a door, nobody can see whether it does, or it didn't do it, such as a
 * lamp without power.
 */
export interface PressProblem {
  name: string;
  why: "gone" | "door" | "unseen" | "failed";
}

/** What people can do on the page. */
export type ConnectionAction =
  /**
   * For a device, the address is its code: the numbers, or the text of the QR code. For a TV, it's the `id` of the one that somebody picks. For
   * Shelly, there's none, and once it's connected, this looks for new ones.
   */
  | { do: "connect"; service: Service; address?: string }
  | { do: "connect"; service?: undefined; address: string }
  | { do: "stop-connecting" }
  /** What the camera sees while the page waits for a code: a small JPEG, as base64. Most of them have no code in them. */
  | { do: "show-code"; picture: string }
  | {
      do: "change-connection";
      id: Connection["id"];
      /** Only for a device. */
      name?: string;
      isOn?: boolean;
      mayOnlyRead?: boolean;
      /** For Home Assistant, and for a device with a code that moves like blinds. */
      mayOpenDoors?: boolean;
      /** `null` means all of them again. */
      allowed?: string[] | null;
    }
  /** With an empty name, it's called as before. */
  | { do: "change-item"; id: Connection["id"]; item: Item["id"]; name?: string; isUsed?: boolean }
  /** Somebody looks at the list of them right now. So he asks which ones are on, each time that the page says this. */
  | { do: "look-at-items"; id: Connection["id"] }
  | { do: "disconnect"; id: Connection["id"] };
