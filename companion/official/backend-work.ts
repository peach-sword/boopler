import type { LiveConversation } from "./live-conversation.ts";
import type { LiveUsage, SessionProvider } from "./usage-store.ts";
import { textModel, tokensOf, type Responses, type ResponsesAnswer } from "./responses.ts";

// What a web search costs apart from its tokens, under its own name in prices.json.
export const webSearchFee = "web-search";

// The most one request can use. Text has at most as many tokens as bytes.
export type WorkLimit = {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly searches?: number;
};

export type AskBackend = (
  kind: "agent" | "search",
  body: Readonly<Record<string, unknown>>,
  most: WorkLimit,
  // Nobody wants the answer any more. If the request hasn't gone out yet, it never does.
  stopped: AbortSignal,
  // Every search the answer reports. OpenAI bills them apart from the tokens.
  searchesIn?: (answer: ResponsesAnswer) => number,
  // Undefined when the conversation is over, its allowance doesn't cover the request, or nobody wants it any more.
) => Promise<ResponsesAnswer | undefined>;

// Room for what OpenAI adds to a request, such as the tools' own format.
const addedTokens = 1_000;
export const tokensAtMost = (body: Readonly<Record<string, unknown>>) =>
  Buffer.byteLength(JSON.stringify(body)) + addedTokens;

/**
 * Every separately billed request of one conversation: what it can cost at most is set aside and on
 * record before it goes out, and its real cost takes that place afterwards. The answer is recorded
 * also when nobody waits for it any more.
 */
export const createBackendWork = ({
  live,
  usage,
  provider,
  responses,
  look,
}: {
  readonly live: Pick<LiveConversation, "backend">;
  readonly usage: Pick<LiveUsage, "price">;
  readonly provider: SessionProvider;
  readonly responses: Responses;
  // The last moment to notice that he may not use something in the request any more. That stops it.
  readonly look: () => void;
}) => {
  const open = new Set<Promise<unknown>>();

  const ask: AskBackend = async (kind, body, most, stopped, searchesIn = () => 0) => {
    const tokens = usage.price(provider, textModel, {
      usage: {
        input_tokens: most.inputTokens,
        input_tokens_details: { cached_tokens: 0 },
        output_tokens: most.outputTokens,
      },
    });
    const calls = most.searches ?? 0;
    const fee = calls === 0 ? 0n : usage.price(provider, webSearchFee, { calls });
    if (tokens === undefined || fee === undefined) return undefined;
    const id = `${kind}:${crypto.randomUUID()}`;
    if (!(await live.backend.begin({ id, model: textModel, mostPico: tokens }))) return undefined;
    const feeId = `${id}:fee`;
    const isPaid =
      calls === 0 || (await live.backend.begin({ id: feeId, model: webSearchFee, mostPico: fee }));
    // The disk can take a moment for that.
    look();
    if (!isPaid || stopped.aborted) {
      live.backend.finish(id, tokensOf({ ok: false, status: 400 }));
      if (isPaid && calls > 0) live.backend.finish(feeId, { calls: 0 });
      return undefined;
    }
    const answer = await responses(body);
    live.backend.finish(id, tokensOf(answer));
    if (calls > 0 && (answer.ok || answer.status >= 400))
      live.backend.finish(feeId, { calls: searchesIn(answer) });
    return answer;
  };

  return {
    ask: ((...request) => {
      const asking = ask(...request);
      const done = asking.catch(() => undefined);
      open.add(done);
      void done.finally(() => open.delete(done));
      return asking;
    }) satisfies AskBackend,
    // Once no request is open any more, so everything that will be known is on record.
    settled: async () => void (await Promise.all(open)),
  };
};

export type BackendWork = ReturnType<typeof createBackendWork>;
