import { ConversationError } from "../v3-engine.ts";
import type { FailureCode } from "../v3-protocol.ts";
import type {
  TextAi,
  TextCall,
  TextConversation,
  TextMessage,
  TextQuestion,
  TextTool,
} from "./text-ai.ts";

// Every AI answers one request at a time, each in its own format. What they have in common is here: an AI that wants a tool
// gets its result and goes on, until its answer is whole.

export type OneRequest = {
  readonly instructions: string;
  readonly tools: readonly TextTool[];
  readonly messages: readonly TextMessage[];
  readonly signal: AbortSignal;
  /** The AI only reads all of this, so that the next request is faster. */
  readonly isOnlyRead?: boolean;
  /** It has used enough tools, and `enough` says so. Whoever can also keep it from beginning another one does that. */
  readonly isLast?: boolean;
};

/** What one request took. The AI had read the kept part before, so it costs less. */
export type Tokens = { readonly input: number; readonly kept: number; readonly output: number };

/** Gives the words as soon as they come, and at the end the tools that the AI wants. Without any, the answer is whole. */
export type AskOnce = (request: OneRequest) => AsyncGenerator<string, readonly TextCall[]>;

/**
 * What an AI wrote around a call, by the ID of the call. Some want that back exactly as it was. Nobody needs it once the
 * conversation is over, so only the newest ones stay.
 */
export const createKept = <T>(most = 100) => {
  const all = new Map<string, T>();
  return {
    get: (id: string) => all.get(id),
    set: (id: string, value: T) => {
      all.set(id, value);
      if (all.size > most) all.delete(all.keys().next().value!);
    },
  };
};
export type Kept<T> = Pick<ReturnType<typeof createKept<T>>, "get">;

// A person waits. Whoever needs more steps than this goes round in circles, such as with every single day of a weekly appointment.
const mostRequests = 8;
/** Stands below the last result. Only small models ever get that far. */
const enough =
  "(You have used enough tools now. Tell the person what you have found, or ask them what you need to know.)";

/**
 * The same word ten times in a row. A small AI can get stuck like that, and goes on for a minute: "dass ich sie erst erst erst". It
 * happened twice in about 1,000 conversations with Gemma 4 E4B.
 */
const isStuck = (text: string) => /(?:^|\s)(\S+)(?:\s+\1){9}$/.test(text.slice(-300));

/** Rejects as soon as nobody wants the answer any more. */
export const given = (signal: AbortSignal) =>
  new Promise<never>((_, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  });

/** The answer to one question, with all the tools it takes. */
async function* answer(
  askOnce: AskOnce,
  instructions: string,
  question: TextQuestion,
  signal: AbortSignal,
): AsyncGenerator<string> {
  const { call, messages } = question;
  signal.throwIfAborted();
  const givenUp = given(signal);
  givenUp.catch(() => undefined);
  let all = messages;
  for (let count = 1; count <= mostRequests; count += 1) {
    const isLast = count === mostRequests;
    const { tools } = question;
    const request = askOnce({ instructions, tools, messages: all, signal, isLast });
    let text = "";
    let wanted: readonly TextCall[];
    try {
      let piece = await request.next();
      for (; !piece.done; piece = await request.next()) {
        // What had arrived before somebody talked isn't wanted any more either.
        signal.throwIfAborted();
        text += piece.value;
        yield piece.value;
        if (isStuck(text)) return;
      }
      wanted = piece.value;
    } finally {
      // Whoever stops listening without a word also ends the request.
      await request.return([]);
    }
    signal.throwIfAborted();
    if (wanted.length === 0 || (isLast && text)) return;
    // Nobody would hear what comes of it. So nothing may happen any more either.
    if (isLast) break;
    if (text) all = [...all, { role: "assistant", text }];
    for (const one of wanted) {
      const { text: found, wantsYes } = await Promise.race([call(one, signal), givenUp]);
      signal.throwIfAborted();
      const result = count === mostRequests - 1 ? `${found}\n${enough}` : found;
      all = [...all, { role: "tool", ...one, result, wantsYes }];
    }
  }
  throw new ConversationError("provider-error", "the AI only wanted more tools");
}

export type TextAiOptions = {
  readonly askOnce: AskOnce;
  /** Whether the AI can answer, and its connection is open. It costs nothing. */
  readonly check: (signal: AbortSignal) => Promise<unknown>;
  /**
   * When it reads what stays the same, so that the first question is as fast as the others. An AI on this computer does that long
   * before, because it takes a while and costs nothing. One that keeps it for a few minutes only does it at the press.
   */
  readonly reads?: "ahead" | "at-the-press";
  readonly isSmall?: TextAi["isSmall"];
  readonly close?: () => Promise<unknown>;
};

