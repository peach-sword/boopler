import { past, type Way } from "../ask-once.ts";
import { onlyHere } from "../ollama.ts";
import { plainName } from "./files.ts";
import type { Gguf } from "./gguf.ts";
import { listeningPorts, nameAt } from "./listening.ts";
import { onlyToOllama } from "./only-ollama.ts";

// Finds every AI program that runs on this computer, also one that nobody has heard of yet: it asks each open port for a list of models. It only
// asks this computer itself, and only for lists.
//
// Many of them pose as others, so that more apps get along with them. KoboldCpp and LocalAI also answer at Ollama's addresses, for example.

export type FoundModel = {
  /** What its program calls it. */
  readonly id: string;
  /** What people call it. */
  readonly name: string;
  readonly bytes?: number;
  readonly experts?: Gguf["experts"];
  /** Missing if its program doesn't say. */
  readonly canUseTools?: boolean;
  /** It's in memory already, so nobody waits for it. */
  readonly isLoaded: boolean;
  /** So many tokens fit into one conversation, if its program says so. */
  readonly contextTokens?: number;
};

export type Found = {
  /** `other` speaks OpenAI's older format, as nearly all of them do. */
  readonly kind: "ollama" | "lm-studio" | "other";
  /** Such as "LM Studio". Missing if nobody knows what it's called. */
  readonly name?: string;
  /** Such as `http://127.0.0.1:1234`. */
  readonly url: string;
  /** It says that it runs its models itself, and doesn't only pass questions on. That's good enough for a suggestion, but it proves nothing. */
  readonly runsThem: boolean;
  /** It's the real Ollama of this computer, so what somebody says stays here. Nobody can promise that for any other program. */
  readonly isProven: boolean;
  readonly models: readonly FoundModel[];
};

// This computer answers at once, or nobody is there.
const waitMs = 1_500;

/** Undefined if nobody answers in time, and null if they say no. */
const ask = async <T>(
  url: string,
  body?: unknown,
  way: Way = async (to, init) => [to, init],
): Promise<T | null | undefined> => {
  try {
    const [to, init] = await way(url, {
      ...past(url),
      ...(body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }),
      headers: { "content-type": "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(waitMs),
    });
    const answer = await fetch(to, init);
    return answer.ok ? ((await answer.json().catch(() => null)) as T | null) : null;
  } catch {
    return undefined;
  }
};

/** Only the real one says this on its first page. */
const saysOllama = async (url: string) => {
  const page = await fetch(url, {
    ...past(url),
    redirect: "error",
    signal: AbortSignal.timeout(waitMs),
  }).catch(() => undefined);
  const isShort = Number(page?.headers.get("content-length") ?? Number.NaN) < 100;
  const words = page?.ok && isShort ? await page.text().catch(() => "") : "";
  await page?.body?.cancel().catch(() => undefined);
  return words.trim() === "Ollama is running";
};

const bytesOf = (bytes: number | undefined) => (bytes === undefined ? {} : { bytes });

const onOllama = async (url: string): Promise<readonly FoundModel[] | undefined> => {
  type Listed = {
    readonly name: string;
    readonly size?: number;
    readonly details?: { readonly parameter_size?: string };
  };
  const [listed, running] = await Promise.all([
    ask<{ models?: readonly Listed[] }>(`${url}/api/tags`),
    ask<{ models?: readonly { readonly name: string }[] }>(`${url}/api/ps`),
  ]);
  if (!listed?.models) return undefined;
  const loaded = new Set(running?.models?.map(({ name }) => name));
  const known = await Promise.all(
    listed.models.map(({ name }) =>
      ask<{
        readonly capabilities?: readonly string[];
        /** The same fields as in the file. */
        readonly model_info?: Readonly<Record<string, unknown>>;
      }>(`${url}/api/show`, { model: onlyHere(name) }),
    ),
  );
  return listed.models.flatMap(({ name, size }, index) => {
    // It says nothing about the ones that run in its cloud.
    const { capabilities: can, model_info: info = {} } = known[index] ?? {};
    if (!can?.includes("completion")) return [];
    const [all, used] = ["expert_count", "expert_used_count"].map((one) =>
      Number(info[`${info["general.architecture"]}.${one}`]),
    );
    return {
      id: name,
      name: name.replace(/:latest$/, ""),
      ...bytesOf(size),
      ...(all! > 0 && used! > 0 ? { experts: { all: all!, used: used! } } : {}),
      canUseTools: can.includes("tools"),
      isLoaded: loaded.has(name),
    };
  });
};

/** LM Studio only has the name, such as `qwen3.5-35b-a3b`: of 35 billion numbers, it uses 3 for each word. */
const expertsIn = (name: string) => {
  const [, all, used] = /(\d+)b[- ]a(\d+)b/i.exec(name) ?? [];
  return all && used ? { experts: { all: Number(all), used: Number(used) } } : {};
};

