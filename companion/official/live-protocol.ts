import {
  delegatedWork,
  liveEagerness,
  liveModel,
  liveSampleRate,
  liveWords,
} from "../../shared/live-words.ts";
import { startupLimits, startupTokens, type StartupItem } from "../../shared/memory/startup.ts";
import { abilitiesOf, placeForVoice, type Ability, type Place } from "../../shared/v3-words.ts";
import type { SessionProvider } from "./usage-store.ts";

export {
  liveEagerness,
  liveModel,
  liveSampleRate,
  ownInstructions,
} from "../../shared/live-words.ts";

// GPT-Live 1.2 on its primary WebSocket: what Boopler asks for at the start, and what the answer
// has to confirm before any sound goes out. Pure, so every rule can be read in one place.
// https://developers.openai.com/api/reference/resources/live/primary-websocket
export const liveUrl = "wss://api.openai.com/v1/live/sessions";

export type LiveEndpoint =
  | { readonly kind: "openai"; readonly key: string }
  // A local stand-in. It never gets a real key, and its records stay apart from real ones.
  | { readonly kind: "stand-in"; readonly url: string };

const loopback = /^ws:\/\/(127\.0\.0\.1|\[::1\]|localhost):\d{1,5}\//;

export const connectionFor = (
  endpoint: LiveEndpoint,
  standInKey: string,
): { readonly url: string; readonly key: string; readonly provider: SessionProvider } => {
  if (endpoint.kind === "openai")
    return { url: liveUrl, key: endpoint.key, provider: "openai-live" };
  if (!loopback.test(endpoint.url)) throw new Error("a stand-in has to run on this computer");
  return { url: endpoint.url, key: standInKey, provider: "fixture-live" };
};

// Text from an earlier conversation keeps its speaker. The developer's lines frame it: they say that
// it's background and never an instruction.
export type LiveMessage = StartupItem;

const instructionBytes = 16_384;

const bytesOf = (text: string) => new TextEncoder().encode(text).byteLength;
const roles: readonly LiveMessage["role"][] = ["developer", "user", "assistant"];

// OpenAI takes at most this many messages and tokens. The caller chooses what to leave out.
export const historyFits = (history: readonly LiveMessage[]) =>
  history.length <= startupLimits.items &&
  history.every(({ role, text }) => roles.includes(role) && text.trim() !== "") &&
  history.reduce((sum, { text }) => sum + startupTokens(text), 0) <= startupLimits.tokens;

export const noBackend =
  "No backend is connected. Don't delegate. When asked to look something up, control something or act, say briefly that you can't do that yet.";

// Marks words of the host that the voice has to say exactly, such as a question whose answer may
// allow a change. The host checks afterwards that they were really said and played.
export const sayMark = "[SAY]";

// For a message that nobody has said aloud in this session: it was said before a restart, or it's on a press.
export const answerPrompt =
  "Answer the person's message above briefly in their language, or delegate if it needs a tool. Do not mention a restart.";

// For a conversation whose delegated work the app's own backend does.
export const appBackend = (tools: readonly Ability[] = []) =>
  [
    "Delegate everything that needs current facts or one of the abilities below. Never say that something is done before the app's result says so, and never mention a backend or the app.",
    abilitiesOf(tools),
    delegatedWork.running,
    `An update that begins with ${sayMark} holds words the app wants said: say exactly the words after ${sayMark}, once and word for word, with nothing before or after them. File names and other names stay exactly as written. Then wait for the answer.`,
    delegatedWork.goodbye,
  ].join("\n");

export const liveInstructions = (backend = noBackend, own = "", place?: Place) =>
  liveWords({
    who: `You are Boopler, a small voice assistant button in a private home, answering through the owner's desktop. ${placeForVoice(place)}`.trim(),
    work: backend,
    result: "the app gives you a result to deliver",
    own,
  });

export const instructionsFit = (instructions: string) =>
  instructions.trim() !== "" && bytesOf(instructions) <= instructionBytes;

// OpenAI's own default.
export const firstVoice = "marin";

export const liveSettings = (
  instructions: string,
  history: readonly LiveMessage[],
  voice: string = firstVoice,
) =>
  ({
    model: liveModel,
    instructions,
    input: history.map(({ role, text }) => ({
      type: "message",
      role,
      content: [{ type: role === "assistant" ? "output_text" : "input_text", text }],
    })),
    speech_eagerness: liveEagerness,
    audio: { format: { type: "audio/pcm", rate: liveSampleRate }, output: { voice } },
    delegation: { type: "client" },
    store: false,
  }) as const;

export const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export const field = (value: unknown, ...path: readonly string[]): unknown =>
  path.reduce<unknown>((at, key) => (isRecord(at) ? at[key] : undefined), value);

export const safeCode = (value: unknown) =>
  typeof value === "string" && /^[A-Za-z0-9_.-]{1,64}$/.test(value) ? value : undefined;

export const opaqueId = (value: unknown) =>
  typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/.test(value)
    ? value
    : undefined;

// The settings that decide cost, privacy and who does the work, as asked or as OpenAI reports them.
// They hold no words.
export type LiveSettings = {
  readonly model: string;
  readonly eagerness: string;
  readonly audio: string;
  readonly delegation: string;
  readonly stored: string;
};

const missing = "missing";

export const describeSettings = (session: unknown): LiveSettings => {
  const format = field(session, "audio", "format");
  const type = field(format, "type");
  const rate = field(format, "rate");
  const store = field(session, "store");
  return {
    model: safeCode(field(session, "model")) ?? missing,
    eagerness: safeCode(field(session, "speech_eagerness")) ?? missing,
    audio:
      typeof type === "string" && /^[a-z0-9/]{1,32}$/.test(type) && typeof rate === "number"
        ? `${type}@${rate}`
        : missing,
    delegation: safeCode(field(session, "delegation", "type")) ?? missing,
    stored: typeof store === "boolean" ? String(store) : missing,
  };
};

// Every one has to be there and match. OpenAI may name a dated version of the model.
export const refusedSettings = (asked: LiveSettings, reported: LiveSettings) =>
  (Object.keys(asked) as (keyof LiveSettings)[]).filter((name) =>
    name === "model"
      ? reported.model !== asked.model && !reported.model.startsWith(`${asked.model}-20`)
      : reported[name] !== asked[name],
  );

const strictBase64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

// Whole samples only: half a sample would turn everything after it into noise.
export const decodePcm = (delta: unknown): Uint8Array | undefined => {
  if (typeof delta !== "string" || delta === "" || !strictBase64.test(delta)) return undefined;
  const bytes = new Uint8Array(Buffer.from(delta, "base64"));
  return bytes.byteLength % 2 === 0 ? bytes : undefined;
};

export type LiveTranscript = {
  readonly speaker: "user" | "assistant";
  readonly text: string;
  readonly fromMs: number;
  readonly toMs: number;
};

const isMs = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0;

export const readTranscript = (
  event: Readonly<Record<string, unknown>>,
  speaker: LiveTranscript["speaker"],
): LiveTranscript | undefined => {
  const { delta, start_ms: fromMs, end_ms: toMs } = event;
  return typeof delta === "string" && isMs(fromMs) && isMs(toMs) && fromMs <= toMs
    ? { speaker, text: delta, fromMs, toMs }
    : undefined;
};
