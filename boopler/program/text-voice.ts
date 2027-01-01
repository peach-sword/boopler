import { openOfficialTools } from "../../companion/official/tools.ts";
import { createComputerVoiceEngine } from "../../shared/computer-voice/conversation.ts";
import type { Ears, Mouth } from "../../shared/computer-voice/types.ts";
import { computerVoiceWords } from "../../shared/computer-voice/words.ts";
import { withConnections } from "../../shared/connections/hub.ts";
import type { Search } from "../../shared/text-ais/search.ts";
import type { TextAi } from "../../shared/text-ais/text-ai.ts";
import { placeForWork } from "../../shared/v3-words.ts";
import { withShortcuts } from "./shortcut-tool.ts";
import { openMemory, watchedTools, type VoiceOptions } from "./voice.ts";

export interface TextVoiceOptions extends Omit<VoiceOptions, "key" | "practice"> {
  textAi: TextAi;
  ears: Ears;
  mouth: Mouth;
  /** Missing for an AI that can't search the web. */
  search?: Search | undefined;
  /** Whose memory it is. What he remembers with one AI, he never tells another one, and no other account either. */
  account: string;
  /** Why this account may get nothing from a service yet, in words for the AI. */
  whyNot: NonNullable<Parameters<typeof withConnections>[2]>;
}

/** The voice for an AI that only knows text: this computer hears and speaks. The tools, the memory and the page are the same as always. */
export async function openTextVoice(options: TextVoiceOptions) {
  let { account, connections, ears, instructions, log, mouth, onTool } = options;
  let { placeOf, profileDir, record, search, textAi, whyNot } = options;
  let tools = await openOfficialTools({ profileDir, account, search, readsWeb: true, log });
  let toolHub = watchedTools(
    withShortcuts(withConnections(tools.hub, connections, whyNot), options.shortcuts),
    onTool,
  );
  let memory = openMemory(options, account);
  let engine = createComputerVoiceEngine({
    ai: textAi,
    ears,
    mouth,
    account,
    toolHub,
    instructions,
    place: placeOf,
    ...(options.voice ? { voice: options.voice } : {}),
    memory,
    log,
    record,
  });
  return {
    engine,
    tools: tools.hub,
    checkMemory: memory.check,
    /** After somebody has connected a service or changed what he should know. */
    prepare: engine.prepare,
    told: (boopler = "") =>
      [
        computerVoiceWords(toolHub.definitions(account, boopler || undefined), "", textAi.isSmall),
        placeForWork(placeOf(boopler)),
      ]
        .join("\n")
        .trim(),
    async close() {
      await engine.closeAll();
      await tools.close();
    },
  };
}
