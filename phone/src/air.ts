import { requireNativeModule } from "expo";

import { air } from "../../boopler/phone/air.ts";
import type { Connection } from "../../boopler/phone/meet.ts";
import type { PressProblem } from "../../boopler/phone/state.ts";
import { Trouble } from "../../boopler/phone/trouble.ts";

// The app's side of modules/boopler-air: Apple's sheet, Bluetooth, and the sound that he checks.
type BooplerAir = {
  // Resolves with the number of the connection, once somebody has tapped on him.
  readonly find: (addresses: typeof air) => Promise<number>;
  readonly stop: () => Promise<void>;
  readonly ask: (connection: number, endpoint: string, message: Uint8Array) => Promise<Uint8Array>;
  readonly close: (connection: number) => Promise<void>;
  readonly play: (wav: Uint8Array) => Promise<void>;
  readonly addListener: (
    event: "gone",
    listener: (event: { readonly connection: number }) => void,
  ) => { readonly remove: () => void };
};

const native = requireNativeModule<BooplerAir>("BooplerAir");

const problems: readonly string[] = [
  "closed",
  "nobody",
  "lost",
  "headphones",
  "failed",
  "no-bluetooth",
] satisfies readonly PressProblem[];
const troubleOf = (error: unknown) => {
  const { code = "" } = error as { readonly code?: string };
  return new Trouble(problems.includes(code) ? (code as PressProblem) : "failed");
};

const stop = () => void native.stop();

export const find = async (signal: AbortSignal): Promise<Connection> => {
  signal.addEventListener("abort", stop, { once: true });
  try {
    const connection = await native.find(air);
    const gone = new Promise<void>((resolve) => {
      const listening = native.addListener("gone", (event) => {
        if (event.connection !== connection) return;
        listening.remove();
        resolve();
      });
    });
    return {
      ask: async (endpoint, bytes) => {
        try {
          return await native.ask(connection, endpoint, bytes);
        } catch (error) {
          throw troubleOf(error);
        }
      },
      gone,
      close: () => void native.close(connection),
    };
  } catch (error) {
    throw troubleOf(error);
  } finally {
    signal.removeEventListener("abort", stop);
  }
};

const letters = (text: string) => Uint8Array.from(text, (letter) => letter.charCodeAt(0));

// The phone plays files, so the samples get the few bytes in front that make them one.
const wavOf = (samples: Float32Array, rate: number) => {
  const head = 44;
  const wav = new Uint8Array(head + samples.length * 2);
  const view = new DataView(wav.buffer);
  wav.set(letters("RIFF"), 0);
  view.setUint32(4, wav.length - 8, true);
  wav.set(letters("WAVEfmt "), 8);
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  wav.set(letters("data"), 36);
  view.setUint32(40, samples.length * 2, true);
  for (const [at, sample] of samples.entries())
    view.setInt16(head + at * 2, Math.round(Math.max(-1, Math.min(1, sample)) * 32_767), true);
  return wav;
};

export const play = async (samples: Float32Array, rate: number) => {
  try {
    await native.play(wavOf(samples, rate));
  } catch (error) {
    throw troubleOf(error);
  }
};
