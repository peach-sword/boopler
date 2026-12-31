import { unheard, type TurnError, type TurnWords } from "../../shared/turn-words.ts";
import { durationMs, encodePcmWav, parsePcmWav, resampleLinear, toMono } from "../../shared/wav.ts";
import type {
  AudioTurnProvider,
  AudioTurnResult,
  ProviderFailure,
  ProviderNote,
} from "./provider.ts";
import { authorizedSocket } from "./authorized-socket.ts";
import { createRealtimeWords, isQuestionEvent, isQuestionReport } from "./realtime-words.ts";
import { turnLimitCode, type TrialBudget } from "./trial-budget.ts";
import type { UsageSink } from "./usage-store.ts";

export const realtimeModel = "gpt-realtime-2.1-mini";
export const realtimeUrl = `wss://api.openai.com/v1/realtime?model=${realtimeModel}`;
export const providerPcmRate = 24_000;
export const maxOutputTokens = 500;
export const defaultLiveTurns = 10;
export const inputTranscriptionModel = "gpt-4o-mini-transcribe";
const usageReportWaitMs = 2_000;

const voice = "marin";
const instructions = [
  "You are Boopler, a small voice assistant button in a private home.",
  "Answer the spoken question in the language it was asked in, in one to three short spoken sentences.",
  "You have no tools: you can't control devices, look anything up or act on anything. Say so briefly when asked.",
].join(" ");

type Event = Readonly<Record<string, unknown>>;

const isRecord = (value: unknown): value is Event =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const field = (value: unknown, ...path: readonly string[]): unknown =>
  path.reduce<unknown>((at, key) => (isRecord(at) ? at[key] : undefined), value);

const count = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : 0);

const safeCode = (value: unknown) =>
  typeof value === "string" && /^[a-z0-9_.-]{1,64}$/.test(value) ? value : undefined;

export const sessionUpdate = (transcribeQuestion = false) => ({
  type: "session.update",
  session: {
    type: "realtime",
    instructions,
    output_modalities: ["audio"],
    max_output_tokens: maxOutputTokens,
    audio: {
      input: {
        format: { type: "audio/pcm", rate: providerPcmRate },
        turn_detection: null,
        transcription: transcribeQuestion ? { model: inputTranscriptionModel } : null,
      },
      output: { format: { type: "audio/pcm", rate: providerPcmRate }, voice },
    },
  },
});

// What a session.updated confirms about the input: who ends a question and which model
// transcribes it, "off" when OpenAI reports null, and "unconfirmed" when it leaves either out.
export const trialInput = (event: unknown) => {
  const input = field(event, "session", "audio", "input");
  const confirmed = (key: string, name: string) => {
    const value = field(input, key);
    return value === null ? "off" : (safeCode(field(value, name)) ?? "unconfirmed");
  };
  return {
    turnDetection: confirmed("turn_detection", "type"),
    transcription: confirmed("transcription", "model"),
  };
};

export const parseEvent = (data: unknown): Event | undefined => {
  if (typeof data !== "string") return undefined;
  try {
    const event: unknown = JSON.parse(data);
    return isRecord(event) && typeof event.type === "string" ? event : undefined;
  } catch {
    return undefined;
  }
};

export const failureForCode = (code: string | undefined): ProviderFailure => {
  if (code === "invalid_api_key") return "key-rejected";
  if (code === "insufficient_quota") return "usage-exhausted";
  return "unavailable";
};

export const failureForHandshake = (status: number | undefined): ProviderFailure => {
  if (status === 401) return "key-rejected";
  if (status === 429) return "usage-exhausted";
  return "unavailable";
};

export const handshakeStatus = (message: unknown) => {
  const match =
    typeof message === "string" ? /Expected 101 status code: (\d{3})/.exec(message) : null;
  return match ? Number(match[1]) : undefined;
};

