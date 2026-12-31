import { secrets } from "bun";

import type { Ai, Refusal } from "../app/state.ts";

/** The AIs that take a key, how such a key looks, and what tells whether it works. Asking for the models costs nothing. */
interface Provider {
  shape: RegExp;
  models: string;
  headers: (key: string) => Record<string, string>;
}
const bearer = (key: string) => ({ authorization: `Bearer ${key}` });
const providers: Partial<Record<Ai, Provider>> = {
  openai: {
    shape: /^sk-(?!ant-)[A-Za-z0-9_-]{20,300}$/,
    models: "https://api.openai.com/v1/models",
    headers: bearer,
  },
  claude: {
    shape: /^sk-ant-[A-Za-z0-9_-]{20,300}$/,
    models: "https://api.anthropic.com/v1/models",
    headers: (key) => ({ "x-api-key": key, "anthropic-version": "2023-06-01" }),
  },
  mistral: {
    shape: /^[A-Za-z0-9]{32,64}$/,
    models: "https://api.mistral.ai/v1/models",
    headers: bearer,
  },
};

const service = "Boopler";

async function refusalOf(answer: Response): Promise<Refusal | undefined> {
  if (answer.ok) return undefined;
  if (answer.status === 401 || answer.status === 403) return "key-refused";
  let body = (await answer.json().catch(() => undefined)) as
    | { error?: { code?: string } }
    | undefined;
  return body?.error?.code === "insufficient_quota" ? "key-no-credit" : "failed";
}

/**
 * The keys of people's AIs. They are in the keychain of the Mac or the keyring of the Linux desktop, never in a file, and never on
 * the page. Each profile folder has its own.
 */
export function openKeys(profileDir: string, madeUpAt?: string) {
  const entry = (ai: Ai) => ({ service, name: `${ai} (${profileDir})` });
  /** Made-up AIs answer all of them at one address. */
  const modelsOf = ({ models }: Provider) => (madeUpAt ? `${madeUpAt}/v1/models` : models);

  return {
    takes: (ai: Ai) => ai in providers,
    read: async (ai: Ai) => (await secrets.get(entry(ai))) ?? undefined,
    /** Something that needs no check, such as a sign-in that just worked. */
    write: async (ai: Ai, value: string) => secrets.set({ ...entry(ai), value }),

    /** Whose keys are there, or why nobody can tell. */
    async saved(): Promise<{ keys: Ai[]; problem?: string }> {
      try {
        let all = Object.keys(providers) as Ai[];
        let found = await Promise.all(
          all.map(async (ai) => (await secrets.get(entry(ai))) !== null),
        );
        return { keys: all.filter((_, n) => found[n]) };
      } catch (error) {
        return { keys: [], problem: error instanceof Error ? error.message : String(error) };
      }
    },

    async save(ai: Ai, given: string): Promise<Refusal | undefined> {
      let provider = providers[ai];
      if (!provider) return "not-yet";
      let key = given.trim();
      if (!madeUpAt && !provider.shape.test(key)) return "key-shape";
      let answer = await fetch(modelsOf(provider), {
        headers: provider.headers(key),
        redirect: "error",
        signal: AbortSignal.timeout(10_000),
      }).catch(() => undefined);
      if (!answer) return "offline";
      let refusal = await refusalOf(answer);
      if (refusal) return refusal;
      try {
        await secrets.set({ ...entry(ai), value: key });
      } catch {
        return "key-store";
      }
    },

    async remove(ai: Ai): Promise<Refusal | undefined> {
      try {
        await secrets.delete(entry(ai));
      } catch {
        return "key-store";
      }
    },
  };
}

export type Keys = ReturnType<typeof openKeys>;
