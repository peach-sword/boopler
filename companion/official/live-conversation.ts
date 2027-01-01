import { fixtureKey } from "./account.ts";
import { authorizedSocket } from "./authorized-socket.ts";
import { createLiveBudget, type LiveBudget } from "./live-budget.ts";
import {
  connectionFor,
  decodePcm,
  describeSettings,
  field,
  historyFits,
  instructionsFit,
  isRecord,
  liveInstructions,
  liveModel,
  liveSettings,
  opaqueId,
  readTranscript,
  refusedSettings,
  safeCode,
  type LiveEndpoint,
  type LiveMessage,
  type LiveSettings,
  type LiveTranscript,
} from "./live-protocol.ts";
import { handshakeStatus, parseEvent } from "./realtime.ts";
import { foreignWorkPrefix } from "./usage-file.ts";
import type {
  BackendReport,
  CompletionState,
  LedgerEntry,
  LiveRecord,
  UsageStore,
} from "./usage-store.ts";

// One spoken conversation over one GPT-Live session. Sound goes in and comes out at the same time,
// and OpenAI alone decides when to speak: nothing here detects speech, ends a question, asks for an
// answer, or ends the conversation because time passed. Three limits exist, and none is about what's
// said: how long a start and a close may take, and the money the caller allows.

export type LiveFaultCode =
  // Nothing was opened.
  | "history-invalid"
  | "instructions-invalid"
  | "price-unknown"
  | "allowance"
  | "conversation-exists"
  // The connection.
  | "connection"
  | "start-refused"
  | "start-timeout"
  | "settings-refused"
  | "session-unidentified"
  | "session-changed"
  | "disconnected"
  | "input-stalled"
  | "finalization-timeout"
  | "provider-closed"
  // What OpenAI sent.
  | "provider-error"
  | "malformed-event"
  | "unexpected-backend"
  | "usage-missing"
  | "usage-unpriced"
  // Money and its record.
  | "usage-not-saved"
  | "spend-limit";

export type LiveFault = {
  readonly code: LiveFaultCode;
  // Whether it ends the conversation.
  readonly fatal: boolean;
  // OpenAI's own code, an HTTP status, or the names of the settings it didn't confirm.
  readonly detail?: string;
  // The update OpenAI refused, when it named one.
  readonly updateId?: string;
};

export type LiveDelegation = { readonly id: string; readonly offsetMs: number };

export type LiveEvents = {
  // PCM16 at 16 kHz, to be played in this order. OpenAI doesn't say when an answer is over.
  readonly onAudio?: (pcm16: Uint8Array, sequence: number) => void;
  // Pieces of what was said. No piece says that a question or an answer is complete.
  readonly onTranscript?: (transcript: LiveTranscript) => void;
  // OpenAI hands work over. The event has no words: the caller knows them from the transcript.
  readonly onDelegation?: (delegation: LiveDelegation) => void;
  // OpenAI took an update into the conversation. It doesn't mean that anyone heard it.
  readonly onUpdate?: (updateId: string) => void;
  // The session's running total, in seconds.
  readonly onUsage?: (seconds: number) => void;
  readonly onFault?: (fault: LiveFault) => void;
};

export type LiveResult = {
  readonly conversation: string;
  // Why it ended: OpenAI's reason, "unconfirmed" without its last word, or "not-started".
  readonly reason: string;
  readonly fault?: LiveFault;
  // The session's record, left out when nothing was asked for. Its cost is unknown until settled.
  readonly usage?: LedgerEntry;
};

export type LiveReady = { readonly asked: LiveSettings; readonly reported: LiveSettings };

export class LiveError extends Error {
  readonly fault: LiveFault;
  constructor(fault: LiveFault) {
    super(fault.detail === undefined ? fault.code : `${fault.code} (${fault.detail})`);
    this.name = "LiveError";
    this.fault = fault;
  }
}

// How an update is used: said aloud in its own words, known but not said, or followed.
export type LiveUpdate = "commentary" | "thinking" | "instructions";

