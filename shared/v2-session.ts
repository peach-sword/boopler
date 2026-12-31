import { aboveAudibleFloor } from "./pcm.ts";
import type { ConversationHandle } from "./v2-conversations.ts";
import {
  closeKind,
  engineFailureCode,
  outputQueueSnapshot,
  quietLog,
  type SentFrame,
  type V2Log,
} from "./v2-diagnostics.ts";
import {
  binaryChannel,
  butlerSampleRate,
  decodeBinaryFrame,
  encodeBinaryFrame,
  isChallengeId,
  isPcmFrame,
  parseClientMessage,
  streamLimits,
  v2ProtocolVersion,
  type CapturePurpose,
  type ContextTurn,
  type EngineFactory,
  type EngineTurn,
  type ServerMessage,
  type SpeechStage,
  type TurnResult,
} from "./v2-protocol.ts";

type Transport = {
  readonly json: (message: ServerMessage) => boolean;
  readonly binary: (frame: Uint8Array) => boolean;
  readonly close: (code: number, reason: string) => void;
};

type Input = { readonly sequence: number; readonly bytes: Uint8Array };
type Turn = {
  readonly id: number;
  readonly controller: AbortController;
  readonly started: number;
  readonly input: Input[];
  readonly output: SentFrame[];
  engine?: EngineTurn;
  captureBytes: number;
  inputBytes: number;
  outputBytes: number;
  peakInput: number;
  peakOutput: number;
  received: number;
  processed: number;
  sent: number;
  played: number;
  lastAckAt?: number;
  draining: boolean;
  commitAt?: number;
  working: boolean;
  sending: boolean;
  stage?: SpeechStage;
  lastStage?: SpeechStage;
  isReplying?: boolean;
  firstAudioMs?: number;
  firstAudioAfterCommitMs?: number;
  pendingChallenge?: string;
  checkpoint?: boolean;
  readonly said: { readonly user: string[]; readonly assistant: string[] };
  failure?: { readonly engineCode: string };
  wake?: () => void;
  onDrained?: () => void;
  deadline?: ReturnType<typeof setTimeout>;
};

export type SessionDiagnostics = {
  readonly log?: V2Log;
  readonly socket?: number;
  readonly idleMs?: number;
  // The companion's build, announced in session.ready for the phone's log.
  readonly revision?: string;
  // Binds the hello to the pairing's conversation. Without it, every hello starts fresh.
  readonly openConversation?: (reference?: string) => ConversationHandle | undefined;
};

