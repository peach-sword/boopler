import { open } from "node:fs/promises";

// Every model for llama.cpp is a GGUF file, and its beginning says what's in it: https://github.com/ggml-org/ggml/blob/master/docs/gguf.md
// This only reads that. Nothing from the file ever runs here.

export type Gguf = {
  /** Such as `gemma4`. */
  readonly architecture: string;
  /** What its maker calls it. Not every file has one, and in Ollama's, it's often "Source". */
  readonly title?: string;
  /** So many tokens fit into one conversation. */
  readonly contextTokens?: number;
  /** Some models only use a few of their parts for each word, so a large one can be fast. */
  readonly experts?: { readonly all: number; readonly used: number };
  /** Its own form for a conversation also has a place for tools. Ollama keeps that form somewhere else for some models. */
  readonly canUseTools: boolean;
  /** Its eyes are in the same file, as Ollama does it for Mistral's models and Llama 4. llama.cpp refuses those. */
  readonly hasEyes?: true;
};

/** Long lists of words come first, and what's behind them is needed, too. Most files end sooner than the second one. */
const starts = [4, 32, 128].map((megabytes) => megabytes * 2 ** 20);
/** How many bytes each kind of number takes. */
const sizes = [1, 1, 2, 2, 4, 4, 4, 1, 0, 0, 8, 8, 8];
const [aNumber, aText, aList] = [4, 8, 9];

class TooShort extends Error {}

const fieldsOf = (all: Buffer) => {
  let at = 16;
  const pass = (length: number) => {
    at += length;
    if (!(at <= all.length)) throw new TooShort();
    return at - length;
  };
  const type = () => all.readUInt32LE(pass(4));
  const count = () => {
    const from = pass(8);
    return all.readUInt32LE(from) + all.readUInt32LE(from + 4) * 2 ** 32;
  };
  const text = () => {
    const length = count();
    const from = pass(length);
    return all.toString("utf8", from, from + length);
  };

  const texts = new Map<string, string>();
  const numbers = new Map<string, number>();
  for (let left = count(); left > 0; left -= 1) {
    const name = text();
    const kind = type();
    if (kind === aText) texts.set(name, text());
    else if (kind === aList) {
      const its = type();
      const length = count();
      if (its === aText) for (let one = 0; one < length; one += 1) pass(count());
      else pass(length * (sizes[its] ?? Number.NaN));
    } else {
      const from = pass(sizes[kind] ?? Number.NaN);
      if (kind === aNumber) numbers.set(name, all.readUInt32LE(from));
    }
  }
  return { numbers, texts };
};

const inStart = (all: Buffer): Gguf | undefined => {
  if (all.toString("latin1", 0, 4) !== "GGUF" || all.readUInt32LE(4) < 2) return undefined;
  const { numbers, texts } = fieldsOf(all);
  const architecture = texts.get("general.architecture");
  if (!architecture) return undefined;
  const number = (name: string) => numbers.get(`${architecture}.${name}`);
  const [title, contextTokens] = [texts.get("general.name"), number("context_length")];
  const [parts, used] = [number("expert_count"), number("expert_used_count")];
  const hasEyes = [...numbers.keys()].some((name) => name.startsWith(`${architecture}.vision.`));
  return {
    architecture,
    ...(title ? { title } : {}),
    ...(contextTokens ? { contextTokens } : {}),
    ...(parts && used ? { experts: { all: parts, used } } : {}),
    canUseTools: /\btools\b/.test(texts.get("tokenizer.chat_template") ?? ""),
    ...(hasEyes ? { hasEyes } : {}),
  };
};

/** Undefined for everything else, and for a file that's broken or that nobody may read. */
export const readGguf = async (path: string): Promise<Gguf | undefined> => {
  const file = await open(path).catch(() => undefined);
  if (!file) return undefined;
  try {
    const { size } = await file.stat();
    for (const start of starts) {
      const length = Math.min(start, size);
      const { buffer, bytesRead } = await file.read(Buffer.alloc(length), 0, length, 0);
      try {
        return inStart(buffer.subarray(0, bytesRead));
      } catch (error) {
        if (!(error instanceof TooShort) || start >= size) return undefined;
      }
    }
    return undefined;
  } catch {
    return undefined;
  } finally {
    await file.close();
  }
};
