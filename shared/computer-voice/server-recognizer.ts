import type { LlamaServer } from "../models/llama-server.ts";
import { encodePcmWav } from "../wav.ts";
import type { Recognizer } from "./ears.ts";
import { createRest } from "./rest.ts";

// The recognizer runs in llama.cpp's server, a small program beside ours. It can use the graphics chip of almost every computer, and if it
// ever crashes, he goes on.

export type RecognizerServer = Pick<LlamaServer, "request" | "ended" | "stop">;

export const createServerRecognizer = ({
  start,
  language,
  restAfterMs,
}: {
  readonly start: () => Promise<RecognizerServer>;
  /** What people speak, if that's certain. Otherwise the recognizer finds out by itself. */
  readonly language?: string;
  readonly restAfterMs?: number;
}): Recognizer => {
  let server: Promise<RecognizerServer> | undefined;
  const forget = () => {
    server = undefined;
  };
  const close = async () => {
    rest.cancel();
    const mine = server;
    server = undefined;
    await mine?.then(({ stop }) => stop()).catch(() => undefined);
  };
  const rest = createRest(close, restAfterMs);
  const warm = () => {
    rest.used();
    if (server) return server;
    const mine = start();
    server = mine;
    // Once it has ended, the next request starts a new one.
    void mine.then(({ ended }) => ended).then(forget, forget);
    return mine;
  };
  return {
    warm: async () => void (await warm()),
    write: async (sound, signal) => {
      const { request } = await warm();
      const form = new FormData();
      form.set(
        "file",
        new Blob([encodePcmWav({ sampleRate: 16_000, channels: 1, samples: sound })]),
        "speech.wav",
      );
      form.set("response_format", "json");
      // Otherwise it picks some words at random, and the same sentence comes out differently each time.
      form.set("temperature", "0");
      if (language !== undefined) form.set("language", language);
      const response = await request("/v1/audio/transcriptions", {
        method: "POST",
        body: form,
        signal,
      });
      if (!response.ok) throw new Error(`the recognizer answered ${response.status}`);
      const { text } = (await response.json()) as { readonly text?: unknown };
      return typeof text === "string" ? text : "";
    },
    close,
  };
};