export const createStreamingSession = (
  deviceId: string,
  factory: EngineFactory,
  transport: Transport,
  diagnostics: SessionDiagnostics = {},
) => {
  const log = diagnostics.log ?? quietLog;
  const socket = diagnostics.socket ?? 0;
  const connectionId = crypto.randomUUID();
  const idleMs = diagnostics.idleMs ?? streamLimits.idleMs;
  let conversationId = "";
  let conversation: ConversationHandle | undefined;
  // The question of a pending clarification. It joins the conversation only
  // together with the answer that completes it.
  let asked: ContextTurn[] = [];
  let engine: ReturnType<EngineFactory> | undefined;
  let active: Turn | undefined;
  let lastTurnId = 0;
  let retiredTurnId = 0;
  // The last turn whose cancel was logged, so a repeated cancel logs nothing more.
  let cancelLogged = 0;
  let closed = false;
  let retiring = false;
  let sessionTimer: ReturnType<typeof setTimeout>;
  let confirmation:
    | { wireId: string; engineId: string; expires: number; timer: ReturnType<typeof setTimeout> }
    | undefined;

  const current = (turn: Turn) => !closed && active === turn;
  const clearConfirmation = () => {
    const pending = confirmation;
    confirmation = undefined;
    asked = [];
    if (!pending) return;
    clearTimeout(pending.timer);
    engine?.discardConfirmation(pending.engineId);
  };

  const discardOrClose = (discard: () => void) => {
    try {
      discard();
    } catch {
      reject("engine-cleanup");
    }
  };

  const releaseTurn = (turn: Turn, interrupted: boolean) => {
    active = undefined;
    retiredTurnId = turn.id;
    clearTimeout(turn.deadline);
    turn.input.length = 0;
    turn.output.length = 0;
    turn.controller.abort();
    turn.wake?.();
    try {
      if (interrupted) {
        turn.engine?.interrupt();
        if (turn.pendingChallenge) engine?.discardConfirmation(turn.pendingChallenge);
      }
    } finally {
      turn.engine?.close();
    }
  };

  const close = (code = 1000, reason = "closed") => {
    if (closed) return;
    closed = true;
    log("v2-session-closed", {
      socket,
      connectionId,
      code,
      reason,
      kind: closeKind(reason),
      turns: lastTurnId,
    });
    clearTimeout(sessionTimer);
    // Cleanup failures cannot leave the transport connected or expose provider errors.
    try {
      if (active) releaseTurn(active, true);
    } catch {
      // The turn is retired even if its adapter throws during cleanup.
    }
    try {
      clearConfirmation();
    } catch {
      // Closing the engine also clears its conversation.
    }
    try {
      engine?.close();
    } catch {
      // Close the transport even if the adapter fails.
    } finally {
      conversation?.detach();
      transport.close(code, reason);
    }
  };

  const send = (message: ServerMessage) => {
    if (closed) return false;
    if (transport.json(message)) return true;
    close(1013, "backpressure");
    return false;
  };

  const cue = (turn: Turn, state: Extract<ServerMessage, { type: "cue" }>["state"]) =>
    send({ type: "cue", turnId: turn.id, state });

  const reject = (code: string, details: Record<string, string | number> = {}) => {
    log("v2-session-refused", { socket, connectionId, reason: code, ...details });
    send({ type: "error", code });
    close(1008, code);
  };

  const idle = () => {
    clearTimeout(sessionTimer);
    sessionTimer = setTimeout(() => close(1000, "expired"), idleMs);
  };

  const endAudio = (turn: Turn) => {
    if (!turn.stage) return;
    const stage = turn.stage;
    turn.stage = undefined;
    send({ type: "audio.end", turnId: turn.id, stage });
  };

  const publishCompletion = (
    turn: Turn,
    outcome: TurnResult["outcome"] | "cancelled" | "failed",
    error?: string,
    challengeId?: string,
  ) => {
    if (closed) return;
    retiring = false;
    const totalMs = Math.round(performance.now() - turn.started);
    log("v2-turn-done", {
      socket,
      connectionId,
      turn: turn.id,
      outcome,
      ms: totalMs,
      ...(turn.firstAudioMs === undefined ? {} : { firstAudioMs: turn.firstAudioMs }),
      ...(turn.firstAudioAfterCommitMs === undefined
        ? {}
        : { firstAudioAfterCommitMs: turn.firstAudioAfterCommitMs }),
      inputFrames: turn.processed,
      receivedFrames: turn.received,
      outputFrames: turn.sent,
      playedFrames: turn.played,
      ...(error === undefined ? {} : { error }),
      ...(outcome === "failed"
        ? { stage: turn.commitAt === undefined ? "capture" : "answer", ...turn.failure }
        : {}),
    });
    if (outcome === "cancelled" || outcome === "failed") endAudio(turn);
    if (outcome === "failed") cue(turn, "failure");
    send({
      type: "turn.done",
      turnId: turn.id,
      outcome,
      metrics: {
        ...(turn.firstAudioMs === undefined ? {} : { firstAudioMs: turn.firstAudioMs }),
        ...(turn.firstAudioAfterCommitMs === undefined
          ? {}
          : { firstAudioAfterCommitMs: turn.firstAudioAfterCommitMs }),
        totalMs,
        maxInputBufferedBytes: turn.peakInput,
        maxOutputBufferedBytes: turn.peakOutput,
      },
      ...(error ? { error } : {}),
    });
    if (closed) return;
    const exchange = {
      user: turn.said.user.join(" "),
      assistant: turn.said.assistant.join(" "),
    };
    // Only a completed answer to something the user said enters the checkpoint,
    // together with the questions it answered. Anything else, such as a silent
    // answer to a question, drops those questions and keeps the old deadline.
    const answered = turn.checkpoint === true && exchange.user !== "" && exchange.assistant !== "";
    if (outcome === "reply" && answered) conversation?.commit([...asked, exchange]);
    if (outcome === "confirmation") asked = [...asked, exchange];
    else asked = [];
    if (challengeId) {
      const expire = () => {
        try {
          clearConfirmation();
          send({ type: "confirmation.expired" });
          cue(turn, "idle");
        } catch {
          reject("engine-cleanup");
        }
      };
      const wireId = crypto.randomUUID();
      confirmation = {
        wireId,
        engineId: challengeId,
        expires: performance.now() + streamLimits.confirmationMs,
        timer: setTimeout(expire, streamLimits.confirmationMs),
      };
      send({
        type: "confirmation.request",
        turnId: turn.id,
        challengeId: wireId,
        expiresInMs: streamLimits.confirmationMs,
      });
      cue(turn, "confirming");
    } else {
      cue(turn, "idle");
    }
    if (!closed) idle();
  };

  const finish = (
    turn: Turn,
    outcome: TurnResult["outcome"] | "cancelled" | "failed",
    error?: string,
    challengeId?: string,
  ) => {
    if (!current(turn)) return;
    const interrupted = outcome === "cancelled" || outcome === "failed";
    // Retire the turn before calling engine cleanup. Reentrant callbacks are stale.
    retiring = true;
    try {
      releaseTurn(turn, interrupted);
    } catch {
      reject("engine-cleanup");
      return;
    }
    const publish = () => publishCompletion(turn, outcome, error, challengeId);
    if (interrupted && turn.draining) {
      // Wait for the adapter's outstanding append or commit to unwind before
      // allowing a new turn. A stuck adapter loses its entire connection.
      turn.onDrained = publish;
      sessionTimer = setTimeout(
        () => close(1011, "engine-cleanup-timeout"),
        streamLimits.cleanupMs,
      );
    } else {
      publish();
    }
  };

  const waitForPlayback = async (turn: Turn, limit: number) => {
    while (current(turn) && turn.output.length >= limit) {
      const { promise, resolve } = Promise.withResolvers<void>();
      turn.wake = resolve;
      await promise;
      turn.wake = undefined;
    }
  };

  const sendAudio = async (turn: Turn, stage: SpeechStage, bytes: Uint8Array) => {
    if (!current(turn)) return;
    if (!turn.working || turn.sending || !isPcmFrame(bytes)) {
      finish(turn, "failed", "engine-audio");
      return;
    }
    turn.sending = true;
    try {
      // Reserve one slot for the waiting frame, so even with full playback credit
      // the engine's current write and unacknowledged frames fit in the window.
      turn.peakOutput = Math.max(turn.peakOutput, turn.outputBytes + bytes.byteLength);
      await waitForPlayback(turn, streamLimits.windowFrames - 1);
      if (!current(turn)) return;
      if (turn.stage !== stage) {
        endAudio(turn);
        if (!current(turn)) return;
        turn.stage = stage;
        cue(turn, "speaking");
        send({
          type: "audio.start",
          turnId: turn.id,
          stage,
          sampleRate: butlerSampleRate,
          channels: 1,
        });
      }
      if (!current(turn)) return;
      const sequence = ++turn.sent;
      // "One moment" is no answer yet.
      if (!turn.isReplying && (stage === "answer" || stage === "confirmation")) {
        turn.isReplying = true;
        log("v2-turn-reply", { socket, connectionId, turn: turn.id });
      }
      turn.lastStage = stage;
      turn.output.push({
        bytes: bytes.byteLength,
        sentAt: performance.now(),
        aboveFloor: aboveAudibleFloor(bytes),
      });
      turn.outputBytes += bytes.byteLength;
      if (
        !transport.binary(
          encodeBinaryFrame(binaryChannel.serverAudioPcm16, turn.id, sequence, bytes),
        )
      ) {
        close(1013, "backpressure");
        return;
      }
      const now = performance.now();
      turn.firstAudioMs ??= Math.round(now - turn.started);
      turn.firstAudioAfterCommitMs ??= Math.round(now - turn.commitAt!);
    } finally {
      turn.sending = false;
    }
  };

  const drain = async (turn: Turn) => {
    if (turn.draining || !current(turn)) return;
    turn.draining = true;
    try {
      while (current(turn) && turn.input.length) {
        const frame = turn.input.shift()!;
        await turn.engine!.appendAudio(frame.bytes);
        if (!current(turn)) return;
        turn.inputBytes -= frame.bytes.byteLength;
        turn.processed += 1;
        send({ type: "input.ack", turnId: turn.id, sequence: frame.sequence });
        if (turn.processed === 1)
          log("v2-turn-first-ack", {
            socket,
            connectionId,
            turn: turn.id,
            ms: Math.round(performance.now() - turn.started),
          });
      }
      if (!current(turn) || turn.commitAt === undefined) return;
      turn.working = true;
      clearTimeout(turn.deadline);
      turn.deadline = setTimeout(() => finish(turn, "failed", "timeout"), streamLimits.turnMs);
      cue(turn, "thinking");
      if (!current(turn)) return;
      const result = await turn.engine!.commit();
      if (!current(turn)) {
        // An adapter can still return a question for a turn that was cancelled meanwhile.
        if (!closed && result.outcome === "confirmation")
          discardOrClose(() => engine?.discardConfirmation(result.challengeId));
        return;
      }
      if (turn.sending) {
        finish(turn, "failed", "engine-audio");
        return;
      }
      if (result.outcome === "confirmation") {
        if (!isChallengeId(result.challengeId) || turn.lastStage !== "confirmation") {
          finish(turn, "failed", "engine-confirmation");
          return;
        }
        turn.pendingChallenge = result.challengeId;
      }
      turn.checkpoint = result.outcome === "reply" && result.checkpoint !== false;
      endAudio(turn);
      await waitForPlayback(turn, 1);
      if (!current(turn)) return;
      finish(turn, result.outcome, undefined, turn.pendingChallenge);
    } catch (error) {
      turn.failure = { engineCode: engineFailureCode(error) };
      finish(turn, "failed", "engine-error");
    } finally {
      turn.draining = false;
      turn.onDrained?.();
      turn.onDrained = undefined;
    }
  };

  const start = (id: number, purpose: CapturePurpose) => {
    if (!engine || active || retiring || id !== lastTurnId + 1) {
      reject("turn-order", { stage: "turn-start", turn: id });
      return;
    }
    let enginePurpose = purpose;
    if (purpose.kind === "confirmation") {
      if (
        !confirmation ||
        confirmation.wireId !== purpose.challengeId ||
        performance.now() >= confirmation.expires
      ) {
        reject("confirmation-stale", { stage: "turn-start", turn: id });
        return;
      }
      enginePurpose = { kind: "confirmation", challengeId: confirmation.engineId };
      clearTimeout(confirmation.timer);
      confirmation = undefined;
    } else {
      clearConfirmation();
    }
    clearTimeout(sessionTimer);
    lastTurnId = id;
    const turn: Turn = {
      id,
      controller: new AbortController(),
      started: performance.now(),
      input: [],
      output: [],
      captureBytes: 0,
      inputBytes: 0,
      outputBytes: 0,
      peakInput: 0,
      peakOutput: 0,
      received: 0,
      processed: 0,
      sent: 0,
      played: 0,
      draining: false,
      working: false,
      sending: false,
      said: { user: [], assistant: [] },
    };
    active = turn;
    log("v2-turn-start", { socket, connectionId, turn: id, purpose: purpose.kind });
    cue(turn, "listening");
    if (!current(turn)) return;
    try {
      turn.engine = engine.startTurn({
        turnId: id,
        purpose: enginePurpose,
        signal: turn.controller.signal,
        progress: () => {
          if (!current(turn) || !turn.working) return;
          if (turn.sending) {
            finish(turn, "failed", "engine-audio");
            return;
          }
          endAudio(turn);
          cue(turn, "working");
        },
        transcript: (role, text, final) => {
          const message = { type: "transcript" as const, turnId: id, role, text, final };
          if (
            current(turn) &&
            (role === "user" || (role === "assistant" && turn.working)) &&
            text.length <= streamLimits.maxMessageBytes &&
            Buffer.byteLength(JSON.stringify(message)) <= streamLimits.maxMessageBytes
          ) {
            if (final && text.trim()) turn.said[role].push(text.trim());
            send(message);
          }
        },
        sendAudio: (stage, pcm16) => sendAudio(turn, stage, pcm16),
      });
    } catch (error) {
      // Start may have failed after acquiring conversation resources. Retire the
      // engine as a whole so a partially opened turn cannot affect a later one.
      reject("engine-error", {
        stage: "turn-start",
        turn: id,
        engineCode: engineFailureCode(error),
      });
      return;
    }
    if (!current(turn)) {
      turn.engine.interrupt();
      turn.engine.close();
      return;
    }
    turn.deadline = setTimeout(
      () => finish(turn, "failed", "capture-timeout"),
      streamLimits.captureMs,
    );
  };

  const receiveAudio = (raw: Uint8Array) => {
    const frame = decodeBinaryFrame(raw);
    const turn = active;
    if (
      !frame ||
      frame.channel !== binaryChannel.clientAudioPcm16 ||
      !turn ||
      frame.turnId !== turn.id ||
      turn.commitAt !== undefined ||
      frame.sequence !== turn.received + 1
    ) {
      reject("audio-order");
      return;
    }
    const inputFrames = turn.received - turn.processed;
    const size = frame.payload.byteLength;
    if (
      inputFrames >= streamLimits.windowFrames ||
      turn.inputBytes + size > streamLimits.windowFrames * streamLimits.maxFrameBytes
    ) {
      finish(turn, "failed", "input-backpressure");
      return;
    }
    if (turn.captureBytes + size > streamLimits.maxCaptureBytes) {
      finish(turn, "failed", "capture-limit");
      return;
    }
    if (turn.received === 0) log("v2-turn-first-frame", { socket, connectionId, turn: turn.id });
    turn.received += 1;
    turn.captureBytes += size;
    turn.inputBytes += size;
    turn.peakInput = Math.max(turn.peakInput, turn.inputBytes);
    turn.input.push({ sequence: frame.sequence, bytes: new Uint8Array(frame.payload) });
    void drain(turn);
  };

  const receive = (raw: string | Uint8Array) => {
    if (closed) return;
    try {
      if (typeof raw !== "string") {
        receiveAudio(raw);
        return;
      }
      const message = parseClientMessage(raw);
      if (!message) {
        reject("bad-message");
        return;
      }
      if (message.type === "session.hello") {
        if (engine) {
          reject("hello-order");
          return;
        }
        if (diagnostics.openConversation) {
          conversation = diagnostics.openConversation(message.resumeConversationId);
          if (!conversation) {
            reject("busy", { stage: "hello" });
            return;
          }
        }
        conversationId = conversation?.conversationId ?? crypto.randomUUID();
        const context = conversation?.context;
        try {
          engine = factory({
            deviceId,
            conversationId,
            connectionId,
            ...(diagnostics.revision === undefined ? {} : { revision: diagnostics.revision }),
            ...(context ? { context, discardContext: () => conversation?.discard() } : {}),
          });
        } catch (error) {
          reject("engine-error", { stage: "hello", engineCode: engineFailureCode(error) });
          return;
        }
        // The phone's resume request and the decision on it, on the line that names the
        // connection, so the phone's log of the same connection joins it.
        log("v2-hello", {
          socket,
          connectionId,
          conversationId,
          resumeRequested: message.resumeConversationId !== undefined,
          resumed: conversation?.resumed ?? false,
          reason: conversation ? (conversation.freshReason ?? "resumed") : "no-store",
          contextTurns: context?.turns.length ?? 0,
        });
        send({
          type: "session.ready",
          protocolVersion: v2ProtocolVersion,
          conversationId,
          connectionId,
          ...(diagnostics.revision === undefined ? {} : { revision: diagnostics.revision }),
          ...(factory.usesTurnEnding ? { turnEnding: true as const } : {}),
        });
        if (!closed) idle();
        return;
      }
      if (message.type === "turn.start") {
        start(message.turnId, message.purpose);
        return;
      }
      if (message.type === "turn.ending" && !factory.usesTurnEnding) {
        reject("bad-message");
        return;
      }
      const turn = active;
      if (!turn || turn.id !== message.turnId) {
        // A hint about a turn that already ended on this side changes nothing.
        if (message.type === "turn.ending" && message.turnId <= lastTurnId) return;
        // Playback acknowledgments can cross a cancellation on the wire.
        if (message.type === "audio.ack" && message.turnId <= lastTurnId) return;
        // So can a cancel and the turn's own completion. The turn keeps its one completion,
        // and a question it asked is dropped. A later turn has already consumed or cleared it.
        if (message.type === "turn.cancel" && message.turnId === retiredTurnId) {
          if (cancelLogged !== retiredTurnId) {
            cancelLogged = retiredTurnId;
            log("v2-turn-cancel", {
              socket,
              connectionId,
              turn: retiredTurnId,
              queue: "unavailable",
            });
          }
          discardOrClose(clearConfirmation);
          return;
        }
        reject("turn-order");
        return;
      }
      if (message.type === "turn.cancel") {
        const now = performance.now();
        cancelLogged = turn.id;
        log("v2-turn-cancel", {
          socket,
          connectionId,
          turn: turn.id,
          ms: Math.round(now - turn.started),
          ...outputQueueSnapshot(
            {
              sent: turn.sent,
              played: turn.played,
              unacked: turn.output,
              lastAckAt: turn.lastAckAt,
            },
            now,
          ),
        });
        finish(turn, "cancelled");
      } else if (message.type === "turn.ending") {
        if (turn.commitAt !== undefined) {
          reject("turn-order");
          return;
        }
        turn.engine?.ending?.(message.by);
      } else if (message.type === "turn.commit") {
        if (turn.commitAt !== undefined || turn.captureBytes === 0) {
          reject("commit-order");
          return;
        }
        turn.commitAt = performance.now();
        log("v2-turn-commit", { socket, connectionId, turn: turn.id, frames: turn.received });
        void drain(turn);
      } else {
        if (message.sequence !== turn.played + 1 || message.sequence > turn.sent) {
          reject("ack-order");
          return;
        }
        turn.played += 1;
        turn.outputBytes -= turn.output.shift()!.bytes;
        turn.lastAckAt = performance.now();
        turn.wake?.();
      }
    } catch (error) {
      reject("engine-error", { stage: "message", engineCode: engineFailureCode(error) });
    }
  };

  sessionTimer = setTimeout(() => close(1008, "hello-timeout"), streamLimits.helloMs);
  return { receive, close };
};
