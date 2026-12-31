import { mkdir, readdir, rm, stat, utimes } from "node:fs/promises";
import { dirname, join } from "node:path";

import {
  llamaServerFor,
  llamaServerIn,
  LlamaServerError,
  startLlamaServer,
  type LlamaServer,
} from "../../models/llama-server.ts";
import { isShortOfMemory } from "../../models/memory.ts";
import type { ModelFile, Models, Progress } from "../../models/models.ts";
import { questionTurns } from "../../v3-conversation.ts";
import { ConversationError } from "../../v3-engine.ts";
import { createTextAi, given, past, type AskOnce, type OneRequest } from "../ask-once.ts";
import { chatCompletions } from "../chat-completions.ts";
import { withReminder } from "../reminder.ts";
import { withRoom } from "../room.ts";
import type { TextAi, TextMessage } from "../text-ai.ts";
import { signsOf } from "./signs.ts";

// Our own local AI: llama.cpp's small server with a model. Whoever has none on their computer yet gets one from us. And if somebody has one from
// another program, this runs its file right where it is.

type AnyModel = {
  /** Such as "Gemma 4 E4B". */
  readonly name: string;
  /** In our test, it made more mistakes than ChatGPT's small model, or nobody knows. Then it gets shorter instructions. */
  readonly isSmall?: true;
};

/** One that he gets for somebody, and deletes again. */
export type OwnModel = AnyModel & {
  readonly maker: string;
  readonly file: ModelFile;
  /** With less memory than this, nothing else would have room beside it. In GB, as it says on the box. */
  readonly leastMemory: number;
  /**
   * Each model begins a tool with a special sign, and this one gets a little likelier than the model thinks. Small models are too shy with
   * tools; the weight is tuned per model family against a tool-use evaluation set.
   */
  readonly tool: {
    readonly sign: number;
    /**
     * Ends an answer, and gets the same weight. Otherwise the model would rather begin a tool than stop after its words, and three of
     * eight thank-yous ended the conversation.
     */
    readonly end: number;
    readonly weight: number;
  };
};

/** One that belongs to another program, such as LM Studio. He only ever reads it, and never deletes it. */
export type TheirModel = AnyModel & {
  /** The whole path. */
  readonly at: string;
  readonly bytes: number;
  readonly contextTokens?: number;
};

/** Requests go out in the format of `chat-completions.ts`, which also keeps them away from a proxy. */
export type StartServer = (
  options: Parameters<typeof startLlamaServer>[0],
) => Promise<Omit<LlamaServer, "request">>;

export type OwnAiOptions = {
  readonly model: OwnModel | TheirModel;
  readonly models: Models;
  /** The computer has too little memory for it right now, or something else is wrong. */
  readonly onProblem: (why: LlamaServerError["why"]) => void;
  /** For trying things out, that's a made-up one, and it has no file. */
  readonly server?: {
    readonly file?: ModelFile | undefined;
    readonly start: StartServer;
  };
  /** How often it looks whether other programs need its memory. For trying things out, that can be sooner. */
  readonly memory?: { readonly lookMs: number; readonly isShort: () => Promise<boolean> };
};

// It has several gigabytes in memory, and other programs want some, too. So after a break it ends, and the next press starts it again while
// the person is still talking. A slow computer needs longer for that, so there it only ends after a long one. But if the computer runs short
// of memory, it ends right after the conversation.
const breakMs = 15 * 60_000;
const longBreakMs = 4 * 60 * 60_000;
const quickStartMs = 3_000;
/** Longer than anybody is silent in a conversation. */
const lookMs = 60_000;
/**
 * That's room for a home with everything: 400 things with names, all services, and 60 questions (about 30,000). Our models only need 300 MB
 * more for it than for half as much, because most of their layers only look back a little.
 */
const mostTokens = 32_768;
/** Nobody knows how much memory somebody else's needs for that, so it gets as much as in Ollama. */
const tokensForTheirs = 16_384;
/** A sign with this weight never comes. */
const never = -100;
/** Whatever takes longer than this is worth keeping. */
const slowReadMs = 1_000;
/** The large model writes a gigabyte. */
const keepMs = 30_000;

