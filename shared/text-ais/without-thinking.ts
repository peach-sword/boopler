import { ConversationError } from "../v3-engine.ts";
import type { AskOnce } from "./ask-once.ts";
import { chatCompletions, StillThinks, type ChatServer } from "./chat-completions.ts";

// Many models on somebody's own computer think for a while before they say anything, and all that time, a person hears nothing. In LM Studio,
// Qwen 3.5 and Gemma 4 did that for more than 100 tokens, and without it, the first word came after 0.1 seconds.
//
// Every program has its own way to switch it off, and some refuse what they don't know. So he tries one after the other, and keeps the one that
// works. A model that can't think at all doesn't mind any of them.

/** For llama.cpp, KoboldCpp, vLLM, SGLang and MLX. LM Studio takes it, too, and thinks all the same. */
const inTemplate = { chat_template_kwargs: { enable_thinking: false } };
/** For LM Studio. */
const noEffort = { reasoning_effort: "none" };
/** Some always think, such as gpt-oss. Then at least not for long. */
const littleEffort = { reasoning_effort: "low" };

/** Which way works, for each model that somebody has used since this program has started. */
const known = new Map<string, number>();

export const withoutThinking = (
  server: ChatServer,
  { isLmStudio = false }: { readonly isLmStudio?: boolean } = {},
): AskOnce => {
  const quiet = isLmStudio ? [noEffort, inTemplate] : [inTemplate, noEffort];
  const ways = [...quiet, littleEffort, {}];
  const id = `${server.url} ${server.model}`;

  return async function* (request) {
    for (let at = known.get(id) ?? 0; ; at += 1) {
      const answer = chatCompletions({
        ...server,
        extra: { ...server.extra, ...ways[at] },
        mayThink: at >= quiet.length,
      })(request);
      let first: Awaited<ReturnType<typeof answer.next>>;
      try {
        first = await answer.next();
      } catch (error) {
        const isRefusal = error instanceof ConversationError && error.code === "provider-error";
        // A refusal can also have another reason, so only the thoughts count for the next time.
        if (error instanceof StillThinks) known.set(id, at + 1);
        else if (!isRefusal || at === ways.length - 1) throw error;
        continue;
      }
      try {
        // Whoever only reads often ends before the first thought.
        if (!request.isOnlyRead) known.set(id, at);
        if (first.done) return first.value;
        yield first.value;
        return yield* answer;
      } finally {
        // Whoever stops listening after the first word also ends the request.
        await answer.return([]);
      }
    }
  };
};
