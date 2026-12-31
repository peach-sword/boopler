import { ConversationError } from "../v3-engine.ts";
import { past, type AskOnce } from "./ask-once.ts";
import { withoutThinking } from "./without-thinking.ts";

// LM Studio speaks OpenAI's older format. But only its own one can give a model enough room, and without that the instructions and
// the tools don't fit in: https://lmstudio.ai/docs/developer/rest/load

export type LmStudioModel = {
  /** Such as `http://127.0.0.1:1234`. */
  readonly url: string;
  readonly model: string;
  readonly contextTokens: number;
};

type Listed = {
  readonly models?: readonly {
    readonly key: string;
    readonly loaded_instances?: readonly {
      readonly id: string;
      readonly config?: { readonly context_length?: number };
    }[];
  }[];
};

// Its list comes at once. A large model can take a few minutes from an old disk.
const listMs = 5_000;
const loadMs = 5 * 60_000;

export const lmStudio = ({ contextTokens, model, url }: LmStudioModel): AskOnce => {
  let loading: Promise<string> | undefined;

  const ask = async (path: string, body?: unknown) => {
    const answer = await fetch(`${url}/api/v1/models${path}`, {
      ...past(url),
      ...(body ? { method: "POST", body: JSON.stringify(body) } : {}),
      headers: { "content-type": "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(body ? loadMs : listMs),
    }).catch(() => undefined);
    if (!answer?.ok) throw new ConversationError("provider-unavailable", "LM Studio isn't there");
    return (await answer.json()) as unknown;
  };

  /** One that somebody has loaded with enough room is just right. Otherwise he loads his own. */
  const load = async () => {
    const { models } = (await ask("")) as Listed;
    const loaded = models
      ?.find(({ key }) => key === model)
      ?.loaded_instances?.find(({ config }) => (config?.context_length ?? 0) >= contextTokens);
    if (loaded) return loaded.id;
    const { instance_id: id } = (await ask("/load", {
      model,
      context_length: contextTokens,
    })) as { instance_id?: string };
    return id ?? model;
  };

  return async function* (request) {
    loading ??= load();
    try {
      const server = { url: `${url}/v1`, model: await loading };
      return yield* withoutThinking(server, { isLmStudio: true })(request);
    } catch (error) {
      // Somebody may have closed the model, so the next question looks again.
      loading = undefined;
      throw error;
    }
  };
};
