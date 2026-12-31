import {
  brokenOff,
  post,
  type AskOnce,
  type OneRequest,
  type Tokens,
  type Way,
} from "./ask-once.ts";
import { eventsOf } from "./streams.ts";
import type { TextCall, TextMessage } from "./text-ai.ts";

// OpenAI's older format, which almost every other AI understands, too: LM Studio, llama.cpp and other programs on somebody's
// own computer, Mistral, OpenRouter and many more.

export type ChatServer = {
  /** Such as `http://127.0.0.1:1234/v1`. */
  readonly url: string;
  readonly model: string;
  readonly key?: string;
  /** What only this one wants, such as its way to switch off long thinking. */
  readonly extra?: Readonly<Record<string, unknown>>;
  /** Mistral refuses everything that it doesn't know, and only takes short IDs. Without this, the address decides. */
  readonly isMistral?: boolean;
  /** If it may not, and it begins to, that's a `StillThinks`. See `without-thinking.ts`. */
  readonly mayThink?: boolean;
  /** For an AI on another computer at home, see `connections/network.ts`. */
  readonly way?: Way;
  readonly onTokens?: (tokens: Tokens) => void;
};

export const mostTokens = 1_000;

/** The model thinks before it says anything, and nobody hears that. */
export class StillThinks extends Error {}

type Said = { role: "user" | "assistant" | "system"; content: string; tool_calls?: unknown[] };
type Told = { role: "tool"; tool_call_id: string; content: string };

type Side = { readonly role: "user" | "assistant"; readonly text: string };
type Tool = Extract<TextMessage, { readonly role: "tool" }>;

/**
 * Many models on somebody's own computer refuse to go on if one side talks twice in a row, or if we say something in between.
 * So whatever comes from the same side becomes one message, and our own words stand in brackets before the person's.
 */
export const alternating = (messages: readonly TextMessage[]) =>
  messages.reduce<readonly (Side | Tool)[]>((all, message) => {
    if (message.role === "tool") return [...all, message];
    const role = message.role === "assistant" ? "assistant" : "user";
    const text = message.role === "developer" ? `(${message.text})` : message.text;
    const last = all.at(-1);
    return last?.role === role
      ? [...all.slice(0, -1), { role, text: `${last.text}\n${text}` }]
      : [...all, { role, text }];
  }, []);

/** Always the same short one for the same ID, so a call and its result still belong together. */
const shortOf = (id: string) =>
  /^[a-z0-9]{9}$/i.test(id)
    ? id
    : new Bun.CryptoHasher("sha256").update(id).digest("hex").slice(0, 9);

const written = (
  instructions: string,
  messages: readonly TextMessage[],
  idOf: (id: string) => string,
) => {
  const all: (Said | Told)[] = [{ role: "system", content: instructions }];
  for (const message of alternating(messages)) {
    if (message.role !== "tool") {
      // Somebody interrupted him after the tool. Mistral and many small models don't take a question right after a result.
      if (message.role === "user" && all.at(-1)!.role === "tool")
        all.push({ role: "assistant", content: "…" });
      all.push({ role: message.role, content: message.text });
      continue;
    }
    const { args, id, name, result } = message;
    const before = all.at(-1)!;
    // The call belongs to what the AI said right before it.
    const asked: Said = before.role === "assistant" ? before : { role: "assistant", content: "" };
    if (asked !== before) all.push(asked);
    asked.tool_calls = [
      ...(asked.tool_calls ?? []),
      { id: idOf(id), type: "function", function: { name, arguments: JSON.stringify(args) } },
    ];
    all.push({ role: "tool", tool_call_id: idOf(id), content: result });
  }
  return all;
};

export const objectOf = (text: string): Readonly<Record<string, unknown>> => {
  try {
    const value: unknown = JSON.parse(text || "{}");
    return typeof value === "object" && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  } catch {
    // The tool says what's missing.
    return {};
  }
};

