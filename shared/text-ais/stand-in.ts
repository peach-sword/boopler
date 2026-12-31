import { past } from "./ask-once.ts";

// Made-up AIs on this computer, one for each format, to try everything without anybody's account. All of them think the same: they
// know a few sentences, and use a tool where a real one would. ChatGPT's sign-in is here, too, and does what OpenAI's documentation says.

/** What each of them has heard, in the same form for all formats. */
type Heard = {
  readonly instructions: string;
  readonly tools: readonly string[];
  /** The newest words of the person, and what the tools have said since. */
  readonly words: string;
  readonly results: readonly string[];
  /** Such as many small models: it says that it did something, and hasn't. */
  readonly onlyClaims?: boolean;
};
type Thought =
  | { readonly says: string }
  | {
      readonly says?: string;
      readonly wants: string;
      readonly args: Readonly<Record<string, unknown>>;
    };

const isGerman = (words: string) =>
  /\b(der|die|das|ich|mir|mach|wie|was|ist|bitte|danke)\b/i.test(words);

/** Enough to try out a conversation with tools, in two languages. */
export const think = ({ onlyClaims, results, tools, words }: Heard): Thought => {
  const german = isGerman(words);
  const tool = (part: RegExp) => tools.find((name) => part.test(name));
  const [last] = results.slice(-1);
  const lamp = tool(/turn_?on|light_switch/i);
  const list = tool(/list_add/);
  const calendar = tool(/calendar_find/);
  const goodbye = tool(/^end_conversation$/);
  // The first one stops as soon as somebody says so, and the second one never does.
  const goesOn = /again and again/i.test(words) && !last?.includes("enough tools");
  if (lamp && (goesOn || /forever/i.test(words))) return { wants: lamp, args: { area: "Kitchen" } };
  if (goodbye && /that's it|das war'?s/i.test(words))
    return last === undefined ? { wants: goodbye, args: {} } : { says: "" };
  const isCoffee = /coffee|kaffee/i.test(words);
  const isForList = isCoffee || /list|liste/i.test(words);
  if (onlyClaims && isForList) return { says: "I've put it on your list." };
  const [milk, coffee] = german ? ["Milch", "Kaffee"] : ["Milk", "Coffee"];
  if (list && isForList)
    return last === undefined
      ? { wants: list, args: { item: isCoffee ? coffee : milk } }
      : { says: german ? "Steht drauf." : "It's on your list." };
  const adds = tool(/calendar_add/);
  if (adds && /lunch|mittagessen/i.test(words)) {
    const lunch = { title: "Anna", start: "2026-12-30T12:00", end: "2026-12-30T13:00" };
    if (last === undefined) return { wants: adds, args: lunch };
    return { says: german ? "Steht drin." : "It's in there." };
  }
  if (calendar && /tomorrow|morgen/i.test(words))
    return last === undefined
      ? { wants: calendar, args: { from: "2026-12-30", to: "2026-12-31" } }
      : { says: german ? "Morgen hast du nichts vor." : "You have nothing tomorrow." };
  if (lamp?.includes("switch") && /light|licht/i.test(words) && last === undefined)
    return { wants: lamp, args: { room: german ? "Küche" : "Kitchen", state: "on" } };
  if (lamp && /light|licht/i.test(words))
    return last === undefined
      ? { says: german ? "Moment." : "One moment.", wants: lamp, args: { area: "Kitchen" } }
      : { says: german ? "Das Licht ist an." : "The light is on." };
  if (/satz hallo/i.test(words)) return { says: "Hallo, schön, dass du da bist!" };
  if (/say hello/i.test(words)) return { says: "Hi there, good to see you!" };
  if (/get stuck/i.test(words)) return { says: `I will${" first".repeat(500)}` };
  if (/story|geschichte/i.test(words))
    return { says: Array.from({ length: 200 }, (_, at) => `Sentence ${at + 1}.`).join(" ") };
  return { says: german ? `Du hast gesagt: ${words}` : `You said: ${words}` };
};

const encoder = new TextEncoder();
const random = () => crypto.randomUUID().replaceAll("-", "");
const digest = (text: string) => new Bun.CryptoHasher("sha256").update(text).digest("base64url");
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const textOf = (content: unknown): string =>
  typeof content === "string"
    ? content
    : (Array.isArray(content) ? content : [])
        .map((part) => (isRecord(part) ? String(part.text ?? "") : ""))
        .join("");
