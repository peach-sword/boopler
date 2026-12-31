import { join } from "node:path";

import { addressOf } from "../../shared/connections/addresses.ts";
import {
  elsewhereIn,
  firstNetwork,
  onlyAtHome,
  thisNetwork,
  type AtHome,
  type Network,
} from "../../shared/connections/network.ts";
import { SignInError } from "../../shared/connections/sign-in.ts";
import { readPrivateJson, writePrivateJson } from "../../shared/private-file.ts";
import { createTextAi } from "../../shared/text-ais/ask-once.ts";
import { chatCompletions } from "../../shared/text-ais/chat-completions.ts";
import {
  canUseTools,
  fieldsFor,
  isOpenRouter,
  openRouterAt,
  openRouterModel,
  quickAt,
  startOpenRouterSignIn,
  type ListedModel,
  type OpenRouterAt,
  type OpenRouterSignIn,
} from "../../shared/text-ais/openrouter.ts";
import { withReminder } from "../../shared/text-ais/reminder.ts";
import { openRouterSearch, type Search } from "../../shared/text-ais/search.ts";
import type { TextAi } from "../../shared/text-ais/text-ai.ts";
import { withoutThinking } from "../../shared/text-ais/without-thinking.ts";
import type { OtherAi, Refusal, SigningIn } from "../app/state.ts";
import type { Keys } from "./keys.ts";
import type { Log } from "./voice.ts";

interface Used {
  address: string;
  model: string;
  /** Without encryption, he only talks to it in the network where somebody has added it. These are its marks. */
  network?: string[];
  /** How this model thinks as little as it can. Only OpenRouter tells us that. */
  extra?: Readonly<Record<string, unknown>>;
}

export interface OtherAiOptions {
  folder: string;
  keys: Keys;
  /** Where the browser comes back to after the sign-in at OpenRouter. */
  backTo: string;
  /** For trying things out, that's a made-up one. */
  openRouter?: OpenRouterAt | undefined;
  network?: Network;
  onChange: () => void;
  log: Log;
}

const answerMs = 10_000;
/** As long as somebody needs at most for a sign-in. */
const signInMs = 10 * 60_000;

/** What somebody typed in. Without `https`, it only goes to an AI at home. */
function placeOf(typed: string): string | undefined {
  let url = addressOf(typed);
  // Some people copy the whole address from an example.
  return url && `${url.origin}${url.pathname.replace(/\/(chat\/completions|models)?\/?$/, "")}`;
}

/**
 * What the keyring holds. A key and its address are one thing there. So a key never goes to another address, also if only one of the two
 * files got saved.
 */
interface Kept {
  address: string;
  key: string;
}
function keptIn(text: string | undefined): Kept | undefined {
  try {
    let its = JSON.parse(text ?? "") as Partial<Kept>;
    return typeof its.address === "string" && typeof its.key === "string"
      ? { address: its.address, key: its.key }
      : undefined;
  } catch {
    return undefined;
  }
}

