import { hmac, random, sha256 } from "../../../boop/crypto.ts";
import { hear } from "../../../boop/ear.ts";
import { createCounter, createHim, type HisSide } from "../../../boop/him.ts";
import { litQuartersOf, picturesOf, type Picture } from "../../../boop/ring.ts";
import type { Wifi } from "../../../shared/alone/handover.ts";
import { placesIn } from "../../../shared/alone/package.ts";
import { createTaker, type TakerDeps } from "../../../shared/alone/take.ts";
import type { BatteryNow } from "../../../shared/v3-words.ts";
import { toHex } from "../hex.ts";

// A new Boopler without a computer, from the first press until he has everything: what he does in the setup proposal under "What he does". He has no
// radio and no microphone of his own. Whoever uses him brings that, so a page in a browser can play him, too.

// What his ring shows.
export type Look =
  | { readonly shows: "nothing" }
  // Peach, running around.
  | { readonly shows: "connecting" }
  // Somebody holds him: peach, and more or less of his ring, from 0 to 1.
  | { readonly shows: "holding"; readonly full: number }
  // He has heard his sound: as many quarters in his color.
  | { readonly shows: "part"; readonly quarters: number }
  // He hasn't heard anything, so he shows five of these, one after the other.
  | ({ readonly shows: "picture" } & Picture)
  // His color once around: he's at home.
  | { readonly shows: "home" }
  // Somebody talks to him.
  | { readonly shows: "listening" }
  // Conversation ended at <= 5% battery (not charging): 3 brief red blinks, then off.
  | { readonly shows: "low-battery" }
  // Somebody else's sound. He talks to nobody before the next press.
  | { readonly shows: "doubt" };

// What he keeps. The page has a small one (`memory.ts`), and the stand-in in the terminal has one with notes.
export type HisMemory = {
  readonly store: TakerDeps["store"];
  // Undefined until he's in a Wi-Fi.
  readonly wifi: () => unknown;
  // Undefined until he has everything he needs for a conversation.
  readonly home: () => unknown;
  readonly forget: () => void;
};

export type NewOneDeps = {
  readonly number: string;
  readonly memory: HisMemory;
  readonly networks: () => Promise<readonly string[]>;
  readonly join: (name: string, password: string) => Promise<Exclude<Wifi, "none" | "joining">>;
  readonly reachesOpenAi: () => Promise<boolean>;
  readonly onLook: (look: Look) => void;
  readonly onSound: (kind: "answer" | "failure") => void;
  // Somebody has pressed him, and he has everything he needs for a conversation.
  readonly onTalk: () => void;
  // Somebody holds him, so a conversation that the press has begun is over.
  readonly onHush: () => void;
  // How full his battery is right now, if he can measure it.
  readonly battery?: () => BatteryNow | undefined;
  // Only for one with a microphone: from now on he listens to the room, for the sound of this session. The one on the page gets the sound itself.
  readonly ear?: {
    readonly listen: (fingerprint: Uint8Array) => void;
    readonly deaf: () => void;
    readonly loud: () => number;
  };
};

// Over Bluetooth, Espressif's protocomm has an endpoint for each of the two. One request, one answer, and an error ends the connection.
export type Endpoint = "session" | "home";
export type HisConnection = {
  readonly ask: (endpoint: Endpoint, bytes: Uint8Array) => Promise<Uint8Array>;
  readonly close: () => void;
};

export const newOneTimes = {
  awakeMs: 3 * 60_000,
  // After that, he shows his pictures.
  soundMs: 10_000,
  pictureMs: 1_400,
  // Nobody has pressed him for so long, so that was all.
  pauseMs: 1_000,
  // His color goes once around.
  homeMs: 1_600,
  doubtMs: 2_400,
  // From then on it isn't a press any more, and his ring fills up or empties.
  holdMs: 1_000,
  fillMs: 3_000,
} as const;
const lights = 15;

