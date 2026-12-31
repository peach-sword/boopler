import { join } from "node:path";

import { SignInError } from "../../shared/connections/sign-in.ts";
import { readPrivateJson, writePrivateJson } from "../../shared/private-file.ts";
import { createTextAi, type AskOnce } from "../../shared/text-ais/ask-once.ts";
import { chatCompletions } from "../../shared/text-ais/chat-completions.ts";
import {
  chatGptAt,
  endChatGpt,
  keepChatGptKeys,
  newHost,
  startChatGptSignIn,
  withPlanKey,
  type ChatGptAt,
  type ChatGptKeys,
  type ChatGptSignIn,
} from "../../shared/text-ais/chatgpt.ts";
import { claude } from "../../shared/text-ais/claude.ts";
import { openAi, openAiUrl } from "../../shared/text-ais/openai.ts";
import { openRouterModel, type OpenRouterAt } from "../../shared/text-ais/openrouter.ts";
import { claudeSearch, planSearch, type Search } from "../../shared/text-ais/search.ts";
import type { TextAi } from "../../shared/text-ais/text-ai.ts";
import { tryOut } from "../../shared/text-ais/try-out.ts";
import { ConversationError } from "../../shared/v3-engine.ts";
import type { Ai, Hello, Language, SigningIn } from "../app/state.ts";
import type { Keys } from "./keys.ts";
import type { LocalAi } from "./local-ai.ts";
import type { OtherAiHere } from "./other-ai.ts";
import type { Log } from "./voice.ts";

/**
 * The fast one of each maker, because a person waits for the first word. Mistral's newest ones are only a preview, and it may train its AI with
 * whatever goes to those: https://legal.mistral.ai/terms/commercial-terms-of-service
 */
const models = { claude: "claude-haiku-5-5", mistral: "mistral-small-2603" };
/** A ChatGPT plan has a list of its own. The first one that's there counts. */
const planModels = [/luna/, /terra/, /./];

const mistralUrl = "https://api.mistral.ai/v1";
/** As long as somebody needs at most for a sign-in. */
const signInMs = 10 * 60_000;
const helloMs = 60_000;
const testMs = 3 * 60_000;
/** In seconds. After that, nobody believes that he still answers. */
const longestWait = 3;
/** In each second. An AI that writes less than that makes him wait in the middle of a sentence. */
const lettersHeSays = 14;

/** Where everything is. For trying things out, that's a made-up one on this computer. */
export interface TextAisAt {
  chatGpt: ChatGptAt;
  openAi: string;
  claude?: string;
  mistral: string;
  openRouter?: OpenRouterAt;
}
const real: TextAisAt = { chatGpt: chatGptAt, openAi: openAiUrl, mistral: mistralUrl };

/** What the keyring holds for ChatGPT. After signing out, only `before` is left, so OpenAI knows this program the next time. */
interface Saved {
  keys?: ChatGptKeys;
  before?: Pick<ChatGptKeys, "client">;
}

export interface TextAisOptions {
  folder: string;
  keys: Keys;
  local: LocalAi;
  other: OtherAiHere;
  /** Where the browser comes back to after the sign-in. */
  backTo: string;
  at?: TextAisAt | undefined;
  onChange: () => void;
  log: Log;
}

/** One sign-in at ChatGPT, with everything that belongs to it. So nobody ever mixes up two accounts. */
interface Plan {
  account: string;
  token: ReturnType<typeof keepChatGptKeys>;
  /** Such as `gpt-6-luna`. Another account can have another one. */
  model?: string;
}

/** An AI that's ready. All of it belongs to one account. */
interface OpenedAi {
  textAi: TextAi;
  /** How it searches the web. Missing if it can't. */
  search?: Search | undefined;
  /** Whose memory it is. What he remembers with one account, he never tells another. */
  account: string;
  /** What to call it if it may train with what people say. No program can see whether somebody has switched that off there. */
  mayTrain?: string;
}
/** It gives nothing away. The name alone wouldn't do: an account never goes to the web, and people also ask about Claude Monet. */
const accountOf = (ai: Ai, ...whose: string[]) =>
  `${ai}:${new Bun.CryptoHasher("sha256").update(JSON.stringify(whose)).digest("hex").slice(0, 16)}`;