export const outputRate = (sessionUpdated: Event): number | undefined => {
  const format = field(sessionUpdated, "session", "audio", "output", "format");
  if (format === undefined) return providerPcmRate;
  if (field(format, "type") !== "audio/pcm") return undefined;
  const rate = field(format, "rate");
  if (rate === undefined) return providerPcmRate;
  return typeof rate === "number" && Number.isInteger(rate) && rate >= 8_000 && rate <= 48_000
    ? rate
    : undefined;
};

const littleEndianBytes = (samples: Int16Array) => {
  const bytes = new Uint8Array(samples.length * 2);
  const view = new DataView(bytes.buffer);
  samples.forEach((sample, index) => view.setInt16(index * 2, sample, true));
  return bytes;
};

const littleEndianSamples = (bytes: Uint8Array) => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return Int16Array.from({ length: Math.floor(bytes.byteLength / 2) }, (_, index) =>
    view.getInt16(index * 2, true),
  );
};

export const toProviderPcm = (wav: Uint8Array) => {
  const parsed = parsePcmWav(wav);
  if (!parsed.ok) throw new Error(`the question isn't a PCM WAV: ${parsed.error}`);
  const samples = resampleLinear(toMono(parsed.wav), parsed.wav.sampleRate, providerPcmRate);
  return {
    pcm: littleEndianBytes(samples),
    ms: Math.round((samples.length * 1000) / providerPcmRate),
  };
};

export const answerWav = (chunks: readonly Uint8Array[], sampleRate: number) => {
  const joined = new Uint8Array(chunks.reduce((total, chunk) => total + chunk.byteLength, 0));
  chunks.reduce((offset, chunk) => (joined.set(chunk, offset), offset + chunk.byteLength), 0);
  return encodePcmWav({ sampleRate, channels: 1, samples: littleEndianSamples(joined) });
};

export const usageCounts = (response: unknown) => {
  const usage = field(response, "usage");
  return {
    inputTokens: count(field(usage, "input_tokens")),
    outputTokens: count(field(usage, "output_tokens")),
    inputAudioTokens: count(field(usage, "input_token_details", "audio_tokens")),
    inputTextTokens: count(field(usage, "input_token_details", "text_tokens")),
    cachedTokens: count(field(usage, "input_token_details", "cached_tokens")),
    outputAudioTokens: count(field(usage, "output_token_details", "audio_tokens")),
    outputTextTokens: count(field(usage, "output_token_details", "text_tokens")),
  };
};

type Usage = ReturnType<typeof usageCounts>;

const addUsage = (total: Usage, turn: Usage): Usage =>
  Object.fromEntries(
    Object.entries(total).map(([name, value]) => [name, value + turn[name as keyof Usage]]),
  ) as Usage;

export type WordsOptions = { readonly lateQuestionMs: number };

export type RealtimeOptions = {
  readonly key: string;
  readonly url: string;
  readonly budget?: TrialBudget;
  readonly now: () => number;
  readonly words?: WordsOptions;
  readonly usage?: UsageSink;
};

const failureError = (
  failure: ProviderFailure,
  fields: Readonly<Record<string, number | string>>,
): TurnError => ({
  stage: "realtime",
  code: String(
    fields.providerCode ??
      (fields.handshakeStatus === undefined
        ? (fields.reason ?? failure)
        : `handshake-${fields.handshakeStatus}`),
  ),
});