export const createNewOne = (deps: NewOneDeps) => {
  const { memory } = deps;
  let isAwake = false;
  let sleep: ReturnType<typeof setTimeout> | undefined;
  let show: ReturnType<typeof setTimeout> | undefined;
  let session = 0;
  let fingerprint = new Uint8Array(32);
  let heard: number | undefined;
  let pressed: number | undefined;
  let count: ReturnType<typeof createCounter> | undefined;
  let presses = 0;
  let pause: ReturnType<typeof setTimeout> | undefined;
  let connection: { side: HisSide; end: () => void } | undefined;
  let holding: ReturnType<typeof setTimeout> | undefined;
  // Somebody has held him until his ring was full, and he's awake because of that. Whoever holds him again empties it.
  let isOpenForChanges = false;
  let isHolding = false;
  let isFull = false;

  const look = (next: Look, afterMs = 0, then?: () => void) => {
    clearTimeout(show);
    deps.onLook(next);
    if (then) show = setTimeout(then, afterMs);
  };
  const showPictures = (at = 0) => {
    const all = picturesOf(fingerprint);
    const picture = all[at % all.length];
    if (picture)
      look({ shows: "picture", ...picture }, newOneTimes.pictureMs, () => showPictures(at + 1));
  };

  const him = createHim({
    began: (number, its) => {
      [session, fingerprint, heard, pressed, count] = [
        number,
        Uint8Array.from(its),
        undefined,
        undefined,
        undefined,
      ];
      look({ shows: "connecting" }, newOneTimes.soundMs, () => showPictures());
      deps.ear?.listen(fingerprint);
    },
    countNow: () => {
      count = createCounter(fingerprint);
      presses = 0;
    },
    ended: () => {
      deps.ear?.deaf();
      session = 0;
      clearTimeout(pause);
      if (isAwake) look({ shows: "connecting" });
    },
  });

  const fallAsleep = (next: Look = { shows: "nothing" }, afterMs = 0) => {
    isAwake = false;
    isOpenForChanges = false;
    clearTimeout(sleep);
    clearTimeout(pause);
    connection?.end();
    if (next.shows === "nothing") return look(next);
    return look(next, afterMs, () => look({ shows: "nothing" }));
  };
  const stayAwake = () => {
    isAwake = true;
    clearTimeout(sleep);
    sleep = setTimeout(() => {
      // Whoever has everything already doesn't miss anything.
      if (memory.home() === undefined) deps.onSound("failure");
      fallAsleep();
    }, newOneTimes.awakeMs);
  };
  const doubt = () => {
    him.doubt(session);
    fallAsleep({ shows: "doubt" }, newOneTimes.doubtMs);
  };

  const decide = () => {
    const result = count?.(presses);
    const often = presses;
    presses = 0;
    if (result === "over") return doubt();
    if (result !== "right") return undefined;
    pressed = often;
    him.trust(session);
    return look({ shows: "connecting" });
  };

  const taker = () =>
    createTaker({
      number: deps.number,
      model: "stand-in",
      sha256: async (bytes) => toHex(await sha256(bytes)),
      hmac: async (key, text) => toHex(await hmac(key, text)),
      freshNumber: () => toHex(random(16)),
      wifi: {
        networks: deps.networks,
        join: (name, password) => {
          // Somebody has clicked on the right picture.
          look({ shows: "connecting" });
          return deps.join(name, password);
        },
        isJoined: () => memory.wifi() !== undefined,
      },
      reachesOpenAi: deps.reachesOpenAi,
      placesIn,
      store: memory.store,
      ...(deps.battery ? { battery: deps.battery } : {}),
      leave: () => {
        const isAtHome = memory.home() !== undefined;
        // His answer still has to go out.
        setTimeout(() => fallAsleep({ shows: isAtHome ? "home" : "nothing" }, newOneTimes.homeMs));
      },
    });

  // What he says to an empty message: whether he has heard his sound.
  const say = () =>
    pressed !== undefined
      ? Uint8Array.of(2, pressed)
      : heard !== undefined
        ? Uint8Array.of(1, heard)
        : // Without an ear, it's as quiet as in a living room.
          Uint8Array.of(0, deps.ear?.loud() ?? 40);

  const hearHis = (version: number) => {
    if (session === 0) return;
    const isFirst = heard === undefined;
    heard = version;
    him.trust(session);
    if (!isFirst) return;
    deps.onSound("answer");
    look({ shows: "part", quarters: litQuartersOf(fingerprint) });
  };
  const hearStrange = () => {
    if (session !== 0) doubt();
  };

  // For three minutes, a phone or a computer nearby can find him.
  const listen = () => {
    him.pressed();
    stayAwake();
    look({ shows: "connecting" });
  };
  const press = () => {
    if (count) {
      presses += 1;
      clearTimeout(pause);
      pause = setTimeout(decide, newOneTimes.pauseMs);
      return;
    }
    if (session !== 0) return;
    if (memory.home() === undefined) return listen();
    // A short press also ends the time in which somebody can change him.
    if (isAwake) return fallAsleep();
    deps.onTalk();
  };

  // One light after the other.
  const fill = (isEmptying: boolean, done: number, then: () => void) => {
    look({ shows: "holding", full: (isEmptying ? lights - done : done) / lights });
    if (done === lights) return then();
    holding = setTimeout(() => fill(isEmptying, done + 1, then), newOneTimes.fillMs / lights);
  };
  const beginToHold = (isEmptying: boolean) => {
    isHolding = true;
    deps.onHush();
    fallAsleep();
    fill(isEmptying, 0, () => {
      isHolding = false;
      if (!isEmptying) {
        isFull = true;
        return;
      }
      memory.forget();
      listen();
    });
  };

  return {
    isAwake: () => isAwake,
    press,
    // Somebody puts a finger on him. That counts as a press at once, and only later as holding.
    down: () => {
      isFull = false;
      // The press ends the time in which one can change him. But if it becomes a hold, it counts as the second one.
      const isSecond = isOpenForChanges;
      press();
      clearTimeout(holding);
      holding = setTimeout(() => beginToHold(isSecond), newOneTimes.holdMs);
    },
    up: () => {
      clearTimeout(holding);
      if (isFull) {
        listen();
        isOpenForChanges = true;
        isFull = false;
      }
      // They let go before it was full, or before it was empty.
      if (isHolding) look({ shows: "nothing" });
      isHolding = false;
    },
    // His three minutes are over, or his battery is empty.
    sleep: () => fallAsleep(),
    // Somebody plays a sound near him.
    hear: (samples: Float32Array, rate: number) => {
      if (session === 0) return;
      const what = hear(samples, rate, fingerprint);
      if (what === "strange") hearStrange();
      if (typeof what !== "string") hearHis(what.version);
    },
    // What an ear of its own has heard.
    hearHis,
    hearStrange,
    // Undefined while he sleeps, because nobody can see him then.
    connect: (onClosed: () => void = () => undefined): HisConnection | undefined => {
      if (!isAwake) return undefined;
      connection?.end();
      const side = him.connect();
      const his = taker();
      let isOpen = true;
      const end = () => {
        if (!isOpen) return;
        isOpen = false;
        connection = undefined;
        side.close();
        onClosed();
      };
      connection = { side, end };
      return {
        ask: async (endpoint, bytes) => {
          if (!isOpen) throw new Error("he's gone");
          try {
            if (endpoint === "session") return await side.agree(bytes);
            const message = await side.open(bytes);
            const answer = message.length === 0 ? say() : await his.answer(message);
            return await side.seal(answer);
          } catch (error) {
            end();
            throw error;
          }
        },
        close: end,
      };
    },
  };
};
export type NewOne = ReturnType<typeof createNewOne>;
