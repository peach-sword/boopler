import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { SignInError } from "../connections/sign-in.ts";
import { LlamaServerError } from "../models/llama-server.ts";
import { openModels } from "../models/models.ts";
import { ConversationError } from "../v3-engine.ts";
import { endConversationDefinition } from "../v3-words.ts";
import { createTextAi, type AskOnce, type Tokens } from "./ask-once.ts";
import { chatCompletions, mostTokens } from "./chat-completions.ts";
import { keepChatGptKeys, endChatGpt, newHost, startChatGptSignIn } from "./chatgpt.ts";
import { claude } from "./claude.ts";
import { lmStudio } from "./lm-studio.ts";
import { findLocalAis } from "./local/find.ts";
import { localChecks } from "./local/check.ts";
import { listeningPorts } from "./local/listening.ts";
import { startProgram } from "./local/made-up.ts";
import { onlyToOllama } from "./local/only-ollama.ts";
import { foundAi, type FoundAi } from "./local/found.ts";
import { openOwnAi, type StartServer } from "./local/own.ts";
import { ollama } from "./ollama.ts";
import { openAi } from "./openai.ts";
import {
  canUseTools,
  fieldsFor,
  quickAt,
  startOpenRouterSignIn,
  type ListedModel,
} from "./openrouter.ts";
import { claudeSearch, openRouterSearch, planSearch } from "./search.ts";
import { withReminder } from "./reminder.ts";
import { withRoom } from "./room.ts";
import { startMadeUpAis, type MadeUpAis } from "./stand-in.ts";
import type { TextCall, TextMessage, TextQuestion, TextTool } from "./text-ai.ts";
import { tryOut } from "./try-out.ts";
import { withoutThinking } from "./without-thinking.ts";

// Every text AI against made-up ones on this computer: no account, no network, no cost.

const lamp: TextTool = {
  name: "mcp__home__TurnOn",
  description: "Turns something on",
  parameters: { type: "object", properties: { area: { type: "string" } }, required: ["area"] },
};
const tools = [lamp, endConversationDefinition as TextTool];
const instructions = "You are Boopler.";
const backTo = "http://127.0.0.1:9000/connected";

/** Goes through OpenAI's page the way a browser does. */
const signIn = async (
  ais: MadeUpAis,
  words = "Allow",
  before?: Parameters<typeof startChatGptSignIn>[0]["before"],
) => {
  const step = startChatGptSignIn({
    at: ais.chatGpt,
    backTo,
    host: newHost(),
    ...(before ? { before } : {}),
  });
  const page = await fetch(step.page);
  const [, link = ""] = new RegExp(`<a href="([^"]+)">${words}<`).exec(await page.text()) ?? [];
  const back = await fetch(new URL(link, page.url), { redirect: "manual" });
  const address = new URL(back.headers.get("location")!);
  assert.ok(step.isAnswer(address));
  return { page: new URL(step.page), finish: () => step.finish(address) };
};

/** Every format that we speak, against the same made-up AI. */
const formats: Readonly<
  Record<string, (ais: MadeUpAis, onTokens: (tokens: Tokens) => void) => Promise<AskOnce>>
> = {
  "OpenAI with a key": async ({ key, origin }, onTokens) =>
    openAi({
      token: async () => key,
      model: "gpt-6-luna",
      isPlan: false,
      url: `${origin}/v1`,
      onTokens,
    }),
  "a ChatGPT plan": async (ais, onTokens) => {
    const keys = await (await signIn(ais)).finish();
    const token = keepChatGptKeys(keys, async () => undefined, ais.chatGpt);
    return openAi({ token, model: "gpt-6-luna", isPlan: true, url: `${ais.origin}/v1`, onTokens });
  },
  Claude: async ({ key, origin }, onTokens) =>
    claude({ key, model: "claude-haiku-5-5", url: origin, onTokens }),
  "OpenAI's older format": async ({ key, origin }, onTokens) =>
    chatCompletions({ key, model: "made-up", url: `${origin}/v1`, onTokens }),
  Mistral: async ({ key, origin }, onTokens) =>
    chatCompletions({
      key,
      model: "mistral-small-2603",
      url: `${origin}/v1`,
      isMistral: true,
      extra: { reasoning_effort: "none" },
      onTokens,
    }),
  Ollama: async ({ origin }) => ollama({ model: "qwen3.5:9b", url: origin, contextTokens: 8_192 }),
  "LM Studio": async ({ origin }) =>
    lmStudio({ model: "google/gemma-4-e4b", url: origin, contextTokens: 8_192 }),
};

type Asked = {
  readonly messages: readonly TextMessage[];
  readonly signal?: AbortSignal;
  readonly call?: TextQuestion["call"];
  readonly toolsNow?: () => readonly TextTool[];
};
const nobody = async () => ({ text: "", success: false });
const talk = (askOnce: AskOnce) => {
  const conversation = createTextAi({ askOnce, check: async () => undefined }).open({
    instructions,
    tools,
    messages: [],
  });
  return ({
    call = nobody,
    messages,
    signal = new AbortController().signal,
    toolsNow = () => tools,
  }: Asked) =>
    conversation.ask({
      messages,
      get tools() {
        return toolsNow();
      },
      call,
      signal,
    });
};
const wordsOf = async (answer: AsyncIterable<string>) => (await Array.fromAsync(answer)).join("");
const says = (text: string): TextMessage => ({ role: "user", text });
/** One question to an AI that somebody already has. */
const askFound = async (its: FoundAi) => {
  const conversation = foundAi(its).open({ instructions, tools, messages: [] });
  const { signal } = new AbortController();
  const question = { messages: [says("Hello")], tools, call: nobody, signal };
  return wordsOf(conversation.ask(question));
};
const messagesIn = (body: object) =>
  Object.values(body).find((one) => Array.isArray(one) && one[0]?.role);
const signInFailsWith = (why: string) => (error: unknown) =>
  error instanceof SignInError && error.why === why;
const failsWith = (code: string) => (error: unknown) =>
  error instanceof ConversationError && error.code === code;