/** Mistral can send an answer in parts, such as its thoughts and its words. */
type Content = string | readonly { readonly type: string; readonly text?: string }[] | null;
const wordsIn = (content: Content | undefined) =>
  typeof content === "string"
    ? content
    : (content ?? []).map(({ text = "", type }) => (type === "text" ? text : "")).join("");

type Delta = {
  readonly choices?: readonly {
    readonly delta?: {
      readonly content?: Content;
      /** What it thinks. Some programs call it one thing, and some the other. */
      readonly reasoning_content?: string | null;
      readonly reasoning?: string | null;
      readonly tool_calls?: readonly {
        readonly index?: number;
        readonly id?: string;
        readonly function?: { readonly name?: string; readonly arguments?: string };
      }[];
    };
  }[];
  readonly error?: unknown;
  readonly usage?: {
    readonly prompt_tokens: number;
    readonly prompt_tokens_details?: { readonly cached_tokens?: number } | null;
    readonly completion_tokens: number;
  } | null;
};

const codeOf = (answer: unknown) => {
  const { error } = (answer ?? {}) as { error?: string | { code?: unknown; message?: unknown } };
  return typeof error === "object" && error !== null
    ? String(error.code ?? error.message ?? "")
    : error;
};

export const chatCompletions = ({
  extra = {},
  key,
  url,
  isMistral = new URL(url).hostname.endsWith(".mistral.ai"),
  mayThink = true,
  model,
  onTokens,
  way,
}: ChatServer): AskOnce =>
  async function* ({ instructions, isOnlyRead, messages, signal, tools }: OneRequest) {
    const body = await post(
      `${url}/chat/completions`,
      {
        signal,
        way,
        ...(key ? { headers: { authorization: `Bearer ${key}` } } : {}),
        body: {
          model,
          stream: true,
          // Mistral says how many tokens it took without being asked.
          ...(isMistral ? {} : { stream_options: { include_usage: true } }),
          messages: written(
            instructions,
            // Without a question, a model has nothing to answer.
            isOnlyRead ? [...messages, { role: "user", text: "." }] : messages,
            isMistral ? shortOf : (id) => id,
          ),
          ...(tools.length > 0
            ? {
                tools: tools.map(({ description, name, parameters }) => ({
                  type: "function",
                  function: { name, description, parameters },
                })),
                parallel_tool_calls: false,
              }
            : {}),
          max_tokens: isOnlyRead ? 1 : mostTokens,
          ...extra,
        },
      },
      codeOf,
    );
    const calls: { id: string; name: string; args: string }[] = [];
    let hasBegun = false;
    try {
      for await (const event of eventsOf(body)) {
        if (event === "[DONE]") break;
        const { choices = [], error, usage } = JSON.parse(event) as Delta;
        if (usage)
          onTokens?.({
            input: usage.prompt_tokens,
            kept: usage.prompt_tokens_details?.cached_tokens ?? 0,
            output: usage.completion_tokens,
          });
        if (error) throw new Error("the AI stopped");
        const {
          content,
          reasoning,
          reasoning_content: thoughts = reasoning,
          tool_calls: wanted = [],
        } = choices[0]?.delta ?? {};
        const words = wordsIn(content);
        // Without a program that knows better, they're among the words.
        const isThinking = thoughts || words.trimStart().startsWith("<think");
        if (!mayThink && !hasBegun && isThinking) throw new StillThinks();
        hasBegun ||= words !== "" || wanted.length > 0;
        if (words) yield words;
        for (const { function: { arguments: args = "", name = "" } = {}, id, index } of wanted) {
          // Some send a call in one piece and without a place, others letter by letter.
          const at = index ?? calls.length;
          const call = (calls[at] ??= { id: id ?? crypto.randomUUID(), name: "", args: "" });
          call.name += name;
          call.args += args;
        }
      }
    } catch (error) {
      throw error instanceof StillThinks ? error : brokenOff(error, signal);
    }
    return calls
      .filter(({ name }) => name)
      .map(({ args, id, name }): TextCall => ({ id, name, args: objectOf(args) }));
  };