export const createTextAi = ({
  askOnce,
  check,
  close = async () => undefined,
  isSmall,
  reads,
}: TextAiOptions): TextAi => {
  let reading = new AbortController();
  /** What it has read ahead, as long as nobody has talked with it since. */
  let known = "";
  const read = async (request: Omit<OneRequest, "signal">, signal: AbortSignal) => {
    for await (const _ of askOnce({ ...request, signal, isOnlyRead: true }));
  };

  return {
    isSmall,
    prepare: (beginning) => {
      // Somebody calls this whenever a service comes or goes. One on this computer may have ended meanwhile, and doesn't get up for nothing.
      const text = JSON.stringify(beginning);
      if (reads !== "ahead" || text === known) return;
      known = text;
      reading.abort();
      reading = new AbortController();
      // If it doesn't work now, the first question says so.
      void read({ ...beginning, messages: [] }, reading.signal).catch(() => {
        if (known === text) known = "";
      });
    },
    open: ({ instructions, messages, tools }): TextConversation => {
      known = "";
      const lifetime = new AbortController();
      const begin = async () => {
        await check(lifetime.signal);
        if (reads) await read({ instructions, tools, messages }, lifetime.signal);
      };
      // Loading a model can take a while. Nobody waits for that once the conversation is over.
      const ready = Promise.race([begin(), given(lifetime.signal)]);
      void ready.catch(() => undefined);

      async function* ask(question: TextQuestion) {
        // An AI on this computer does one thing after the other. A second request at the same time would only be slower.
        if (reads === "ahead") await Promise.race([ready, given(question.signal)]);
        const signal = AbortSignal.any([question.signal, lifetime.signal]);
        yield* answer(askOnce, instructions, question, signal);
      }
      return {
        ready,
        ask,
        close: async () => {
          lifetime.abort(new ConversationError("internal", "the conversation is over"));
          await ready.catch(() => undefined);
        },
      };
    },
    close: async () => {
      reading.abort();
      await close();
    },
  };
};

const isMoney = (words: string) => /quota|billing|spend|credit|payment|usage.?limit/i.test(words);

/** What the answer of an AI means for the person at the button. `code` is the AI's own word for it. */
export const failureOf = (status: number, code = ""): FailureCode => {
  if (status === 402 || isMoney(code)) return "usage-stopped";
  // OpenAI has plans, workspaces and places where it doesn't allow this. Signing in again wouldn't help.
  if (status === 404 || code.endsWith("_not_eligible")) return "activity-unsupported";
  if (status === 401 || status === 403) return "account-changed";
  return status === 0 || status === 408 || status === 429 || status >= 500
    ? "provider-unavailable"
    : "provider-error";
};

const thisComputer = new Set(["127.0.0.1", "localhost", "[::1]"]);
/**
 * If the computer has a proxy in its settings, Bun also uses it for requests to the computer itself. An AI that runs here gets its
 * words directly, so nobody else hears them.
 */
export const past = (url: string) =>
  thisComputer.has(new URL(url).hostname) ? ({ proxy: false } as const) : {};

/** Where a request may go, such as only in the network at home. It throws if that's nowhere, and then nothing goes out. */
export type Way = (
  to: string | URL,
  init: RequestInit | undefined,
) => Promise<readonly [string | URL, RequestInit?]>;

/**
 * Sends one request, and gives the stream of the answer. An AI that says no, or that isn't there, becomes a ConversationError.
 * `codeOf` finds the AI's own word for the problem in its answer.
 */
export const post = async (
  url: string,
  {
    body,
    headers = {},
    signal,
    way = async (to, init) => [to, init],
  }: Pick<OneRequest, "signal"> & {
    readonly body: unknown;
    readonly headers?: Readonly<Record<string, string>>;
    readonly way?: Way | undefined;
  },
  codeOf: (answer: unknown) => string | undefined = () => undefined,
): Promise<ReadableStream<Uint8Array>> => {
  const response = await way(url, {
    ...past(url),
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
    redirect: "error",
    signal,
  })
    .then(([to, init]) => fetch(to, init))
    .catch(() => undefined);
  signal.throwIfAborted();
  if (!response) throw new ConversationError("provider-unavailable", "the AI can't be reached");
  if (response.ok && response.body) return response.body;
  const code = codeOf(await response.json().catch(() => undefined));
  throw new ConversationError(
    failureOf(response.status, code),
    `the AI said no: ${response.status} ${code ?? ""}`.trim(),
  );
};

/** Anything that breaks in the middle of an answer. */
export const brokenOff = (error: unknown, signal: AbortSignal) => {
  signal.throwIfAborted();
  return error instanceof ConversationError
    ? error
    : new ConversationError("provider-error", "the answer broke off");
};
