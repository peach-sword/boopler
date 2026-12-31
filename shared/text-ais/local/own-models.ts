import { totalmem } from "node:os";

import type { OwnModel } from "./own.ts";
import { isQuickWith, type Chip, type Weight } from "./speed.ts";

const at = (repository: string, revision: string, file: string) =>
  `https://huggingface.co/${repository}/resolve/${revision}/${file}`;

/** `<|tool_call>` and `<turn|>`. Of 48 sentences, the ones that need a tool are 4 above the others, and the weight is in the middle. */
const gemma = { sign: 48, end: 106, weight: 5 };

/** From the best to the smallest one. All of them are free for everybody, with an Apache 2.0 license. */
export const ownModels: readonly (OwnModel & Pick<Weight, "experts">)[] = [
  {
    name: "Gemma 4 26B",
    maker: "Google",
    leastMemory: 32,
    experts: { all: 128, used: 8 },
    file: {
      url: at(
        "unsloth/gemma-4-26B-A4B-it-qat-GGUF",
        "7b92b5b28818151e8669af2e45e88d6086f490dd",
        "gemma-4-26B-A4B-it-qat-UD-Q4_K_XL.gguf",
      ),
      sha256: "a7c5bc715f5ff8e99a3e8901ce7d2b42b402c669bf24f7c5250747633d0f5891",
      bytes: 14_249_047_104,
      path: "gemma-4-26b/model.gguf",
    },
    tool: gemma,
  },
  {
    name: "Gemma 4 E4B",
    maker: "Google",
    isSmall: true,
    leastMemory: 16,
    file: {
      url: at(
        "unsloth/gemma-4-E4B-it-qat-GGUF",
        "8c5a9e4fd5482e2be20fe0bf013b4c262a8f4265",
        "gemma-4-E4B-it-qat-UD-Q4_K_XL.gguf",
      ),
      sha256: "df0fd4ee07072c607c29a0a1cb4f98918426cca12f45a2776bdd6ee6d09a4de3",
      bytes: 4_215_695_776,
      path: "gemma-4-e4b/model.gguf",
    },
    tool: gemma,
  },
];

/** A computer never has all of the memory that it says on its box. */
const gigabyte = 0.85 * 2 ** 30;

/**
 * What he offers to somebody who has nothing yet: the best one that should be fast here. If a better one would only be slow, that one comes
 * second. And if none of them should be fast, the smallest one comes first.
 */
export const ownOffersFor = (chips: readonly Chip[], memoryBytes = totalmem()) => {
  const all = ownModels
    .filter(({ leastMemory }) => memoryBytes >= leastMemory * gigabyte)
    .map((model) => ({
      model,
      isQuick: isQuickWith({ ...model, bytes: model.file.bytes }, chips),
    }));
  const first = all.find(({ isQuick }) => isQuick) ?? all.at(-1);
  return first ? [first, ...all.slice(0, all.indexOf(first))] : [];
};
