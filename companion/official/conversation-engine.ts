import { AsyncLocalStorage } from "node:async_hooks";

import type { ConversationMemory } from "../../shared/memory/conversations.ts";
import type { StartupItem } from "../../shared/memory/startup.ts";
import { createPcmFrameChunker } from "../../shared/pcm.ts";
import { streamLimits } from "../../shared/v2-protocol.ts";
import type { ToolHub } from "../../shared/tool-hub.ts";
import { createConversationCore, within } from "../../shared/v3-conversation.ts";
import {
  ConversationError,
  type CloseReceipt,
  type ConversationEngine,
  type ConversationEvents,
  type VoiceConversation,
} from "../../shared/v3-engine.ts";
import type { ConversationObserver } from "../../shared/v3-parts.ts";
import { v3Limits, type FailureCode } from "../../shared/v3-protocol.ts";
import type { Place } from "../../shared/v3-words.ts";
import { fixtureKey } from "./account.ts";
import { createBackendWork, type AskBackend } from "./backend-work.ts";
import { createLiveAgent } from "./live-agent.ts";
import {
  LiveError,
  liveLimits,
  openLiveConversation,
  type LiveConversation,
  type LiveFault,
  type LiveLimits,
  type LiveOptions,
} from "./live-conversation.ts";
import {
  appBackend,
  connectionFor,
  liveInstructions,
  liveModel,
  sayMark,
  type LiveEndpoint,
} from "./live-protocol.ts";
import type { Responses, ResponsesAnswer } from "./responses.ts";
import { createSpeechParts } from "./speech-parts.ts";
import type { UsageStore } from "./usage-store.ts";

// Official's side of a continuous conversation: one GPT-Live session per conversation with the
// owner's own API key, and OpenAI's text model for what the voice hands over. Everything about
// questions, changes, the goodbye and the memory is the shared core's, the same as in Private.

export type OfficialConversationOptions = {
  readonly endpoint: LiveEndpoint;
  readonly responses: Responses;
  readonly account: string;
  readonly store: Pick<UsageStore, "live" | "durable" | "flushed">;
  readonly allowance: LiveOptions["allowance"];
  readonly toolHub?: ToolHub;
  // Who pays for a web search the tool host runs, found by the conversation that asked for it.
  readonly payers?: AsyncLocalStorage<AskBackend>;
  readonly memory?: ConversationMemory;
  // What the people at home want from him, in their own words. Asked again for every conversation.
  readonly instructions?: () => string;
  // Where this Boopler is. Asked again for everything that somebody wants, because they can move him.
  readonly place?: (boopler: string) => Place | undefined;
  readonly progressMs?: number;
  readonly workStallMs?: number;
  readonly limits?: LiveLimits;
  readonly log?: (event: string, fields: Record<string, unknown>) => void;
  // Takes what was said, which the log never holds. The software shows it to the people at home.
  readonly record?: ConversationObserver;
};

// OpenAI takes 500 tokens for one update.
const maxSpokenChars = 1_200;

const isMoney = (code: string) => /quota|billing|spend|credit|payment/.test(code);

// What a fault of the voice session means for the person at the button.
export const failureFor = (
  { code, detail = "" }: Pick<LiveFault, "code" | "detail">,
  opened: boolean,
): FailureCode => {
  if (detail === "http-401" || detail === "http-403" || detail === "invalid_api_key")
    return "account-changed";
  const stopsMoney = [
    "allowance",
    "price-unknown",
    "spend-limit",
    "usage-not-saved",
    "usage-unpriced",
    "unexpected-backend",
  ];
  if (stopsMoney.includes(code) || isMoney(detail)) return "usage-stopped";
  if (!opened) return "provider-unavailable";
  if (code === "disconnected" || code === "provider-closed") return "provider-ended";
  return code === "input-stalled" ? "input-stalled" : "provider-error";
};

// Why the text model refuses every request, or undefined when only this one failed. Without it nothing
// the voice hands over can run.
export const refusalOf = (answer: ResponsesAnswer): FailureCode | undefined => {
  if (answer.ok) return undefined;
  if (answer.status === 401) return "account-changed";
  if (isMoney(answer.code ?? "")) return "usage-stopped";
  return answer.status === 403 || answer.status === 404 ? "activity-unsupported" : undefined;
};

