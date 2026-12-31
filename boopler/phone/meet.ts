import type { startRound } from "../../boop/pair.ts";
import { greeting } from "../../boop/pair.ts";
import { samplesOf, sparkleFor } from "../../boop/sound.ts";

/** A connection to a new one, over Bluetooth or to a stand-in. One request, one answer. */
export interface Connection {
  /** `session` is for the two messages before there is an encryption, and `home` for everything after that. It throws once he's gone. */
  ask(endpoint: "session" | "home", bytes: Uint8Array): Promise<Uint8Array>;
  /** He's gone, such as when he falls asleep after three minutes. It never comes if the phone has closed it. */
  gone: Promise<void>;
  close(): void;
}

/** What the phone's loudspeaker plays, until it's over. */
export type Play = (samples: Float32Array, rate: number) => Promise<void>;

/** He's connected, but hasn't heard the phone. */
export class Unheard extends Error {}

const rate = 48_000;
/** The first one is so faint that people hardly hear what's in it. If he hasn't heard it, the next one is stronger. */
const sounds = 3;
/** For so long after a sound, he may still say that he has heard it. */
const answersWithinMs = 1_200;
const askEveryMs = 120;

const nothing = new Uint8Array();

/**
 * The two agree on an encryption, and the phone plays its fingerprint until he has heard it. How that works is in `software/boop/`. After that,
 * somebody still has to say which picture looks like him.
 */
export async function meet(
  connection: Connection,
  round: ReturnType<typeof startRound>,
  play: Play,
  wait: (ms: number) => Promise<void>,
) {
  let { agree, offer } = await round.answerPromise(await connection.ask("session", greeting));
  let session = await agree(await connection.ask("session", offer));
  let exchange = async (message: Uint8Array) =>
    session.open(await connection.ask("home", await session.seal(message)));
  /** An empty message asks whether he has heard it. */
  let asks = async () => session.answered(await exchange(nothing));

  async function isHeard() {
    for (let time = 0; time < sounds; time += 1) {
      let said = await asks();
      if (said.is !== "waiting") return true;
      await play(
        samplesOf(session.fingerprint, session.play(), rate, sparkleFor(said.loud, time)),
        rate,
      );
      for (let waited = 0; waited < answersWithinMs; waited += askEveryMs) {
        if ((await asks()).is !== "waiting") return true;
        await wait(askEveryMs);
      }
    }
    return false;
  }
  if (!(await isHeard())) throw new Unheard("he hasn't heard the phone");

  return {
    /** Throws if it's another one, and then nobody gets anything. */
    looksLike: (quarters: number) => session.confirm(quarters),
    exchange,
  };
}
