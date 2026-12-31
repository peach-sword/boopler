import { SignInError } from "../connections/sign-in.ts";

// OpenRouter sells hundreds of AIs behind one account, and lets every program sign people in. What comes back is a key that belongs to
// their account: https://openrouter.ai/docs/guides/overview/auth/oauth

export type OpenRouterAt = {
  /** Where people sign in and say yes. */
  readonly page: string;
  /** Where the answer becomes a key. */
  readonly keys: string;
  readonly api: string;
};
export const openRouterAt: OpenRouterAt = {
  page: "https://openrouter.ai/auth",
  keys: "https://openrouter.ai/api/v1/auth/keys",
  api: "https://openrouter.ai/api/v1",
};

/** What he takes there until somebody picks another one. It's fast, costs a few cents a month, and did all of our test right. */
export const openRouterModel = "openai/gpt-6-luna";

/** One entry in the list of an AI's models. Only OpenRouter says more than the ID. */
export type ListedModel = {
  readonly id: string;
  readonly supported_parameters?: readonly string[];
  readonly reasoning?: {
    readonly mandatory?: boolean;
    /** The longest thinking comes first. */
    readonly supported_efforts?: readonly string[] | null;
  } | null;
};
export const canUseTools = ({ supported_parameters: takes }: ListedModel) =>
  takes?.includes("tools") !== false;

/** A person waits for the first word, so each model thinks as little as it can. A third of them refuse to go without any. */
export const quickAt = ({ reasoning }: ListedModel): Readonly<Record<string, unknown>> => {
  if (!reasoning) return {};
  const least = reasoning.mandatory ? (reasoning.supported_efforts?.at(-1) ?? "low") : "none";
  return { reasoning: { effort: least } };
};

/**
 * It hands every question on to a company, by default also to one that keeps it and trains its AI with it. This keeps all of these out, which
 * Google demands for its data: https://openrouter.ai/docs/guides/routing/provider-selection
 */
const noTraining = { provider: { data_collection: "deny" } };
export const isOpenRouter = (address: string, { api } = openRouterAt) =>
  address === api || /(?:^|\.)openrouter\.ai$/.test(new URL(address).hostname);
/** What goes there with each question. No other AI gets it, because some refuse what they don't know. */
export const fieldsFor = (
  address: string,
  extra: Readonly<Record<string, unknown>> = {},
  at = openRouterAt,
): Readonly<Record<string, unknown>> =>
  isOpenRouter(address, at) ? { ...extra, ...noTraining } : extra;

export type OpenRouterSignIn = {
  readonly page: string;
  readonly isAnswer: (back: URL) => boolean;
  readonly finish: (back: URL) => Promise<string>;
};

const answerMs = 15_000;
const random = () => Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");

export const startOpenRouterSignIn = ({
  at = openRouterAt,
  backTo,
}: {
  readonly at?: OpenRouterAt;
  /** Such as `http://localhost:9000/connected`. Every port is fine there. */
  readonly backTo: string;
}): OpenRouterSignIn => {
  const [state, verifier] = [random(), random()];
  const page = new URL(at.page);
  page.search = String(
    new URLSearchParams({
      callback_url: backTo,
      code_challenge: new Bun.CryptoHasher("sha256").update(verifier).digest("base64url"),
      code_challenge_method: "S256",
      key_label: "Boopler",
      state,
    }),
  );
  return {
    page: page.href,
    // After a no, OpenRouter gives nothing back.
    isAnswer: ({ searchParams: its }) =>
      its.has("state") ? its.get("state") === state : !its.has("code"),
    finish: async (back) => {
      const code = back.searchParams.get("code");
      if (!code) throw new SignInError("refused", "somebody said no");
      const answer = await fetch(at.keys, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ code, code_verifier: verifier, code_challenge_method: "S256" }),
        redirect: "error",
        signal: AbortSignal.timeout(answerMs),
      });
      const { key } = (await answer.json().catch(() => ({}))) as { key?: unknown };
      if (!answer.ok || typeof key !== "string")
        throw new SignInError("failed", `OpenRouter gave no key (${answer.status})`);
      return key;
    },
  };
};
