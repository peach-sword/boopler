import { createTextAi, type AskOnce } from "../ask-once.ts";
import { lmStudio } from "../lm-studio.ts";
import { ollama } from "../ollama.ts";
import { withReminder } from "../reminder.ts";
import { withRoom } from "../room.ts";
import type { TextAi } from "../text-ai.ts";
import { withoutThinking } from "../without-thinking.ts";
import type { Found } from "./find.ts";
import { onlyToOllama } from "./only-ollama.ts";

/** One of the AIs that `findLocalAis` has found. */
export type FoundAi = Pick<Found, "isProven" | "kind" | "url"> & {
  /** What its program calls it. */
  readonly model: string;
  /** Missing if its program doesn't say. */
  readonly contextTokens?: number;
};

/** So much of a conversation he can keep in mind, with the instructions and all tools. Nobody can give a program of somebody else more room. */
const contextTokens = 16_384;

const asks: Readonly<Record<Found["kind"], (its: FoundAi) => AskOnce>> = {
  // Somebody has picked it because their words stay here, so that has to be true each time.
  ollama: ({ isProven, model, url }) =>
    ollama({ url, model, contextTokens, ...(isProven ? { way: onlyToOllama() } : {}) }),
  "lm-studio": ({ model, url }) => lmStudio({ url, model, contextTokens }),
  other: ({ model, url }) => withoutThinking({ url: `${url}/v1`, model }),
};

export const foundAi = (its: FoundAi): TextAi =>
  createTextAi({
    askOnce: withRoom(
      withReminder(asks[its.kind](its), true),
      Math.min(its.contextTokens ?? contextTokens, contextTokens),
    ),
    // Reading the instructions shows whether it's still there.
    check: async () => undefined,
    reads: "ahead",
    // Nobody can tell, and a large one does well with the short instructions, too.
    isSmall: true,
  });