/** Such as "Hi, I'm Boopler!". So everybody sees right away that it works. */
const askForHello = {
  // The instructions talk about German, and then some answer in German.
  en: "Say hello in English, in one short, friendly sentence.",
  de: "Sag in einem kurzen, freundlichen Satz Hallo.",
} satisfies Record<Language, string>;
const whoHeIs =
  "You are Boopler, a small voice assistant button in a private home. German uses Swiss spelling with 'ss', never 'ß', and says 'du'. No emojis.";

/** Whether an AI answers at all, and the names of its models. That costs nothing, and the connection is open for the first question. */
async function modelsAt(url: string, key: string, signal?: AbortSignal) {
  let answer = await fetch(`${url}/models`, {
    headers: { authorization: `Bearer ${key}` },
    redirect: "error",
    ...(signal ? { signal } : {}),
  }).catch(() => undefined);
  signal?.throwIfAborted();
  if (!answer) throw new ConversationError("provider-unavailable", "the AI can't be reached");
  if (answer.status === 401 || answer.status === 403)
    throw new ConversationError("account-changed", "the AI doesn't let him in");
  return (await answer.json().catch(() => ({}))) as {
    models?: { slug: string; visibility?: string }[];
  };
}

/** The AIs that only know text, such as ChatGPT with somebody's plan. This computer hears and speaks for them. */
export async function openTextAis({
  at = real,
  backTo,
  folder,
  keys,
  local,
  log,
  onChange,
  other,
}: TextAisOptions) {
  let hostFile = join(folder, "chatgpt-host.json");
  let signIn: (ChatGptSignIn & { until: number }) | undefined;
  let signingIn: SigningIn | undefined;
  let hello: Hello | undefined;
  let greeting: AbortController | undefined;
  let saved = await readSaved();
  let writing: Promise<unknown> = Promise.resolve();
  let plan = saved.keys && planWith(saved.keys);

  async function readSaved(): Promise<Saved> {
    let text = await keys.read("chatgpt").catch(() => undefined);
    try {
      return text ? (JSON.parse(text) as Saved) : {};
    } catch {
      return {};
    }
  }

  /**
   * In the memory it's right in any case. If the keyring is closed, people only have to sign in again after the next start. One write comes
   * after the other, so the last one always has the newest.
   */
  async function save(next: Saved) {
    saved = next;
    writing = writing
      .then(() => keys.write("chatgpt", JSON.stringify(saved)))
      .catch(() => log("not-saved", { problem: "the keyring took no sign-in" }));
    await writing;
  }

  /** Somebody can sign in with another account while OpenAI still gives a new key for this one. Then that doesn't count any more. */
  function planWith(first: ChatGptKeys): Plan {
    const isThis = () => plan === its;
    let token = keepChatGptKeys(
      first,
      async (fresh) => {
        if (isThis()) await save({ ...saved, keys: fresh });
      },
      at.chatGpt,
    );
    let its: Plan = {
      account: accountOf("chatgpt", first.client, first.subject),
      async token(refused) {
        try {
          return await token(refused);
        } catch (error) {
          // Somebody took the plan away at ChatGPT. The page asks for a new sign-in then.
          let isOver = error instanceof ConversationError && error.code === "account-changed";
          if (isOver && isThis()) await forget();
          throw error;
        }
      },
    };
    return its;
  }

  async function forget() {
    let { before } = saved;
    plan = undefined;
    hello = undefined;
    await save(before ? { before } : {});
    onChange();
  }

  /** OpenAI wants to tell one computer from the other. It's a random number, and stays the same for as long as the program is here. */
  async function hostOf() {
    let its = (await readPrivateJson(hostFile).catch(() => undefined))?.host;
    if (typeof its === "string") return its;
    let host = newHost();
    await writePrivateJson(hostFile, { version: 1, host });
    return host;
  }

  function tellSigningIn(next: SigningIn | undefined) {
    signingIn = next;
    if (!next || next.step === "failed") signIn = undefined;
    onChange();
  }

  /** That costs nothing, and the connection is open for the first question. */
  async function lookAtPlan(its: Plan, signal?: AbortSignal) {
    let { models: all = [] } = await withPlanKey(its.token, (key) =>
      modelsAt(at.openAi, key, signal),
    );
    let names = all.filter(({ visibility }) => visibility === "list").map(({ slug }) => slug);
    let found = planModels.map((kind) => names.find((name) => kind.test(name))).find(Boolean);
    if (found) its.model = found;
  }

  async function modelOfPlan(its: Plan, signal?: AbortSignal) {
    if (!its.model) await lookAtPlan(its, signal);
    if (!its.model) throw new ConversationError("activity-unsupported", "the plan has no model");
    return its.model;
  }

  function chatGpt(its: Plan): OpenedAi {
    let { account, token } = its;
    let askOnce: AskOnce = async function* (request) {
      let model = await modelOfPlan(its, request.signal);
      return yield* openAi({ token, model, isPlan: true, url: at.openAi })(request);
    };
    return {
      textAi: createTextAi({ askOnce, check: (signal) => lookAtPlan(its, signal) }),
      search: planSearch({ token, model: () => modelOfPlan(its), url: at.openAi, log }),
      account,
      mayTrain: "ChatGPT",
    };
  }

  async function open(ai: Ai): Promise<OpenedAi | undefined> {
    if (ai === "chatgpt") return plan && chatGpt(plan);
    if (ai === "otherKey") {
      let textAi = other.textAi();
      let account = accountOf(ai, ...other.whose());
      let search = other.search();
      return (
        textAi && { textAi, search, account, ...(other.mayTrain() ? { mayTrain: "this AI" } : {}) }
      );
    }
    if (ai === "local") {
      let textAi = local.textAi();
      if (!textAi) return undefined;
      // Where everything stays on this computer, all of them share what he remembers. Any other one could tell a cloud, and that could train with it.
      // Two models of the same program can be in two different places, so each of these is on its own.
      let unsure = local.unsure();
      return unsure
        ? { textAi, account: accountOf(ai, unsure), mayTrain: "this AI" }
        : { textAi, account: accountOf(ai) };
    }
    let key = await keys.read(ai).catch(() => undefined);
    if (!key) return undefined;
    let account = accountOf(ai, key);
    if (ai === "claude") {
      let its = { key, model: models.claude, ...(at.claude ? { url: at.claude } : {}) };
      // Claude reads the instructions at the press, and that opens the connection, too.
      let textAi = createTextAi({
        askOnce: claude(its),
        check: async () => undefined,
        reads: "at-the-press",
      });
      return { textAi, search: claudeSearch({ ...its, log }), account };
    }
    if (ai === "mistral") {
      let textAi = createTextAi({
        askOnce: chatCompletions({
          key,
          model: models.mistral,
          url: at.mistral,
          isMistral: true,
          extra: { reasoning_effort: "none" },
        }),
        check: (signal) => modelsAt(at.mistral, key, signal),
      });
      return { textAi, account, mayTrain: "Mistral" };
    }
    return undefined;
  }

  /** Whether nobody has tried this one out before. The others have done our long test. */
  const isNew = (ai: Ai) =>
    (ai === "local" && local.isTheirs()) ||
    (ai === "otherKey" && other.state()?.model !== openRouterModel);

  function endGreeting() {
    greeting?.abort();
    greeting = undefined;
  }

  /** The first words with a new AI. They take a moment, and nothing waits for them. */
  async function greet(ai: Ai, language: Language) {
    endGreeting();
    let mine = (greeting = new AbortController());
    let tell = (next: Hello) => {
      if (greeting !== mine) return;
      hello = next;
      onChange();
    };
    let textAi = (await open(ai))?.textAi;
    if (!textAi || mine.signal.aborted) return;
    tell({ ai, step: "asking" });
    let conversation = textAi.open({ instructions: whoHeIs, tools: [], messages: [] });
    mine.signal.addEventListener("abort", () => void conversation.close());
    // At a real press, that happens while the person is still talking.
    await conversation.ready.catch(() => undefined);
    let from = performance.now();
    let seconds: number | undefined;
    let allSeconds = 0;
    let says = "";
    try {
      let answer = conversation.ask({
        messages: [{ role: "user", text: askForHello[language] }],
        tools: [],
        call: async () => ({ text: "", success: false }),
        signal: AbortSignal.any([mine.signal, AbortSignal.timeout(helloMs)]),
      });
      for await (let piece of answer) {
        allSeconds = (performance.now() - from) / 1_000;
        seconds ??= allSeconds;
        says += piece;
      }
      if (!says.trim()) throw new ConversationError("provider-error", "he said nothing");
      let isSlow =
        ai === "local" &&
        (seconds! > longestWait || says.length < lettersHeSays * (allSeconds - seconds!));
      let said = { ai, step: "said", says: says.trim(), seconds: seconds!, isSlow } as const;
      if (!isNew(ai)) return tell(said);
      tell({ ...said, test: "running" });
      let signal = AbortSignal.any([mine.signal, AbortSignal.timeout(testMs)]);
      // If it takes too long, that says nothing about what it does.
      let test = await tryOut(textAi, { language, signal }).catch(() => undefined);
      tell({ ...said, test });
      // So the next time, he suggests the one that did best.
      if (ai === "local" && test && greeting === mine) await local.note({ ...test, isSlow });
    } catch (error) {
      let code = error instanceof ConversationError ? error.code : "provider-unavailable";
      log("no-hello", { ai, code });
      tell({ ai, step: "failed", code });
    } finally {
      await conversation.close();
      await textAi.close();
    }
  }

  return {
    state: () => ({
      ...(saved.keys?.email ? { account: saved.keys.email } : {}),
      wasSignedIn: saved.before !== undefined,
      ...(signingIn ? { signingIn } : {}),
      ...(hello ? { hello } : {}),
    }),
    /** Whether somebody has signed in to ChatGPT. */
    isSignedIn: () => saved.keys !== undefined,

    /** The page opens the address that this gives it. `isOther` is for another account than the last time. */
    async signIn(isOther = false) {
      let { before, keys: its } = saved;
      let known = its ?? before;
      signIn = Object.assign(
        startChatGptSignIn({
          at: at.chatGpt,
          backTo,
          host: await hostOf(),
          ...(known && !isOther ? { before: known } : {}),
        }),
        { until: Date.now() + signInMs },
      );
      tellSigningIn({ ai: "chatgpt", step: "page", url: signIn.page });
    },
    stopSigningIn: () => tellSigningIn(undefined),

    /** The browser came back. Undefined if that was for something else. */
    async finish(url: string): Promise<boolean | undefined> {
      let back = new URL(url);
      let its = signIn;
      if (!its?.isAnswer(back)) return undefined;
      // The same address works only once.
      signIn = undefined;
      try {
        if (Date.now() > its.until) throw new SignInError("failed", "that took too long");
        let fresh = await its.finish(back);
        plan = planWith(fresh);
        await save({ keys: fresh, before: { client: fresh.client } });
        tellSigningIn(undefined);
        return true;
      } catch (error) {
        let why = error instanceof SignInError ? error.why : "failed";
        log("sign-in-failed", { why });
        tellSigningIn({
          ai: "chatgpt",
          step: "failed",
          why: why === "refused" || why === "incomplete" ? why : "failed",
        });
        return false;
      }
    },
    async signOut() {
      let { keys: its } = saved;
      await forget();
      if (its) await endChatGpt(its, at.chatGpt);
    },
    open,
    greet,
    endGreeting,
    close: endGreeting,
  };
}

export type TextAis = Awaited<ReturnType<typeof openTextAis>>;
