import { brokenOff, post, type AskOnce, type OneRequest, type Way } from "./ask-once.ts";
import { alternating, mostTokens } from "./chat-completions.ts";
import { linesOf } from "./streams.ts";
import type { TextCall, TextMessage } from "./text-ai.ts";

// Ollama in its own format, because only that one can give a model more room. Without it, Ollama takes 4,096 tokens on most
// computers and silently leaves out the beginning of everything longer: https://docs.ollama.com/context-length

export type OllamaModel = {
  /** Such as `http://127.0.0.1:11434`. */
  readonly url: string;
  readonly model: string;
  readonly contextTokens: number;
  readonly way?: Way;
};

/**
 * Ollama also has models that run in its cloud, and one day a name can lead there. With this behind it, Ollama says no instead of sending
 * anything out. Versions before 0.18 don't know it, so they say no as well:
 * https://github.com/ollama/ollama/blob/main/internal/modelref/modelref.go
 */
export const onlyHere = (model: string) => `${model}:local`;

// Ollama forgets a model after five minutes, and then somebody would have to wait for it again.
const keepAlive = "2h";

type Written = {
  readonly role: "system" | "user" | "assistant" | "tool";
  content: string;
  tool_calls?: { function: { name: string; arguments: TextCall["args"] } }[];
  readonly tool_name?: string;
};

const written = (instructions: string, messages: readonly TextMessage[]) => {
  const all: Written[] = [{ role: "system", content: instructions }];
  for (const message of alternating(messages)) {
    if (message.role !== "tool") {
      if (message.role === "user" && all.at(-1)!.role === "tool")
        all.push({ role: "assistant", content: "…" });
      all.push({ role: message.role, content: message.text });
      continue;
    }
    const { args, name, result } = message;
    const before = all.at(-1)!;
    const asked: Written =
      before.role === "assistant" ? before : { role: "assistant", content: "" };
    if (asked !== before) all.push(asked);
    asked.tool_calls = [...(asked.tool_calls ?? []), { function: { name, arguments: args } }];
    all.push({ role: "tool", tool_name: name, content: result });
  }
  return all;
};

type Piece = {
  readonly message?: {
    readonly content?: string;
    readonly tool_calls?: readonly {
      readonly function: { readonly name: string; readonly arguments?: TextCall["args"] };
    }[];
  };
  readonly error?: string;
};

export const ollama = ({ contextTokens, model, url, way }: OllamaModel): AskOnce =>
  async function* ({ instructions, isOnlyRead, messages, signal, tools }: OneRequest) {
    const body = await post(
      `${url}/api/chat`,
      {
        signal,
        way,
        body: {
          model: onlyHere(model),
          messages: written(
            instructions,
            isOnlyRead ? [...messages, { role: "user", text: "." }] : messages,
          ),
          tools: tools.map(({ description, name, parameters }) => ({
            type: "function",
            function: { name, description, parameters },
          })),
          think: false,
          keep_alive: keepAlive,
          options: { num_ctx: contextTokens, num_predict: isOnlyRead ? 1 : mostTokens },
        },
      },
      (answer) => (answer as Piece | undefined)?.error,
    );
    const calls: TextCall[] = [];
    try {
      for await (const line of linesOf(body)) {
        if (!line) continue;
        const { error, message } = JSON.parse(line) as Piece;
        if (error) throw new Error("the AI stopped");
        if (message?.content) yield message.content;
        for (const { function: wanted } of message?.tool_calls ?? [])
          calls.push({ id: crypto.randomUUID(), name: wanted.name, args: wanted.arguments ?? {} });
      }
    } catch (error) {
      throw brokenOff(error, signal);
    }
    return calls;
  };
