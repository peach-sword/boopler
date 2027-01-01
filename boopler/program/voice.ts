import { AsyncLocalStorage } from "node:async_hooks";

import { fixtureKey, officialAccount } from "../../companion/official/account.ts";
import type { AskBackend } from "../../companion/official/backend-work.ts";
import {
  createOfficialConversationEngine,
  type OfficialConversationOptions,
} from "../../companion/official/conversation-engine.ts";
import {
  fixturePrices,
  startLiveFixture,
  type FixtureScript,
} from "../../companion/official/live-fixture.ts";
import {
  appBackend,
  connectionFor,
  liveInstructions,
  type LiveEndpoint,
} from "../../companion/official/live-protocol.ts";
import { monthAllowance } from "../../companion/official/month-allowance.ts";
import { realtimeModel } from "../../companion/official/realtime.ts";
import { createResponses, responsesUrl } from "../../companion/official/responses.ts";
import { openOfficialTools } from "../../companion/official/tools.ts";
import {
  fixtureUsageProvider,
  liveUsageProvider,
  openUsageStore,
} from "../../companion/official/usage-store.ts";
import { createProjectKeySearch } from "../../companion/official/web-search.ts";
import { createConversationMemory } from "../../shared/memory/conversations.ts";
import { createMemoryFiles, type MemoryOwner } from "../../shared/memory/files.ts";
import type { Stretch } from "../../shared/memory/record.ts";
import type { ConversationOwner } from "../../shared/v2-conversations.ts";
import type { Connections } from "../../shared/connections/connections.ts";
import { withConnections } from "../../shared/connections/hub.ts";
import type { ToolHub } from "../../shared/tool-hub.ts";
import type { ConversationObserver } from "../../shared/v3-parts.ts";
import type { Place, SpokenLanguage } from "../../shared/v3-words.ts";
import type { Used } from "../app/state.ts";
import { withShortcuts, type ShortcutsByVoice } from "./shortcut-tool.ts";

export type Log = (event: string, fields: Record<string, unknown>) => void;

export interface VoiceOptions {
  profileDir: string;
  /** Without a key it's the practice voice. That one runs on this computer, only beeps, and costs nothing. */
  key?: string | undefined;
  /** What the practice voice hears and says, for trying things out. Without it, it only notices that somebody talks. */
  practice?: FixtureScript | undefined;
  isPaired: (owner: ConversationOwner) => boolean;
  /** He begins a conversation. This is what he must not know in it. */
  hides: (owner: MemoryOwner) => readonly Stretch[];
  /** Whether his running one still knows something of that. */
  isOutdated: (owner: MemoryOwner) => boolean;
  defaultLanguage?: () => SpokenLanguage;
  onNotesFiltered?: OfficialConversationOptions["onNotesFiltered"];
  speak?: OfficialConversationOptions["speak"] | undefined;
  /** What he sounds like. Asked again for every conversation. */
  voice?: () => string;
  /** What people want from him, in their own words. */
  instructions: () => string;
  /** Where each of them is. */
  placeOf: (boopler: string) => Place | undefined;
  /** The services that he can use. They stay the same when somebody changes the AI. */
  connections: Connections;
  /** What people put on a press by voice. */
  shortcuts: ShortcutsByVoice;
  record: ConversationObserver;
  /** Tells what he used for the newest question of a conversation. */
  onTool: (conversation: string, used: Used) => void;
  log: Log;
}

/** Begins again with the first conversation after the last one. */
const roundAndRound = ({ conversations, ...script }: FixtureScript): FixtureScript => ({
  ...script,
  conversations: Array.from({ length: 200 }, () => conversations).flat(),
});

/** The same tools, and whoever watches hears which one ran, and whether it worked. */
export const watchedTools = (hub: ToolHub, onTool: VoiceOptions["onTool"]): ToolHub => ({
  ...hub,
  openConversation(identity) {
    let conversation = hub.openConversation(identity);
    return {
      ...conversation,
      async call(call, signal) {
        let answer = await conversation.call(call, signal);
        onTool(identity.conversationId, { tool: call.name, isDone: answer.kind === "done" });
        return answer;
      },
    };
  },
});

/** What he remembers with one AI. What he must not know any more is the same for all of them. */
export const openMemory = (
  { hides, isOutdated, isPaired, log, profileDir }: Omit<VoiceOptions, "key" | "practice">,
  account: string,
) =>
  createConversationMemory({
    files: createMemoryFiles({ profileDir, edition: "official" }),
    owns: (owner) => isPaired(owner) && owner.account === account,
    hides,
    isOutdated,
    whyOutdated: {
      en: "Google doesn't let me in any more. Have a look at my page, under Connections.",
      de: "Google lässt mich nicht mehr rein. Schau bitte auf meiner Seite unter Verbindungen nach.",
    },
    log,
  });

/** Everything that a conversation needs: the voice, the tools, the memory, and the record of what it costs. */
export async function openVoice(options: VoiceOptions) {
  let { connections, instructions, key, log, onTool, placeOf, profileDir, record } = options;
  let isPractice = key === undefined;
  let practice = isPractice
    ? startLiveFixture(options.practice && roundAndRound(options.practice))
    : undefined;
  let usedKey = key ?? fixtureKey;
  let endpoint: LiveEndpoint = practice
    ? { kind: "stand-in", url: practice.url }
    : { kind: "openai", key: usedKey };
  let { provider } = connectionFor(endpoint, fixtureKey);
  let account = officialAccount(usedKey);

  let usage = await openUsageStore({
    profileDir,
    provider: isPractice ? fixtureUsageProvider : liveUsageProvider,
    model: realtimeModel,
    ...(isPractice ? { table: fixturePrices } : {}),
    log,
  });
  let responses = createResponses({ key: usedKey, url: practice?.responsesUrl ?? responsesUrl });
  let payers = new AsyncLocalStorage<AskBackend>();
  let tools = await openOfficialTools({
    profileDir,
    account,
    search: createProjectKeySearch({ responses, payer: () => payers.getStore(), log }),
    privateValues: () => [usedKey],
    log,
  });
  let toolHub = watchedTools(
    withShortcuts(withConnections(tools.hub, connections), options.shortcuts),
    onTool,
  );
  let memory = openMemory(options, account);
  let engine = createOfficialConversationEngine({
    endpoint,
    responses,
    account,
    store: usage,
    allowance: () => monthAllowance(usage.ledger(), { provider, now: new Date() }),
    toolHub,
    instructions,
    place: placeOf,
    ...(options.defaultLanguage ? { defaultLanguage: options.defaultLanguage } : {}),
    ...(options.onNotesFiltered ? { onNotesFiltered: options.onNotesFiltered } : {}),
    ...(options.speak ? { speak: options.speak } : {}),
    ...(options.voice ? { voice: options.voice } : {}),
    payers,
    memory,
    log,
    record,
  });

  return {
    engine,
    provider,
    ledger: usage.ledger,
    tools: tools.hub,
    checkMemory: memory.check,
    /** What we tell him ourselves, with what he can do right now, and where this one is. */
    told: (boopler = "") =>
      liveInstructions(
        appBackend(toolHub.definitions(account, boopler || undefined)),
        "",
        placeOf(boopler),
      ),
    async close() {
      await engine.closeAll();
      await tools.close();
      await usage.close();
      await practice?.stop();
    },
  };
}

export type Voice = Awaited<ReturnType<typeof openVoice>>;
