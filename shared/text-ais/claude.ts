import Anthropic, { APIError } from "@anthropic-ai/sdk";

import { ConversationError } from "../v3-engine.ts";
import {
  brokenOff,
  createKept,
  failureOf,
  type AskOnce,
  type Kept,
  type OneRequest,
  type Tokens,
} from "./ask-once.ts";
import { alternating, mostTokens } from "./chat-completions.ts";
import type { TextCall, TextMessage } from "./text-ai.ts";

// Claude, with the API key that the credit of a Max or Ultra plan pays for:
// https://platform.claude.com/docs/en/about-claude/api-credits-for-subscribers

export type ClaudeOptions = {
  readonly key: string;
  readonly model: string;
  /** Only for the stand-in. */
  readonly url?: string;
  readonly onTokens?: (tokens: Tokens) => void;
};

/** Everything in Claude's format. What Claude wrote before a call goes back exactly as it was. */
const written = (messages: readonly TextMessage[], kept: Kept<Anthropic.ContentBlock[]>) =>
  alternating(messages).reduce<readonly Anthropic.MessageParam[]>((all, message) => {
    if (message.role !== "tool") return [...all, { role: message.role, content: message.text }];
    const { args, id, name, result } = message;
    const before = all.at(-1);
    const said = before?.role === "assistant" ? before.content : undefined;
    return [
      ...(said === undefined ? all : all.slice(0, -1)),
      {
        role: "assistant",
        content: kept.get(id) ?? [
          ...(typeof said === "string" ? [{ type: "text" as const, text: said }] : []),
          { type: "tool_use", id, name, input: args },
        ],
      },
      { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: result }] },
    ];
  }, []);

const failed = (error: unknown, hasBegun: boolean) => {
  if (!(error instanceof APIError)) return error;
  if (hasBegun && error.status === undefined) return new Error("the line broke");
  // Without any credit, Claude calls the request itself wrong. Only its sentence tells: "Your credit balance is too low …"
  const code = [error.type, /credit balance/i.test(error.message) ? "credit" : ""].join(" ").trim();
  return new ConversationError(
    failureOf(error.status ?? 0, code),
    `Claude said no: ${error.status ?? "no connection"} ${code}`.trim(),
  );
};

/**
 * A person waits for the first word. Only the small ones can do without any thinking. The larger ones say no to that, so they think as
 * little as they can: https://platform.claude.com/docs/en/api/errors#thinking-cannot-be-disabled
 */
const quick = (model: string) => ({
  output_config: { effort: "low" as const },
  ...(model.includes("haiku") ? { thinking: { type: "disabled" as const } } : {}),
});

export const claude = ({ key, model, onTokens, url }: ClaudeOptions): AskOnce => {
  const client = new Anthropic({ apiKey: key, maxRetries: 1, ...(url ? { baseURL: url } : {}) });
  const kept = createKept<Anthropic.ContentBlock[]>();
  const count = ({ usage }: Anthropic.Message) =>
    onTokens?.({
      input:
        usage.input_tokens +
        (usage.cache_creation_input_tokens ?? 0) +
        (usage.cache_read_input_tokens ?? 0),
      kept: usage.cache_read_input_tokens ?? 0,
      output: usage.output_tokens,
    });

  return async function* ({ instructions, isOnlyRead, messages, signal, tools }: OneRequest) {
    const request = {
      model,
      system: [
        { type: "text", text: instructions, cache_control: { type: "ephemeral" } },
      ] satisfies Anthropic.TextBlockParam[],
      tools: tools.map(({ description, name, parameters }) => ({
        name,
        description,
        input_schema: parameters as Anthropic.Tool.InputSchema,
      })),
      ...quick(model),
    };
    let hasBegun = false;
    try {
      if (isOnlyRead) {
        // Claude keeps what it has read for five minutes. The word itself is never answered.
        count(
          await client.messages.create(
            { ...request, max_tokens: 0, messages: [{ role: "user", content: "Hello" }] },
            { signal },
          ),
        );
        return [];
      }
      const stream = client.messages.stream(
        {
          ...request,
          max_tokens: mostTokens,
          messages: [...written(messages, kept)],
          cache_control: { type: "ephemeral" },
          ...(tools.length > 0
            ? { tool_choice: { type: "auto", disable_parallel_tool_use: true } }
            : {}),
        },
        { signal },
      );
      for await (const event of stream) {
        hasBegun = true;
        if (event.type === "content_block_delta" && event.delta.type === "text_delta")
          yield event.delta.text;
      }
      const message = await stream.finalMessage();
      count(message);
      const { content } = message;
      return content
        .filter((block) => block.type === "tool_use")
        .map(({ id, input, name }): TextCall => {
          kept.set(id, content);
          return { id, name, args: input as TextCall["args"] };
        });
    } catch (error) {
      throw brokenOff(failed(error, hasBegun), signal);
    }
  };
};