export type LiveConversation = {
  // Settles once OpenAI confirmed every setting and the session is on record, or rejects with a
  // LiveError. Sound can go out from then on.
  readonly ready: Promise<LiveReady>;
  // One piece of PCM16 at 16 kHz, in order, also through pauses and while an answer plays.
  readonly sendAudio: (pcm16: Uint8Array) => "sent" | "closed" | "invalid";
  // Gives the update's ID, or undefined when the conversation can't take it.
  readonly update: (kind: LiveUpdate, content: string, delegationId?: string) => string | undefined;
  readonly backend: {
    // Call it before separately billed work starts, with the most it can cost. False means don't.
    readonly begin: (work: {
      readonly id: string;
      readonly model: string;
      readonly mostPico: bigint;
    }) => Promise<boolean>;
    readonly finish: (id: string, report: BackendReport) => void;
  };
  // Stops taking sound at once, then waits for OpenAI's final usage within its limit.
  readonly close: () => Promise<LiveResult>;
  readonly closed: Promise<LiveResult>;
};

export type LiveClock = {
  readonly now: () => number;
  readonly schedule: (ms: number, run: () => void) => () => void;
};

const systemClock: LiveClock = {
  now: () => performance.now(),
  schedule: (ms, run) => {
    const timer = setTimeout(run, ms);
    return () => clearTimeout(timer);
  },
};

export type LiveOptions = {
  readonly endpoint: LiveEndpoint;
  // The caller's opaque name for the conversation. It gets one session, also across restarts.
  readonly conversation: string;
  readonly store: Pick<UsageStore, "live" | "durable" | "flushed">;
  // What this session may spend, read at the moment it opens, or why it may not.
  readonly allowance: () => { readonly pico: bigint } | { readonly hold: string };
  readonly instructions?: string;
  // The connection is made at once, and the session that costs something only begins after this.
  readonly sure?: Promise<void> | undefined;
  readonly voice?: string;
  readonly history?: readonly LiveMessage[];
  readonly events?: LiveEvents;
  readonly log?: (event: string, fields: Record<string, string | number | boolean>) => void;
  readonly limits?: LiveLimits;
  readonly clock?: LiveClock;
};

export type LiveLimits = { readonly startMs: number; readonly finalizeMs: number };
export const liveLimits: LiveLimits = { startMs: 15_000, finalizeMs: 15_000 };

// OpenAI may bill a little longer than it takes to hear from it, such as after a lost connection.
const closingMarginSeconds = 5;
const maxAudioBytes = 64_000;
// About six seconds of sound that the network didn't take.
const maxQueuedBytes = 256 * 1024;
const maxUpdateLength = 4_000;
const maxMalformed = 10;

const endStates: Readonly<Record<string, CompletionState>> = {
  close_requested: "completed",
  remote_hangup: "completed",
  expired: "incomplete",
  content: "incomplete",
  connection_lost: "failed",
};

type Refusal = readonly [LiveFaultCode, string?];
type Phase = "connecting" | "starting" | "open" | "closing" | "closed";

