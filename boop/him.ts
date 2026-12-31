import { agreeOn, join, type Lock, makeKey, makeLock, random, tagBytes } from "./crypto.ts";
import { countNow, hash, numberOf, pressesOf } from "./pair.ts";

// His half of the agreement, for whoever plays him: the practice in the phone's app, and a computer without a Boopler. The real one has it in
// chip/pair.c, chip/security.c and chip/press.c, with the same rules and the same names. try/chip.ts tries both in the same way.
export type HisDeps = {
  // A session has its encryption now. Begin to listen for its sound.
  readonly began: (session: number, fingerprint: Uint8Array) => void;
  // Somebody has clicked on all five pictures. Forget every press from before, and count from now on.
  readonly countNow: (session: number) => void;
  // It's over, for whatever reason.
  readonly ended: (session: number) => void;
};

// One connection. Whatever he refuses throws.
export type HisSide = {
  // The two messages before there is an encryption.
  readonly agree: (bytes: Uint8Array) => Promise<Uint8Array>;
  readonly open: (bytes: Uint8Array) => Promise<Uint8Array>;
  readonly seal: (bytes: Uint8Array) => Promise<Uint8Array>;
  readonly close: () => void;
};

const agreementsPerPress = 3;

type Step =
  | { readonly is: "nothing-yet" }
  // He's calculating. Whatever comes in between is refused, because two sessions from the same keys would use the same numbers.
  | { readonly is: "busy" }
  | { readonly is: "promised"; readonly privateKey: CryptoKey; readonly shown: Uint8Array }
  | { readonly is: "agreed"; readonly lock: Lock; readonly number: number };

export const createHim = (deps: HisDeps) => {
  let agreementsLeft = 0;
  let sessions = 0;
  // 0 means none.
  let current = 0;
  let trusted = 0;

  const connect = (): HisSide => {
    let step: Step = { is: "nothing-yet" };
    let received = 0;
    let sent = 0;
    let isCounting = false;

    const forget = () => {
      const before = step;
      step = { is: "nothing-yet" };
      if (before.is !== "agreed") return;
      if (current === before.number) current = 0;
      deps.ended(before.number);
    };
    const refuse = (why: string): never => {
      forget();
      throw new Error(why);
    };
    const running = () => {
      if (step.is !== "agreed" || step.number !== current) throw new Error("there's no session");
      return step;
    };

    // Somebody may have hung up while he was calculating.
    const stillBusy = () => {
      if (step.is !== "busy") throw new Error("he's gone");
    };

    const promise = async () => {
      step = { is: "busy" };
      const { publicKey, privateKey } = await makeKey();
      const shown = join(publicKey, random(16));
      const promised = await hash("boopler promise", shown);
      stillBusy();
      step = { is: "promised", privateKey, shown };
      return promised;
    };
    const agree = async (privateKey: CryptoKey, shown: Uint8Array, offer: Uint8Array) => {
      step = { is: "busy" };
      const secret = await agreeOn(privateKey, offer.subarray(0, 32)).catch(() =>
        refuse("everybody would know the secret with this key"),
      );
      const lock = await makeLock(await hash("boopler session", secret, shown, offer));
      const fingerprint = await hash("boopler fingerprint", shown, offer);
      stillBusy();
      sessions += 1;
      current = sessions;
      step = { is: "agreed", lock, number: current };
      deps.began(current, fingerprint);
      return shown;
    };

    return {
      agree: async (bytes) => {
        const isGreeting = step.is === "nothing-yet" && bytes.length === 1;
        if (!isGreeting && (step.is !== "promised" || bytes.length !== 48))
          throw new Error("he didn't ask for that");
        if (agreementsLeft === 0) throw new Error("somebody has to press him first");
        if (step.is !== "promised") return promise();
        agreementsLeft -= 1;
        return agree(step.privateKey, step.shown, bytes);
      },
      open: async (bytes) => {
        const { lock, number } = running();
        if (bytes.length < tagBytes) throw new Error("this message is too short");
        const iv = numberOf(false, received);
        received += 1;
        const message = await lock.open(iv, bytes).catch(() => undefined);
        running();
        if (!message) return refuse("somebody has changed this message");
        if (number === trusted || message.length === 0) return message;
        if (message.length !== 1 || message[0] !== countNow[0])
          return refuse("he hasn't heard the sound yet");
        // Only the first one. Somebody in the middle could otherwise send it again and again, and nobody would run out of tries.
        if (!isCounting) deps.countNow(number);
        isCounting = true;
        return new Uint8Array();
      },
      seal: async (bytes) => {
        const { lock } = running();
        const iv = numberOf(true, sent);
        sent += 1;
        return lock.close(iv, bytes);
      },
      close: forget,
    };
  };

  return {
    // Somebody has pressed him while he's new.
    pressed: () => {
      agreementsLeft = agreementsPerPress;
    },
    // He has heard the sound of this session, or was pressed as often as only the right page can say.
    trust: (session: number) => {
      if (session !== 0 && session === current) trusted = session;
    },
    // He has heard a sound for somebody else, or was pressed wrong three times. Then he talks to nobody before the next press.
    doubt: (session: number) => {
      if (session === 0 || session !== current) return;
      current = 0;
      agreementsLeft = 0;
    },
    // He only ever has one connection.
    connect,
  };
};

const fewest = 3;
const tries = 3;

// How often he was pressed, for the way without a sound. Tell it each time once nobody has pressed him for a second.
export const createCounter = (fingerprint: Uint8Array) => {
  let wrong = 0;
  return (count: number): "right" | "nothing" | "over" => {
    if (count === pressesOf(fingerprint)) return "right";
    // Once or twice is only impatience.
    if (count < fewest) return "nothing";
    wrong += 1;
    return wrong < tries ? "nothing" : "over";
  };
};
