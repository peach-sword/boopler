import { readBoundedBody, validateInput } from "../../shared/listener.ts";
import {
  containsSpeech,
  maxInputBytes,
  turnFailureStatus,
  turnKindHeader,
} from "../../shared/protocol.ts";
import {
  createPendingWork,
  unheard,
  type TurnError,
  type TurnObserver,
  type TurnWords,
} from "../../shared/turn-words.ts";
import {
  claimedTurnId,
  correlationHeaders,
  withCorrelation,
} from "../../shared/turn-correlation.ts";
import { durationMs, parsePcmWav } from "../../shared/wav.ts";
import type { LogLine } from "../../shared/router.ts";
import { matchDevice, type DeviceList } from "./profile.ts";
import {
  providerFailureCode,
  providerFailureStatus,
  type AudioTurnProvider,
  type AudioTurnResult,
} from "./provider.ts";

type StopReason = "caller-gone" | "superseded" | "device-removed" | "timeout" | "stopping";

type ActiveTurn = {
  readonly id: number;
  readonly deviceId: string;
  readonly controller: AbortController;
};

export type TurnDeskOptions = {
  readonly devices: () => DeviceList;
  readonly provider: AudioTurnProvider;
  readonly log: LogLine;
  readonly now: () => number;
  readonly turnDeadlineMs: number;
  readonly observe?: TurnObserver;
  readonly revision?: string;
};

const stopStatus: Readonly<Record<StopReason, { readonly status: number; readonly code: string }>> =
  {
    "caller-gone": { status: 499, code: "cancelled" },
    superseded: { status: 499, code: "superseded" },
    stopping: { status: 499, code: "companion-stopping" },
    "device-removed": { status: turnFailureStatus.deviceNotPaired, code: "device-removed" },
    timeout: { status: turnFailureStatus.timeout, code: "timeout" },
  };

const json = (
  status: number,
  body: Record<string, unknown>,
  headers: Record<string, string> = {},
) => Response.json(body, { status, headers });

const serverTiming = (marks: Readonly<Record<string, number>>) =>
  Object.entries(marks)
    .map(([name, value]) => `${name};dur=${value}`)
    .join(", ");

const deskError = (outcome: string, code: string | undefined, reason: unknown) => {
  if (outcome === "rejected") return { stage: "input", code: String(reason ?? code ?? outcome) };
  if (code === "timeout" || code === "bad-answer") return { stage: "turn", code };
  return undefined;
};

const withoutWords: Readonly<Record<string, string>> = {
  rejected: "input-rejected",
  empty: "no-speech",
  stopped: "cancelled",
};

const replyFacts = (wav: Uint8Array) => {
  const parsed = parsePcmWav(wav);
  return parsed.ok
    ? { replyBytes: wav.byteLength, replyMs: Math.round(durationMs(parsed.wav)) }
    : undefined;
};