/**
 * What the server has read of the instructions and the tools. Reading them takes up to half a minute, but loading this file only a moment.
 * Nothing that anybody has said is in there. Some Booplers may use other services than the rest, and then they have a file of their own.
 */
const readFileFor = ({ instructions, tools }: OneRequest) => {
  const all = JSON.stringify([instructions, tools]);
  return `read-${new Bun.CryptoHasher("sha256").update(all).digest("hex").slice(0, 16)}.bin`;
};
/** From before 29 December 2026. In some of them is also what somebody has said. */
const oldReadFile = "read.bin";
const isReadFile = (name: string) => /^read\b.*\.bin$/.test(name);
/** The large model writes a gigabyte each time, and after every change at home, it's a new one. So whatever nobody needs any more goes. */
const readFiles = { most: 3, forMs: 7 * 24 * 60 * 60_000 } as const;
/** One folder for each of theirs, because nothing of ours belongs into the folder of another program. */
const folderFor = ({ at, bytes }: TheirModel) =>
  `theirs/${new Bun.CryptoHasher("sha256").update(`${at} ${bytes}`).digest("hex").slice(0, 16)}`;

type Server = Pick<LlamaServer, "key" | "url">;
/** The numbers of all the pieces in a text. */
const tokenize = async ({ key, url }: Server, content: string): Promise<readonly number[]> => {
  const answer = await fetch(`${url}/tokenize`, {
    ...past(url),
    method: "POST",
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: JSON.stringify({ content, parse_special: true }),
    signal: AbortSignal.timeout(keepMs),
  });
  return ((await answer.json()) as { tokens?: number[] }).tokens ?? [];
};

/** False if the server isn't there any more. */
const keep = async (
  action: "save" | "restore",
  { key, url }: Server,
  filename: string,
): Promise<boolean> => {
  const answer = await fetch(`${url}/slots/0?action=${action}`, {
    ...past(url),
    method: "POST",
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: JSON.stringify({ filename }),
    signal: AbortSignal.timeout(keepMs),
  }).catch(() => undefined);
  // Without a file, or with one from another version, it says no and reads everything again.
  return answer !== undefined;
};

type Weight = readonly [sign: number, weight: number];
const toolsIn = (messages: readonly TextMessage[]) =>
  messages.flatMap((message) => (message.role === "tool" ? [message] : []));
/** A tool wants a yes, and what somebody says next can still be one. */
const isAsking = (messages: readonly TextMessage[]) => {
  const said = messages.flatMap(({ role }, at) => (role === "user" ? [at] : []));
  const used = toolsIn(messages.slice(said.at(-1 - questionTurns) ?? 0));
  const at = used.findLastIndex(({ wantsYes }) => wantsYes);
  return at >= 0 && !used.slice(at + 1).some(({ name }) => name === used[at]!.name);
};
/**
 * Here, the model knows by itself whether it needs a tool. With the weight, it used the same one again and again after a change. And in 4 of 20
 * conversations, it deleted an appointment when somebody answered "Shall I?" with "What's the capital of France?".
 */
const isSure = ({ messages, tools }: OneRequest) => {
  if (isAsking(messages)) return true;
  const used = toolsIn(messages.slice(messages.findLastIndex(({ role }) => role === "user")));
  const last = used.at(-1);
  if (!last) return false;
  // Whoever has looked something up may have to do something with it now. But after the second time, the weight only makes it go on looking.
  return used.length > 1 || tools.find(({ name }) => name === last.name)?.effect !== "read";
};

type Answer = ReturnType<AskOnce>;
/** The first answer, or the other one if the first has no words and wants no tool. */
async function* orElse(first: Answer, other: () => Answer | undefined): Answer {
  try {
    const { done, value } = await first.next();
    if (!done) {
      yield value;
      return yield* first;
    }
    const instead = value.length === 0 ? other() : undefined;
    return instead ? yield* instead : value;
  } finally {
    // Whoever stops listening after the first word also ends the request.
    await first.return([]);
  }
}

