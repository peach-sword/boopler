import {
  agreeOn,
  type Bytes,
  join,
  type Lock,
  makeKey,
  makeLock,
  random,
  sha256,
  tagBytes,
} from "./crypto.ts";
import { litQuartersOf, type Picture, picturesOf } from "./ring.ts";
import { versions } from "./sound.ts";

// The computer's half of setting up a new Boopler over Bluetooth. His half is in chip/pair.c and chip/security.c. The two agree on an
// encryption, and the computer plays its fingerprint (sound.ts). He only trusts the computer once he has heard that. The computer only trusts him
// once he has said what he heard, and somebody has seen him answer.
//
// The phone's app uses this file, too.
const encoder = new TextEncoder();
// Each hash begins with its own name, so none can be taken for another one.
export const hash = (name: string, ...parts: readonly Uint8Array[]) =>
  sha256(join(encoder.encode(name), ...parts));

// Every message has a number and a direction. So none can be sent twice, left out, or turned around.
export const numberOf = (isHis: boolean, count: number): Bytes => {
  const iv = new Uint8Array(12);
  iv[0] = isHis ? 1 : 0;
  new DataView(iv.buffer).setUint32(8, count);
  return iv;
};

// What he says when the computer asks him with an empty message. It takes two bytes:
//   0 and how loud it is around him: he hasn't heard his sound yet,
//   1 and a version: he has heard this one,
//   2 and a number: somebody has pressed him so often, after his pictures.
export type Answer =
  | { readonly is: "waiting"; readonly loud: number }
  | { readonly is: "heard" | "pressed" };

export type Session = {
  // No secret. Whoever hears it can't do anything with it.
  readonly fingerprint: Uint8Array;
  // Picks the version of the sound that gets played now. Only whoever plays it may know it.
  readonly play: () => number;
  // His answer to the question. Whoever isn't in the room can only guess which version it was, and a wrong guess ends this session and the round.
  readonly answered: (answer: Uint8Array) => Answer;
  // He has heard his sound, and somebody has clicked on how much of his ring is lit, from 1 to 4 quarters. If somebody is in the middle, the
  // computer has played the sound of another session, and he stays dark. This click only passes on that he has heard his own. There are four
  // pictures because people would click a plain yes without looking. A wrong click ends this session and the round.
  readonly confirm: (quarters: number) => void;
  // The way without a sound. His ring shows five pictures one after the other, again and again, and somebody clicks on what they see. This takes all
  // five in their order. Send him the message, so he begins to count, and then show how often to press him. He knows that number, too, and only trusts
  // this computer once he was pressed so often. So nobody may see it before. A wrong picture ends this session and the round.
  readonly confirmRow: (row: readonly Picture[]) => Promise<{
    readonly message: Uint8Array;
    readonly often: number;
  }>;
  // Before he has proven that it's him, only an empty message goes out: the question. The proof is his sound and a click on what he shows, or all
  // five pictures and then as many presses as confirmRow() has said.
  readonly seal: (message: Uint8Array) => Promise<Uint8Array>;
  // Throws if somebody has changed something, and the session is over.
  readonly open: (message: Uint8Array) => Promise<Uint8Array>;
};

// He counts from this message on.
export const countNow = Uint8Array.of(2);
// From 3 to 6 times. People press once or twice out of impatience, and that must never be right.
export const pressesOf = (fingerprint: Uint8Array) => 3 + ((fingerprint[30] ?? 0) & 3);

