import type { DeviceSettings } from "../adding/steps.ts";
import {
  cut,
  markOf,
  proofText,
  readAnswer,
  readPiece,
  together,
  write,
  type Answer,
  type PartName,
  type Question,
  type Refusal,
  type Wifi,
} from "./handover.ts";

// The app's half of the handover. Our software can use it, too, to let a Boopler work without the computer.
export type GiverDeps = {
  // One encrypted piece to him, and his answer.
  readonly exchange: (piece: Uint8Array) => Promise<Uint8Array>;
  readonly sha256: (bytes: Uint8Array) => Promise<string>;
  readonly hmac: (key: Uint8Array, text: Uint8Array) => Promise<string>;
  // The fingerprints of all keys and homes that the app has ever given to one of them, as far as they may still have
  // them. It adds a new one before it gives it away, and only drops the old one once he has kept the new one. They're as
  // secret as the keys themselves.
  readonly knows: readonly string[];
  readonly wait: (ms: number) => Promise<void>;
};

export type Gift = {
  // Missing if he stays in the Wi-Fi that he knows, or has just joined.
  readonly wifi?: { readonly name: string; readonly password: string };
  readonly settings?: DeviceSettings;
  readonly parts: readonly {
    readonly part: PartName;
    readonly content: Uint8Array;
    // The same for an older program of his. He only gets it if he doesn't understand the newest one.
    readonly older?: Uint8Array;
  }[];
};

export type GiftEnd =
  | { readonly isKept: true }
  | { readonly isKept: false; readonly why: Refusal | "wrong-password" | "not-there" | "too-late" };

// What the page can show meanwhile.
export type GiftStep = "wifi" | PartName | "keep";

const askAgainMs = 500;
// A Wi-Fi that takes longer won't come any more.
const joinMs = 20_000;

const failed = (why: Extract<GiftEnd, { isKept: false }>["why"]): GiftEnd => ({
  isKept: false,
  why,
});

const encoder = new TextEncoder();
const [empty] = cut(new Uint8Array()) as [Uint8Array];

export const createGiver = ({ exchange, sha256, hmac, knows, wait }: GiverDeps) => {
  const send = async (message: Uint8Array): Promise<Answer> => {
    const said: Uint8Array[] = [];
    const pieces = [...cut(message)];
    for (;;) {
      const answer = readPiece(await exchange(pieces.shift() ?? empty));
      if (answer) said.push(answer.content);
      if (pieces.length === 0 && answer?.isLast !== false) break;
    }
    return readAnswer(together(said)) ?? { is: "no", why: "not-understood" };
  };
  const ask = (question: Question) => send(write(question));

  const askWho = async () => {
    const answer = await ask({ do: "tell" });
    return answer.is === "here" ? answer : undefined;
  };

  // If he belongs to somebody, he only talks to the app once it has shown that this is them. If `asks` is still there
  // afterwards, he isn't theirs. Then only his button helps: it makes him forget everything, also his notes.
  const tell = async () => {
    const here = await askWho();
    if (!here?.asks) return here;
    const by = here.has.home ?? here.has.key;
    const fingerprint = knows.find((each) => markOf(each) === by);
    if (!fingerprint) return here;
    const text = encoder.encode(proofText(here.asks));
    await ask({ do: "prove", proof: await hmac(encoder.encode(fingerprint), text) });
    return askWho();
  };

  // He tries it at once, but only stays there after `give`.
  const join = async (name: string, password: string): Promise<Wifi | "too-late"> => {
    await ask({ do: "join", name, password });
    for (let waited = 0; waited < joinMs; waited += askAgainMs) {
      const { wifi } = (await askWho()) ?? {};
      if (wifi && wifi !== "joining") return wifi;
      await wait(askAgainMs);
    }
    return "too-late";
  };

  return {
    tell,
    networks: async () => {
      const answer = await ask({ do: "look" });
      return answer.is === "networks" ? answer.names : [];
    },
    join,
    // Tells him we're done so he switches Bluetooth off without changing his saved settings.
    leave: () =>
      ask({ do: "leave" }).then(
        () => undefined,
        () => undefined,
      ),
    // Gives him what he doesn't have yet. He changes over only once he has everything.
    give: async (
      { wifi, settings, parts }: Gift,
      onStep: (step: GiftStep) => void = () => undefined,
    ): Promise<GiftEnd> => {
      const before = await tell();
      if (!before) return failed("not-understood");
      if (before.asks) return failed("not-yours");
      if (wifi) {
        onStep("wifi");
        const how = await join(wifi.name, wifi.password);
        if (how !== "joined") return failed(how === "none" || how === "joining" ? "no-wifi" : how);
      }
      let { has } = before;
      // Undefined if he has it already.
      const hand = async (part: PartName, content: Uint8Array) => {
        const fingerprint = await sha256(content);
        if (has[part] === markOf(fingerprint)) return undefined;
        onStep(part);
        const isWanted = await ask({
          do: "take",
          part,
          bytes: content.length,
          sha256: fingerprint,
        });
        return isWanted.is === "ok" ? send(content) : isWanted;
      };
      // The package decides which of the old sign-ins still count, so they come last.
      const isSignIn = ({ part }: Gift["parts"][number]) => part.startsWith("sign-in ");
      for (const { part, content, older } of [
        ...parts.filter((each) => !isSignIn(each)),
        ...parts.filter(isSignIn),
      ]) {
        let answer = await hand(part, content);
        // Only then. Whatever else went wrong would go wrong again.
        if (older && answer?.is === "no" && answer.why === "not-understood")
          answer = await hand(part, older);
        if (answer?.is === "no") return failed(answer.why);
        if (answer && part === "package") has = (await askWho())?.has ?? {};
      }
      if (settings) await ask({ do: "settings", settings });
      onStep("keep");
      const answer = await ask({ do: "keep" });
      if (answer.is === "no") return failed(answer.why);
      // He switches Bluetooth off now, so he may be gone before his answer arrives.
      await ask({ do: "leave" }).catch(() => undefined);
      return { isKept: true };
    },
  };
};