export const openOwnAi = ({
  model,
  models,
  onProblem,
  server: { file: program, start } = { file: llamaServerFor(), start: startLlamaServer },
  memory = { lookMs, isShort: isShortOfMemory },
}: OwnAiOptions) => {
  const own = "file" in model ? model : undefined;
  const theirs = "at" in model ? model : undefined;
  /** What he has to get for it. Of somebody else's, that's only the server. */
  const files = [...(program ? [program] : []), ...(own ? [own.file] : [])];
  const path = own ? models.at(own.file) : theirs!.at;
  const folder = own ? dirname(own.file.path) : folderFor(theirs!);
  const contextTokens = own
    ? mostTokens
    : Math.min(theirs!.contextTokens ?? tokensForTheirs, tokensForTheirs);
  let tool = own?.tool;
  let server: ReturnType<StartServer> | undefined;
  let stopping: Promise<unknown> | undefined;
  let startMs = 0;
  /** Which beginning the server has in its memory. */
  let inside = "";
  let resting: Timer | undefined;

  const begin = async () => {
    // Nobody has room for two of them.
    await stopping;
    await mkdir(models.at({ path: folder }), { recursive: true });
    await rm(models.at({ path: join(folder, oldReadFile) }), { force: true });
    const from = performance.now();
    const one = await start({
      program: program ? llamaServerIn(models.at(program)) : "llama-server",
      args: [
        "--model",
        path,
        "--ctx-size",
        String(contextTokens),
        // One answer after the other. With more places, it would read everything once for each of them.
        "--parallel",
        "1",
        "--slot-save-path",
        models.at({ path: folder }),
        // A person waits for the first word.
        "--reasoning",
        "off",
        // To go back to an earlier word, it needs a copy from there, and with the large model each one takes 200 MB. By default, it keeps
        // 32 of them. Four are enough: three from the last question, and one from before.
        "--ctx-checkpoints",
        "4",
        // It would also keep whole conversations, up to 8 GB of them.
        "--cache-ram",
        "0",
      ],
    });
    // Its signs are in the model, so only the server can tell.
    if (theirs) tool = await signsOf((text) => tokenize(one, text)).catch(() => undefined);
    inside = "";
    startMs = performance.now() - from;
    return one;
  };

  const load = async (one: Parameters<typeof keep>[1], file: string) => {
    const read = { path: join(folder, file) };
    // If it crashed over that file, it would do so every time.
    if (!(await keep("restore", one, file))) await rm(models.at(read), { force: true });
    const now = new Date();
    await utimes(models.at(read), now, now).catch(() => undefined);
  };
  const forgetRead = async ({ forMs, most }: { readonly forMs: number; readonly most: number }) => {
    const names = await readdir(models.at({ path: folder })).catch(() => []);
    const all = await Promise.all(
      names.filter(isReadFile).map(async (name) => {
        const read = { path: join(folder, name) };
        const usedAt = await stat(models.at(read)).then(
          ({ mtimeMs }) => mtimeMs,
          () => 0,
        );
        return { ...read, usedAt };
      }),
    );
    const old = all
      .toSorted((one, other) => other.usedAt - one.usedAt)
      .filter(({ usedAt }, index) => index >= most || usedAt < Date.now() - forMs);
    // Not with `models.remove()`, because that waits until a download is over, and somebody waits for an answer here.
    await Promise.all(old.map((one) => rm(models.at(one), { force: true })));
  };

  /** If it has ended or crashed, the next question starts it again. */
  const running = () => {
    if (server) return server;
    const its = begin();
    server = its;
    const forget = () => {
      if (server === its) server = undefined;
    };
    its.then(
      ({ ended }) => ended.then(forget),
      (error: unknown) => {
        forget();
        onProblem(error instanceof LlamaServerError ? error.why : "failed");
      },
    );
    return its;
  };

  const stop = async () => {
    wake();
    const its = server;
    server = undefined;
    if (its) stopping = its.then((one) => one.stop()).catch(() => undefined);
    await stopping;
  };

  const wake = () => {
    clearInterval(resting);
    resting = undefined;
  };
  const rest = () => {
    wake();
    const from = performance.now();
    const most = startMs < quickStartMs ? breakMs : longBreakMs;
    const mine = setInterval(async () => {
      const isOver = performance.now() - from > most || (await memory.isShort());
      // Somebody may have pressed him meanwhile.
      if (isOver && resting === mine) await stop();
    }, memory.lookMs);
    resting = mine;
  };

  const ready = () =>
    running().catch(() => {
      throw new ConversationError("provider-unavailable", "the local AI didn't start");
    });
  const weightsFor = (request: OneRequest): readonly Weight[] => {
    if (!tool) return [];
    const { end, sign, weight } = tool;
    if (request.isLast) return [[sign, never]];
    if (isSure(request)) return [];
    return [
      [sign, weight],
      [end, weight],
    ];
  };
  const askAlone: AskOnce = async function* (request) {
    wake();
    try {
      const its = await ready();
      const isBeginning = request.isOnlyRead && request.messages.length === 0;
      const file = readFileFor(request);
      // In a long conversation, it loses its copy of the beginning, and another Boopler can have another one.
      if (isBeginning) {
        inside = "";
        await load(its, file);
      } else if (file !== inside) {
        for await (const _ of askAlone({ ...request, messages: [], isOnlyRead: true }));
        wake();
      }
      const from = performance.now();
      const answer = (weights: readonly Weight[]) =>
        chatCompletions({
          url: `${its.url}/v1`,
          key: its.key,
          model: model.name,
          extra: { logit_bias: weights },
        })(request);
      const weights = weightsFor(request);
      // With the weights, it sometimes ends its answer before it has said a word.
      const canTryAgain = weights.length > 0 && !request.isOnlyRead && !request.isLast;
      const calls = yield* orElse(answer(weights), () => (canTryAgain ? answer([]) : undefined));
      if (isBeginning) inside = file;
      if (isBeginning && performance.now() - from > slowReadMs) {
        await keep("save", its, file);
        await forgetRead(readFiles);
      }
      return calls;
    } finally {
      rest();
    }
  };

  let last: Promise<unknown> = Promise.resolve();
  /**
   * One after the other, and saving belongs to reading. The server saves whatever it has read last. If somebody presses him in between, that's
   * what they talked about before, and it would stay on the disk even after they've cleared it.
   */
  const askOnce: AskOnce = async function* (request) {
    request.signal.throwIfAborted();
    const { promise: isDone, resolve: finish } = Promise.withResolvers<void>();
    const before = last;
    last = before.then(() => isDone);
    try {
      await Promise.race([before, given(request.signal)]);
      return yield* askAlone(request);
    } finally {
      finish();
    }
  };

  return {
    model,
    bytes: files.reduce((sum, { bytes }) => sum + bytes, 0),
    isHere: async () =>
      (await models.have(files)) &&
      (own !== undefined || (await stat(path).catch(() => undefined))?.size === theirs!.bytes),
    fetch: (options: {
      readonly onProgress: (progress: Progress) => void;
      readonly signal: AbortSignal;
    }) => models.fetch(files, options),
    /** The small program stays, because hearing needs it, too. And what belongs to another program stays in any case. */
    remove: async () => {
      await stop();
      await forgetRead({ forMs: 0, most: 0 });
      if (own) await models.remove([own.file]);
      else await rm(models.at({ path: folder }), { recursive: true, force: true });
    },
    textAi: (): TextAi =>
      createTextAi({
        askOnce: withRoom(withReminder(askOnce, model.isSmall), contextTokens),
        check: ready,
        reads: "ahead",
        isSmall: model.isSmall,
      }),
    stop,
  };
};

export type OwnAi = ReturnType<typeof openOwnAi>;