const createSession = (lock: Lock, fingerprint: Uint8Array, endRound: () => void): Session => {
  let sent = 0;
  let received = 0;
  let played: number | undefined;
  const proven = { heard: false, seen: false, row: false, pressed: false };
  let isOver = false;
  const end = (why: string): never => {
    isOver = true;
    throw new Error(why);
  };
  const endAll = (why: string): never => {
    endRound();
    return end(why);
  };
  const check = () => (isOver ? end("this session is over") : undefined);
  // Each message takes its number before it waits for anything, so no two ever get the same one.
  const encrypt = (message: Uint8Array) => {
    const iv = numberOf(false, sent);
    sent += 1;
    return lock.close(iv, message);
  };
  return {
    fingerprint,
    play: () => {
      check();
      // 256 is a multiple of the versions, so each of them is as likely as the others.
      played = (random(1)[0] ?? 0) % versions;
      return played;
    },
    answered: (answer) => {
      check();
      const [what = 3, value = 0] = answer;
      if (answer.length !== 2 || what > 2) return endAll("he never says that");
      if (what === 0) return { is: "waiting", loud: value };
      if (what === 1 && value !== played) return endAll("he hasn't heard this one");
      if (what === 2 && !proven.row) return endAll("nobody has said yet what he shows");
      if (what === 2 && value !== pressesOf(fingerprint))
        return endAll("nobody asked for that many");
      const is = what === 1 ? "heard" : "pressed";
      proven[is] = true;
      return { is };
    },
    confirm: (quarters) => {
      check();
      if (!proven.heard) end("he hasn't said what he heard");
      if (quarters !== litQuartersOf(fingerprint)) endAll("he shows something else");
      proven.seen = true;
    },
    confirmRow: async (row) => {
      check();
      const hisRow = picturesOf(fingerprint);
      const isHis =
        row.length === hisRow.length &&
        hisRow.every(
          ({ quarters, isWhite }, at) =>
            row[at]?.quarters === quarters && row[at]?.isWhite === isWhite,
        );
      if (!isHis) endAll("he shows something else");
      proven.row = true;
      return { message: await encrypt(countNow), often: pressesOf(fingerprint) };
    },
    seal: async (message) => {
      check();
      const isHim = (proven.heard && proven.seen) || (proven.row && proven.pressed);
      if (!isHim && message.length > 0) end("he hasn't proven yet that it's him");
      return encrypt(message);
    },
    open: async (message) => {
      check();
      if (message.length < tagBytes) return end("this message is too short");
      const iv = numberOf(true, received);
      received += 1;
      const opened = await lock.open(iv, message).catch(() => undefined);
      if (!opened) return end("somebody has changed this message");
      // Another one may have ended it in the meantime.
      check();
      return opened;
    },
  };
};

// The first thing that the computer sends. He answers with his promise.
export const greeting = Uint8Array.of(1);

// Call it with his promise, send the offer, and give his answer to agree(). That works once, because a second session from the same keys would
// use the same numbers again.
const answerPromise = async (promise: Uint8Array, endRound: () => void) => {
  const { publicKey: key, privateKey } = await makeKey();
  const nonce = random(16);
  let isUsed = false;
  return {
    offer: join(key, nonce),
    agree: async (answer: Uint8Array): Promise<Session> => {
      if (isUsed) throw new Error("this offer has been used already");
      isUsed = true;
      if (answer.length !== 48) throw new Error("his answer has the wrong length");
      const kept = await hash("boopler promise", answer);
      if (promise.length !== kept.length || !kept.every((byte, at) => byte === promise[at]))
        throw new Error("this isn't the key that he promised");
      const secret = await agreeOn(privateKey, answer.subarray(0, 32));
      return createSession(
        await makeLock(await hash("boopler session", secret, answer, key, nonce)),
        await hash("boopler fingerprint", answer, key, nonce),
        endRound,
      );
    },
  };
};

// One click on "Add a Boopler". It's good for three offers. Whoever has one knows the fingerprint, and could otherwise leave and come back in
// silence until two of them are close enough. He has the same limit for each press.
export const startRound = () => {
  let left = 3;
  return {
    // Whether there's still an offer left, or it needs a new click.
    isOpen: () => left > 0,
    answerPromise: async (promise: Uint8Array) => {
      if (left === 0) throw new Error("this needs a new click");
      left -= 1;
      return answerPromise(promise, () => {
        left = 0;
      });
    },
  };
};
