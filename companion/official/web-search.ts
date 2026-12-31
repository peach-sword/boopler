import {
  readSearchReply,
  runWebSearch,
  searchInstructions,
  type SearchLog,
} from "../../shared/web-search.ts";
import type { AskBackend } from "./backend-work.ts";
import { usageCounts } from "./realtime.ts";
import { outputItems, type Responses, type ResponsesAnswer } from "./responses.ts";

const searchTimeoutMs = 30_000;
// One search with a follow-up at most. Page text fills at most the search's own 128,000 tokens, once
// for each step.
const maxSearches = 2;
const maxOutputTokens = 2_000;
const mostTokens = {
  inputTokens: 128_000 * (maxSearches + 1),
  outputTokens: maxOutputTokens,
  searches: maxSearches,
};

export type ProjectKeySearchOptions = {
  readonly responses: Responses;
  // The conversation this search belongs to, which pays for it. Without one it's an older turn.
  readonly payer?: () => AskBackend | undefined;
  readonly timeoutMs?: number;
  readonly log?: SearchLog;
};

const searchesIn = (answer: ResponsesAnswer) =>
  outputItems(answer).filter(({ type }) => type === "web_search_call").length;

const orCancelled = <T>(work: Promise<T>, signal: AbortSignal): Promise<T> => {
  const cancelled = Promise.withResolvers<never>();
  const cancel = () => cancelled.reject(signal.reason);
  if (signal.aborted) cancel();
  signal.addEventListener("abort", cancel, { once: true });
  return Promise.race([work, cancelled.promise]).finally(() =>
    signal.removeEventListener("abort", cancel),
  );
};

// One public query per call through the project key on this desktop. The model
// gets only the query and the hosted web search tool, and nothing is stored.
export const createProjectKeySearch = ({
  responses,
  payer = () => undefined,
  timeoutMs = searchTimeoutMs,
  log = () => undefined,
}: ProjectKeySearchOptions) => {
  const ask = async (query: string, signal: AbortSignal) => {
    const started = performance.now();
    const body = {
      instructions: searchInstructions,
      input: query,
      tools: [{ type: "web_search" }],
      tool_choice: "required",
      max_tool_calls: maxSearches,
      max_output_tokens: maxOutputTokens,
      reasoning: { effort: "low" },
      include: ["web_search_call.action.sources"],
    };
    signal.throwIfAborted();
    const pay = payer();
    // A cancelled search isn't waited for, but once it has gone out, it goes on until OpenAI says what it cost.
    const answer = await orCancelled(
      pay ? pay("search", body, mostTokens, signal, searchesIn) : responses(body),
      signal,
    );
    if (answer === undefined) throw new Error("the allowance doesn't cover a search");
    log("search-usage", {
      status: answer.ok ? 200 : answer.status,
      ms: Math.round(performance.now() - started),
      ...(answer.ok ? usageCounts(answer.reply) : {}),
      searchCalls: searchesIn(answer),
    });
    if (!answer.ok) throw new Error(`search refused (${answer.status})`);
    return readSearchReply(query, answer.reply);
  };
  return (query: string, cancelled: AbortSignal) =>
    runWebSearch({ timeoutMs, cancelled, log }, (signal) => ask(query, signal));
};
