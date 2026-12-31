import Anthropic from "@anthropic-ai/sdk";

import {
  publicSource,
  readSearchReply,
  runWebSearch,
  searchError,
  searchInstructions,
  sourcedResult,
  type SearchLog,
  type WebSearchResult,
} from "../web-search.ts";
import { post } from "./ask-once.ts";
import { withPlanKey } from "./chatgpt.ts";
import { openAiUrl } from "./openai.ts";
import { eventsOf } from "./streams.ts";

// Searching the web with the AI that somebody has. Mistral only searches in a format of its own, and an AI on somebody's computer
// not at all.

export type Search = (query: string, cancelled: AbortSignal) => Promise<WebSearchResult>;

const timeoutMs = 30_000;
const maxSearches = 2;
const mostTokens = 2_000;

/** With somebody's ChatGPT plan. It takes fewer settings than an API key does. */
export const planSearch =
  ({
    log,
    model,
    token,
    url = openAiUrl,
  }: {
    readonly model: () => Promise<string>;
    readonly token: (refused?: string) => Promise<string>;
    readonly url?: string;
    readonly log?: SearchLog;
  }): Search =>
  (query, cancelled) =>
    runWebSearch({ timeoutMs, cancelled, log }, async (signal) => {
      const request = {
        model: await model(),
        instructions: searchInstructions,
        input: [{ type: "message", role: "user", content: [{ type: "input_text", text: query }] }],
        tools: [{ type: "web_search" }],
        tool_choice: "required",
        reasoning: { effort: "low" },
        include: ["web_search_call.action.sources"],
        store: false,
        stream: true,
      };
      const body = await withPlanKey(token, (key) =>
        post(`${url}/responses`, {
          signal,
          headers: { authorization: `Bearer ${key}` },
          body: request,
        }),
      );
      const output: unknown[] = [];
      for await (const data of eventsOf(body)) {
        const { item, type } = JSON.parse(data) as { type: string; item?: unknown };
        if (type === "response.output_item.done") output.push(item);
        if (type === "response.completed") return readSearchReply(query, { output });
      }
      throw searchError("unavailable", "the answer broke off");
    });

export const claudeSearch = ({
  key,
  log,
  model,
  url,
}: {
  readonly key: string;
  readonly model: string;
  /** Only for the stand-in. */
  readonly url?: string;
  readonly log?: SearchLog;
}): Search => {
  const client = new Anthropic({ apiKey: key, maxRetries: 1, ...(url ? { baseURL: url } : {}) });
  return (query, cancelled) =>
    runWebSearch({ timeoutMs, cancelled, log }, async (signal) => {
      const { content } = await client.messages.create(
        {
          model,
          max_tokens: mostTokens,
          system: searchInstructions,
          thinking: { type: "disabled" },
          output_config: { effort: "low" },
          tools: [
            {
              type: "web_search_20260318",
              name: "web_search",
              max_uses: maxSearches,
              // Without this, Claude writes a program that goes through the pages, and that takes longer.
              allowed_callers: ["direct"],
            },
          ],
          messages: [{ role: "user", content: query }],
        },
        { signal },
      );
      const texts = content.filter((block) => block.type === "text");
      const pages = content
        .filter((block) => block.type === "web_search_tool_result")
        .flatMap((block) => (Array.isArray(block.content) ? block.content : []));
      if (pages.length === 0) throw searchError("unavailable", "Claude found no page");
      return sourcedResult(query, {
        summary: texts.map(({ text }) => text).join(""),
        cited: texts
          .flatMap(({ citations }) => citations ?? [])
          .filter((citation) => citation.type === "web_search_result_location")
          .flatMap(({ title, url: page }) => publicSource(page, title)),
        retrieved: pages.flatMap(({ title, url: page }) => publicSource(page, title)),
      });
    });
};

/** With any AI at OpenRouter, for about a cent each: https://openrouter.ai/docs/guides/features/plugins/web-search */
export const openRouterSearch =
  ({
    extra,
    key,
    log,
    model,
    url,
  }: {
    readonly url: string;
    readonly key: string;
    readonly model: string;
    /** How this model thinks as little as it can. */
    readonly extra: Readonly<Record<string, unknown>>;
    readonly log?: SearchLog;
  }): Search =>
  (query, cancelled) =>
    runWebSearch({ timeoutMs, cancelled, log }, async (signal) => {
      const answer = await fetch(`${url}/chat/completions`, {
        method: "POST",
        headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
        body: JSON.stringify({
          model,
          messages: [
            { role: "system", content: searchInstructions },
            { role: "user", content: query },
          ],
          plugins: [{ id: "web" }],
          max_tokens: mostTokens,
          ...extra,
        }),
        redirect: "error",
        signal,
      });
      if (!answer.ok) throw searchError("unavailable", `OpenRouter said no: ${answer.status}`);
      const { choices } = (await answer.json()) as {
        choices?: readonly {
          readonly message?: {
            readonly content?: string | null;
            readonly annotations?: readonly {
              readonly type: string;
              readonly url_citation?: { readonly url?: string; readonly title?: string };
            }[];
          };
        }[];
      };
      const { annotations = [], content } = choices?.[0]?.message ?? {};
      const pages = annotations.flatMap(({ url_citation: page }) =>
        page ? publicSource(page.url, page.title) : [],
      );
      return sourcedResult(query, { summary: content ?? "", cited: pages, retrieved: pages });
    });