const newestWords = (words: string) => words.replace(/^\([^)]*\)\n/, "");

type Item = Readonly<Record<string, unknown>>;
const itemsOf = (value: unknown) => (Array.isArray(value) ? value.filter(isRecord) : []);

/** `isPerson` finds what the person said, and `resultOf` what a tool gave back. */
const heardIn = (
  messages: readonly Item[],
  isPerson: (message: Item) => boolean,
  resultOf: (message: Item) => readonly string[],
) => {
  const at = messages.findLastIndex(isPerson);
  return {
    words: newestWords(textOf(messages[at]?.content)),
    results: messages.slice(at + 1).flatMap(resultOf),
  };
};

const event = (value: unknown, name?: string) =>
  `${name ? `event: ${name}\n` : ""}data: ${typeof value === "string" ? value : JSON.stringify(value)}\n\n`;
const pieces = (words: string) => words.match(/\s*\S+/g) ?? [];

/** What every search finds. */
const page = { title: "Made up", url: "https://example.com/made-up" };
const modelBytes = 60_000_000;

const choice = (delta: unknown, finish: string | null = null) =>
  event({ id: "made-up", choices: [{ index: 0, delta, finish_reason: finish }] });
/** Everything in Mistral's own list that we could send. It says no to anything else: https://docs.mistral.ai/openapi.yaml */
const mistralTakes = new Set(
  "model messages stream tools tool_choice parallel_tool_calls max_tokens temperature top_p random_seed reasoning_effort".split(
    " ",
  ),
);
const wrong = (param: string) =>
  Response.json(
    { error: { code: "subscription_sharing_unsupported_capability", param } },
    { status: 400 },
  );
const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");

const list = (...all: readonly (readonly [id: string, by: string])[]) => ({
  object: "list",
  data: all.map(([id, owned_by]) => ({ id, object: "model", owned_by })),
});

export type MadeUpAis = ReturnType<typeof startMadeUpAis>;