export const createRealtimeProvider = ({
  key,
  url,
  budget,
  now,
  words,
  usage: usageSink,
}: RealtimeOptions): AudioTurnProvider => {
  let connections = 0;
  let totals = usageCounts(undefined);

  const unsent = (reason: string, error?: TurnError) =>
    words === undefined ? {} : { words: Promise.resolve(unheard(reason, error)) };

  // A capped trial: every cost carries the turn's reference, each request is on record as unknown
  // until its report, OpenAI's confirmed settings are checked before any audio, and the turn
  // holds the next one, on either route, while a report is still due.
  const trial = budget !== undefined;

  const turn = (
    connection: number,
    pcm: { readonly pcm: Uint8Array; readonly ms: number },
    signal: AbortSignal,
    note: ProviderNote,
    ref: string | undefined,
  ) => {
    const { promise, resolve } = Promise.withResolvers<AudioTurnResult>();
    const opened = now();
    const since = () => Math.round(now() - opened);
    const audio: Uint8Array[] = [];
    let settled = false;
    let connected = false;
    let connectMs = 0;
    let firstAudioMs: number | undefined;
    let rate = providerPcmRate;
    let questionSent = false;
    let responding = false;
    let refusal: number | undefined;
    let lateEvents = 0;
    const collected = words === undefined ? undefined : createRealtimeWords();
    let turnError: TurnError | undefined;
    let questionArrived: (() => void) | undefined;
    // The response this turn asked for, until its usage is reported. A cancelled
    // turn's report can arrive after the turn settled; it still counts. Without
    // any report, its ID is kept as unknown, since it may have been billed.
    let awaitingReport = false;
    let unreported: string | undefined;
    let reportWait: ReturnType<typeof setTimeout> | undefined;
    // The question's transcription is billed on its own. Without a report its cost is unknown.
    let awaitingQuestion = false;
    let questionItem: string | undefined;
    const reportQuestion = (state: "completed" | "failed" | "unknown", usage?: unknown) => {
      awaitingQuestion = false;
      usageSink?.transcription(
        {
          ...(questionItem === undefined ? {} : { itemId: questionItem }),
          model: inputTranscriptionModel,
          state,
          usage,
        },
        ref,
      );
    };
    const reportUsage = (event: Event) => {
      if (event.type === "input_audio_buffer.committed" && typeof event.item_id === "string") {
        questionItem = event.item_id;
        if (trial && awaitingQuestion)
          usageSink?.transcription(
            { itemId: questionItem, model: inputTranscriptionModel, state: "unknown" },
            ref,
          );
      }
      if (isQuestionReport(event)) {
        if (typeof event.item_id === "string") questionItem = event.item_id;
        reportQuestion(
          String(event.type).endsWith(".completed") ? "completed" : "failed",
          event.usage,
        );
        if (reportWait !== undefined && !awaitingReport) closeNow();
        return;
      }
      if (event.type === "response.created") {
        const id = field(event, "response", "id");
        if (typeof id === "string") {
          unreported = id;
          if (trial) usageSink?.uncertain(id, ref);
        }
        return;
      }
      if (event.type !== "response.done") return;
      usageSink?.response(event.response, ref);
      awaitingReport = false;
      unreported = undefined;
      if (reportWait !== undefined && !awaitingQuestion) closeNow();
    };

    note("provider-connect", { connection, model: realtimeModel });
    let socket: WebSocket;
    try {
      socket = authorizedSocket(url, key);
    } catch {
      note("provider-failed", { connection, failure: "unavailable", reason: "socket" });
      return Promise.resolve<AudioTurnResult>({
        kind: "failed",
        failure: "unavailable",
        connection,
        ...unsent("not-sent", { stage: "realtime", code: "socket" }),
      });
    }
    const send = (event: Event) => socket.send(JSON.stringify(event));
    const untrack = budget?.track(() => awaitingReport || awaitingQuestion);

    const closeNow = () => {
      clearTimeout(reportWait);
      if (socket.readyState === WebSocket.CONNECTING || socket.readyState === WebSocket.OPEN)
        socket.close(1000);
    };
    // A response still running, such as a cancelled one, reports its usage in
    // its done event: the socket stays open for it a short while.
    const close = () => {
      if ((!awaitingReport && !awaitingQuestion) || socket.readyState !== WebSocket.OPEN)
        return closeNow();
      reportWait ??= setTimeout(closeNow, usageReportWaitMs);
    };

    const wordsAfter = async (
      result: AudioTurnResult,
      collector: ReturnType<typeof createRealtimeWords>,
      { lateQuestionMs }: WordsOptions,
    ): Promise<TurnWords> => {
      if (result.kind === "answer" && !collector.heardQuestion()) {
        const waiting = Promise.withResolvers<void>();
        questionArrived = waiting.resolve;
        const timer = setTimeout(waiting.resolve, lateQuestionMs);
        await waiting.promise;
        clearTimeout(timer);
        questionArrived = undefined;
      }
      close();
      const reason =
        result.kind === "answer"
          ? "not-in-time"
          : result.kind === "cancelled"
            ? "cancelled"
            : "provider-failed";
      return collector.words(
        {
          question: questionSent ? reason : "not-sent",
          answer: result.kind === "answer" ? "no-transcript" : reason,
          partialAnswer: result.kind === "answer",
        },
        turnError,
      );
    };

    const settle = (result: AudioTurnResult) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", onAbort);
      if (collected === undefined || words === undefined) {
        close();
        resolve(result);
        return;
      }
      resolve({ ...result, words: wordsAfter(result, collected, words) });
    };

    const fail = (failure: ProviderFailure, fields: Record<string, number | string> = {}) => {
      note("provider-failed", { connection, failure, atMs: since(), ...fields });
      turnError = failureError(failure, fields);
      settle({ kind: "failed", failure, connection });
    };

    function onAbort() {
      if (settled) return;
      const forwarded = responding && socket.readyState === WebSocket.OPEN;
      if (forwarded) send({ type: "response.cancel" });
      note("provider-cancel", { connection, atMs: since(), forwarded: forwarded ? 1 : 0 });
      settle({ kind: "cancelled", connection });
    }

    // The settings this session asked for, as OpenAI confirmed them. A trial sends no audio on
    // anything else, and stops on both routes.
    const refusedSettings = (updated: Event) => {
      if (!trial) return false;
      const { turnDetection, transcription } = trialInput(updated);
      const accepted =
        turnDetection === "off" &&
        transcription === (collected === undefined ? "off" : inputTranscriptionModel);
      note("provider-trial-settings", {
        connection,
        accepted: accepted ? 1 : 0,
        turnDetection,
        transcription,
      });
      if (accepted) return false;
      budget?.stop("trial-settings");
      note("provider-stopped", { connection, code: "trial-settings" });
      return true;
    };

    const sendQuestion = (updated: Event) => {
      const confirmed = outputRate(updated);
      if (confirmed === undefined) return fail("unavailable", { reason: "output-format" });
      if (refusedSettings(updated)) return fail("unavailable", { reason: "trial-settings" });
      rate = confirmed;
      questionSent = true;
      send({ type: "input_audio_buffer.append", audio: Buffer.from(pcm.pcm).toString("base64") });
      send({ type: "input_audio_buffer.commit" });
      send({ type: "response.create" });
      awaitingQuestion = collected !== undefined;
      responding = true;
      awaitingReport = true;
      note("provider-audio-sent", {
        connection,
        atMs: since(),
        inputRate: providerPcmRate,
        inputMs: pcm.ms,
        inputBytes: pcm.pcm.byteLength,
      });
    };

    const done = (response: unknown) => {
      responding = false;
      const usage = usageCounts(response);
      totals = addUsage(totals, usage);
      note("provider-usage", {
        connection,
        ...usage,
        totalInputTokens: totals.inputTokens,
        totalOutputTokens: totals.outputTokens,
      });
      const status = field(response, "status");
      const reason = safeCode(field(response, "status_details", "reason"));
      if (status === "failed") {
        const code =
          safeCode(field(response, "status_details", "error", "code")) ??
          safeCode(field(response, "status_details", "error", "type"));
        return fail(failureForCode(code), {
          reason: "response-failed",
          ...(code ? { providerCode: code } : {}),
        });
      }
      if (status !== "completed" && status !== "incomplete")
        return fail("unavailable", { reason: `response-${safeCode(status) ?? "unknown"}` });
      if (audio.length === 0) return fail("unavailable", { reason: "no-audio" });
      const wav = answerWav(audio, rate);
      const parsed = parsePcmWav(wav);
      note("provider-answer", {
        connection,
        status: String(status),
        ...(reason ? { reason } : {}),
        outputRate: rate,
        outputMs: parsed.ok ? Math.round(durationMs(parsed.wav)) : 0,
        firstAudioMs: firstAudioMs ?? 0,
        doneMs: since(),
      });
      settle({ kind: "answer", wav, connection, connectMs, answerMs: since() });
    };

    const receive = (event: Event) => {
      const { type } = event;
      if (type === "session.updated" && !questionSent) return sendQuestion(event);
      if (type === "response.output_audio.delta" && typeof event.delta === "string") {
        firstAudioMs ??= since();
        audio.push(new Uint8Array(Buffer.from(event.delta, "base64")));
        return;
      }
      if (type === "response.done") return done(event.response);
      if (type === "error") {
        const code =
          safeCode(field(event, "error", "code")) ?? safeCode(field(event, "error", "type"));
        return fail(failureForCode(code), {
          reason: "error-event",
          ...(code ? { providerCode: code } : {}),
        });
      }
    };

    socket.addEventListener("open", () => {
      connected = true;
      connectMs = since();
      note("provider-connected", { connection, connectMs });
      send(sessionUpdate(collected !== undefined));
    });
    socket.addEventListener("message", (message) => {
      const reported = parseEvent(message.data);
      if (reported) reportUsage(reported);
      if (settled && questionArrived !== undefined) {
        const event = reported;
        if (event === undefined || !isQuestionEvent(event)) return;
        collected?.see(event);
        if (collected?.heardQuestion()) questionArrived();
        return;
      }
      if (settled) {
        lateEvents += 1;
        if (lateEvents === 1) note("provider-late-dropped", { connection, atMs: since() });
        return;
      }
      const event = reported;
      if (!event) return fail("unavailable", { reason: "unreadable-event" });
      collected?.see(event);
      receive(event);
    });
    socket.addEventListener("error", (event) => {
      refusal ??= handshakeStatus((event as ErrorEvent).message);
    });
    socket.addEventListener("close", (event) => {
      if (awaitingReport) {
        usageSink?.uncertain(unreported, ref);
        note("provider-usage-uncertain", {
          connection,
          responses: 1,
          acknowledged: unreported === undefined ? 0 : 1,
        });
        awaitingReport = false;
        unreported = undefined;
      }
      if (awaitingQuestion) reportQuestion("unknown");
      untrack?.();
      if (settled) {
        questionArrived?.();
        return;
      }
      if (!connected)
        return fail(failureForHandshake(refusal), {
          reason: "handshake",
          ...(refusal ? { handshakeStatus: refusal } : {}),
        });
      fail("unavailable", { reason: "closed", closeCode: event.code });
    });
    signal.addEventListener("abort", onAbort, { once: true });
    return promise;
  };

  return {
    name: "realtime",
    answer: (question, signal, note) => {
      connections += 1;
      const connection = connections;
      if (signal.aborted)
        return Promise.resolve({ kind: "cancelled", connection, ...unsent("cancelled") });
      const refusal = budget?.refusal();
      const ref = trial ? `v1/${crypto.randomUUID()}` : undefined;
      let open = true;
      if (budget && !budget.take(ref, () => open)) {
        const code = refusal ?? turnLimitCode;
        if (code === turnLimitCode)
          note("provider-turn-limit", { connection, liveTurns: budget.limit });
        else note("provider-trial-hold", { connection, code });
        return Promise.resolve({
          kind: "failed",
          failure: "usage-exhausted",
          connection,
          ...unsent("not-sent", { stage: "realtime", code }),
        });
      }
      return turn(connection, toProviderPcm(question.wav), signal, note, ref).finally(() => {
        open = false;
      });
    },
  };
};
