import type { BackendReport } from "../../shared/usage.ts";
import { field, isRecord, safeCode } from "./live-protocol.ts";

// Official's text model, for everything its voice model doesn't do: judging whom words were for,
// delegated work and web searches. OpenAI's own prices for it are in prices.json.
// https://developers.openai.com/api/docs/models/gpt-6-luna
export const textModel = "gpt-6-luna";
export const responsesUrl = "https://api.openai.com/v1/responses";

const maxReplyBytes = 512 * 1024;
// A request nobody waits for any more goes on for this long, because only its end tells what it cost.
const requestMs = 60_000;

export type ResponsesAnswer =
  | { readonly ok: true; readonly reply: Readonly<Record<string, unknown>> }
  // status 0: the connection failed, or the answer couldn't be read.
  | { readonly ok: false; readonly status: number; readonly code?: string };

export type ResponsesEndpoint = {
  readonly key: string;
  readonly url?: string;
  readonly fetch?: typeof fetch;
};

export type Responses = (body: Readonly<Record<string, unknown>>) => Promise<ResponsesAnswer>;

/**
 * Asks OpenAI's Responses API with the project key. Nothing is stored there. Prompt caching is off:
 * these requests share too little text for it, and writing to the cache costs extra.
 */
export const createResponses =
  ({ key, url = responsesUrl, fetch: send = fetch }: ResponsesEndpoint): Responses =>
  async (body) => {
    try {
      const response = await send(url, {
        method: "POST",
        signal: AbortSignal.timeout(requestMs),
        redirect: "error",
        headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
        body: JSON.stringify({
          model: textModel,
          store: false,
          prompt_cache_options: { mode: "explicit" },
          ...body,
        }),
      });
      const text = await response.text();
      if (Buffer.byteLength(text) > maxReplyBytes) return { ok: false, status: 0 };
      const reply: unknown = JSON.parse(text);
      if (response.ok && isRecord(reply)) return { ok: true, reply };
      const code =
        safeCode(field(reply, "error", "code")) ?? safeCode(field(reply, "error", "type"));
      return { ok: false, status: response.status, ...(code === undefined ? {} : { code }) };
    } catch {
      return { ok: false, status: 0 };
    }
  };

const nothing = {
  input_tokens: 0,
  input_tokens_details: { cached_tokens: 0 },
  output_tokens: 0,
  total_tokens: 0,
};

// What one request is billed for. A request OpenAI refused did no work. Whatever is left out has an
// unknown cost: a lost answer, and cache writes, for which the price table has no rate.
export const tokensOf = (answer: ResponsesAnswer): BackendReport => {
  if (!answer.ok) return answer.status >= 400 && answer.status < 500 ? { usage: nothing } : {};
  const usage = answer.reply.usage;
  const written = field(usage, "input_tokens_details", "cache_write_tokens") ?? 0;
  return written === 0 ? { usage } : {};
};

const items = (answer: ResponsesAnswer) =>
  answer.ok && Array.isArray(answer.reply.output) ? answer.reply.output.filter(isRecord) : [];

export const outputText = (answer: ResponsesAnswer): string =>
  items(answer)
    .filter(({ type }) => type === "message")
    .flatMap(({ content }) => (Array.isArray(content) ? content : []))
    .filter((part) => isRecord(part) && part.type === "output_text")
    .map((part) => String(field(part, "text") ?? ""))
    .join("")
    .trim();

export const outputItems = items;
