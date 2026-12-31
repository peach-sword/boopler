import type { OwnModel } from "./own.ts";

// Each family of models begins a tool with a sign of its own, and ends an answer with another one. Our own llama.cpp can make both of them a
// little likelier, see `OwnModel`. That also helps the models that somebody already has.

/**
 * From Gemma 4, from Qwen and everything that writes like it, and from Mistral. Each one needs a weight of its own, tuned against a
 * tool-use evaluation set. Of 24 sentences that need a tool, Qwen 3.5 4B begins 11 with one by itself, and 21 with this. Mistral's Ministral 3 8B
 * begins 20 and 22. Of 24 others, it's none for both. But with 5, Ministral would also begin a tool in 2 of those.
 */
const families: readonly { readonly signs: readonly [string, string]; readonly weight: number }[] =
  [
    { signs: ["<|tool_call>", "<turn|>"], weight: 5 },
    { signs: ["<tool_call>", "<|im_end|>"], weight: 5 },
    { signs: ["[TOOL_CALLS]", "</s>"], weight: 1.5 },
  ];

/** `tokenize` gives the numbers of all the pieces in a text. If a model knows a sign, that's exactly one. */
export const signsOf = async (
  tokenize: (text: string) => Promise<readonly number[]>,
): Promise<OwnModel["tool"] | undefined> => {
  for (const { signs, weight } of families) {
    const [tool, end] = await Promise.all(signs.map(tokenize));
    if (tool?.length === 1 && end?.length === 1) return { sign: tool[0]!, end: end[0]!, weight };
  }
  return undefined;
};