const createOfficialConversation = (
  options: OfficialConversationOptions & {
    readonly deviceId: string;
    readonly credential?: string;
    readonly log: NonNullable<OfficialConversationOptions["log"]>;
    // Keeps the companion's cleanup waiting for the final usage after the gateway went on.
    readonly track: (work: Promise<unknown>) => void;
  },
  { conversationId, generation }: { readonly conversationId: string; readonly generation: number },
  events: ConversationEvents,
): VoiceConversation => {
  const { endpoint, store, account, toolHub, memory, payers, track } = options;
  const own = options.instructions?.() ?? "";
  const place = () => options.place?.(options.deviceId);
  const { provider } = connectionFor(endpoint, fixtureKey);
  const lifetime = new AbortController();
  let live: LiveConversation | undefined;
  let isOpen = false;
  let remembered: readonly StartupItem[] = [];
  let backend: AskBackend | undefined;
  // Before the session opens nothing can be paid for.
  const ask: AskBackend = async (...work) => backend?.(...work);
  // Only what this very Boopler may use.
  const tools = () => toolHub?.definitions(account, options.deviceId) ?? [];

  // He says exactly this next.
  const exactly = (text: string) => {
    const words = text.slice(0, maxSpokenChars);
    parts.expect(words);
    return `${sayMark} ${words}`;
  };
  const say = (text: string) => void live?.update("commentary", exactly(text));

  // A web search inside a tool call belongs to this conversation, wherever the host runs it.
  const paidHub: ToolHub | undefined = toolHub && {
    ...toolHub,
    openConversation: (identity) => {
      const conversation = toolHub.openConversation(identity);
      return {
        ...conversation,
        call: (...request) =>
          payers
            ? payers.run(ask, () => conversation.call(...request))
            : conversation.call(...request),
      };
    },
  };

  const core = createConversationCore({
    route: "official",
    name: "official",
    deviceId: options.deviceId,
    ...(options.credential === undefined ? {} : { credential: options.credential }),
    conversationId,
    generation,
    events,
    ...(paidHub === undefined ? {} : { toolHub: paidHub }),
    ...(memory === undefined ? {} : { memory }),
    // Told to, OpenAI's text model still writes nothing beside its tool calls. So the host speaks.
    progressMs: options.progressMs ?? 8_000,
    ...(options.workStallMs === undefined ? {} : { workStallMs: options.workStallMs }),
    log: options.log,
    ...(options.record === undefined ? {} : { record: options.record }),
    provider: {
      say,
      stopWork: (id, instead) => agent.stop(id, instead && exactly(instead)),
    },
  });
  const parts = createSpeechParts(core.hear);

  const agent = createLiveAgent({
    core,
    ask: async (...work) => watch(await ask(...work)),
    update: (kind, text, delegationId) => void live?.update(kind, text, delegationId),
    tools,
    // From then on, nothing of it goes out any more, also not for his last answer.
    memory: () => (core.hasForgotten() ? [] : remembered),
    own,
    place,
    handedOver: parts.handedOver,
  });

  const fail = (code: FailureCode, source: string, detail?: string) => {
    core.log("conversation-failed", { code, source, ...(detail === undefined ? {} : { detail }) });
    if (isOpen) events.failed(code);
    else lifetime.abort(new ConversationError(code, source));
  };

  function watch(answer: ResponsesAnswer | undefined) {
    const code = answer && refusalOf(answer);
    if (code && core.isTaking()) fail(code, "text-model");
    return answer;
  }

  const chunker = createPcmFrameChunker();
  // OpenAI sends a tenth of a second at a time, more than the chunker takes at once.
  const framesOf = (pcm16: Uint8Array) =>
    Array.from({ length: Math.ceil(pcm16.byteLength / streamLimits.frameBytes) }, (_, index) =>
      pcm16.subarray(index * streamLimits.frameBytes, (index + 1) * streamLimits.frameBytes),
    ).flatMap(chunker.push);
  const open = async () => {
    const startedAt = performance.now();
    const { signal } = lifetime;
    try {
      const saved = await core.openMemory(account);
      core.openDesk(account, () => signal.aborted);
      // A clear since the memory was read must not reach OpenAI with the old text.
      const isKept = await core.checkMemory();
      signal.throwIfAborted();
      if (!isKept) throw new ConversationError("internal", "the memory was cleared");
      remembered = saved.items;
      const session = openLiveConversation({
        endpoint,
        conversation: conversationId,
        store,
        allowance: options.allowance,
        instructions: liveInstructions(appBackend(tools()), own, place()),
        history: saved.items,
        ...(options.limits === undefined ? {} : { limits: options.limits }),
        log: (event, fields) => options.log(event, { conversationId, generation, ...fields }),
        events: {
          onAudio: (pcm16) => {
            for (const frame of framesOf(pcm16)) core.hearProvider(frame);
          },
          onTranscript: ({ speaker, text }) => parts.piece(speaker, text),
          onDelegation: agent.delegated,
          onFault: (fault) => {
            if (fault.fatal && core.isTaking() && isOpen)
              fail(failureFor(fault, true), fault.code, fault.detail);
          },
        },
      });
      live = session;
      const stop = () => void session.close();
      signal.addEventListener("abort", stop, { once: true });
      if (signal.aborted) stop();
      const work = createBackendWork({
        live: session,
        usage: store.live,
        provider,
        responses: options.responses,
        look: core.look,
      });
      backend = work.ask;
      track(session.closed.then(work.settled).then(store.flushed));
      const { reported } = await session.ready;
      signal.throwIfAborted();
      isOpen = true;
      core.begin();
      core.log("conversation-open", {
        requestedModel: liveModel,
        reportedModel: reported.model,
        tools: tools().length,
        memoryItems: saved.items.length,
        ownInstructions: own.length,
        openMs: Math.round(performance.now() - startedAt),
      });
      return { memory: saved.state };
    } catch (error) {
      const reason: unknown = signal.aborted ? signal.reason : error;
      const failure =
        reason instanceof ConversationError
          ? reason
          : reason instanceof LiveError
            ? new ConversationError(failureFor(reason.fault, false), reason.message)
            : new ConversationError("provider-unavailable", "GPT-Live didn't start");
      core.log("startup-failed", {
        code: failure.code,
        ...(reason instanceof LiveError
          ? { fault: reason.fault.code, detail: reason.fault.detail ?? "" }
          : {}),
      });
      throw failure;
    }
  };
  const opened = open();
  void opened.catch(() => undefined);

  let closing: Promise<CloseReceipt> | undefined;
  const close = () =>
    (closing ??= (async () => {
      core.cancelWork();
      isOpen = false;
      lifetime.abort(new ConversationError("internal", "conversation closed"));
      const settled = core.settleWork();
      await opened.catch(() => undefined);
      // The person doesn't wait for the last usage: the session goes on until it's on record.
      const confirmed =
        live === undefined ||
        (await within(live.close(), v3Limits.providerCloseMs, () => new Error("late")).then(
          ({ reason }) => reason !== "unconfirmed",
          () => false,
        ));
      parts.end();
      await core.endMemory();
      const unresolvedWork = await settled;
      core.dispose()?.release();
      remembered = [];
      core.log("conversation-closed", { confirmed, unresolvedWork });
      return { confirmed, unresolvedWork };
    })());

  return {
    opened,
    appendAudio: async (pcm16) => {
      if (isOpen && core.isTaking()) live?.sendAudio(pcm16);
    },
    played: core.played,
    cancelWork: core.cancelWork,
    farewell: () => core.farewell(() => closing !== undefined),
    close,
  };
};