/** Any AI that understands OpenAI's older format: OpenRouter, a server that somebody has at home, and many more. */
export async function openOtherAi({
  backTo,
  folder,
  keys,
  log,
  network = thisNetwork,
  onChange,
  openRouter = openRouterAt,
}: OtherAiOptions) {
  let file = join(folder, "other-ai.json");
  let used = (await readPrivateJson(file).catch(() => undefined))?.used as Used | undefined;
  let kept = keptIn(await keys.read("otherKey").catch(() => undefined));
  /** Empty if it needs none. Missing if there's none for this address. */
  let key = kept && kept.address === used?.address ? kept.key : undefined;
  let way = used && wayTo(used);
  let isElsewhere = false;
  /** The last one that has shown its models. Only this one can be used, and only with this key. */
  let looked: (Kept & { models: ListedModel[]; network: string[] }) | undefined;
  let signIn: (OpenRouterSignIn & { until: number }) | undefined;
  let signingIn: SigningIn | undefined;

  function tellSigningIn(next: SigningIn | undefined) {
    signingIn = next;
    if (next?.step !== "page") signIn = undefined;
    onChange();
  }

  /** Without encryption, he only talks to it in the network that belongs to it. */
  function wayTo(its: Used): AtHome {
    return onlyAtHome({
      network,
      known: () => its.network ?? [],
      // There can be a new router one day, as long as the other marks are still the same.
      learn(marks) {
        let known = its.network ?? [];
        if (marks.every((one) => known.includes(one))) return;
        its.network = [...new Set([...known, ...marks])];
        if (its === used) void save(its).catch(() => log("not-saved", { problem: "other AI" }));
      },
      note(next) {
        if (its !== used || isElsewhere === next) return;
        isElsewhere = next;
        onChange();
      },
    });
  }

  const save = (next: Used | undefined) =>
    writePrivateJson(file, { version: 1, ...(next ? { used: next } : {}) });

  const keep = (its: Kept) => keys.write("otherKey", JSON.stringify(its));

  /** He only begins with it once both are saved. */
  async function switchTo(next: Used, its: string): Promise<Refusal | undefined> {
    try {
      await keep({ address: next.address, key: its });
    } catch {
      return "key-store";
    }
    try {
      await save(next);
    } catch {
      // The keyring goes back, too, so the one from before still works after a new start.
      if (used && key !== undefined)
        await keep({ address: used.address, key }).catch(() => undefined);
      else await keys.remove("otherKey");
      return "failed";
    }
    [used, key, way, isElsewhere] = [next, its, wayTo(next), false];
    onChange();
  }

  /** That costs nothing, and shows whether the address and the key are right. */
  async function modelsAt(
    { address, key: its }: Kept,
    through: AtHome,
  ): Promise<ListedModel[] | Refusal> {
    let answer: Response;
    try {
      let [to, init] = await through(`${address}/models`, {
        headers: its ? { authorization: `Bearer ${its}` } : {},
        redirect: "error",
        signal: AbortSignal.timeout(answerMs),
      });
      answer = await fetch(to, init);
    } catch (error) {
      if (through === way && isElsewhere) return "elsewhere";
      // Somebody wants to add a new one, and this computer can't tell which network it's in.
      let strange = elsewhereIn(error);
      if (strange) log("no-models", { ai: "otherKey", why: strange.message });
      return strange ? "failed" : "offline";
    }
    if (answer.status === 401 || answer.status === 403) return "key-refused";
    let all = (await answer.json().catch(() => undefined)) as { data?: ListedModel[] } | undefined;
    if (!answer.ok || !Array.isArray(all?.data)) return "address-wrong";
    return all.data.filter(canUseTools);
  }

  return {
    state: (): OtherAi | undefined =>
      used && { address: used.address, model: used.model, isElsewhere },
    isUsed: () => used !== undefined && key !== undefined,
    signingIn: () => signingIn,

    signIn() {
      let step = startOpenRouterSignIn({ at: openRouter, backTo });
      signIn = { ...step, until: Date.now() + signInMs };
      tellSigningIn({ ai: "otherKey", step: "page", url: step.page });
    },
    stopSigningIn: () => tellSigningIn(undefined),
    /** The browser came back. Undefined if that was for something else. */
    async finish(url: string): Promise<boolean | undefined> {
      let its = signIn;
      if (!its?.isAnswer(new URL(url))) return undefined;
      // The same address works only once.
      signIn = undefined;
      try {
        if (Date.now() > its.until) throw new SignInError("failed", "that took too long");
        let extra = { reasoning: { effort: "none" } };
        let next = { address: openRouter.api, model: openRouterModel, extra };
        let refusal = await switchTo(next, await its.finish(new URL(url)));
        if (refusal) throw new SignInError("failed", refusal);
        tellSigningIn(undefined);
        return true;
      } catch (error) {
        let isRefused = error instanceof SignInError && error.why === "refused";
        log("sign-in-failed", { ai: "openrouter", why: isRefused ? "refused" : "failed" });
        tellSigningIn({ ai: "otherKey", step: "failed", why: isRefused ? "refused" : "failed" });
        return false;
      }
    },

    /** The names of its models. */
    async find(given: { address: string; key: string }): Promise<string[] | Refusal> {
      looked = undefined;
      let address = placeOf(given.address);
      if (!address) return "address-wrong";
      // Somebody who only wants another model doesn't have to type in the key again. It only goes out in the network that belongs to it.
      let saved = address === used?.address ? used : undefined;
      let its = { address, key: given.key.trim() || (saved ? (key ?? "") : "") };
      // Somebody adds a new one at home, so the first network in which it answers is the right one.
      let first = firstNetwork(network);
      let models = await modelsAt(its, saved && way ? way : first.atHome);
      if (typeof models === "string") return models;
      looked = { ...its, models, network: saved?.network ?? [...first.marks] };
      return models.map(({ id }) => id).toSorted();
    },
    async use(given: { address: string; model: string }): Promise<Refusal | undefined> {
      let address = placeOf(given.address);
      let model = given.model.trim();
      if (!looked || looked.address !== address || !model) return "address-wrong";
      let one = looked.models.find(({ id }) => id === model);
      let extra = one ? quickAt(one) : {};
      return switchTo({ address, model, network: looked.network, extra }, looked.key);
    },
    /** Somebody says that this is their home, too, such as with a new router. */
    async knowNetwork(): Promise<Refusal | undefined> {
      if (!used || key === undefined) return "failed";
      let first = firstNetwork(network);
      let models = await modelsAt({ address: used.address, key }, first.atHome);
      if (typeof models === "string") return models;
      let marks = [...new Set([...(used.network ?? []), ...first.marks])];
      return switchTo({ ...used, network: marks }, key);
    },
    async forget(): Promise<Refusal | undefined> {
      let refusal = await keys.remove("otherKey");
      if (refusal) return refusal;
      [used, key, way, looked] = [undefined, undefined, undefined, undefined];
      onChange();
      await save(undefined);
    },
    /**
     * Whether it may train with what people say. Nobody knows that about an address that somebody has typed in. At OpenRouter, we keep all of
     * these out, and without encryption, it's an AI at home.
     */
    mayTrain: () =>
      used !== undefined &&
      used.address.startsWith("https:") &&
      !isOpenRouter(used.address, openRouter),
    /** Two AIs can be at the same company, and still be somebody else's. */
    whose: () => [used?.address ?? "", key ?? ""],
    /** How it searches the web. Only OpenRouter can do that for every AI. */
    search(): Search | undefined {
      if (used?.address !== openRouter.api || !key) return undefined;
      let { address: url, model } = used;
      return openRouterSearch({
        url,
        key,
        model,
        extra: fieldsFor(url, used.extra, openRouter),
        log,
      });
    },
    textAi(): TextAi | undefined {
      if (!used || key === undefined || !way) return undefined;
      let { address: url, model } = used;
      let extra = fieldsFor(url, used.extra, openRouter);
      // It can be a small one at home, but OpenRouter mostly has large ones.
      const isSmall = !isOpenRouter(url, openRouter);
      const server = { url, model, extra, way, ...(key ? { key } : {}) };
      // At OpenRouter, it stands in the list what each model needs.
      const askOnce = isSmall ? withoutThinking(server) : chatCompletions(server);
      return createTextAi({
        askOnce: withReminder(askOnce, isSmall),
        // It shows with the first question whether it's there.
        check: async () => undefined,
        isSmall,
      });
    },
  };
}

export type OtherAiHere = Awaited<ReturnType<typeof openOtherAi>>;
