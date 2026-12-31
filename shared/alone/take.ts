import type { DeviceSettings } from "../adding/steps.ts";
import type { BatteryNow } from "../v3-words.ts";
import {
  cut,
  handoverLimits,
  isHome,
  markOf,
  mostBytesOf,
  proofText,
  readPiece,
  readProgram,
  readQuestion,
  together,
  write,
  type Answer,
  type PartName,
  type PerPart,
  type Question,
  type Refusal,
  type Wifi,
} from "./handover.ts";

// His half of the handover. The firmware follows the same rules, and the stand-in uses this file. It has no Bluetooth,
// no Wi-Fi and no storage of its own.
export type TakerDeps = {
  readonly number: string;
  readonly model: string;
  // Both give back their result as text, with the digits 0 to 9 and a to f.
  readonly sha256: (bytes: Uint8Array) => Promise<string>;
  readonly hmac: (key: Uint8Array, text: Uint8Array) => Promise<string>;
  // 32 of the same digits, and never the same ones twice. So they have to be really random.
  readonly freshNumber: () => string;
  readonly wifi: {
    // The strongest one first.
    readonly networks: () => Promise<readonly string[]>;
    readonly join: (name: string, password: string) => Promise<Exclude<Wifi, "none" | "joining">>;
    // Whether he's in one already, from last time.
    readonly isJoined: () => boolean;
  };
  // Whether he gets as far as OpenAI's server. Without encryption, because beside Bluetooth he has no memory for it.
  readonly reachesOpenAi: () => Promise<boolean>;
  // The sign-ins that a package needs, and where each one goes. Undefined if he couldn't work with it.
  readonly placesIn: (content: Uint8Array) => ReadonlyMap<string, string> | undefined;
  readonly store: {
    // Of everything that he got, as the app gave it to him.
    readonly fingerprints: () => ReadonlyMap<PartName, string>;
    readonly package: () => Uint8Array | undefined;
    // All of it or nothing. Until then the old ones count.
    readonly keep: (news: News) => Promise<boolean>;
  };
  // How full his battery is right now, if he can measure it. Missing while he charges, because it would be too high.
  readonly battery?: () => BatteryNow | undefined;
  // Nobody needs Bluetooth any more.
  readonly leave: () => void;
};

export type Part = { readonly fingerprint: string; readonly content: Uint8Array };

export type News = {
  readonly parts: ReadonlyMap<PartName, Part>;
  // What he doesn't need any more, such as the sign-in of a service that isn't in the new package.
  readonly forgets: readonly PartName[];
  readonly wifi?: { readonly name: string; readonly password: string };
  readonly settings?: DeviceSettings;
};

type Coming = Extract<Question, { readonly do: "take" }> & {
  readonly content: Uint8Array;
  filled: number;
};

const encoder = new TextEncoder();
const nothing = new Uint8Array();
const [silence] = cut(nothing) as [Uint8Array];
const ok: Answer = { is: "ok" };
const no = (why: Refusal): Answer => ({ is: "no", why });
// Both belong to our software, and everything else to his time alone.
const isOfHome = (part: PartName) => part === "home" || part === "program";

