import { existsSync } from "node:fs";
import { dirname, join } from "node:path";

import type { Judge } from "./ears.ts";
import { createRest } from "./rest.ts";
import type { Mouth } from "./types.ts";

// The small program beside ours that speaks for him, and that tells whether somebody is done (`program/`). It can use all cores without
// holding ours up. It's so quick to load that it only has to run while somebody talks to him. If it ever crashes, the next request
// starts it again.

export const speechProgramName = "boopler-speech";
/**
 * On Linux, it brings everything along that it needs. Otherwise it would only start on a system as new as the one that compiled it. Empty on
 * a Mac, where older systems are no problem.
 */
export const speechTarget =
  process.platform === "linux"
    ? `${process.arch === "arm64" ? "aarch64" : "x86_64"}-unknown-linux-musl`
    : "";
/** Beside the software, or built from this checkout with `program/build.ts`. */
export const findSpeechProgram = () =>
  [dirname(process.execPath), join(import.meta.dir, "program", "build", speechTarget, "release")]
    .map((folder) => join(folder, speechProgramName))
    .find((path) => existsSync(path));

export type SpeechProgramOptions = {
  readonly program: string;
  /** Where the model for his voice is. */
  readonly folder: string;
  /** The model that hears whether somebody is done. */
  readonly turns: string;
  /** What each voice is called, and where it is: one that lies in the program, such as "jonas", or the path of a `.safetensors` file. */
  readonly voices?: Readonly<Record<string, string>>;
  /** Fewer threads leave more of the computer to somebody else. */
  readonly threads?: number;
  readonly restAfterMs?: number;
};

type Told = { readonly bytes: Uint8Array } | { readonly failed: string };

/** Cuts what the program writes into messages: a number, a length, and so many bytes. */
const readMessages = async function* (stream: ReadableStream<Uint8Array>) {
  let held = new Uint8Array(0);
  for await (const bytes of stream) {
    const joined = new Uint8Array(held.length + bytes.length);
    joined.set(held);
    joined.set(bytes, held.length);
    held = joined;
    while (held.length >= 8) {
      const view = new DataView(held.buffer, held.byteOffset);
      const length = view.getInt32(4, true);
      const end = 8 + Math.max(0, length);
      if (held.length < end) break;
      yield { id: view.getUint32(0, true), length, bytes: held.slice(8, end) };
      held = held.slice(end);
    }
  }
};

// The last seconds are enough, and it takes no more.
const judgedSamples = 8 * 16_000;

export const createSpeechProgram = ({
  folder,
  program,
  restAfterMs,
  threads,
  turns,
  voices = { jonas: "jonas" },
}: SpeechProgramOptions): { readonly mouth: Mouth; readonly judge: Judge } => {
  const waiting = new Map<number, (told: Told) => void>();
  let last = 0;
  let running: { readonly send: (line: object) => void; readonly stop: () => void } | undefined;
  let ready: Promise<void> | undefined;

  const start = async () => {
    const child = Bun.spawn(
      [program, folder, turns, ...Object.entries(voices).map((one) => one.join("="))],
      {
        stdin: "pipe",
        stdout: "pipe",
        stderr: "ignore",
        env: { ...process.env, ...(threads ? { RAYON_NUM_THREADS: String(threads) } : {}) },
      },
    );
    const loaded = Promise.withResolvers<void>();
    const mine = {
      send: (line: object) => {
        void child.stdin.write(`${JSON.stringify(line)}\n`);
        void child.stdin.flush();
      },
      // It ends as soon as nobody holds the other end of its input.
      stop: () => void child.stdin.end(),
    };
    running = mine;
    void (async () => {
      for await (const { bytes, id, length } of readMessages(child.stdout)) {
        if (id === 0) loaded.resolve();
        else waiting.get(id)?.(length < 0 ? { failed: "it didn't work" } : { bytes });
      }
    })()
      .catch(() => undefined)
      .then(() => child.exited)
      .then(() => {
        loaded.reject(new Error("the speech program didn't start"));
        if (running !== mine) return;
        running = ready = undefined;
        for (const tell of waiting.values()) tell({ failed: "the speech program has ended" });
      });
    await loaded.promise;
  };
  const close = async () => {
    rest.cancel();
    running?.stop();
    running = ready = undefined;
    for (const tell of waiting.values()) tell({ failed: "the speech program was closed" });
  };
  const rest = createRest(close, restAfterMs);
  const warm = () => {
    rest.used();
    return (ready ??= start().catch((error: unknown) => {
      ready = undefined;
      throw error;
    }));
  };

  const mouth: Mouth = {
    warm,
    say: async function* ({ language, signal, text, voice = Object.keys(voices)[0] }) {
      await warm();
      if (signal.aborted) return;
      const id = (last += 1);
      const all: Told[] = [];
      let wake = Promise.withResolvers<void>();
      const tell = () => {
        wake.resolve();
        wake = Promise.withResolvers<void>();
      };
      waiting.set(id, (told) => {
        all.push(told);
        tell();
      });
      signal.addEventListener("abort", tell, { once: true });
      let isOver = false;
      running?.send({ id, language, text, voice });
      try {
        while (!signal.aborted) {
          const told = all.shift();
          if (told === undefined) {
            await wake.promise;
            continue;
          }
          isOver = "failed" in told || told.bytes.length === 0;
          if ("failed" in told) throw new Error(told.failed);
          if (isOver) return;
          yield new Int16Array(told.bytes.buffer);
        }
      } finally {
        signal.removeEventListener("abort", tell);
        waiting.delete(id);
        if (!isOver) running?.send({ stop: id });
        rest.used();
      }
    },
    close,
  };

  const judge: Judge = async (sound) => {
    await warm();
    const id = (last += 1);
    const answer = Promise.withResolvers<number>();
    waiting.set(id, (told) =>
      // Without an answer, nobody knows. Then it only takes a bit longer.
      answer.resolve("failed" in told ? 0.5 : new DataView(told.bytes.buffer).getFloat32(0, true)),
    );
    const part = sound.subarray(-judgedSamples);
    running?.send({
      id,
      sound: Buffer.from(part.buffer, part.byteOffset, part.byteLength).toString("base64"),
    });
    return answer.promise.finally(() => waiting.delete(id));
  };

  return { mouth, judge };
};
