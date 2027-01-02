import { AsyncLocalStorage } from "node:async_hooks";

import type { ConversationMemory } from "../../shared/memory/conversations.ts";
import type { MemoryOwner } from "../../shared/memory/files.ts";
import type { Stretch } from "../../shared/memory/record.ts";
import type { StartupItem } from "../../shared/memory/startup.ts";
import { aboveAudibleFloor, createPcmFrameChunker, int16ToBytes } from "../../shared/pcm.ts";
import { streamLimits } from "../../shared/v2-protocol.ts";
import type { ToolHub } from "../../shared/tool-hub.ts";
import { createConversationCore, within } from "../../shared/v3-conversation.ts";
import {
  ConversationError,
  type CloseReceipt,
  type ConversationEngine,
  type ConversationEvents,
  type VoiceConnection,
  type VoiceConversation,
} from "../../shared/v3-engine.ts";
import type { ConversationObserver } from "../../shared/v3-parts.ts";
import { v3Limits, type FailureCode } from "../../shared/v3-protocol.ts";
import { hostWords, type Place, type SpokenLanguage } from "../../shared/v3-words.ts";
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
  answerPrompt,
  appBackend,
  connectionFor,
  firstVoice,
  historyFits,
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
  // One of OpenAI's voices. Asked again for every conversation, because none of them can change in the middle.
  readonly voice?: () => string;
  // Where this Boopler is. Asked again for everything that somebody wants, because they can move him.
  readonly place?: (boopler: string) => Place | undefined;
  readonly defaultLanguage?: () => SpokenLanguage;
  readonly onNotesFiltered?: (
    owner: Pick<MemoryOwner, "deviceId" | "account">,
    stretch: Stretch,
  ) => void;
  readonly speak?: (
    text: string,
    language: SpokenLanguage,
    signal: AbortSignal,
  ) => AsyncIterable<Int16Array>;
  readonly progressMs?: number;
  readonly workStallMs?: number;
  readonly limits?: LiveLimits;
  readonly log?: (event: string, fields: Record<string, unknown>) => void;
  // Takes what was said, which the log never holds. The software shows it to the people at home.
  readonly record?: ConversationObserver;
};

// OpenAI takes 500 tokens for one update.
const maxSpokenChars = 1_200;
const speakingNowMs = 400;
const noticeMs = 6_000;
const retryWorkId = "content-filter-retry";

const framesOf = (chunker: ReturnType<typeof createPcmFrameChunker>, pcm16: Uint8Array) =>
  Array.from({ length: Math.ceil(pcm16.byteLength / streamLimits.frameBytes) }, (_, index) =>
    pcm16.subarray(index * streamLimits.frameBytes, (index + 1) * streamLimits.frameBytes),
  ).flatMap(chunker.push);

const isMoney = (code: string) => /quota|billing|spend|credit|payment/.test(code);