export const createTaker = ({
  number,
  model,
  sha256,
  hmac,
  freshNumber,
  wifi,
  reachesOpenAi,
  placesIn,
  store,
  battery,
  leave,
}: TakerDeps) => {
  // What he got, but doesn't use yet.
  const taken = new Map<PartName, Part>();
  let settings: DeviceSettings | undefined;
  let joined: News["wifi"];
  let tries = 0;
  let state: Wifi = wifi.isJoined() ? "joined" : "none";
  let message = nothing;
  let isTooLong = false;
  // Once the app has announced a part, the next message is its content.
  let coming: Coming | undefined;
  // The rest of an answer that the app hasn't asked for yet.
  let rest: readonly Uint8Array[] = [];
  let asks = freshNumber();
  let isShown = false;

  // By what he belongs to somebody. A new one doesn't belong to anybody.
  const owner = () => store.fingerprints().get("home") ?? store.fingerprints().get("key");
  const isTheirs = () => isShown || owner() === undefined;

  // The sign-ins that he needs with the next package. An old one only counts if it goes to the same place as before.
  const signIns = () => {
    const before = store.package();
    const next = taken.get("package")?.content ?? before;
    const old = (before && placesIn(before)) ?? new Map<string, string>();
    return [...((next && placesIn(next)) ?? [])].map(([service, place]) => {
      const part = `sign-in ${service}` as const;
      const isOld = store.fingerprints().has(part) && old.get(service) === place;
      return { part, counts: taken.has(part) || isOld };
    });
  };

  const has = (): PerPart => {
    const told: PartName[] = ["key", "home"];
    if (isTheirs()) {
      const counting = signIns().filter(({ counts }) => counts);
      told.push("package", "program", ...counting.map(({ part }) => part));
    }
    const old = [...store.fingerprints()].filter(([part]) => told.includes(part));
    const got = [...taken].map(([part, { fingerprint }]) => [part, fingerprint] as const);
    return Object.fromEntries(
      [...old, ...got].map(([part, fingerprint]) => [part, markOf(fingerprint)]),
    );
  };

  const prove = async (proof: string): Promise<Answer> => {
    const fingerprint = owner();
    const text = proofText(asks);
    asks = freshNumber();
    if (fingerprint === undefined) return ok;
    const right = await hmac(encoder.encode(fingerprint), encoder.encode(text));
    if (proof !== right) return no("not-yours");
    isShown = true;
    return ok;
  };

  const keep = async (): Promise<Answer> => {
    const before = store.fingerprints();
    const got = [...taken.keys()];
    // He stays where he is, unless he got something for the other way. Then he needs all of that.
    const hasHome = got.length > 0 ? got.some(isOfHome) : before.has("home");
    const needed: readonly PartName[] = hasHome
      ? ["home", "program"]
      : ["key", "package", ...signIns().map(({ part }) => part)];
    const isWhole =
      needed.every((part) => taken.has(part) || before.has(part)) &&
      (hasHome ? got.every(isOfHome) : signIns().every(({ counts }) => counts));
    if (!isWhole) return no("incomplete");
    if (state !== "joined") return no("no-wifi");
    if (!hasHome && !(await reachesOpenAi())) return no("no-internet");
    const news: News = {
      parts: new Map([...taken].filter(([part]) => needed.includes(part))),
      forgets: [...before.keys()].filter((part) => !needed.includes(part)),
      ...(joined && { wifi: joined }),
      ...(settings && { settings }),
    };
    if (!(await store.keep(news))) return no("not-kept");
    // Whoever has just set him up doesn't have to show it again before they leave.
    isShown = true;
    taken.clear();
    [joined, settings] = [undefined, undefined];
    return ok;
  };

  const batteryNow = () => {
    const reading = isTheirs() ? battery?.() : undefined;
    if (!reading) return {};
    const { isCharging, percent } = reading;
    const validPercent =
      typeof percent === "number" && Number.isInteger(percent) && percent >= 0 && percent <= 100
        ? percent
        : undefined;
    return {
      ...(validPercent === undefined ? {} : { battery: validPercent }),
      ...(typeof isCharging === "boolean" ? { isCharging } : {}),
    };
  };

  const answer = async (question: Question | undefined): Promise<Answer> => {
    if (!question) return no("not-understood");
    switch (question.do) {
      case "tell":
        return {
          is: "here",
          number,
          model,
          wifi: state,
          has: has(),
          ...batteryNow(),
          ...(!isTheirs() && { asks }),
        };
      case "prove":
        return prove(question.proof);
      case "leave":
        leave();
        return ok;
      default:
        return isTheirs() ? change(question) : no("not-yours");
    }
  };

  const change = async (
    question: Exclude<Question, { readonly do: "tell" | "prove" | "leave" }>,
  ): Promise<Answer> => {
    switch (question.do) {
      case "look": {
        const names = await wifi.networks();
        return { is: "networks", names: names.slice(0, handoverLimits.networks) };
      }
      case "join": {
        // That can take ten seconds. So the app asks again how it went.
        const { name, password } = question;
        const mine = (tries += 1);
        [state, joined] = ["joining", undefined];
        void wifi.join(name, password).then((how) => {
          if (mine !== tries) return;
          state = how;
          if (how === "joined") joined = { name, password };
        });
        return ok;
      }
      case "take":
        if (question.bytes > mostBytesOf(question.part)) return no("too-long");
        coming = { ...question, content: new Uint8Array(question.bytes), filled: 0 };
        return ok;
      case "settings":
        ({ settings } = question);
        return ok;
      case "keep":
        return keep();
    }
  };

  const finish = async ({ part, bytes, content, filled, sha256: promised }: Coming) => {
    const isWhole = filled === bytes && (await sha256(content)) === promised;
    if (!isWhole) return no("broken");
    // It's all there, but made for a newer one than him, or something in it goes where it mustn't.
    const isUnderstood =
      (part !== "package" || placesIn(content)) &&
      (part !== "home" || isHome(content)) &&
      (part !== "program" || readProgram(content));
    if (!isUnderstood) return no("not-understood");
    taken.set(part, { fingerprint: promised, content });
    return ok;
  };

  // Undefined while the app isn't done yet.
  const hear = async (isLast: boolean, content: Uint8Array): Promise<Answer | undefined> => {
    if (coming) {
      // Never more than announced. He notices it at the end, because the length is wrong then.
      const isRoom = coming.filled + content.length <= coming.bytes;
      if (isRoom) coming.content.set(content, coming.filled);
      coming.filled += content.length;
      if (!isLast) return undefined;
      const whole = coming;
      coming = undefined;
      return finish(whole);
    }
    // Too long stays too long until the last piece. Otherwise its end would count as a question of its own.
    isTooLong ||= message.length + content.length > handoverLimits.messageBytes;
    message = isTooLong ? nothing : together([message, content]);
    if (!isLast) return undefined;
    const question = isTooLong ? undefined : readQuestion(message);
    [message, isTooLong] = [nothing, false];
    return answer(question);
  };

  return {
    // One piece from the app, and the one that he gives back.
    answer: async (piece: Uint8Array): Promise<Uint8Array> => {
      const read = readPiece(piece);
      const isAskingForMore = read?.isLast && read.content.length === 0 && !coming;
      if (!isAskingForMore) rest = [];
      if (rest.length === 0) {
        const heard = read ? await hear(read.isLast, read.content) : no("not-understood");
        if (!heard) return silence;
        rest = cut(write(heard));
      }
      const [first = silence, ...later] = rest;
      rest = later;
      return first;
    },
  };
};