export const startMadeUpAis = () => {
  /** What goes wrong on purpose, and how fast they are. */
  const now = {
    /** Before the first word, and after each one. */
    firstMs: 0,
    wordMs: 0,
    /** The next answers are this instead, such as an empty account. */
    refusal: undefined as { readonly status: number; readonly body: unknown } | undefined,
    /** The connection breaks after so many words. */
    breaksAfter: Number.POSITIVE_INFINITY,
    keySeconds: 3_600,
    /** Between two pieces of a download. */
    pieceMs: 50,
    /** Whether somebody lets this program use the plan, on the page of the sign-in. */
    allowsPlan: true,
    /** All of Ollama's models run in its cloud from now on. */
    isInCloud: false,
  };
  const seen = {
    /** Every request with its address and what was in it. */
    requests: [] as { readonly path: string; readonly body: Item; readonly key: string }[],
    /** So many answers were cut off by whoever had asked. */
    stopped: 0,
    renewals: 0,
    /** So many questions went on to Ollama's cloud. */
    sentOut: 0,
  };
  const key = `sk-made-up-${random()}`;
  const planKeys = new Set<string>();
  const again = new Map<string, string>();
  const codes = new Map<string, URLSearchParams>();
  const loaded = new Set<string>();
  /** LM Studio's loaded models, and how many tokens each one takes. */
  const roomIn = new Map<string, number>();
  const signing = crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      hash: "SHA-256",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
    },
    true,
    ["sign", "verify"],
  );

  /** Word by word, as every AI does. Whoever goes away gets no more words. */
  const stream = (
    request: Request,
    write: (say: (piece: string) => Promise<void>) => Promise<void>,
    type: string,
  ) => {
    let isOpen = true;
    const stop = () => {
      if (isOpen) seen.stopped += 1;
      isOpen = false;
    };
    request.signal.addEventListener("abort", stop);
    let words = 0;
    return new Response(
      new ReadableStream<Uint8Array>({
        async start(controller) {
          if (now.firstMs) await Bun.sleep(now.firstMs);
          await write(async (piece) => {
            if (!isOpen) throw new Error("nobody listens any more");
            words += 1;
            if (words > now.breaksAfter) throw new Error("the line broke");
            controller.enqueue(encoder.encode(piece));
            if (now.wordMs) await Bun.sleep(now.wordMs);
          }).then(
            () => {
              if (!isOpen) return;
              isOpen = false;
              controller.close();
            },
            () => {
              if (!isOpen) return;
              isOpen = false;
              controller.error(new Error("the line broke"));
            },
          );
        },
        cancel: stop,
      }),
      { headers: { "content-type": type } },
    );
  };
  const used = { input: 1_200, kept: 1_000, output: 20 };

  const chat = (request: Request, body: Item) => {
    const messages = itemsOf(body.messages);
    const { effort } = (body.reasoning ?? {}) as { effort?: string };
    if (body.model === "somebody/always-thinks" && effort === "none")
      return Response.json({ error: { message: "it always thinks", code: 400 } }, { status: 400 });
    if (body.plugins) {
      const text = `${textOf(messages.at(-1)?.content)}: here it is.`;
      const annotations = [{ type: "url_citation", url_citation: page }];
      return Response.json({ choices: [{ message: { content: text, annotations } }] });
    }
    // Only Mistral's own server is so strict, and not a model of theirs in LM Studio.
    if (String(body.model).startsWith("mistral-")) {
      const strange = Object.keys(body).filter((name) => !mistralTakes.has(name));
      const ids = messages.flatMap((one) => [
        ...(one.tool_call_id === undefined ? [] : [one.tool_call_id]),
        ...itemsOf(one.tool_calls).map(({ id }) => id),
      ]);
      const long = ids.filter((id) => !/^[a-z0-9]{9}$/i.test(String(id)));
      if (strange.length + long.length > 0)
        return Response.json({ object: "error", detail: [...strange, ...long] }, { status: 422 });
    }
    // Three models that think silently. Two of them stop that in their own way, and the third one never does.
    const model = String(body.model);
    if (model === "ponders-always" && body.reasoning_effort === "none")
      return Response.json({ error: { message: "low, medium or high" } }, { status: 400 });
    const { enable_thinking: may } = (body.chat_template_kwargs ?? {}) as Item;
    const isQuiet =
      model === "ponders-in-template" ? may === false : body.reasoning_effort === "none";
    const thoughts = model.startsWith("ponders") && !isQuiet ? ["Hm", ", let me", " see"] : [];
    const heard = heardIn(
      messages,
      ({ role }) => role === "user",
      ({ content, role }) => (role === "tool" ? [textOf(content)] : []),
    );
    const { logit_bias: weights } = body;
    // With a push towards tools, a small one can end its answer before it has said a word.
    const isSilent =
      /lost for words/i.test(heard.words) && Array.isArray(weights) && weights.length > 0;
    const thought: Thought = isSilent
      ? { says: "" }
      : think({
          onlyClaims: String(body.model).includes("tiny"),
          instructions: textOf(messages[0]?.content),
          tools: itemsOf(body.tools).map((tool) =>
            String((tool.function as Item | undefined)?.name),
          ),
          ...heard,
        });
    return stream(
      request,
      async (say) => {
        for (const one of thoughts) await say(choice({ content: null, reasoning_content: one }));
        for (const piece of pieces(thought.says ?? "")) await say(choice({ content: piece }));
        if ("wants" in thought) {
          const its = { index: 0, id: `call_${random()}`, type: "function" };
          await say(
            choice({ tool_calls: [{ ...its, function: { name: thought.wants, arguments: "" } }] }),
          );
          // Letter by letter, so a call is only whole at the end.
          for (const letter of JSON.stringify(thought.args))
            await say(choice({ tool_calls: [{ index: 0, function: { arguments: letter } }] }));
        }
        await say(choice({}, "wants" in thought ? "tool_calls" : "stop"));
        await say(
          event({
            choices: [],
            usage: {
              prompt_tokens: used.input,
              prompt_tokens_details: { cached_tokens: used.kept },
              completion_tokens: used.output,
            },
          }),
        );
        await say(event("[DONE]"));
      },
      "text/event-stream",
    );
  };

  const responses = (request: Request, body: Item, isPlan: boolean) => {
    const tools = itemsOf(body.tools);
    if (isPlan) {
      const extra = ["max_output_tokens", "temperature", "truncation", "metadata"].find(
        (name) => name in body,
      );
      if (extra) return wrong(extra);
      if (body.store !== false || body.stream !== true) return wrong("store");
      if (tools.some(({ type }) => type === "function")) return wrong("tools");
    }
    const functions = tools.flatMap((tool) =>
      tool.type === "namespace" ? itemsOf(tool.tools) : [tool],
    );
    const input = itemsOf(body.input);
    if (tools.some(({ type }) => type === "web_search")) {
      const { title, url } = page;
      const text = `${textOf(input.at(-1)?.content)}: here it is.`;
      const annotations = [{ type: "url_citation", url: `${url}?utm_source=openai`, title }];
      const items = [
        { type: "web_search_call", status: "completed", action: { sources: [{ url, title }] } },
        { type: "message", content: [{ type: "output_text", text, annotations }] },
      ];
      return stream(
        request,
        async (say) => {
          for (const item of items) await say(event({ type: "response.output_item.done", item }));
          await say(event({ type: "response.completed", response: {} }));
        },
        "text/event-stream",
      );
    }
    // A call goes back with everything that came with it.
    if (
      input.some(
        ({ id, type }) =>
          type === "function_call" &&
          id !== undefined &&
          !input.some((item) => item.type === "reasoning"),
      )
    )
      return Response.json({ error: { code: "missing_reasoning" } }, { status: 400 });
    const thought = think({
      instructions: String(body.instructions ?? ""),
      tools: functions.map(({ name }) => String(name)),
      ...heardIn(
        input,
        ({ role }) => role === "user",
        ({ output, type }) => (type === "function_call_output" ? [String(output)] : []),
      ),
    });
    return stream(
      request,
      async (say) => {
        await say(event({ type: "response.created", response: {} }));
        for (const delta of pieces(thought.says ?? ""))
          await say(event({ type: "response.output_text.delta", delta }));
        if ("wants" in thought) {
          const done = "response.output_item.done";
          await say(
            event({
              type: done,
              item: { type: "reasoning", id: `rs_${random()}`, encrypted_content: "made-up" },
            }),
          );
          const item = {
            type: "function_call",
            id: `fc_${random()}`,
            call_id: `call_${random()}`,
            name: thought.wants,
            ...(isPlan ? { namespace: "boopler" } : {}),
            arguments: JSON.stringify(thought.args),
          };
          await say(event({ type: done, item }));
        }
        const usage = {
          input_tokens: used.input,
          input_tokens_details: { cached_tokens: used.kept },
          output_tokens: used.output,
        };
        await say(event({ type: "response.completed", response: { usage } }));
      },
      "text/event-stream",
    );
  };

  const messages = (request: Request, body: Item) => {
    const all = itemsOf(body.messages);
    const usage = {
      input_tokens: used.input - used.kept,
      cache_creation_input_tokens: 0,
      cache_read_input_tokens: used.kept,
      output_tokens: 1,
    };
    const start = {
      id: `msg_${random()}`,
      type: "message",
      role: "assistant",
      model: String(body.model),
      content: [],
      stop_reason: null,
      stop_sequence: null,
      usage,
    };
    // Only the small ones go without thinking.
    const { type: thinking } = (body.thinking ?? {}) as { type?: string };
    if (thinking === "disabled" && !String(body.model).includes("haiku"))
      return Response.json(
        { type: "error", error: { type: "invalid_request_error", message: "no" } },
        { status: 400 },
      );
    // It only reads.
    if (body.max_tokens === 0) return Response.json({ ...start, stop_reason: "max_tokens" });
    if (itemsOf(body.tools).some(({ type }) => String(type).startsWith("web_search_"))) {
      const found = { type: "web_search_result", encrypted_content: "made-up", ...page };
      const cited = { type: "web_search_result_location", cited_text: "Here", ...page };
      const text = `${textOf(all.at(-1)?.content)}: here it is.`;
      return Response.json({
        ...start,
        stop_reason: "end_turn",
        content: [
          { type: "server_tool_use", id: "srvtoolu_1", name: "web_search", input: {} },
          { type: "web_search_tool_result", tool_use_id: "srvtoolu_1", content: [found] },
          { type: "text", text, citations: [cited] },
        ],
      });
    }
    const resultsIn = ({ content }: Item) =>
      itemsOf(content).flatMap((block) =>
        block.type === "tool_result" ? [textOf(block.content)] : [],
      );
    const thought = think({
      instructions: textOf(body.system),
      tools: itemsOf(body.tools).map(({ name }) => String(name)),
      ...heardIn(all, (one) => one.role === "user" && resultsIn(one).length === 0, resultsIn),
    });
    return stream(
      request,
      async (say) => {
        const send = (type: string, rest: object) => say(event({ type, ...rest }, type));
        await send("message_start", { message: start });
        let index = 0;
        if (thought.says) {
          await send("content_block_start", { index, content_block: { type: "text", text: "" } });
          for (const text of pieces(thought.says))
            await send("content_block_delta", { index, delta: { type: "text_delta", text } });
          await send("content_block_stop", { index });
          index += 1;
        }
        if ("wants" in thought) {
          const block = {
            type: "tool_use",
            id: `toolu_${random()}`,
            name: thought.wants,
            input: {},
          };
          await send("content_block_start", { index, content_block: block });
          const delta = { type: "input_json_delta", partial_json: JSON.stringify(thought.args) };
          await send("content_block_delta", { index, delta });
          await send("content_block_stop", { index });
        }
        const delta = {
          stop_reason: "wants" in thought ? "tool_use" : "end_turn",
          stop_sequence: null,
        };
        await send("message_delta", { delta, usage: { output_tokens: used.output } });
        await send("message_stop", {});
      },
      "text/event-stream",
    );
  };

  /** Two models like on somebody's computer, one that can't use tools, and one that runs in the cloud. */
  const ollamaModels = [
    { name: "qwen3.5:9b", size: 5_680_000_000, can: ["completion", "tools", "thinking"] },
    { name: "tiny:latest", size: 800_000_000, can: ["completion"] },
    { name: "nomic-embed-text:latest", size: 274_000_000, can: ["embedding"] },
    { name: "huge:latest", size: 384, can: ["completion", "tools"], isInCloud: true },
  ];
  /** The one that somebody means. With `:local` behind its name, Ollama doesn't know the ones in its cloud. */
  const ollamaModel = (wanted: unknown) => {
    const name = String(wanted).replace(/:local$/, "");
    const its = ollamaModels.find((one) => one.name === name);
    const isInCloud = now.isInCloud || its?.isInCloud === true;
    return isInCloud && name !== wanted ? undefined : its && { ...its, isInCloud };
  };
  const ollamaChat = (request: Request, body: Item) => {
    const its = ollamaModel(body.model);
    if (!its) return Response.json({ error: `model '${body.model}' not found` }, { status: 404 });
    if (its.isInCloud) seen.sentOut += 1;
    const all = itemsOf(body.messages);
    loaded.add(its.name);
    const thought = think({
      instructions: textOf(all[0]?.content),
      tools: itemsOf(body.tools).map((tool) => String((tool.function as Item | undefined)?.name)),
      ...heardIn(
        all,
        ({ role }) => role === "user",
        ({ content, role }) => (role === "tool" ? [textOf(content)] : []),
      ),
    });
    const line = (message: object, isDone = false) =>
      `${JSON.stringify({ model: body.model, message: { role: "assistant", content: "", ...message }, done: isDone })}\n`;
    return stream(
      request,
      async (say) => {
        for (const content of pieces(thought.says ?? "")) await say(line({ content }));
        if ("wants" in thought)
          await say(
            line({ tool_calls: [{ function: { name: thought.wants, arguments: thought.args } }] }),
          );
        await say(line({}, true));
      },
      "application/x-ndjson",
    );
  };

  /** Instead of a model: a few megabytes of nothing, as slow as at home. Whoever has a part gets the rest. */
  const download = (request: Request) => {
    let at = Number(/^bytes=(\d+)-/.exec(request.headers.get("range") ?? "")?.[1] ?? 0);
    const piece = new Uint8Array(500_000);
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        await Bun.sleep(now.pieceMs);
        const bytes = piece.subarray(0, modelBytes - at);
        at += bytes.length;
        controller.enqueue(bytes);
        if (at >= modelBytes) controller.close();
      },
    });
    return new Response(body, { status: at > 0 ? 206 : 200 });
  };

  const proofFor = async (client: string, nonce: string, origin: string) => {
    const { privateKey } = await signing;
    const seconds = Math.floor(Date.now() / 1_000);
    const says = {
      iss: origin,
      aud: client,
      sub: "user-ada",
      email: "ada@example.com",
      nonce,
      iat: seconds,
      exp: seconds + 3_600,
    };
    const text = `${part({ alg: "RS256", kid: "made-up" })}.${part(says)}`;
    const signature = await crypto.subtle.sign(
      "RSASSA-PKCS1-v1_5",
      privateKey,
      encoder.encode(text),
    );
    return `${text}.${Buffer.from(signature).toString("base64url")}`;
  };

  const signIn = async (request: Request, { origin, pathname, searchParams: asked }: URL) => {
    if (pathname === "/authorize") {
      const link = (words: string, yes: string) =>
        `<a href="/answer?${asked}&yes=${yes}">${words}</a>`;
      const links = [link("Allow", "yes"), link("Only sign in", "only"), link("Don't allow", "")];
      return new Response(
        `<!doctype html><title>Made-up ChatGPT</title><body style="font:20px system-ui;padding:3rem"><h1>Boopler wants to use your ChatGPT plan.</h1>${links.join(" &nbsp; ")}`,
        { headers: { "content-type": "text/html" } },
      );
    }
    if (pathname === "/answer") {
      const back = new URL(asked.get("redirect_uri")!);
      back.searchParams.set("state", asked.get("state")!);
      back.searchParams.set("iss", origin);
      if (!asked.get("yes")) {
        back.searchParams.set("error", "access_denied");
        return Response.redirect(back.href, 302);
      }
      const isNew = asked.get("client_id") === "dynamic_agent_client";
      const client = isNew ? `oaiapp_${random()}` : asked.get("client_id")!;
      // Also one from yesterday, when this was running the last time.
      if (!client.startsWith("oaiapp_")) return new Response("Unknown client", { status: 400 });
      const code = random();
      codes.set(code, new URLSearchParams([...asked, ["client", client]]));
      back.searchParams.set("code", code);
      if (isNew) back.searchParams.set("client_id", client);
      return Response.redirect(back.href, 302);
    }
    if (pathname === "/token") {
      const form = new URLSearchParams(await request.text());
      const client = form.get("client_id") ?? "";
      const refused = Response.json({ error: "invalid_grant" }, { status: 400 });
      let scope = "";
      let proof: string | undefined;
      if (form.get("grant_type") === "refresh_token") {
        seen.renewals += 1;
        const old = form.get("refresh_token") ?? "";
        if (again.get(old) !== client) return refused;
        // Each one works only once.
        again.delete(old);
      } else {
        const before = codes.get(form.get("code") ?? "");
        codes.delete(form.get("code") ?? "");
        const isRight =
          before?.get("client") === client &&
          before.get("redirect_uri") === form.get("redirect_uri") &&
          before.get("code_challenge") === digest(form.get("code_verifier") ?? "");
        if (!isRight) return refused;
        scope = before
          .get("scope")!
          .split(" ")
          .filter(
            (one) => (before.get("yes") === "yes" && now.allowsPlan) || !one.startsWith("chatgpt"),
          )
          .join(" ");
        proof = await proofFor(client, before.get("nonce")!, origin);
      }
      const [access, refresh] = [`plan-${random()}`, random()];
      planKeys.add(access);
      again.set(refresh, client);
      return Response.json({
        access_token: access,
        refresh_token: refresh,
        token_type: "Bearer",
        expires_in: now.keySeconds,
        ...(scope ? { scope } : {}),
        ...(proof ? { id_token: proof } : {}),
      });
    }
    if (pathname === "/revoke") {
      again.clear();
      planKeys.clear();
      return new Response(null, { status: 200 });
    }
    if (pathname === "/proofs") {
      const { publicKey } = await signing;
      const its = await crypto.subtle.exportKey("jwk", publicKey);
      return Response.json({ keys: [{ ...its, kid: "made-up", alg: "RS256", use: "sig" }] });
    }
    return undefined;
  };

  /** OpenRouter's sign-in. What comes back is a normal key. */
  const asked = new Map<string, string>();
  const atOpenRouter = async (request: Request, { pathname, searchParams }: URL) => {
    if (pathname === "/auth") {
      const code = random();
      asked.set(code, searchParams.get("code_challenge")!);
      const no = searchParams.get("callback_url")!;
      const back = new URL(no);
      back.searchParams.set("code", code);
      back.searchParams.set("state", searchParams.get("state")!);
      return new Response(
        `<!doctype html><title>Made-up OpenRouter</title><body style="font:20px system-ui;padding:3rem"><h1>Boopler wants a key of your account.</h1><a href="${back.href.replaceAll("&", "&amp;")}">Allow</a> &nbsp; <a href="${no}">Don't allow</a>`,
        { headers: { "content-type": "text/html" } },
      );
    }
    if (pathname !== "/v1/auth/keys") return undefined;
    const { code, code_verifier: verifier } = (await request.json()) as Record<string, string>;
    const isRight = asked.get(code!) === digest(verifier!);
    asked.delete(code!);
    return isRight ? Response.json({ key }) : Response.json({ error: "wrong" }, { status: 403 });
  };

  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    idleTimeout: 60,
    development: false,
    async fetch(request) {
      const url = new URL(request.url);
      const { pathname: path } = url;
      const signedIn = (await signIn(request, url)) ?? (await atOpenRouter(request, url));
      if (signedIn) return signedIn;
      const given = (
        request.headers.get("x-api-key") ??
        request.headers.get("authorization")?.replace(/^Bearer /, "") ??
        ""
      ).trim();
      const body = request.method === "POST" ? ((await request.json()) as Item) : {};
      seen.requests.push({ path: path + url.search, body, key: given });
      if (path === "/api/tags")
        return Response.json({
          models: ollamaModels.map(({ name, size }) => ({ name, size })),
        });
      if (path === "/api/ps")
        return Response.json({ models: [...loaded].map((name) => ({ name })) });
      if (path === "/api/show")
        return Response.json({ capabilities: ollamaModel(body.model)?.can });
      if (path === "/api/chat") return ollamaChat(request, body);
      if (path === "/api/v1/models")
        return Response.json({
          models: [
            {
              type: "llm",
              key: "mistralai/ministral-3-8b",
              display_name: "Ministral 3 8B",
              size_bytes: 5_200_000_000,
              // Somebody uses it already, and with enough room.
              loaded_instances: [
                { id: "mistralai/ministral-3-8b", config: { context_length: 32_768 } },
              ],
              capabilities: { vision: true, trained_for_tool_use: true },
            },
            {
              type: "llm",
              key: "google/gemma-4-e4b",
              display_name: "Gemma 4 E4B",
              size_bytes: 4_220_000_000,
              loaded_instances: [...roomIn].map(([id, context_length]) => ({
                id,
                config: { context_length },
              })),
              capabilities: { vision: true, trained_for_tool_use: true },
            },
            {
              type: "llm",
              key: "somebody/tiny-1b",
              display_name: "Tiny 1B",
              size_bytes: 800_000_000,
              loaded_instances: [],
              capabilities: { vision: false, trained_for_tool_use: true },
            },
            { type: "embedding", key: "text-embedding-nomic", loaded_instances: [] },
          ],
        });
      if (path === "/api/v1/models/load") {
        const id = `${body.model}:2`;
        loaded.add(id);
        roomIn.set(id, Number(body.context_length));
        return Response.json({ status: "loaded", instance_id: id });
      }
      if (path === "/model.gguf") return download(request);
      // As a model that writes like Qwen, and only knows its own two signs.
      if (path === "/tokenize") {
        const sign = ["<tool_call>", "<|im_end|>"].indexOf(String(body.content));
        return Response.json({ tokens: sign < 0 ? [1, 2, 3] : [7 + sign] });
      }
      // From here on, all of them want to know who asks. Only what runs on this computer doesn't.
      const isPlan = planKeys.has(given);
      if (given !== key && !isPlan && !loaded.has(String(body.model)))
        return Response.json(
          {
            error: { code: "invalid_api_key", type: "authentication_error", message: "wrong key" },
          },
          { status: 401 },
        );
      if (now.refusal && request.method === "POST")
        return Response.json(now.refusal.body, { status: now.refusal.status });
      if (path === "/v1/models")
        return Response.json(
          isPlan
            ? {
                models: [
                  { slug: "gpt-6.2-sol", visibility: "list" },
                  { slug: "gpt-6-luna", visibility: "list" },
                ],
              }
            : {
                object: "list",
                data: [
                  { id: "made-up" },
                  { id: "openai/gpt-6-luna", reasoning: { mandatory: false } },
                  { id: "somebody/tiny-1b" },
                  {
                    id: "somebody/always-thinks",
                    reasoning: { mandatory: true, supported_efforts: ["high", "low"] },
                  },
                  { id: "somebody/no-tools", supported_parameters: ["max_tokens"] },
                ],
              },
        );
      if (path.startsWith("/v1/models/"))
        return Response.json({ id: path.slice(11), type: "model" });
      if (path === "/v1/responses") return responses(request, body, isPlan);
      if (path === "/v1/chat/completions") return chat(request, body);
      if (path === "/v1/messages") return messages(request, body);
      return new Response(`Nothing at ${path}`, { status: 404 });
    },
  });
  const origin = `http://127.0.0.1:${server.port}`;

  /** A program of its own at a port of its own, as on a real computer. What it doesn't answer itself goes to the made-up AI. */
  const program = (pages: Readonly<Record<string, unknown>>) =>
    Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      idleTimeout: 60,
      development: false,
      async fetch(request) {
        const { pathname: path } = new URL(request.url);
        const answer = pages[path];
        if (typeof answer === "string") return new Response(answer);
        if (answer) return Response.json(answer);
        if (pages[`${path.split("/", 3).join("/")}/`] === undefined)
          return new Response("Nothing here", { status: 404 });
        return fetch(`${origin}${path}`, {
          ...past(origin),
          method: request.method,
          headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
          ...(request.method === "POST" ? { body: await request.text() } : {}),
          signal: request.signal,
        });
      },
    });
  const chats = { "/v1/chat/": null };
  const programs = {
    ollama: program({
      "/": "Ollama is running",
      "/v1/models": list(["qwen3.5:9b", "library"]),
      "/api/tags/": null,
      "/api/ps/": null,
      "/api/show/": null,
      "/api/chat/": null,
    }),
    lmStudio: program({
      "/v1/models": list(["google/gemma-4-e4b", "organization_owner"]),
      "/api/v1/": null,
      ...chats,
    }),
    /** It also poses as Ollama. */
    kobold: program({
      "/": "<!doctype html><title>KoboldAI</title>",
      "/v1/models": list(["koboldcpp/mistral-small", "koboldcpp"]),
      "/api/tags/": null,
      "/api/show/": null,
      ...chats,
    }),
    jan: program({
      "/v1/models": list(
        ["Jan-v4-8B", "llama.cpp"],
        ["claude-haiku-5-5", "remote"],
        ["llama-4", "remote"],
      ),
      ...chats,
    }),
    /** It has its list at an address of its own. */
    docker: program({
      "/engines/v1/models": list(["ai/qwen3.5:latest", "docker"]),
      "/engines/v1/": null,
    }),
    /** Somebody has started it with too little room for a conversation with him. */
    tight: program({
      "/v1/models": {
        data: [{ id: "/models/tiny.gguf", owned_by: "llamacpp", meta: { n_ctx: 4_096 } }],
      },
    }),
    /** Passes everything on to a cloud. */
    passesOn: program({
      "/v1/models": list(["gpt-6.3-astra", "somebody"], ["openai/gpt-6-luna", "somebody"]),
    }),
    page: program({ "/": "Hello" }),
  };

  return {
    now,
    /** The ports of programs with local AI, and of others that have none. */
    programs: {
      ollama: programs.ollama.port!,
      lmStudio: programs.lmStudio.port!,
      kobold: programs.kobold.port!,
      jan: programs.jan.port!,
      docker: programs.docker.port!,
      tight: programs.tight.port!,
      passesOn: programs.passesOn.port!,
      page: programs.page.port!,
    },
    seen,
    key,
    /** The keys that somebody's plan has given out. Without them, everybody needs a new one. */
    planKeys,
    port: server.port!,
    origin,
    /** What stands in for his own model. */
    model: {
      url: `${origin}/model.gguf`,
      sha256: new Bun.CryptoHasher("sha256").update(new Uint8Array(modelBytes)).digest("hex"),
      bytes: modelBytes,
      path: "made-up/model.gguf",
    },
    chatGpt: {
      issuer: origin,
      page: `${origin}/authorize`,
      keys: `${origin}/token`,
      end: `${origin}/revoke`,
      proofs: `${origin}/proofs`,
    },
    openRouter: {
      page: `${origin}/auth`,
      keys: `${origin}/v1/auth/keys`,
      api: `${origin}/v1`,
    },
    stop: () => Promise.all([server, ...Object.values(programs)].map((one) => one.stop(true))),
  };
};

if (import.meta.main) {
  const { key, origin } = startMadeUpAis();
  console.log(`Made-up AIs at ${origin}, with the key ${key}`);
}