export const openLiveConversation = ({
  endpoint,
  conversation,
  store,
  allowance,
  instructions = liveInstructions(),
  history = [],
  sure,
  voice,
  events = {},
  log = () => undefined,
  limits: { startMs, finalizeMs } = liveLimits,
  clock = systemClock,
}: LiveOptions): LiveConversation => {
  const ready = Promise.withResolvers<LiveReady>();
  ready.promise.catch(() => undefined);
  const closed = Promise.withResolvers<LiveResult>();
  const { url, key, provider } = connectionFor(endpoint, fixtureKey);
  const settings = liveSettings(instructions, history, voice);
  const asked = describeSettings(settings);

  let phase: Phase = "connecting";
  let socket: WebSocket | undefined;
  let record: LiveRecord | undefined;
  let budget: LiveBudget | undefined;
  let sessionId: string | undefined;
  let startedAt = 0;
  let sequence = 0;
  let malformed = 0;
  let confirmed = false;
  let firstFatal: LiveFault | undefined;
  let reserving: Promise<void> = Promise.resolve();
  const cancels = new Map<string, () => void>();
  const delegations = new Set<string>();
  const updates = new Set<string>();
  const work = new Map<string, string>();

  // A caller's mistake must not cost the session its usage record.
  const tell = (run: () => void) => {
    try {
      run();
    } catch (error) {
      log("live-callback-failed", { name: error instanceof Error ? error.name : "unknown" });
    }
  };
  const disarm = (name: string) => {
    cancels.get(name)?.();
    cancels.delete(name);
  };
  const arm = (name: string, ms: number, run: () => void) => {
    disarm(name);
    cancels.set(name, clock.schedule(Math.max(0, ms), run));
  };
  const elapsedSeconds = () => (clock.now() - startedAt) / 1_000;
  const send = (event: Readonly<Record<string, unknown>>) => socket?.send(JSON.stringify(event));

  const fault = (code: LiveFaultCode, more: Omit<Partial<LiveFault>, "code"> = {}) => {
    const found: LiveFault = { fatal: false, ...more, code };
    log("live-fault", {
      code,
      fatal: found.fatal,
      ...(found.detail === undefined ? {} : { detail: found.detail }),
    });
    if (found.fatal) {
      firstFatal ??= found;
      ready.reject(new LiveError(found));
    }
    tell(() => events.onFault?.(found));
  };

  // The end, once. Whatever wasn't settled by now stays on record with an unknown cost.
  const end = (reason: string) => {
    if (phase === "closed") return;
    phase = "closed";
    for (const name of cancels.keys()) disarm(name);
    ready.reject(new LiveError(firstFatal ?? { code: "provider-closed", fatal: true }));
    socket?.close(1000);
    void reserving.then(store.flushed).then(() => {
      if (record !== undefined && !store.durable()) fault("usage-not-saved", { fatal: true });
      const usage = record?.entry();
      log("live-closed", { reason, settled: usage?.estimate.kind === "known" });
      closed.resolve({
        conversation,
        reason,
        ...(firstFatal === undefined ? {} : { fault: firstFatal }),
        ...(usage === undefined ? {} : { usage }),
      });
    });
  };

  const askToClose = () => {
    send({ type: "session.close", event_id: "close" });
    arm("finalize", finalizeMs, () => {
      fault("finalization-timeout");
      record?.finish("incomplete");
      end("unconfirmed");
    });
  };

  const shutDown = () => {
    if (phase === "closing" || phase === "closed") return;
    if (phase === "connecting") {
      record?.withdraw();
      return end("not-started");
    }
    phase = "closing";
    disarm("spend");
    // Before the session is acknowledged no command may follow. Its start or its limit comes first.
    if (sessionId !== undefined) askToClose();
  };

  const stop = (code: LiveFaultCode, more: Omit<Partial<LiveFault>, "code" | "fatal"> = {}) => {
    if (phase === "closed") return;
    fault(code, { ...more, fatal: true });
    shutDown();
  };

  // Runs once everything reported so far is on the disk, and stops the session if it can't be.
  const whenSaved = async (then: () => void = () => undefined) => {
    await store.flushed();
    if (store.durable()) then();
    else if (phase !== "closing") stop("usage-not-saved");
  };

  const armSpendStop = () => {
    if (budget === undefined || (phase !== "starting" && phase !== "open")) return;
    arm("spend", (budget.closeBySeconds() - elapsedSeconds()) * 1_000, () => stop("spend-limit"));
  };

  const garbled = () => {
    malformed += 1;
    if (malformed > maxMalformed) stop("malformed-event");
    else fault("malformed-event");
  };

  const onStarted = (event: Readonly<Record<string, unknown>>) => {
    const named = opaqueId(field(event, "session", "id"));
    if (sessionId !== undefined) return named === sessionId ? undefined : stop("session-changed");
    disarm("start");
    if (named === undefined || record?.bind(named) !== true) {
      // Without an ID of its own, its usage can't be told apart from another session's.
      fault("session-unidentified", { fatal: true });
      phase = "closing";
      return askToClose();
    }
    sessionId = named;
    if (phase === "closing") return askToClose();
    const reported = describeSettings(event.session);
    log("live-settings", { ...reported });
    const refused = refusedSettings(asked, reported);
    if (refused.length > 0) return stop("settings-refused", { detail: refused.join(",") });
    phase = "open";
    void whenSaved(() => {
      confirmed = true;
      ready.resolve({ asked, reported });
    });
  };

  const onUsage = (usage: unknown) => {
    const seconds = field(usage, "seconds");
    const kept = record?.progress(usage) ?? "unreadable";
    if (kept === "unreadable" || typeof seconds !== "number") return garbled();
    // Paused or video time costs something else, so the allowance can't be kept any more.
    if (kept === "unpriced" && phase !== "closing") stop("usage-unpriced");
    void whenSaved();
    tell(() => events.onUsage?.(seconds));
    if (phase === "open" && budget !== undefined && seconds >= budget.closeBySeconds())
      stop("spend-limit");
  };

  const onSessionClosed = (event: Readonly<Record<string, unknown>>) => {
    const reported = field(event, "session", "id");
    const named = opaqueId(reported);
    const reason = safeCode(event.reason) ?? "unconfirmed";
    const state = endStates[reason] ?? "incomplete";
    const own =
      sessionId === undefined
        ? named !== undefined && record?.bind(named) === true
        : reported === undefined || named === sessionId;
    record?.finish(state, own ? event.usage : undefined);
    if (record?.entry()?.final !== true) fault("usage-missing");
    if (phase !== "closing") fault("provider-closed", { fatal: true, detail: reason });
    end(reason);
  };

  // Only work Boopler hands out itself is expected. Anything OpenAI runs on its own costs extra.
  const onForeignWork = (event: Readonly<Record<string, unknown>>) => {
    const response = field(event, "event", "response");
    const id = opaqueId(field(response, "id"))?.slice(0, 100);
    if (id !== undefined) {
      const usage = field(response, "usage");
      store.live.backend({
        provider,
        id: `${foreignWorkPrefix}${id}`,
        model: opaqueId(field(response, "model")) ?? "unknown",
        conversation,
        ...(isRecord(usage) ? { usage, state: "completed" } : {}),
      });
    }
    if (phase !== "closing") stop("unexpected-backend");
  };

  const onError = (event: Readonly<Record<string, unknown>>) => {
    const detail =
      safeCode(field(event, "error", "code")) ?? safeCode(field(event, "error", "type"));
    const command = field(event, "error", "client_event_id");
    const updateId = typeof command === "string" && updates.delete(command) ? command : undefined;
    const more = {
      ...(detail === undefined ? {} : { detail }),
      ...(updateId === undefined ? {} : { updateId }),
    };
    if (sessionId !== undefined) return fault("provider-error", more);
    // OpenAI doesn't say whether a refused start is free, so its cost stays unknown.
    fault("start-refused", { ...more, fatal: true });
    record?.finish("failed");
    end("unconfirmed");
  };

  const onMessage = (data: unknown) => {
    if (phase === "closed" || phase === "connecting") return;
    const event = parseEvent(data);
    if (event === undefined) return garbled();
    const { type } = event;
    if (type === "session.started") return onStarted(event);
    if (type === "session.closed") return onSessionClosed(event);
    if (type === "error") return onError(event);
    if (type === "response.event" || type === "decision.event") return onForeignWork(event);
    if (sessionId === undefined) return;
    if (type === "session.usage.updated") return onUsage(event.usage);
    if (type === "session.input_transcript.delta" || type === "session.output_transcript.delta") {
      const speaker = type === "session.input_transcript.delta" ? "user" : "assistant";
      const transcript = readTranscript(event, speaker);
      return transcript === undefined ? garbled() : tell(() => events.onTranscript?.(transcript));
    }
    if (type === "session.output_audio.delta") {
      // Sound that arrives after the end was asked for belongs to nobody any more.
      if (phase !== "open") return;
      const pcm16 = decodePcm(event.delta);
      if (pcm16 === undefined) return garbled();
      const place = sequence;
      sequence += 1;
      return tell(() => events.onAudio?.(pcm16, place));
    }
    if (type === "session.delegation.created") {
      if (phase !== "open") return;
      if (field(event, "delegation", "target") !== "client") return stop("unexpected-backend");
      const id = opaqueId(field(event, "delegation", "id"));
      const offsetMs = event.offset_ms;
      if (id === undefined || typeof offsetMs !== "number") return garbled();
      if (delegations.has(id)) return;
      delegations.add(id);
      return tell(() => events.onDelegation?.({ id, offsetMs }));
    }
    if (
      typeof type === "string" &&
      /^session\.(instructions|thinking|commentary)\.appended$/.test(type)
    ) {
      const id = event.client_event_id;
      if (typeof id === "string" && updates.delete(id)) tell(() => events.onUpdate?.(id));
    }
  };

  const onOpen = () =>
    whenSaved(() => {
      if (phase !== "connecting") return;
      phase = "starting";
      startedAt = clock.now();
      send({ type: "session.start", event_id: "start", session: settings });
      armSpendStop();
    });

  const lost = (detail?: string) => {
    if (phase === "closed") return;
    if (phase === "connecting") return stop("connection", detail === undefined ? {} : { detail });
    fault("disconnected", { fatal: phase !== "closing", ...(detail ? { detail } : {}) });
    record?.finish("failed");
    end("unconfirmed");
  };

  const connect = () => {
    socket = authorizedSocket(url, key);
    socket.addEventListener("open", () => void (sure ? sure.then(onOpen) : onOpen()));
    socket.addEventListener("message", ({ data }) => onMessage(data));
    socket.addEventListener("error", (event) => {
      const status = handshakeStatus((event as ErrorEvent).message);
      lost(status === undefined ? undefined : `http-${status}`);
    });
    socket.addEventListener("close", ({ code }) => lost(`closed-${code}`));
    arm("start", startMs, () => {
      if (phase === "connecting") return stop("start-timeout");
      fault("start-timeout", { fatal: true });
      record?.finish("failed");
      end("unconfirmed");
    });
  };

  // What this conversation may spend. Sets its budget, or says why there's none.
  const unaffordable = (): Refusal | undefined => {
    const terms = store.live.terms(provider, liveModel);
    if (terms?.currency !== "USD") return ["price-unknown"];
    const allowed = allowance();
    if ("hold" in allowed) return ["allowance", safeCode(allowed.hold) ?? "hold"];
    budget = createLiveBudget({
      allowancePico: allowed.pico,
      terms,
      closingSeconds: Math.ceil(finalizeMs / 1_000) + closingMarginSeconds,
    });
    return budget === undefined ? ["allowance", "too-small"] : undefined;
  };

  // Everything that has to be certain before a connection is made. The allowance is read and the
  // record saved in one step for the whole profile, so two starts can't both spend what's left.
  const reserve = async (): Promise<Refusal | undefined> => {
    if (!historyFits(history)) return ["history-invalid"];
    if (!instructionsFit(instructions)) return ["instructions-invalid"];
    let refusal = undefined as Refusal | undefined;
    record = await store.live.begin({ provider, model: liveModel, conversation }, () => {
      refusal = unaffordable();
      return refusal === undefined;
    });
    if (refusal !== undefined || record !== undefined) return refusal;
    return [store.durable() ? "conversation-exists" : "usage-not-saved"];
  };

  const start = async () => {
    const refusal = await reserve();
    // It was closed in the meantime.
    if (phase !== "connecting") return record?.withdraw();
    if (refusal === undefined) {
      log("live-opening", { ...asked, standIn: endpoint.kind === "stand-in" });
      return connect();
    }
    const [code, detail] = refusal;
    stop(code, detail === undefined ? {} : { detail });
  };
  reserving = start();

  // Stops the session once a save has failed: no sound or text goes out after that. A save may
  // still be running while sound flows. The store is shared, so a failure anywhere in it counts.
  const accepting = () => {
    if (phase !== "open" || !confirmed) return false;
    if (store.durable()) return true;
    stop("usage-not-saved");
    return false;
  };

  return {
    ready: ready.promise,
    closed: closed.promise,
    sendAudio: (pcm16) => {
      if (!accepting() || socket?.readyState !== WebSocket.OPEN) return "closed";
      if (pcm16.byteLength === 0 || pcm16.byteLength % 2 || pcm16.byteLength > maxAudioBytes)
        return "invalid";
      if (socket.bufferedAmount > maxQueuedBytes) {
        stop("input-stalled");
        return "closed";
      }
      send({ type: "session.input_audio.append", audio: Buffer.from(pcm16).toString("base64") });
      return "sent";
    },
    update: (kind, content, delegationId) => {
      if (!accepting() || content.length > maxUpdateLength) return undefined;
      if (delegationId !== undefined && !delegations.has(delegationId)) return undefined;
      const id = `update-${crypto.randomUUID()}`;
      updates.add(id);
      send({
        type: `session.${kind}.append`,
        event_id: id,
        delegation_id: delegationId ?? null,
        content,
      });
      return id;
    },
    backend: {
      begin: async ({ id, model, mostPico }) => {
        if (!accepting() || opaqueId(id) === undefined || work.has(id)) return false;
        if (budget?.hold(id, mostPico, elapsedSeconds()) !== true) return false;
        work.set(id, model);
        armSpendStop();
        store.live.backend({ provider, id, model, conversation });
        await whenSaved();
        return accepting();
      },
      finish: (id, report) => {
        const model = work.get(id);
        if (model === undefined) return;
        const entry = store.live.backend({
          ...report,
          provider,
          id,
          model,
          conversation,
          state: "completed",
        });
        if (entry?.estimate.kind === "known") budget?.settle(id, BigInt(entry.estimate.picoUnits));
        armSpendStop();
        void whenSaved();
      },
    },
    close: () => {
      shutDown();
      return closed.promise;
    },
  };
};
