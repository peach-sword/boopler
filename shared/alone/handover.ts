import type { DeviceSettings } from "../adding/steps.ts";
import { partLimits } from "./parts.ts";

// How a Boopler gets everything he needs to work without a computer. The app asks and he answers, once the two have
// agreed on an encryption and he has heard the app's sound (boop/pair.ts). The app uses this file, too,
// so it imports nothing from Bun or Node.
//
// Bluetooth takes 512 bytes at once, and the encryption needs 16 of them. So every message goes out in pieces, in both
// directions. The first byte of a piece says whether more follow (1) or it's the last one (0). He can only answer, so
// for every piece he gives one back: an empty one while the app isn't done, and then his answer. If that has more
// than one piece, the app asks for the next with an empty one. Empty ones still have their first byte. A message
// without any byte is the question whether he has heard the sound (boop/pair.ts), so the two can't be mixed up.
export const pieceBytes = 496;

export const handoverLimits = {
  // A message. The content of a part may be longer, because he writes that straight into his flash.
  messageBytes: 2 * 1024,
  networks: 12,
} as const;

// What he keeps. The app only gives him what's new, and he never gives any of it back.
//
// He works alone, with his OpenAI key, a package and the sign-ins that it needs. Or he has a home with our software on a
// computer. Then `home` is his secret with it and nothing else, the 64 characters from `add.key`. The software only
// keeps the SHA-256 of that, so it knows each of its own, whichever way he came in. Its certificate and its address are
// no secret and can change. They're in `program`. Never both, a home and a key.
export type PartName = "key" | "package" | `sign-in ${string}` | "home" | "program";
export type PerPart = Readonly<Partial<Record<PartName, string>>>;

// How long each of them can be. On the chip, a text in his flash has room for 4,000 bytes (NVS), and only the package
// doesn't go there.
const mostBytes = { key: 512, package: partLimits.bytes, home: 64, program: 2_560 } as const;
const mostBytesOfSignIn = 3_072;
export const mostBytesOf = (part: PartName) =>
  part in mostBytes ? mostBytes[part as keyof typeof mostBytes] : mostBytesOfSignIn;

// How he names what he has: the beginning of the fingerprint (SHA-256) of what the app gave him. He renews sign-ins by
// himself and keeps this name for them, so an older one from the app never replaces a newer one.
export const markOf = (fingerprint: string) => fingerprint.slice(0, 12);

// Whoever set him up can change him, and nobody else. He belongs to them by his key, or by his home with our software.
// So he says a number that he has never said before, and the app answers with an HMAC (SHA-256) of this text under the
// fingerprint of that key or home. Both are plain text: the 64 characters of the fingerprint, and the 32 of the number.
//
// It's the fingerprint and not the key, so that the app can forget a key that it doesn't use any more. A number counts
// for one try, so nobody can use an answer that they've heard before.
export const proofText = (asks: string) => `boopler owner ${asks}`;

export type Question =
  // Who he is, how his Wi-Fi is doing, and what he has. Together with "prove" and "leave", that's all that somebody can
  // ask who hasn't shown that he's theirs.
  | { readonly do: "tell" }
  | { readonly do: "prove"; readonly proof: string }
  | { readonly do: "look" }
  | { readonly do: "join"; readonly name: string; readonly password: string }
  // The next message is the content itself.
  | {
      readonly do: "take";
      readonly part: PartName;
      readonly bytes: number;
      readonly sha256: string;
    }
  | { readonly do: "settings"; readonly settings: DeviceSettings }
  // That was all. Only now he changes over from the old parts to the new ones.
  | { readonly do: "keep" }
  // The app has heard that he kept it. He switches Bluetooth off.
  | { readonly do: "leave" };

export type Wifi = "none" | "joining" | "joined" | "wrong-password" | "not-there";

// Why he didn't take or keep something. The old one stays.
export const refusals = [
  "not-yours",
  "not-understood",
  "too-long",
  "broken",
  "incomplete",
  "no-wifi",
  "no-internet",
  "not-kept",
] as const;
export type Refusal = (typeof refusals)[number];

export type Answer =
  | {
      readonly is: "here";
      readonly number: string;
      readonly model: string;
      readonly wifi: Wifi;
      readonly has: PerPart;
      // From 0 to 100. Missing while he charges (the reading would be too high) or if he can't measure it.
      readonly battery?: number;
      readonly isCharging?: boolean;
      // Only while he belongs to somebody and doesn't know yet whether that's them. Then `has` only says by what.
      readonly asks?: string;
    }
  | { readonly is: "networks"; readonly names: readonly string[] }
  | { readonly is: "ok" }
  | { readonly is: "no"; readonly why: Refusal };