const onLmStudio = async (url: string): Promise<readonly FoundModel[] | undefined> => {
  const listed = await ask<{
    models?: readonly {
      readonly type: string;
      readonly key: string;
      readonly display_name?: string;
      readonly size_bytes?: number;
      readonly loaded_instances?: readonly unknown[];
      readonly capabilities?: { readonly trained_for_tool_use?: boolean };
    }[];
  }>(`${url}/api/v1/models`);
  if (!Array.isArray(listed?.models)) return undefined;
  return listed.models
    .filter(({ key, type }) => type === "llm" && key)
    .map(
      ({ capabilities, display_name: name, key, loaded_instances: loaded, size_bytes: size }) => ({
        id: key,
        name: name ?? key,
        ...bytesOf(size),
        ...expertsIn(key),
        ...(capabilities ? { canUseTools: capabilities.trained_for_tool_use === true } : {}),
        isLoaded: (loaded?.length ?? 0) > 0,
      }),
    );
};

type InList = {
  readonly id?: unknown;
  readonly owned_by?: unknown;
  /** From vLLM. */
  readonly max_model_len?: number;
  /** From llama.cpp. */
  readonly meta?: { readonly n_ctx?: number } | null;
  /** From llama.cpp, if it has several of them and only loads one when somebody asks. */
  readonly status?: { readonly value?: string };
};

/** What they call themselves in their lists. Some only run models themselves, and the others also ask elsewhere. */
const makers: Readonly<Record<string, { readonly name: string; readonly runsThem: boolean }>> = {
  docker: { name: "Docker", runsThem: false },
  koboldcpp: { name: "KoboldCpp", runsThem: true },
  llamacpp: { name: "llama.cpp", runsThem: true },
  localai: { name: "LocalAI", runsThem: false },
  sglang: { name: "SGLang", runsThem: true },
  vllm: { name: "vLLM", runsThem: true },
};
/** Jan's app has both kinds in one list, and says which ones are in a cloud. */
const isRemote = "remote";
/** Nobody has these at home. Only `gpt-oss` is free for everybody. */
const inCloud =
  /^(?:[\w-]+\/)?(?:gpt-(?!oss|2\b|j\b|neo)|chatgpt|codex|o\d(?:-|$)|claude|gemini|grok|sonar)/i;
/** They search, hear or paint, and can't talk. */
const cantTalk =
  /embed|rerank|whisper|transcri|parakeet|\basr\b|\bbge\b|\btts\b|diffusion|\bflux\b/i;

/** His instructions and tools take about 5,000 tokens, and more in a home with many things. */
const leastTokens = 8_192;

const onOther = (
  url: string,
  listed: readonly InList[],
  program: string | undefined,
): Found | undefined => {
  const its = listed.flatMap(({ id, max_model_len: most, meta, owned_by: by, status }) => {
    if (typeof id !== "string" || by === isRemote || inCloud.test(id) || cantTalk.test(id))
      return [];
    const contextTokens = most ?? meta?.n_ctx;
    if (contextTokens && contextTokens < leastTokens) return [];
    const isLoaded = status?.value === undefined ? listed.length === 1 : status.value === "loaded";
    const name = plainName(id);
    return [{ id, name, isLoaded, ...(contextTokens ? { contextTokens } : {}) }];
  });
  if (its.length === 0) return undefined;
  const [maker, ...others] = new Set(listed.map(({ owned_by: by }) => makers[String(by)]));
  const name = maker?.name ?? program;
  return {
    kind: "other",
    ...(name ? { name } : {}),
    url,
    // Whoever passes some of them on can do so with all of them.
    runsThem: maker?.runsThem === true && others.length === 0,
    isProven: false,
    models: its,
  };
};

const listAt = async (url: string) => {
  const answer = await ask<{ data?: unknown }>(`${url}/v1/models`);
  if (!Array.isArray(answer?.data)) return answer && null;
  return { url, listed: (answer.data as (InList | null)[]).filter((one) => one !== null) };
};

const at = async (port: number): Promise<Found | undefined> => {
  const root = `http://127.0.0.1:${port}`;
  let found = await listAt(root);
  // Docker has its list in a place of its own.
  if (found === null) found = await listAt(`${root}/engines`);
  if (!found) return undefined;
  const [isOllama, onStudio, program] = await Promise.all([
    saysOllama(root),
    onLmStudio(root),
    nameAt(port),
  ]);
  if (!isOllama && !onStudio?.length) return onOther(found.url, found.listed, program);
  const models = isOllama ? await onOllama(root) : onStudio;
  const [first] = models ?? [];
  if (!models || !first) return undefined;
  const its = { url: root, runsThem: true, models };
  if (!isOllama) return { ...its, kind: "lm-studio", name: "LM Studio", isProven: false };
  // On the same way as every question later, so it's the same proof.
  const known = await ask(`${root}/api/show`, { model: onlyHere(first.id) }, onlyToOllama());
  return { ...its, kind: "ollama", name: "Ollama", isProven: Boolean(known) };
};

/** `ports` are the open ones of this computer, and `not` is his own. */
export const findLocalAis = async ({
  not = [],
  ports,
}: { readonly ports?: readonly number[]; readonly not?: readonly number[] } = {}): Promise<
  readonly Found[]
> => {
  const open = ports ?? (await listeningPorts());
  const all = await Promise.all(open.filter((port) => !not.includes(port)).map(at));
  return all.filter((found) => found !== undefined);
};