export const isContentFilter = ({ code, detail }: Pick<LiveFault, "code" | "detail">) =>
  (code === "provider-closed" && detail === "content") ||
  (code === "start-refused" && detail === "content_filter");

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
  if (isContentFilter({ code, detail })) return "content-filtered";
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
    // Voices that OpenAI doesn't have any more.
    readonly goneVoices: Set<string>;
  },
  { asks, conversationId, generation, sure }: Parameters<VoiceConnection["open"]>[0],
  events: ConversationEvents,
): VoiceConversation => {
  const { endpoint, store, account, toolHub, memory, payers, track } = options;
  const own = options.instructions?.() ?? "";
  let voice = options.voice?.() ?? firstVoice;
  if (options.goneVoices.has(voice)) voice = firstVoice;
  const place = () => options.place?.(options.deviceId);
  const { provider } = connectionFor(endpoint, fixtureKey);
  const lifetime = new AbortController();
  const conversationStartedAt = new Date().toISOString();
  const allSessions: LiveConversation[] = [];
  let live: LiveConversation | undefined;
  let openingSession: LiveConversation | undefined;
  let isOpen = false;
  let hasRetried = false;
  let retrying: Promise<void> | undefined;
  let isStoppingAfterFilter = false;
  let loadedStretch: Stretch | undefined;
  let remembered: readonly StartupItem[] = [];
  let backend: AskBackend | undefined;
  let lastLoudMicAt = Number.NEGATIVE_INFINITY;
  let lastPlayedPlace = 0;
  let playedWaiter: (() => void) | undefined;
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
    ...(asks === undefined ? {} : { asks }),
    events,
    ...(paidHub === undefined ? {} : { toolHub: paidHub }),
    ...(memory === undefined ? {} : { memory }),
    ...(options.defaultLanguage === undefined
      ? {}
      : { defaultLanguage: options.defaultLanguage() }),
    // Told to, OpenAI's text model still writes nothing beside its tool calls. So the host speaks.
    progressMs: options.progressMs ?? 8_000,
    ...(options.workStallMs === undefined ? {} : { workStallMs: options.workStallMs }),
    log: options.log,
    ...(options.record === undefined ? {} : { record: options.record }),
    provider: {
      stopsByItself: true,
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

  const hideNotes = (stretch: Stretch) =>
    options.onNotesFiltered?.({ deviceId: options.deviceId, account }, stretch);

  const stopAfterFilter = async (fault: LiveFault) => {
    if (isStoppingAfterFilter) return;
    isStoppingAfterFilter = true;
    hideNotes({ from: conversationStartedAt, to: new Date().toISOString() });
    events.work(retryWorkId, false);
    const sentence = hostWords.contentFiltered[core.language()];
    if (isOpen && core.isTaking()) {
      events.caption("assistant", sentence);
      if (options.speak) {
        const stopSpeak = AbortSignal.any([lifetime.signal, AbortSignal.timeout(noticeMs)]);
        const chunker = createPcmFrameChunker();
        let lastPlace = 0;
        const send = (frame: Uint8Array) => {
          const atPlace = events.audio(frame, { kind: "other" });
          if (atPlace > 0) lastPlace = atPlace;
        };
        try {
          for await (const samples of options.speak(sentence, core.language(), stopSpeak)) {
            if (stopSpeak.aborted || !core.isTaking()) break;
            for (const frame of framesOf(chunker, int16ToBytes(samples))) send(frame);
          }
          if (!stopSpeak.aborted && core.isTaking())
            for (const frame of chunker.flush()) send(frame);
          if (lastPlace > 0 && !stopSpeak.aborted && core.isTaking()) {
            await new Promise<void>((resolve) => {
              const done = () => {
                if (lastPlayedPlace < lastPlace && !stopSpeak.aborted && core.isTaking()) return;
                playedWaiter = undefined;
                stopSpeak.removeEventListener("abort", done);
                resolve();
              };
              playedWaiter = done;
              stopSpeak.addEventListener("abort", done, { once: true });
              done();
            });
          }
        } catch {
          // Still end cleanly below if local voice isn't available.
        }
      }
    }
    if (core.isTaking()) fail("content-filtered", fault.code, fault.detail);
  };

  /** With what somebody has put on a press at the end. If all of it is too much, the oldest notes go. */
  const withAsked = (history: readonly StartupItem[]): readonly StartupItem[] => {
    if (asks === undefined) return history;
    let all: readonly StartupItem[] = [...history, { role: "user", text: asks }];
    while (all.length > 1 && !historyFits(all)) all = all.slice(1);
    return all;
  };

  const startSession = (
    sessionConversation: string,
    history: readonly StartupItem[],
  ): LiveConversation => {
    const { signal } = lifetime;
    const chunker = createPcmFrameChunker();
    let sawContentFilter = false;
    const session = openLiveConversation({
      endpoint,
      conversation: sessionConversation,
      store,
      allowance: options.allowance,
      instructions: liveInstructions(appBackend(tools()), own, place()),
      history,
      sure,
      voice,
      ...(options.limits === undefined ? {} : { limits: options.limits }),
      log: (event, fields) => options.log(event, { conversationId, generation, ...fields }),
      events: {
        onAudio: (pcm16) => {
          if (live !== session || isStoppingAfterFilter) return;
          sawContentFilter = false;
          for (const frame of framesOf(chunker, pcm16)) core.hearProvider(frame);
        },
        onTranscript: ({ speaker, text }) => {
          if (live !== session || isStoppingAfterFilter) return;
          sawContentFilter = false;
          parts.piece(speaker, text);
        },
        onDelegation: (delegation) => {
          if (live !== session || isStoppingAfterFilter) return;
          agent.delegated(delegation);
        },
        onFault: (fault) => {
          if (live !== session) return;
          if (!fault.fatal) {
            if (fault.code === "provider-error" && fault.detail === "content_filter")
              sawContentFilter = true;
            return;
          }
          if (session === openingSession || !core.isTaking() || !isOpen) return;
          if (isContentFilter(fault) || (sawContentFilter && fault.code === "disconnected"))
            void onFilterFault(session, fault);
          else fail(failureFor(fault, true), fault.code, fault.detail);
        },
      },
    });
    live = session;
    allSessions.push(session);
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
    return session;
  };

  // On the first content-filter stop, open one clean replacement session without saved notes.
  const onFilterFault = async (session: LiveConversation, fault: LiveFault) => {
    if (live !== session || !core.isTaking() || lifetime.signal.aborted || isStoppingAfterFilter)
      return;
    if (hasRetried) return stopAfterFilter(fault);
    hasRetried = true;
    if (loadedStretch) hideNotes(loadedStretch);
    remembered = [];
    const pending = core.restart(performance.now() - lastLoudMicAt < speakingNowMs);
    parts.end();
    events.work(retryWorkId, true);

    const history: readonly StartupItem[] =
      pending.kind === "answer" ? [{ role: "user", text: pending.text }] : [];
    const next = startSession(`${conversationId}:retry`, history);
    openingSession = next;
    const done = (async () => {
      try {
        await next.ready;
      } catch (error) {
        if (lifetime.signal.aborted || !core.isTaking() || isStoppingAfterFilter) return;
        const nextFault = error instanceof LiveError ? error.fault : undefined;
        if (nextFault && isContentFilter(nextFault)) return stopAfterFilter(nextFault);
        fail(
          nextFault ? failureFor(nextFault, true) : "provider-ended",
          nextFault?.code ?? "retry-failed",
          nextFault?.detail,
        );
        return;
      } finally {
        if (openingSession === next) openingSession = undefined;
        events.work(retryWorkId, false);
      }
      if (lifetime.signal.aborted || !core.isTaking() || live !== next) return;
      core.log("content-filter-restarted", { pending: pending.kind });
      if (pending.kind === "answer") next.update("commentary", answerPrompt);
      else
        say(
          (pending.kind === "changed" ? hostWords.restartedChanged : hostWords.sayAgain)[
            core.language()
          ],
        );
    })().finally(() => {
      if (retrying === done) retrying = undefined;
    });
    retrying = done;
  };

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
      loadedStretch = saved.stretch;
      remembered = saved.items;
      let memoryState = saved.state;
      let session = startSession(conversationId, withAsked(saved.items));
      openingSession = session;
      let reported;
      // OpenAI only says "forbidden" when a voice is gone, and that can also mean something else. If its first voice works, it was the voice.
      const ready = async () => {
        try {
          return await session.ready;
        } catch (error) {
          const isRefused = error instanceof LiveError && error.fault.detail === "forbidden";
          if (signal.aborted || !isRefused || voice === firstVoice) throw error;
          const gone = voice;
          voice = firstVoice;
          session = startSession(`${conversationId}:voice`, withAsked(saved.items));
          openingSession = session;
          const begun = await session.ready;
          options.goneVoices.add(gone);
          core.log("voice-gone", { voice: gone });
          return begun;
        }
      };
      try {
        ({ reported } = await ready());
      } catch (error) {
        if (
          !signal.aborted &&
          !hasRetried &&
          error instanceof LiveError &&
          isContentFilter(error.fault)
        ) {
          hasRetried = true;
          if (loadedStretch) hideNotes(loadedStretch);
          remembered = [];
          memoryState = "fresh";
          core.log("content-filter-restarted", { pending: "startup" });
          session = startSession(`${conversationId}:retry`, withAsked([]));
          openingSession = session;
          ({ reported } = await session.ready);
        } else {
          throw error;
        }
      } finally {
        openingSession = undefined;
      }
      signal.throwIfAborted();
      isOpen = true;
      core.begin();
      if (asks !== undefined) {
        parts.piece("user", asks);
        parts.end();
        session.update("commentary", answerPrompt);
      }
      core.log("conversation-open", {
        requestedModel: liveModel,
        reportedModel: reported.model,
        tools: tools().length,
        memoryItems: remembered.length,
        ownInstructions: own.length,
        openMs: Math.round(performance.now() - startedAt),
      });
      return { memory: memoryState };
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
      playedWaiter?.();
      const settled = core.settleWork();
      await opened.catch(() => undefined);
      await retrying?.catch(() => undefined);
      // The person doesn't wait for the last usage: the sessions go on until they're on record.
      const confirmed =
        allSessions.length === 0 ||
        (await within(
          Promise.all(allSessions.map((session) => session.close())),
          v3Limits.providerCloseMs,
          () => new Error("late"),
        ).then(
          (results) => results.every(({ reason }) => reason !== "unconfirmed"),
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
      if (aboveAudibleFloor(pcm16)) lastLoudMicAt = performance.now();
      if (retrying) await retrying;
      if (isOpen && core.isTaking() && !isStoppingAfterFilter) live?.sendAudio(pcm16);
    },
    played: (atPlace, cleared) => {
      lastPlayedPlace = atPlace;
      playedWaiter?.();
      core.played(atPlace, cleared);
    },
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
  // Each refused start counts as a dollar of this month, because OpenAI doesn't say what it cost. So nobody asks for these twice.
  const goneVoices = new Set<string>();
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
            goneVoices,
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