export const createTurnDesk = ({
  devices,
  provider,
  log,
  now,
  turnDeadlineMs,
  observe,
  revision = "unknown",
}: TurnDeskOptions) => {
  let active: ActiveTurn | undefined;
  let turns = 0;
  const work = createPendingWork();

  const stop = (turn: ActiveTurn, reason: StopReason) => {
    if (!turn.controller.signal.aborted) turn.controller.abort(reason);
  };

  const cancelDevices = (removed: ReadonlySet<string>) => {
    if (active && removed.has(active.deviceId)) {
      stop(active, "device-removed");
      return 1;
    }
    return 0;
  };

  const stopAll = () => {
    if (active) stop(active, "stopping");
  };

  const answerTurn = async (request: Request, turnId?: string): Promise<Response> => {
    const arrived = now();
    const since = () => Math.round(now() - arrived);
    if (request.method !== "POST") return json(405, { error: "use POST" }, { allow: "POST" });
    const device = matchDevice(devices(), request.headers.get("authorization"));
    if (!device) {
      log("rejected", { status: turnFailureStatus.deviceNotPaired, code: "not-paired" });
      return json(
        turnFailureStatus.deviceNotPaired,
        { error: "not-paired" },
        { [turnKindHeader]: "not-paired" },
      );
    }
    if (active && active.deviceId !== device.id) {
      log("rejected", { device: device.id, status: turnFailureStatus.busy, code: "busy" });
      return json(
        turnFailureStatus.busy,
        { error: "busy" },
        { "retry-after": "1", [turnKindHeader]: "busy" },
      );
    }
    if (Number(request.headers.get("content-length") ?? "0") > maxInputBytes) {
      log("rejected", { device: device.id, status: 413, code: "declared-too-large" });
      return json(413, { error: "too large" });
    }
    if (active) {
      log("superseded", { turn: active.id, device: device.id });
      stop(active, "superseded");
    }

    turns += 1;
    const turn: ActiveTurn = { id: turns, deviceId: device.id, controller: new AbortController() };
    active = turn;
    const { signal } = turn.controller;
    const onGone = () => stop(turn, "caller-gone");
    request.signal.addEventListener("abort", onGone, { once: true });
    const deadline = setTimeout(() => stop(turn, "timeout"), turnDeadlineMs);
    const marks: Record<string, number> = {};
    const facts: Record<string, number | string> = {};
    let words: Promise<TurnWords> | undefined;
    const report = (outcome: string, status: number, code?: string) => {
      if (observe === undefined) return;
      const fromDesk: TurnError | undefined = deskError(outcome, code, facts.reason);
      const collected = words ?? Promise.resolve(unheard(withoutWords[outcome] ?? "not-collected"));
      void work.track(
        collected.then((heard) => {
          const error =
            fromDesk ??
            heard.error ??
            (outcome === "failed" && code ? { stage: "provider", code } : undefined);
          return observe({
            ...heard,
            turn: turn.id,
            status,
            code: code ?? outcome,
            ...(error === undefined ? {} : { error }),
          });
        }),
      );
    };
    const finish = (outcome: string, status: number, code?: string) => {
      report(outcome, status, code);
      marks.ready = since();
      log("turn", {
        turn: turn.id,
        ...(turnId === undefined ? {} : { turnId }),
        device: device.id,
        outcome,
        status,
        ...(code ? { code } : {}),
        ...facts,
        ...Object.fromEntries(Object.entries(marks).map(([name, value]) => [`${name}Ms`, value])),
      });
      return { "server-timing": serverTiming(marks), [turnKindHeader]: code ?? outcome };
    };
    const stopped = () => {
      const reason = (signal.reason ?? "caller-gone") as StopReason;
      const { status, code } = stopStatus[reason];
      const headers = finish("stopped", status, code);
      return json(status, { error: code }, headers);
    };

    // The desktop host restarts the companion, such as for a renewed
    // certificate, only while no turn runs between these two lines.
    log("v1-turn-start", { turn: turn.id, device: device.id });
    try {
      let body: Uint8Array;
      try {
        body = (await readBoundedBody(request, signal, now, maxInputBytes)).bytes;
      } catch (error) {
        if (signal.aborted) return stopped();
        const code = error instanceof Error && error.message === "body too large" ? 413 : 400;
        return json(code, { error: "body" }, finish("rejected", code, "body-not-received"));
      }
      marks.receive = since();
      const input = validateInput(body);
      if (!input.ok) {
        facts.reason = input.reason;
        return json(input.status, { error: input.reason }, finish("rejected", input.status));
      }
      facts.audioMs = input.audioMs;
      marks.validate = since();
      if (!containsSpeech(input.wav.samples, input.wav.sampleRate))
        return new Response(null, { status: 204, headers: finish("empty", 204) });

      // A provider that throws instead of reporting a failure still ends the
      // turn with a classified answer, and the next turn starts clean.
      let result: AudioTurnResult;
      try {
        result = await provider.answer(
          { wav: body, audioMs: input.audioMs },
          signal,
          (code, fields = {}) => log(code, { turn: turn.id, ...fields }),
        );
      } catch {
        marks.provider = since();
        if (signal.aborted) return stopped();
        facts.reason = "provider-threw";
        return json(502, { error: "provider-error" }, finish("failed", 502, "provider-error"));
      }
      marks.provider = since();
      facts.connection = result.connection;
      words = result.words;
      if (signal.aborted || result.kind === "cancelled") return stopped();
      if (result.kind === "failed") {
        const status = providerFailureStatus[result.failure];
        const code = providerFailureCode[result.failure];
        return json(status, { error: code }, finish("failed", status, code));
      }
      const reply = replyFacts(result.wav);
      if (!reply) return json(502, { error: "bad-answer" }, finish("failed", 502, "bad-answer"));
      Object.assign(facts, reply, {
        providerConnectMs: result.connectMs,
        providerAnswerMs: result.answerMs,
      });
      if (!devices().some((paired) => paired.id === device.id)) {
        stop(turn, "device-removed");
        return stopped();
      }
      return new Response(result.wav, {
        status: 200,
        headers: { "content-type": "audio/wav", ...finish("reply", 200) },
      });
    } finally {
      clearTimeout(deadline);
      request.signal.removeEventListener("abort", onGone);
      if (active === turn) active = undefined;
      log("v1-turn-done", { turn: turn.id });
    }
  };

  const handle = async (request: Request) => {
    const turnId = claimedTurnId(request);
    const answered = answerTurn(request, turnId);
    const response = await (observe === undefined ? answered : work.track(answered));
    return withCorrelation(response, correlationHeaders(revision, turnId));
  };

  return {
    handle,
    cancelDevices,
    stopAll,
    drained: work.drained,
    busy: () => active !== undefined,
  };
};
