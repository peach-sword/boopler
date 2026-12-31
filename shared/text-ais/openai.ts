import { ConversationError } from "../v3-engine.ts";
import {
  brokenOff,
  createKept,
  failureOf,
  post,
  type AskOnce,
  type Kept,
  type OneRequest,
  type Tokens,
} from "./ask-once.ts";
import { mostTokens, objectOf } from "./chat-completions.ts";
import { withPlanKey } from "./chatgpt.ts";
import { eventsOf } from "./streams.ts";
import type { TextCall, TextMessage, TextTool } from "./text-ai.ts";

// OpenAI's Responses API, with an API key or with somebody's ChatGPT plan. The plan takes fewer settings, and its tools have to
// come in a group: https://developers.openai.com/siwc/token-sharing-open-source/preview-limitations

export const openAiUrl = "https://api.openai.com/v1";

export type OpenAiOptions = {
  /** The key, or what the sign-in with ChatGPT gave us. That one is a new one every hour, or when OpenAI has refused the last one. */
  readonly token: (refused?: string) => Promise<string>;
  readonly model: string;
  readonly isPlan: boolean;
  readonly url?: string;
  readonly onTokens?: (tokens: Tokens) => void;
};

type Item = Readonly<Record<string, unknown>>;

const group = "boopler";

const written = (message: TextMessage, kept: Kept<readonly Item[]>): readonly Item[] => {
  if (message.role !== "tool")
    return [
      {
        type: "message",
        role: message.role,
        content: [
          { type: message.role === "assistant" ? "output_text" : "input_text", text: message.text },
        ],
      },
    ];
  const { args, id, name, result } = message;
  return [
    ...(kept.get(id) ?? [
      { type: "function_call", call_id: id, name, arguments: JSON.stringify(args) },
    ]),
    { type: "function_call_output", call_id: id, output: result },
  ];
};

const asFunction = ({ description, name, parameters }: TextTool) => ({
  type: "function",
  name,
  description,
  parameters,
  strict: false,
});

type Event = {
  readonly type: string;
  readonly delta?: string;
  readonly item?: Item;
  readonly code?: string;
  readonly response?: {
    readonly error?: { readonly code?: string };
    readonly usage?: {
      readonly input_tokens: number;
      readonly input_tokens_details?: { readonly cached_tokens?: number };
      readonly output_tokens: number;
    };
  };
};

/** Either its usual error, or only a sentence in `detail`: https://developers.openai.com/siwc/token-sharing-open-source/errors-and-recovery */
const codeOf = (answer: unknown) => {
  const { error } = (answer ?? {}) as { error?: { code?: string; type?: string } };
  return error?.code ?? error?.type;
};

export const openAi = ({
  isPlan,
  model,
  onTokens,
  token,
  url = openAiUrl,
}: OpenAiOptions): AskOnce => {
  // What the AI thought before a call. It wants that back with the result, exactly as it was, and nobody else needs it.
  const kept = createKept<readonly Item[]>();

  return async function* ({ instructions, messages, signal, tools }: OneRequest) {
    const functions = tools.map(asFunction);
    const request = {
      model,
      instructions,
      input: messages.flatMap((message) => written(message, kept)),
      tools:
        isPlan && functions.length > 0
          ? [
              {
                type: "namespace",
                name: group,
                description: "Everything that Boopler can do in this home.",
                tools: functions,
              },
            ]
          : functions,
      parallel_tool_calls: false,
      // A person waits for the first word.
      reasoning: { effort: "none" },
      include: ["reasoning.encrypted_content"],
      store: false,
      stream: true,
      ...(isPlan ? {} : { max_output_tokens: mostTokens }),
    };
    const send = (key: string) =>
      post(
        `${url}/responses`,
        { signal, headers: { authorization: `Bearer ${key}` }, body: request },
        codeOf,
      );
    const body = await (isPlan ? withPlanKey(token, send) : send(await token()));
    const calls: TextCall[] = [];
    let thoughts: Item[] = [];
    let isWhole = false;
    try {
      for await (const data of eventsOf(body)) {
        const { code, delta, item, response, type } = JSON.parse(data) as Event;
        if (response?.usage)
          onTokens?.({
            input: response.usage.input_tokens,
            kept: response.usage.input_tokens_details?.cached_tokens ?? 0,
            output: response.usage.output_tokens,
          });
        if (type === "response.output_text.delta" && delta) yield delta;
        else if (type === "response.output_item.done" && item?.type === "reasoning")
          thoughts.push(item);
        else if (type === "response.output_item.done" && item?.type === "function_call") {
          const id = String(item.call_id);
          kept.set(id, [...thoughts, item]);
          thoughts = [];
          calls.push({ id, name: String(item.name), args: objectOf(String(item.arguments)) });
        } else if (type === "response.failed" || type === "error") {
          const why = response?.error?.code ?? code;
          throw new ConversationError(failureOf(0, why), `the AI stopped: ${why ?? type}`);
        } else if (type === "response.completed" || type === "response.incomplete") isWhole = true;
      }
      if (!isWhole) throw new Error("the end is missing");
    } catch (error) {
      throw brokenOff(error, signal);
    }
    return calls;
  };
};