const [last, more] = [0, 1];

export const cut = (message: Uint8Array): readonly Uint8Array[] => {
  const room = pieceBytes - 1;
  const count = Math.max(1, Math.ceil(message.length / room));
  return Array.from({ length: count }, (_, at) => {
    const part = message.subarray(at * room, (at + 1) * room);
    const piece = new Uint8Array(part.length + 1);
    piece[0] = at === count - 1 ? last : more;
    piece.set(part, 1);
    return piece;
  });
};

// Undefined for something that isn't a piece.
export const readPiece = (piece: Uint8Array) =>
  piece.length > 0 && piece.length <= pieceBytes && (piece[0] === last || piece[0] === more)
    ? { isLast: piece[0] === last, content: piece.subarray(1) }
    : undefined;

export const together = (pieces: readonly Uint8Array[]) => {
  const all = new Uint8Array(pieces.reduce((sum, { length }) => sum + length, 0));
  let at = 0;
  for (const piece of pieces) {
    all.set(piece, at);
    at += piece.length;
  }
  return all;
};

const encoder = new TextEncoder();
export const write = (message: Question | Answer) => encoder.encode(JSON.stringify(message));

const parse = (bytes: Uint8Array): Readonly<Record<string, unknown>> | undefined => {
  try {
    const value: unknown = JSON.parse(new TextDecoder().decode(bytes));
    return typeof value === "object" && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
};

const partPattern = /^(?:key|package|home|program|sign-in [A-Za-z0-9_-]{1,64})$/;
const hashPattern = /^[0-9a-f]{64}$/;
const isCount = (value: unknown): value is number =>
  Number.isSafeInteger(value) && Number(value) >= 0;
const isText = (value: unknown, most: number): value is string =>
  typeof value === "string" && encoder.encode(value).length <= most;

export const isHome = (content: Uint8Array) => hashPattern.test(new TextDecoder().decode(content));

// `program` is JSON with exactly these two.
export type Program = {
  // From now on he trusts what this one has signed and nobody else, as PEM. In `add.key` it's called `ca`.
  readonly certificate: string;
  // Where the software was last, such as 192.168.178.20:9443. He looks there if the network doesn't show him where it is.
  readonly address: string;
};
const certificatePattern =
  /^-----BEGIN CERTIFICATE-----\s[A-Za-z0-9+/=\s]+-----END CERTIFICATE-----\s*$/;
const addressPattern = /^(?:[A-Za-z0-9.-]+|\[[0-9A-Fa-f:.]+\]):\d{1,5}$/;

export const readProgram = (content: Uint8Array): Program | undefined => {
  const { certificate, address, ...others } = parse(content) ?? {};
  return isText(certificate, 2_048) &&
    certificatePattern.test(certificate) &&
    isText(address, 128) &&
    addressPattern.test(address) &&
    Object.keys(others).length === 0
    ? { certificate, address }
    : undefined;
};

// He's strict: he does nothing for a question that he doesn't understand.
export const readQuestion = (bytes: Uint8Array): Question | undefined => {
  const asked = parse(bytes);
  switch (asked?.["do"]) {
    case "tell":
    case "look":
    case "keep":
    case "leave":
      return { do: asked["do"] };
    case "prove": {
      const { proof } = asked;
      return typeof proof === "string" && hashPattern.test(proof)
        ? { do: "prove", proof }
        : undefined;
    }
    case "join": {
      const { name, password } = asked;
      // What a Wi-Fi may have at most.
      return isText(name, 32) && name !== "" && isText(password, 64)
        ? { do: "join", name, password }
        : undefined;
    }
    case "take": {
      const { part, bytes: size, sha256 } = asked;
      return typeof part === "string" &&
        partPattern.test(part) &&
        isCount(size) &&
        typeof sha256 === "string" &&
        hashPattern.test(sha256)
        ? { do: "take", part: part as PartName, bytes: size, sha256 }
        : undefined;
    }
    case "settings": {
      const settings = asked["settings"];
      return typeof settings === "object" && settings !== null
        ? { do: "settings", settings: settings as DeviceSettings }
        : undefined;
    }
    default:
      return undefined;
  }
};

export const readAnswer = (bytes: Uint8Array): Answer | undefined => {
  const answer = parse(bytes);
  const kinds = ["here", "networks", "ok", "no"];
  return kinds.includes(String(answer?.["is"])) ? (answer as Answer) : undefined;
};
