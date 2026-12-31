import { readdir } from "node:fs/promises";
import { basename, join } from "node:path";

import { assetDir } from "../../shared/assets.ts";
import { sha256Hex } from "../../shared/desktop.ts";
import { inputFormat } from "../../shared/protocol.ts";
import { durationMs, parsePcmWav } from "../../shared/wav.ts";
import type { AudioTurnProvider, AudioTurnResult, ProviderFailure } from "./provider.ts";

export const fixturesDir = assetDir(import.meta.dir, "fixtures");

type EventType = "session.created" | "response.output_audio" | "response.done" | "error" | "close";

type ScriptEvent = {
  readonly afterMs: number;
  readonly type: EventType;
  readonly audio?: string;
  readonly code?: string;
};

export type ProviderScript = {
  readonly name: string;
  readonly description: string;
  readonly connect: { readonly afterMs: number; readonly refuse?: ProviderFailure };
  readonly events: readonly ScriptEvent[];
  readonly ignoresCancel: boolean;
};

type Answer = { readonly id: string; readonly bytes: Uint8Array; readonly durationMs: number };

const eventTypes = new Set<string>([
  "session.created",
  "response.output_audio",
  "response.done",
  "error",
  "close",
]);
const refusals = new Set<string>(["unavailable", "key-rejected"]);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const milliseconds = (value: unknown, label: string) => {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > 60_000)
    throw new Error(`${label} must be whole milliseconds from 0 to 60000`);
  return value;
};

const parseEvent = (value: unknown, label: string): ScriptEvent => {
  if (!isRecord(value) || typeof value.type !== "string" || !eventTypes.has(value.type))
    throw new Error(`${label}.type is one of ${[...eventTypes].join(", ")}`);
  return {
    afterMs: milliseconds(value.afterMs, `${label}.afterMs`),
    type: value.type as EventType,
    ...(typeof value.audio === "string" ? { audio: value.audio } : {}),
    ...(typeof value.code === "string" ? { code: value.code } : {}),
  };
};

export const parseScript = (name: string, value: unknown): ProviderScript => {
  if (!isRecord(value) || !isRecord(value.connect) || !Array.isArray(value.events))
    throw new Error(`provider fixture ${name} needs connect and events`);
  const refuse = value.connect.refuse;
  if (refuse !== undefined && (typeof refuse !== "string" || !refusals.has(refuse)))
    throw new Error(`provider fixture ${name}: connect.refuse is unavailable or key-rejected`);
  return {
    name,
    description: typeof value.description === "string" ? value.description : "",
    connect: {
      afterMs: milliseconds(value.connect.afterMs, `${name}.connect.afterMs`),
      ...(refuse === undefined ? {} : { refuse: refuse as ProviderFailure }),
    },
    events: value.events.map((event, index) => parseEvent(event, `${name}.events[${index}]`)),
    ignoresCancel: value.ignoresCancel === true,
  };
};

const checkAnswer = (bytes: Uint8Array, entry: Record<string, unknown>): Answer => {
  const id = String(entry.id);
  if (sha256Hex(bytes) !== entry.sha256) throw new Error(`answer ${id}: SHA-256 doesn't match`);
  const parsed = parsePcmWav(bytes);
  if (!parsed.ok) throw new Error(`answer ${id}: ${parsed.error}`);
  const { wav } = parsed;
  if (wav.sampleRate !== inputFormat.sampleRate || wav.channels !== 1)
    throw new Error(`answer ${id}: expected mono ${inputFormat.sampleRate} Hz`);
  const length = Math.round(durationMs(wav));
  if (length < 300 || length > 20_000) throw new Error(`answer ${id}: 0.3 to 20 s of audio`);
  return { id, bytes, durationMs: length };
};