/** The same check for each format. */
const forAll =
  (
    run: (of: {
      readonly ais: MadeUpAis;
      readonly ask: ReturnType<typeof talk>;
      readonly name: string;
      readonly tokens: readonly Tokens[];
    }) => Promise<void>,
    leaveOut: readonly string[] = [],
  ) =>
  async () => {
    for (const [name, open] of Object.entries(formats)) {
      if (leaveOut.includes(name)) continue;
      const ais = startMadeUpAis();
      try {
        const tokens: Tokens[] = [];
        const ask = talk(await open(ais, (one) => tokens.push(one)));
        await run({ ais, ask, name, tokens });
      } catch (error) {
        throw new Error(name, { cause: error });
      } finally {
        await ais.stop();
      }
    }
  };

/** Without what we say behind a text that was too long. */
const lengthsOf = (texts: readonly string[]) => texts.map((text) => text.split(" … ")[0]!.length);

const checks: Readonly<Record<string, () => Promise<void>>> = {
  "an answer comes in pieces, and each one is there at once": forAll(async ({ ais, ask, name }) => {
    ais.now.wordMs = 40;
    const pieces: number[] = [];
    let words = "";
    for await (const piece of ask({ messages: [says("Tell me a joke please")] })) {
      pieces.push(performance.now());
      words += piece;
    }
    assert.equal(words, "You said: Tell me a joke please", name);
    assert.ok(pieces.length > 4);
    // They would all come at the same moment if somebody waited for the end.
    assert.ok(pieces.at(-1)! - pieces[0]! > 120);
  }),

  "he does something, and tells what came of it": forAll(async ({ ais, ask, tokens, name }) => {
    const steps: string[] = [];
    let words = "";
    const answer = ask({
      messages: [says("Turn on the light")],
      call: async ({ args, id, name: tool }) => {
        assert.ok(id);
        steps.push(words, tool, JSON.stringify(args));
        return { text: "It's on now.", success: true };
      },
    });
    for await (const piece of answer) words += piece;
    // What he says before a call is whole by then.
    assert.deepEqual(steps, ["One moment.", lamp.name, '{"area":"Kitchen"}']);
    assert.equal(words, "One moment.The light is on.");
    const [first, second] = ais.seen.requests.filter(({ path }) => !path.includes("models"));
    assert.ok(second && JSON.stringify(second.body).includes("It's on now."));
    // The first request is a part of the second one, so nobody has to read it twice.
    const [before, after] = [messagesIn(first!.body), messagesIn(second.body)] as [
      unknown[],
      unknown[],
    ];
    assert.deepEqual(after.slice(0, before.length), before);
    // What runs on this computer costs nothing.
    if (name !== "Ollama" && name !== "LM Studio") assert.equal(tokens.length, 2);
  }),

  "a tool brings new ones, and he sees them in the same answer": forAll(async ({ ais, ask }) => {
    let toolsNow: readonly TextTool[] = tools;
    const answer = ask({
      messages: [says("Turn on the light")],
      toolsNow: () => toolsNow,
      call: async () => {
        toolsNow = [...tools, { ...lamp, name: "play_radio" }];
        return { text: "It's on now.", success: true };
      },
    });
    await wordsOf(answer);
    const sent = ais.seen.requests.map(({ body }) => JSON.stringify(body)).slice(-2);
    assert.deepEqual(
      sent.map((one) => one.includes("play_radio")),
      [false, true],
    );
  }),

  "a later question still knows what he did": forAll(async ({ ais, ask }) => {
    const call: TextCall = { id: "call_abc123DEF456", name: lamp.name, args: { area: "Kitchen" } };
    const words = await wordsOf(
      ask({
        messages: [
          { role: "developer", text: "It is Monday." },
          says("Turn on the light"),
          { role: "assistant", text: "One moment." },
          { role: "tool", ...call, result: "It's on now." },
          { role: "assistant", text: "The light is on." },
          { role: "developer", text: "It is Tuesday." },
          says("Hello"),
        ],
      }),
    );
    assert.equal(words, "You said: Hello");
    const sent = JSON.stringify(ais.seen.requests.at(-1)!.body);
    for (const part of [
      "Kitchen",
      "It's on now.",
      "It is Monday.",
      "It is Tuesday.",
      "One moment.",
    ])
      assert.ok(sent.includes(part), part);
  }),

  "somebody interrupts him, and he stops at once": forAll(async ({ ais, ask }) => {
    ais.now.wordMs = 20;
    const stop = new AbortController();
    let count = 0;
    const why = new Error("somebody talks");
    await assert.rejects(
      async () => {
        for await (const _ of ask({ messages: [says("Tell me a story")], signal: stop.signal }))
          if ((count += 1) === 5) stop.abort(why);
      },
      (error) => error === why,
    );
    assert.equal(count, 5);
    // The AI hears about it as well, and doesn't write to the end.
    await Bun.sleep(80);
    assert.equal(ais.seen.stopped, 1);
    // The same question again, with more words.
    ais.now.wordMs = 0;
    assert.equal(
      await wordsOf(ask({ messages: [says("Tell me more")] })),
      "You said: Tell me more",
    );
  }),

  "whoever stops listening ends the request, too": forAll(async ({ ais, ask }) => {
    ais.now.wordMs = 20;
    for await (const _ of ask({ messages: [says("Tell me a story")] })) break;
    await Bun.sleep(80);
    assert.equal(ais.seen.stopped, 1);
  }),

  "a tool that never ends keeps nobody, and hears that it should stop": forAll(async ({ ask }) => {
    const stop = new AbortController();
    const why = new Error("somebody talks");
    setTimeout(() => stop.abort(why), 50);
    let heard: unknown;
    const answer = ask({
      messages: [says("Turn on the light")],
      signal: stop.signal,
      call: (_, signal) =>
        new Promise(() => signal.addEventListener("abort", () => (heard = signal.reason))),
    });
    await assert.rejects(
      () => wordsOf(answer),
      (error) => error === why,
    );
    assert.equal(heard, why);
  }),

  "somebody interrupted him right after a tool, and asks something else": forAll(
    async ({ ais, ask }) => {
      const call: TextCall = {
        id: "call_abc123DEF456",
        name: lamp.name,
        args: { area: "Kitchen" },
      };
      const messages: readonly TextMessage[] = [
        says("Turn on the light"),
        { role: "tool", ...call, result: "It's on now." },
        says("Hello"),
      ];
      assert.equal(await wordsOf(ask({ messages })), "You said: Hello");
      const { body } = ais.seen.requests.at(-1)!;
      const list = (body.messages ?? body.input) as { role?: string }[];
      const roles = list.map(({ role }) => role);
      // Only OpenAI and Claude take a question right after a result.
      if (roles.includes("tool")) assert.deepEqual(roles.slice(-3), ["tool", "assistant", "user"]);
    },
  ),

  "somebody interrupts him while a tool works": forAll(async ({ ask, ais }) => {
    const stop = new AbortController();
    const why = new Error("somebody talks");
    const answer = ask({
      messages: [says("Turn on the light")],
      signal: stop.signal,
      call: async () => {
        stop.abort(why);
        return { text: "It's on now.", success: true };
      },
    });
    await assert.rejects(
      () => wordsOf(answer),
      (error) => error === why,
    );
    assert.equal(ais.seen.requests.filter(({ path }) => !path.includes("models")).length, 1);
  }),

  "whoever never stops has to say something at the end": forAll(async ({ ask }) => {
    const again = "Turn it on again and again";
    let calls = 0;
    const call = async () => {
      calls += 1;
      return { text: "It's on now.", success: true };
    };
    assert.equal(await wordsOf(ask({ messages: [says(again)], call })), `You said: ${again}`);
    assert.equal(calls, 7);
    // Nobody hears what comes of an eighth one, so it doesn't happen.
    const forever = ask({ messages: [says("Turn it on forever")], call });
    await assert.rejects(() => wordsOf(forever), failsWith("provider-error"));
    assert.equal(calls, 14);
  }),

  "an AI that's stuck on a word doesn't go on for a minute": forAll(async ({ ask }) => {
    const words = await wordsOf(ask({ messages: [says("Get stuck")] }));
    assert.equal(words, `I will${" first".repeat(10)}`);
  }),

  "after a goodbye he says nothing": forAll(async ({ ask }) => {
    const wanted: string[] = [];
    const words = await wordsOf(
      ask({
        messages: [says("That's it, thanks")],
        call: async ({ name }) => {
          wanted.push(name);
          return { text: "The conversation is ending now. Say nothing more.", success: true };
        },
      }),
    );
    assert.deepEqual(wanted, ["end_conversation"]);
    assert.equal(words, "");
  }),

  "a wrong key, an empty account and a bad moment are different things": forAll(
    async ({ ais, ask }) => {
      const question = { messages: [says("Hello")] };
      ais.now.refusal = {
        status: 401,
        body: { error: { code: "invalid_api_key", type: "authentication_error" } },
      };
      await assert.rejects(() => wordsOf(ask(question)), failsWith("account-changed"));
      ais.now.refusal = {
        status: 429,
        body: { error: { code: "insufficient_quota", type: "billing_error" } },
      };
      await assert.rejects(() => wordsOf(ask(question)), failsWith("usage-stopped"));
      ais.now.refusal = {
        status: 503,
        body: { error: { code: "overloaded", type: "overloaded_error" } },
      };
      await assert.rejects(() => wordsOf(ask(question)), failsWith("provider-unavailable"));
      ais.now.refusal = undefined;
      assert.equal(await wordsOf(ask(question)), "You said: Hello");
    },
    ["Ollama"],
  ),

  "an answer that breaks off isn't a whole one": forAll(async ({ ais, ask }) => {
    ais.now.breaksAfter = 4;
    ais.now.wordMs = 10;
    await assert.rejects(
      () => wordsOf(ask({ messages: [says("Tell me a story")] })),
      failsWith("provider-error"),
    );
  }),

  "nobody is there": forAll(async ({ ais, ask }) => {
    await ais.stop();
    await assert.rejects(
      () => wordsOf(ask({ messages: [says("Hello")] })),
      failsWith("provider-unavailable"),
    );
  }),

  "somebody signs in with ChatGPT, and the next time it's shorter": async () => {
    const ais = startMadeUpAis();
    const first = await signIn(ais);
    assert.equal(first.page.searchParams.get("client_id"), "dynamic_agent_client");
    assert.equal(first.page.searchParams.get("agent_name_hint"), "Boopler");
    assert.match(first.page.searchParams.get("ext_agent_host_id")!, /^urn:uuid:/);
    const keys = await first.finish();
    assert.equal(keys.email, "ada@example.com");
    assert.match(keys.client, /^oaiapp_/);
    const second = await signIn(ais, "Allow", keys);
    assert.equal(second.page.searchParams.get("client_id"), keys.client);
    assert.equal(second.page.searchParams.get("id_token_hint"), keys.proof);
    assert.equal(second.page.searchParams.has("agent_name_hint"), false);
    assert.equal((await second.finish()).client, keys.client);
    await ais.stop();
  },

  "somebody says no to ChatGPT, or only signs in": async () => {
    const ais = startMadeUpAis();
    await assert.rejects(
      async () => (await signIn(ais, "Don't allow")).finish(),
      signInFailsWith("refused"),
    );
    await assert.rejects(
      async () => (await signIn(ais, "Only sign in")).finish(),
      signInFailsWith("incomplete"),
    );
    await ais.stop();
  },

  "his key for the plan gets renewed in time, and only once": async () => {
    const ais = startMadeUpAis();
    // Good for a minute only, so he needs a new one right away.
    ais.now.keySeconds = 60;
    const keys = await (await signIn(ais)).finish();
    ais.now.keySeconds = 3_600;
    const saved: string[] = [];
    const token = keepChatGptKeys(keys, async ({ refresh }) => saved.push(refresh), ais.chatGpt);
    const [one, two] = await Promise.all([token(), token()]);
    assert.equal(one, two);
    assert.notEqual(one, keys.access);
    assert.equal(ais.seen.renewals, 1);
    assert.equal(saved.length, 1);
    assert.equal(await token(), one);
    assert.equal(ais.seen.renewals, 1);
    await ais.stop();
  },

  "OpenAI ends a key early, and then somebody takes the plan away": async () => {
    const ais = startMadeUpAis();
    const keys = await (await signIn(ais)).finish();
    const token = keepChatGptKeys(keys, async () => undefined, ais.chatGpt);
    const url = `${ais.origin}/v1`;
    const ask = () =>
      wordsOf(
        createTextAi({
          askOnce: openAi({ token, model: "gpt-6-luna", isPlan: true, url }),
          check: async () => undefined,
        })
          .open({ instructions: "", tools: [], messages: [] })
          .ask({
            messages: [says("Hello")],
            tools: [],
            call: async () => ({ text: "", success: true }),
            signal: new AbortController().signal,
          }),
      );
    ais.planKeys.clear();
    assert.equal(await ask(), "You said: Hello");
    assert.equal(ais.seen.renewals, 1);
    // OpenAI doesn't tell him that, so he only notices when he asks.
    assert.equal(await endChatGpt({ ...keys, refresh: "any" }, ais.chatGpt), true);
    await assert.rejects(ask, failsWith("account-changed"));
    assert.equal(ais.seen.renewals, 2);
    await ais.stop();
  },

  "the conversation ends while a tool works": async () => {
    const ais = startMadeUpAis();
    const model = { model: "qwen3.5:9b", url: ais.origin, contextTokens: 8_192 };
    const ai = createTextAi({ askOnce: ollama(model), check: async () => undefined });
    const conversation = ai.open({ instructions, tools, messages: [] });
    let isStopped = false;
    const answer = conversation.ask({
      messages: [says("Turn on the light")],
      tools,
      signal: new AbortController().signal,
      call: (_, signal) => {
        signal.addEventListener("abort", () => (isStopped = true));
        void conversation.close();
        return new Promise(() => undefined);
      },
    });
    await assert.rejects(() => wordsOf(answer), failsWith("internal"));
    assert.ok(isStopped);
    await ais.stop();
  },

  "only the small one of Claude goes without thinking": async () => {
    const ais = startMadeUpAis();
    for (const model of ["claude-haiku-5-5", "claude-sonnet-5-6"]) {
      const ask = talk(claude({ key: ais.key, model, url: ais.origin }));
      assert.equal(await wordsOf(ask({ messages: [says("Hello")] })), "You said: Hello");
    }
    assert.deepEqual(
      ais.seen.requests.map(({ body }) => (body.thinking as { type?: string } | undefined)?.type),
      ["disabled", undefined],
    );
    await ais.stop();
  },

  "a proxy in the settings of the computer doesn't hear what goes to local AI": async () => {
    const ais = startMadeUpAis();
    const heard: string[] = [];
    const proxy = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch(request) {
        heard.push(request.url);
        return new Response("from the proxy", { status: 502 });
      },
    });
    process.env.HTTP_PROXY = `http://127.0.0.1:${proxy.port}`;
    try {
      const found = await findLocalAis({ ports: [ais.programs.ollama] });
      assert.equal(found.length, 1);
      const model = { model: "qwen3.5:9b", url: ais.origin, contextTokens: 8_192 };
      const ask = talk(ollama(model));
      assert.equal(await wordsOf(ask({ messages: [says("Hello")] })), "You said: Hello");
      assert.deepEqual(heard, []);
    } finally {
      delete process.env.HTTP_PROXY;
      await proxy.stop(true);
      await ais.stop();
    }
  },

  "he finds every AI that runs on this computer, without what runs in a cloud": async () => {
    const ais = startMadeUpAis();
    const found = await findLocalAis({ ports: [...Object.values(ais.programs), 9] });
    assert.deepEqual(
      found.map(({ kind, models, name, runsThem }) => [
        kind,
        name,
        runsThem,
        models.map((model) => [model.name, model.canUseTools]),
      ]),
      [
        [
          "ollama",
          "Ollama",
          true,
          [
            ["qwen3.5:9b", true],
            ["tiny", false],
          ],
        ],
        [
          "lm-studio",
          "LM Studio",
          true,
          [
            ["Ministral 3 8B", true],
            ["Gemma 4 E4B", true],
            ["Tiny 1B", true],
          ],
        ],
        // It answers like Ollama, and isn't.
        ["other", "KoboldCpp", true, [["mistral-small", undefined]]],
        // These could also send it to a cloud. All of them run in this test, so they're called like its file.
        ["other", "check", false, [["Jan-v4-8B", undefined]]],
        ["other", "Docker", false, [["qwen3.5", undefined]]],
      ],
    );
    // All of them run in this test, and that's no Ollama. So nobody promises anything for them.
    assert.ok(found.every(({ isProven }) => !isProven));
    const [, , { url }] = found as [unknown, unknown, (typeof found)[number]];
    const its = { kind: "other", url, model: "koboldcpp/mistral-small", isProven: false } as const;
    assert.equal(await askFound(its), "You said: Hello");
    // It knows what a program is called, too. This one is a real one.
    const program = { key: ais.key, model: "my-model", to: ais.origin };
    const real = await startProgram("home-llm", program);
    const [mine] = await findLocalAis({ ports: [real.port] });
    assert.deepEqual([mine?.name, mine?.runsThem], ["home-llm", false]);
    assert.equal(
      await askFound({ kind: "other", url: mine!.url, model: "my-model", isProven: false }),
      "You said: Hello",
    );
    real.stop();
    // The system knows the open ports, so he doesn't have to know any of them.
    const everywhere = await listeningPorts();
    for (const port of Object.values(ais.programs)) assert.ok(everywhere.includes(port));
    const page = ais.programs.page;
    assert.deepEqual(
      await findLocalAis({ ports: [ais.programs.kobold, page], not: [ais.programs.kobold] }),
      [],
    );
    await ais.stop();
  },

  ...localChecks,

  "what he said to local AI never goes on to a cloud": async () => {
    const ais = startMadeUpAis();
    // Ollama leads the same name to its cloud one day.
    const inOllama = {
      kind: "ollama",
      url: ais.origin,
      model: "qwen3.5:9b",
      isProven: false,
    } as const;
    assert.equal(await askFound(inOllama), "You said: Hello");
    ais.now.isInCloud = true;
    await assert.rejects(() => askFound(inOllama), ConversationError);
    assert.equal(ais.seen.sentOut, 0);
    ais.now.isInCloud = false;
    // This test isn't Ollama, so for somebody who counts on that, nothing goes out.
    const { length } = ais.seen.requests;
    await assert.rejects(() => askFound({ ...inOllama, isProven: true }), ConversationError);
    assert.equal(ais.seen.requests.length, length);
    await ais.stop();
  },

  "it only gets a word once Ollama is at the other end of the connection": async () => {
    const ais = startMadeUpAis();
    // One and the same AI, and in the middle of it, a tunnel to another computer takes the port.
    let isReal: boolean | undefined = true;
    const way = onlyToOllama(async () => isReal);
    const model = { model: "qwen3.5:9b", url: ais.origin, contextTokens: 8_192, way };
    const ask = talk(ollama(model));
    assert.equal(await wordsOf(ask({ messages: [says("Hello")] })), "You said: Hello");
    const { length } = ais.seen.requests;
    for (const next of [false, undefined]) {
      isReal = next;
      await assert.rejects(() => wordsOf(ask({ messages: [says("Hello")] })), ConversationError);
    }
    assert.equal(ais.seen.requests.length, length);
    await ais.stop();

    // When somebody looks, the connection has to be there already. Otherwise it could still end up somewhere else.
    let heard = "";
    const other = Bun.listen({
      port: 0,
      hostname: "127.0.0.1",
      socket: { data: (_, piece) => void (heard += piece.toString()) },
    });
    let before = "";
    const look = async () => {
      await Bun.sleep(50);
      before = heard;
      return false;
    };
    const url = `http://127.0.0.1:${other.port}/api/chat`;
    const [to, init] = await onlyToOllama(look)(url, { method: "POST", body: "My secret" });
    await assert.rejects(() => fetch(to, init));
    assert.match(before, /^POST \/api\/chat /);
    assert.doesNotMatch(heard, /secret/);
    other.stop(true);
  },

  "a model at home gets a reminder before each question, and nobody else does": async () => {
    const ais = startMadeUpAis();
    const today: TextMessage = { role: "developer", text: "It's Tuesday." };
    const facts: TextMessage = { role: "developer", text: "Reply in English." };
    const before = [today, facts, says("Hello"), { role: "assistant", text: "Hi." }] as const;
    const askOnce = chatCompletions({ key: ais.key, model: "own", url: `${ais.origin}/v1` });
    for (const [its, line] of [
      [
        withReminder(askOnce, true),
        /^\(If they want .* If they call [^.]*\. Reply in English\.\)$/,
      ],
      [withReminder(askOnce), /^\(If they want [^.]*\. Reply in English\.\)$/],
      [askOnce, /^\(Reply in English\.\)$/],
    ] as const) {
      const words = talk(its)({ messages: [...before, facts, says("Again")] });
      assert.equal(await wordsOf(words), "You said: Again");
      const { messages } = ais.seen.requests.at(-1)!.body as { messages: { content: string }[] };
      const told = messages
        .flatMap(({ content }) => content.split("\n"))
        .filter((one) => one.startsWith("("));
      // Only right before a question, and the language stays the last sentence.
      assert.equal(told.length, 3);
      assert.equal(told[0], "(It's Tuesday.)");
      assert.match(told[1]!, line);
      // Both are the same, so nobody has to read the first one again.
      assert.equal(told[1], told[2]);
    }
    await ais.stop();
  },

  "a long page leaves room for the next questions": async () => {
    const ais = startMadeUpAis();
    const askOnce = chatCompletions({ key: ais.key, model: "own", url: `${ais.origin}/v1` });
    const found = async (results: readonly string[], description = lamp.description) => {
      const earlier = results.flatMap((result, at): TextMessage[] => [
        says("Read this"),
        { role: "tool", id: `call_${at}`, name: lamp.name, args: {}, result },
        { role: "assistant", text: "Done." },
      ]);
      await wordsOf(
        talk(withRoom(askOnce, 16_384))({
          messages: [...earlier, says("Hello")],
          toolsNow: () => [{ ...lamp, description }],
        }),
      );
      const { messages } = ais.seen.requests.at(-1)!.body as {
        messages: { role: string; content: string }[];
      };
      return messages.flatMap(({ content, role }) => (role === "tool" ? [content] : []));
    };
    const long = "a".repeat(33_000);
    assert.deepEqual(lengthsOf(await found([long, long, long])), [300, 8_000, 12_000]);
    // Whatever is short stays as it is, also after a long one.
    assert.deepEqual(
      (await found(["Milk", long, "Bread"])).filter((text) => text.length < 10),
      ["Milk", "Bread"],
    );
    // The names of everything at home stand in a tool, and then there's less room for pages.
    const [, before, newest] = lengthsOf(await found([long, long, long], "b".repeat(30_000)));
    assert.equal(newest, 12_000);
    assert.ok(before! > 300 && before! < 1_200, `${before} letters of the page before`);
    await ais.stop();
  },

  "he finds out whether an AI only claims that it did something": async () => {
    const ais = startMadeUpAis();
    const result = async (model: string, language: "en" | "de") => {
      const askOnce = lmStudio({ model, url: ais.origin, contextTokens: 8_192 });
      const ai = createTextAi({ askOnce, check: async () => undefined });
      const { signal } = new AbortController();
      return tryOut(ai, { language, signal });
    };
    for (const language of ["en", "de"] as const) {
      assert.deepEqual(await result("google/gemma-4-e4b", language), { right: 5, all: 5 });
      assert.deepEqual(await result("somebody/tiny-1b", language), { right: 3, all: 5 });
    }
    await ais.stop();
  },

  "somebody signs in at OpenRouter": async () => {
    const ais = startMadeUpAis();
    const step = startOpenRouterSignIn({ at: ais.openRouter, backTo });
    const page = await (await fetch(step.page)).text();
    const [, link = ""] = /<a href="([^"]+)">Allow</.exec(page) ?? [];
    const back = new URL(link.replaceAll("&amp;", "&"));
    assert.equal(back.origin + back.pathname, backTo);
    assert.ok(step.isAnswer(back));
    for (const other of ["state=other&code=1", "state=other", "code=1"])
      assert.ok(!step.isAnswer(new URL(`${backTo}?${other}`)));
    // Somebody says no.
    assert.ok(step.isAnswer(new URL(backTo)));
    await assert.rejects(() => step.finish(new URL(backTo)), signInFailsWith("refused"));
    assert.equal(await step.finish(back), ais.key);
    // The answer works only once.
    await assert.rejects(() => step.finish(back), signInFailsWith("failed"));
    await ais.stop();
  },

  "each model at OpenRouter thinks as little as it can": async () => {
    const ais = startMadeUpAis();
    const headers = { authorization: `Bearer ${ais.key}` };
    const answer = await fetch(`${ais.openRouter.api}/models`, { headers });
    const { data } = (await answer.json()) as { data: ListedModel[] };
    const models = data.filter(canUseTools);
    assert.ok(!models.some(({ id }) => id === "somebody/no-tools"));
    for (const model of models) {
      const server = { url: ais.openRouter.api, key: ais.key, model: model.id };
      const ask = talk(chatCompletions({ ...server, extra: quickAt(model) }));
      assert.equal(await wordsOf(ask({ messages: [says("Hello")] })), "You said: Hello");
    }
    const efforts = ais.seen.requests
      .filter(({ path }) => path.endsWith("completions"))
      .map(({ body }) => (body.reasoning as { effort: string } | undefined)?.effort);
    assert.deepEqual(efforts, [undefined, "none", undefined, "low"]);
    await ais.stop();
  },

  "OpenRouter hands nothing on to a company that trains with it": async () => {
    const ais = startMadeUpAis();
    const { api } = ais.openRouter;
    const one = { url: api, key: ais.key, model: "openai/gpt-6-luna" };
    const extra = fieldsFor(api, { reasoning: { effort: "none" } }, ais.openRouter);
    await wordsOf(talk(chatCompletions({ ...one, extra }))({ messages: [says("Hello")] }));
    await openRouterSearch({ ...one, extra })("The news", new AbortController().signal);
    const bodies = ais.seen.requests.map(({ body }) => [body.provider, body.reasoning]);
    const quick = [{ data_collection: "deny" }, { effort: "none" }];
    assert.deepEqual(bodies, [quick, quick]);
    // Also with a key that somebody has made there. Nobody else gets a field that they don't know.
    for (const address of ["https://openrouter.ai/api/v1", "https://eu.openrouter.ai/api/v1"])
      assert.deepEqual(fieldsFor(address), { provider: { data_collection: "deny" } });
    for (const address of ["http://localhost:11434/v1", "https://openrouter.ai.example.com/v1"])
      assert.deepEqual(fieldsFor(address), {});
    await ais.stop();
  },

  "ChatGPT's plan, Claude and OpenRouter search the web, and name the page": async () => {
    const ais = startMadeUpAis();
    const keys = await (await signIn(ais)).finish();
    const token = keepChatGptKeys(keys, async () => undefined, ais.chatGpt);
    const searches = {
      plan: planSearch({ token, model: async () => "gpt-6-luna", url: `${ais.origin}/v1` }),
      claude: claudeSearch({ key: ais.key, model: "claude-haiku-5-5", url: ais.origin }),
      openRouter: openRouterSearch({
        url: ais.openRouter.api,
        key: ais.key,
        model: "openai/gpt-6-luna",
        extra: {},
      }),
    };
    for (const search of Object.values(searches)) {
      const { signal } = new AbortController();
      const { sources, speak } = await search("The news in Zurich", signal);
      assert.equal(speak, "The news in Zurich: here it is. Source: example.com.");
      assert.deepEqual(sources, [{ title: "Made up", url: "https://example.com/made-up" }]);
      await assert.rejects(() => search("The news", AbortSignal.abort()));
    }
    await ais.stop();
  },

  "LM Studio gives a model enough room, and doesn't load it twice": async () => {
    const ais = startMadeUpAis();
    const model = { model: "google/gemma-4-e4b", url: ais.origin, contextTokens: 8_192 };
    const loads = () => ais.seen.requests.filter(({ path }) => path === "/api/v1/models/load");
    const ask = talk(lmStudio(model));
    await wordsOf(ask({ messages: [says("Hello")] }));
    await wordsOf(ask({ messages: [says("Hello")] }));
    assert.deepEqual(
      loads().map(({ body }) => body),
      [{ model: "google/gemma-4-e4b", context_length: 8_192 }],
    );
    // After a new start of this program, the model is still there.
    await wordsOf(talk(lmStudio(model))({ messages: [says("Hello")] }));
    assert.equal(loads().length, 1);
    await wordsOf(talk(lmStudio({ ...model, contextTokens: 9_000 }))({ messages: [says("Hi")] }));
    assert.equal(loads().length, 2);
    await ais.stop();

    // It's frozen. A conversation still ends at once.
    const frozen = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: () => new Promise(() => {}),
    });
    const ai = createTextAi({
      askOnce: lmStudio({ ...model, url: frozen.url.origin }),
      check: async () => undefined,
      reads: "ahead",
    });
    const conversation = ai.open({ instructions, tools, messages: [] });
    await Bun.sleep(5);
    const from = performance.now();
    await conversation.close();
    assert.ok(performance.now() - from < 100);
    await frozen.stop(true);
  },

  "nobody waits for a model that thinks before it speaks": async () => {
    /** Asks a few times, and gives back how he wanted it to be quiet each time. */
    const askWith = async (model: string, options?: Parameters<typeof withoutThinking>[1]) => {
      const ais = startMadeUpAis();
      const server = { key: ais.key, model, url: `${ais.origin}/v1` };
      const wanted: string[][] = [];
      for (const _ of ["the first time", "later"]) {
        const ask = talk(withoutThinking(server, options));
        assert.equal(await wordsOf(ask({ messages: [says("Hello")] })), "You said: Hello");
        const asked = ais.seen.requests.splice(0).map(({ body }) => body);
        wanted.push(
          asked.map(({ chat_template_kwargs: its, reasoning_effort: effort }) =>
            String(its ? "in the template" : effort),
          ),
        );
      }
      await ais.stop();
      return wanted;
    };
    const template = "in the template";
    assert.deepEqual(await askWith("made-up"), [[template], [template]]);
    assert.deepEqual(await askWith("ponders-in-template"), [[template], [template]]);
    assert.deepEqual(await askWith("ponders-as-effort"), [[template, "none"], ["none"]]);
    assert.deepEqual(await askWith("ponders-always"), [[template, "none", "low"], ["low"]]);
    // LM Studio only knows this one, so it comes first there.
    const inStudio = await askWith("ponders-as-effort", { isLmStudio: true });
    assert.deepEqual(inStudio, [["none"], ["none"]]);

    // A wrong key is no reason to try anything else.
    const ais = startMadeUpAis();
    const server = { key: "wrong", model: "made-up", url: `${ais.origin}/v1` };
    const ask = talk(withoutThinking(server));
    const answer = () => wordsOf(ask({ messages: [says("Hello")] }));
    await assert.rejects(answer, failsWith("account-changed"));
    assert.equal(ais.seen.requests.length, 1);
    await ais.stop();
  },

  "he brings his own AI, and starts it again after a crash": async () => {
    const ais = startMadeUpAis();
    ais.now.pieceMs = 0;
    const folder = await mkdtemp(join(tmpdir(), "boopler-own-ai-"));
    const problems: string[] = [];
    let crash: (() => void) | undefined;
    const did: string[] = [];
    let [isTooSmall, isShort] = [false, false];
    const start: StartServer = async ({ args }) => {
      if (isTooSmall) throw new LlamaServerError("no-memory", "too small");
      did.push(`start ${args.includes(join(folder, ais.model.path))}`);
      const { promise: ended, resolve } = Promise.withResolvers<void>();
      crash = resolve;
      const stop = async () => {
        did.push("stop");
        resolve();
      };
      return { url: ais.origin, key: ais.key, ended, stop };
    };
    const own = openOwnAi({
      model: {
        name: "Made up",
        maker: "Nobody",
        leastMemory: 1,
        file: ais.model,
        tool: { sign: 7, end: 8, weight: 5 },
      },
      models: openModels(folder),
      onProblem: (why) => problems.push(why),
      server: { start },
      memory: { lookMs: 10, isShort: async () => isShort },
    });
    assert.equal(own.bytes, ais.model.bytes);
    assert.equal(await own.isHere(), false);
    await own.fetch({ onProgress: () => undefined, signal: new AbortController().signal });
    assert.equal(await own.isHere(), true);
    const ai = own.textAi();
    const today: TextMessage = { role: "developer", text: "It's Monday." };
    const ask = async (text: string, earlier: readonly TextMessage[] = [], its = tools) => {
      const conversation = ai.open({ instructions, tools: its, messages: [today] });
      const signal = new AbortController().signal;
      const messages = [today, ...earlier, says(text)];
      const words = await wordsOf(conversation.ask({ messages, tools: its, call: nobody, signal }));
      await conversation.close();
      return words;
    };
    assert.equal(await ask("Hello"), "You said: Hello");
    assert.equal(await ask("Again"), "You said: Again");
    assert.deepEqual(did, ["start true"]);
    // Small models are too shy with tools. But they aren't right after a change, or once they've asked for a yes.
    const weights = async (...question: Parameters<typeof ask>) => {
      const before = ais.seen.requests.length;
      await ask(...question);
      const answers = ais.seen.requests
        .slice(before)
        .filter(({ body }) => body.max_tokens === mostTokens);
      return answers.map(({ body }) => body.logit_bias);
    };
    const [again, turnIt] = ["Turn it on again and again", says("Turn it on")];
    const [more, never] = [
      [
        [7, 5],
        [8, 5],
      ],
      [[7, -100]],
    ];
    const onlyLooks: TextTool[] = [{ ...lamp, effect: "read" }];
    const rest = [[], [], [], [], [], never];
    assert.deepEqual(await weights(again), [more, [], ...rest]);
    assert.deepEqual(await weights(again, [], onlyLooks), [more, more, ...rest]);
    const isOn = { role: "tool", id: "call_1", name: lamp.name, args: {}, result: "…" } as const;
    const asks = { ...isOn, wantsYes: true };
    // Somebody may ask something in between. So the question stays open for two requests, or until the tool has done it.
    const other = says("What time is it");
    assert.deepEqual(await weights("Hello", [turnIt, asks]), [[]]);
    assert.deepEqual(await weights("Hello", [turnIt, asks, other]), [[]]);
    assert.deepEqual(await weights("Hello", [turnIt, asks, other, other]), [more]);
    assert.deepEqual(await weights("Hello", [turnIt, asks, says("Yes"), isOn]), [more]);
    assert.deepEqual(await weights("Hello", [turnIt, isOn]), [more]);
    // It can also make one say nothing at all. Then it gets asked again without that.
    assert.equal(await ask("I'm lost for words"), "You said: I'm lost for words");
    assert.deepEqual(await weights("I'm lost for words"), [more, []]);
    // It takes a while to read a beginning. So it keeps that, for the next start and for after every conversation.
    const kept = () =>
      ais.seen.requests.splice(0).flatMap(({ body, path }) => {
        const action = /^\/slots\/0\?action=(.+)$/.exec(path)?.[1];
        return action ? [`${action} ${String(body.filename)}`] : [];
      });
    const another: TextTool[] = [...tools, { ...lamp, name: "mcp__home__Unlock" }];
    const readsFor = async (its: readonly TextTool[], text: string) => {
      kept();
      assert.equal(await ask(text, [], its as TextTool[]), `You said: ${text}`);
      return kept();
    };
    ais.now.firstMs = 1_050;
    kept();
    ai.prepare({ instructions, tools });
    await Bun.sleep(1_200);
    const [restored, saved] = kept();
    const mine = restored!.replace("restore ", "");
    assert.match(mine, /^read-[0-9a-f]{16}\.bin$/);
    assert.equal(saved, `save ${mine}`);
    // A Boopler that may use another service has a beginning of its own. It reads that once, and from then on, it only changes the file.
    const [, its = ""] = await readsFor(another, "Unlock it");
    const theirs = its.replace("save ", "");
    assert.notEqual(theirs, mine);
    // Somebody presses a third one while it still reads. What they've said before only comes in once the file is written.
    const third: TextTool[] = [...another, { ...lamp, name: "mcp__home__Lock" }];
    kept();
    ai.prepare({ instructions, tools: third });
    await Bun.sleep(100);
    const secret = "My PIN is 1234";
    assert.equal(await ask(secret, [], third), `You said: ${secret}`);
    const order = ais.seen.requests.map(({ body, path }) =>
      path.startsWith("/slots") ? path.split("=")[1] : JSON.stringify(body).includes(today.text),
    );
    assert.deepEqual(order, ["restore", false, "save", true, true]);
    // Whoever gives up while they wait doesn't keep the next one from its answer.
    ais.now.firstMs = 300;
    const slow = ask("Slow");
    await Bun.sleep(50);
    const inARush = ai.open({ instructions, tools, messages: [today] });
    await inARush.close();
    assert.equal(await slow, "You said: Slow");
    ais.now.firstMs = 0;
    assert.deepEqual(await readsFor(another, "And you"), [`restore ${theirs}`]);
    assert.deepEqual(await readsFor(tools, "Still there"), [`restore ${mine}`]);
    assert.deepEqual(await readsFor(another, "And there"), [`restore ${theirs}`]);
    assert.deepEqual(await readsFor(another, "Once more"), []);
    ai.prepare({ instructions, tools });
    await Bun.sleep(30);
    assert.deepEqual(kept(), [`restore ${mine}`]);
    crash?.();
    await Bun.sleep(1);
    assert.equal(await ask("Are you there"), "You said: Are you there");
    assert.deepEqual(did, ["start true", "start true"]);
    // Other programs need the memory, so it goes, and comes back with the next question.
    await Bun.sleep(30);
    assert.deepEqual(did, ["start true", "start true"]);
    isShort = true;
    await Bun.sleep(30);
    assert.deepEqual(did, ["start true", "start true", "stop"]);
    isShort = false;
    assert.equal(await ask("And now"), "You said: And now");
    assert.deepEqual(did, ["start true", "start true", "stop", "start true"]);
    await own.stop();
    isTooSmall = true;
    await assert.rejects(() => ask("Hello"), failsWith("provider-unavailable"));
    assert.ok(problems.includes("no-memory"));
    await own.remove();
    assert.equal(await own.isHere(), false);
    await rm(folder, { recursive: true, force: true });
    await ais.stop();
  },

  "he runs somebody else's file right where it is, and never touches it": async () => {
    const ais = startMadeUpAis();
    const folder = await mkdtemp(join(tmpdir(), "boopler-their-ai-"));
    const [at, ours] = [join(folder, "LM Studio/their model.gguf"), join(folder, "ours")];
    await mkdir(dirname(at));
    await writeFile(at, "theirs");
    let options: readonly string[] = [];
    const start: StartServer = async ({ args }) => {
      options = args;
      const { promise: ended, resolve } = Promise.withResolvers<void>();
      return { url: ais.origin, key: ais.key, ended, stop: async () => resolve() };
    };
    const their = openOwnAi({
      model: { name: "Theirs", isSmall: true, at, bytes: 6, contextTokens: 8_192 },
      models: openModels(ours),
      onProblem: assert.fail,
      server: { start },
    });
    // Nothing has to come for it.
    assert.deepEqual([their.bytes, await their.isHere()], [0, true]);
    const conversation = their.textAi().open({ instructions, tools, messages: [] });
    const { signal } = new AbortController();
    const question = { messages: [says("Hello")], tools, call: nobody, signal };
    assert.equal(await wordsOf(conversation.ask(question)), "You said: Hello");
    await conversation.close();
    const optionOf = (name: string) => options[options.indexOf(name) + 1]!;
    assert.deepEqual([optionOf("--model"), optionOf("--ctx-size")], [at, "8192"]);
    // What the server has read lies in our own folder, and the server knows the signs of this model.
    assert.ok(optionOf("--slot-save-path").startsWith(join(ours, "theirs")));
    const answer = ais.seen.requests.find(({ body }) => body.max_tokens === mostTokens);
    assert.deepEqual(answer?.body.logit_bias, [
      [7, 5],
      [8, 5],
    ]);

    await their.remove();
    assert.equal(await readFile(at, "utf8"), "theirs");
    assert.deepEqual(await readdir(join(ours, "theirs")), []);
    // Somebody has deleted it in its own program.
    await rm(at);
    assert.equal(await their.isHere(), false);
    await rm(folder, { recursive: true });
    await ais.stop();
  },

  "an AI on this computer reads ahead, and nothing else does": async () => {
    const ais = startMadeUpAis();
    const askOnce = ollama({ model: "qwen3.5:9b", url: ais.origin, contextTokens: 8_192 });
    const local = createTextAi({ askOnce, check: async () => undefined, reads: "ahead" });
    local.prepare({ instructions, tools });
    // Nothing has changed, so it knows all of that already.
    local.prepare({ instructions, tools });
    const conversation = local.open({ instructions, tools, messages: [says("Hi")] });
    await conversation.ready;
    await conversation.close();
    // But a conversation pushes it out.
    local.prepare({ instructions, tools });
    await Bun.sleep(5);
    const read = ais.seen.requests.map(
      ({ body }) => (body.options as { num_predict: number }).num_predict,
    );
    assert.deepEqual(read, [1, 1, 1]);
    // Claude only keeps it for a few minutes, so he reads it at the press.
    const its = claude({ key: ais.key, model: "claude-haiku-5-5", url: ais.origin });
    const atPress = createTextAi({
      askOnce: its,
      check: async () => undefined,
      reads: "at-the-press",
    });
    atPress.prepare({ instructions, tools });
    await atPress.open({ instructions, tools, messages: [] }).ready;
    assert.deepEqual(
      ais.seen.requests.slice(3).map(({ body }) => body.max_tokens),
      [0],
    );
    const remote = createTextAi({ askOnce, check: async () => undefined });
    remote.prepare({ instructions, tools });
    await remote.open({ instructions, tools, messages: [] }).ready;
    assert.equal(ais.seen.requests.length, 4);
    await ais.stop();
  },
};

// An error that nobody catches could end the whole program.
let lost: unknown;
process.on("unhandledRejection", (error) => (lost = error));

const [only] = Bun.argv.slice(2);
let [passed, failed] = [0, 0];
for (const [name, run] of Object.entries(checks)) {
  if (only && !name.includes(only)) continue;
  lost = undefined;
  try {
    await run();
    await Bun.sleep(1);
    assert.equal(lost, undefined, "nobody caught an error");
    passed += 1;
    console.log(`PASS  ${name}`);
  } catch (error) {
    failed += 1;
    const its = error instanceof Error && error.cause instanceof Error ? error.cause : error;
    console.log(
      `FAIL  ${name}${its === error ? "" : ` (${(error as Error).message})`}\n${its instanceof Error ? its.stack?.slice(0, 900) : its}`,
    );
  }
}
console.log(`${passed} of ${passed + failed} text AI checks passed`);
process.exit(failed ? 1 : 0);