export const createOfficialConversationEngine = (
  options: OfficialConversationOptions,
): ConversationEngine & {
  // Whether this is the account whose key opens every session of this start.
  readonly hasAccount: (account: string) => boolean;
  // Closes every conversation and waits until what they cost is on record.
  readonly closeAll: () => Promise<void>;
} => {
  const { record, log = () => undefined } = options;
  const { finalizeMs } = options.limits ?? liveLimits;
  const open = new Set<VoiceConversation>();
  const finishing = new Set<Promise<unknown>>();
  const track = (work: Promise<unknown>) => {
    const done = work.catch(() => undefined);
    finishing.add(done);
    void done.finally(() => finishing.delete(done));
  };

  const connect: ConversationEngine = ({ deviceId, connectionId, credential }) => {
    const connection = connectionId.slice(0, 8);
    let conversation: VoiceConversation | undefined;
    return {
      open: (identity, events) => {
        const mine = createOfficialConversation(
          {
            ...options,
            deviceId,
            ...(credential === undefined ? {} : { credential }),
            log: (event, fields) => log(event, { connection, ...fields }),
            ...(record && {
              record: (event, fields) => record(event, { connection, ...fields }),
            }),
            track,
          },
          identity,
          events,
        );
        conversation = mine;
        open.add(mine);
        const close = () => mine.close().finally(() => open.delete(mine));
        return { ...mine, close };
      },
      close: async () => {
        await conversation?.close();
      },
    };
  };

  return Object.assign(connect, {
    hasAccount: (account: string) => account === options.account,
    closeAll: async () => {
      await Promise.allSettled([...open].map((conversation) => conversation.close()));
      await within(Promise.all(finishing), finalizeMs + 2_000, () => new Error("late")).catch(() =>
        log("usage-unfinished", { conversations: finishing.size }),
      );
    },
  });
};