export const loadAnswers = async (dir = fixturesDir) => {
  const manifest: unknown = await Bun.file(join(dir, "answers.json")).json();
  if (!isRecord(manifest) || !Array.isArray(manifest.answers))
    throw new Error("answers.json needs an answers list");
  const answers = await Promise.all(
    manifest.answers
      .filter(isRecord)
      .map(async (entry) =>
        checkAnswer(
          new Uint8Array(await Bun.file(join(dir, basename(String(entry.file)))).arrayBuffer()),
          entry,
        ),
      ),
  );
  return new Map(answers.map((answer) => [answer.id, answer]));
};

export const providerFixtureNames = async (dir = fixturesDir) =>
  (await readdir(join(dir, "provider")))
    .filter((file) => file.endsWith(".json"))
    .map((file) => file.slice(0, -".json".length))
    .toSorted();

export const loadScripts = async (
  names: readonly string[],
  answers: ReadonlyMap<string, Answer>,
  dir = fixturesDir,
) => {
  const known = new Set(await providerFixtureNames(dir));
  return Promise.all(
    names.map(async (name) => {
      if (!known.has(name))
        throw new Error(`no provider fixture ${name}; choose from ${[...known].join(", ")}`);
      const script = parseScript(
        name,
        await Bun.file(join(dir, "provider", `${name}.json`)).json(),
      );
      for (const event of script.events) {
        if (event.audio !== undefined && !answers.has(event.audio))
          throw new Error(`provider fixture ${name} names unknown answer ${event.audio}`);
      }
      return script;
    }),
  );
};

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal?.aborted) return resolve();
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => (clearTimeout(timer), resolve()), { once: true });
  });

const errorFailure = (code: string | undefined): ProviderFailure => {
  if (code === "invalid_api_key") return "key-rejected";
  if (code === "insufficient_quota") return "usage-exhausted";
  return "unavailable";
};

export const createSimulatedProvider = ({
  scripts,
  answers,
  now,
}: {
  readonly scripts: readonly ProviderScript[];
  readonly answers: ReadonlyMap<string, Answer>;
  readonly now: () => number;
}): AudioTurnProvider => {
  let connections = 0;

  return {
    name: "simulated",
    answer: (_question, signal, note) => {
      connections += 1;
      const connection = connections;
      const script = scripts[Math.min(connection, scripts.length) - 1];
      if (!script) throw new Error("the simulated provider has no fixture");
      const opened = now();
      const since = () => Math.round(now() - opened);
      note("provider-connect", { connection, fixture: script.name });

      const consume = async (): Promise<AudioTurnResult> => {
        await sleep(script.connect.afterMs, signal);
        if (signal.aborted) return { kind: "cancelled", connection };
        if (script.connect.refuse)
          return { kind: "failed", failure: script.connect.refuse, connection };
        const connectMs = since();
        note("provider-connected", { connection, connectMs });
        let audio: Uint8Array | undefined;
        for (const event of script.events) {
          await sleep(event.afterMs, script.ignoresCancel ? undefined : signal);
          if (signal.aborted) {
            if (!script.ignoresCancel) return { kind: "cancelled", connection };
            note("provider-late-dropped", { connection, providerEvent: event.type, atMs: since() });
            continue;
          }
          if (event.type === "error")
            return { kind: "failed", failure: errorFailure(event.code), connection };
          if (event.type === "close") return { kind: "failed", failure: "unavailable", connection };
          if (event.type === "response.output_audio" && event.audio !== undefined)
            audio = answers.get(event.audio)?.bytes.slice();
          if (event.type === "response.done") {
            return audio
              ? { kind: "answer", wav: audio, connection, connectMs, answerMs: since() }
              : { kind: "failed", failure: "unavailable", connection };
          }
        }
        return signal.aborted
          ? { kind: "cancelled", connection }
          : { kind: "failed", failure: "unavailable", connection };
      };

      const { promise, resolve } = Promise.withResolvers<AudioTurnResult>();
      const onAbort = () => resolve({ kind: "cancelled", connection });
      if (signal.aborted) onAbort();
      signal.addEventListener("abort", onAbort, { once: true });
      void consume().then(resolve, () =>
        resolve({ kind: "failed", failure: "unavailable", connection }),
      );
      return promise.finally(() => signal.removeEventListener("abort", onAbort));
    },
  };
};
