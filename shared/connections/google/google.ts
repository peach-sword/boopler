import type { FetchLike } from "@modelcontextprotocol/client";

import { holdKeys } from "../held-keys.ts";
import type { Allowed, Held, Hidden, Reply } from "../may-read.ts";
import {
  SignInNeeded,
  type Ability,
  type Answer,
  type HasYes,
  type Talk,
  type OpenService,
} from "../service.ts";
import { SignInError, type Keys } from "../sign-in.ts";

// From 1 February 2027, an AI may only use Google's own servers for AIs. They speak MCP, but each request
// stands for itself, and the person's yes to one comes with the next:
// https://developers.google.com/workspace/guides/mcp-elicitation
export const googleAt = {
  page: "https://accounts.google.com/o/oauth2/v2/auth",
  keys: "https://oauth2.googleapis.com/token",
  end: "https://oauth2.googleapis.com/revoke",
  calendar: "https://calendarmcp.googleapis.com/mcp/v1",
  mail: "https://gmailmcp.googleapis.com/mcp/v1",
};
export type GoogleAt = typeof googleAt;

const version = "2026-07-28";
const about = {
  "io.modelcontextprotocol/protocolVersion": version,
  // Google says this name when it asks somebody for a yes.
  "io.modelcontextprotocol/clientInfo": { name: "Boopler", version: "1.0.0" },
  "io.modelcontextprotocol/clientCapabilities": { elicitation: { form: {} } },
};

/** Google said no, in words for the AI. */
export class GoogleError extends Error {}
/** Google doesn't take our own app, or our project doesn't have this service. Only we can change that there. */
export class SwitchedOff extends GoogleError {}
/** Google wants a yes from the person first, and nothing has happened yet. */
export class WantsYes extends Error implements Hidden {
  readonly held: readonly Held[];
  constructor(
    message: string,
    readonly canStay: boolean,
    held: Held,
  ) {
    super(message);
    this.held = [held];
  }
}

export type Ask = (
  tool: string,
  args: Readonly<Record<string, unknown>>,
  // With `allowed`, the person has said yes.
  options?: { readonly signal?: AbortSignal | undefined } & Reply,
) => Promise<Readonly<Record<string, unknown>>>;

/** What he can do with one of Google's services. */
export type Skills = {
  readonly abilities: readonly Ability[];
  readonly abilitiesNow?: () => readonly Ability[];
  readonly call: (
    name: string,
    args: Readonly<Record<string, unknown>>,
    signal: AbortSignal,
    hasYes?: HasYes,
    talk?: Talk,
  ) => Promise<Answer>;
  // A request that only works once everything is right.
  readonly look: () => Promise<unknown>;
  // Whose account it is, if the sign-in doesn't say that.
  readonly account?: () => Promise<string | undefined>;
};

// What Google wants to know from the person, and which answers it takes.
type Asked = {
  readonly message?: string;
  readonly requestedSchema?: {
    readonly properties?: Readonly<Record<string, { readonly enum?: readonly string[] }>>;
  };
};
type Problem = {
  readonly message?: string;
  readonly status?: string;
  readonly details?: readonly { readonly reason?: string }[];
};
type Result = {
  readonly resultType?: string;
  readonly isError?: boolean;
  readonly content?: readonly { readonly text?: string }[];
  readonly structuredContent?: Readonly<Record<string, unknown>>;
  readonly requestState?: string;
  readonly inputRequests?: Readonly<Record<string, { readonly params?: Asked }>>;
  readonly _meta?: Readonly<Record<string, unknown>>;
};

const errorFor = ({ message, status, details = [] }: Problem) => {
  const reasons = [status, ...details.map(({ reason }) => reason)];
  if (reasons.includes("ACCESS_TOKEN_SCOPE_INSUFFICIENT"))
    return new SignInError("incomplete", "somebody left out a permission");
  if (reasons.includes("SERVICE_DISABLED"))
    return new SwitchedOff("Google doesn't let Boopler in.");
  return new GoogleError(message ?? "Google couldn't do that.");
};

/** Google answers with JSON, or with the same as an event. */
const resultOf = async (answer: Response): Promise<Result> => {
  const text = await answer.text();
  const isEvent = answer.headers.get("content-type")?.startsWith("text/event-stream");
  const line = isEvent ? text.split("\n").findLast((one) => one.startsWith("data:")) : undefined;
  const said = (() => {
    try {
      return JSON.parse(line?.slice(5) ?? text) as { result?: Result; error?: Problem };
    } catch {
      return {};
    }
  })();
  if (!said.result) throw errorFor(said.error ?? { message: `Google answered ${answer.status}.` });
  return said.result;
};

/** What Google wants to know about a request. The yes to it only works for exactly this one, and for 7 days. */
const wantsYes = (request: string, { inputRequests, requestState }: Result) => {
  const [question = "", { params } = {}] = Object.entries(inputRequests ?? {})[0] ?? [];
  // Google keeps this one for 90 days, for everything that this tool of Google's does.
  const always = "ALLOW_TOOL_ALWAYS";
  const choices = params?.requestedSchema?.properties?.[question]?.enum ?? [];
  const canStay = choices.includes(always);
  const answerWith = (allowed: Allowed) => {
    const choice = canStay && allowed === "from now on" ? always : "ALLOW_ONCE";
    const yes = { action: "accept", content: { [question]: choice } };
    return { requestState, inputResponses: { [question]: yes } };
  };
  return new WantsYes(params?.message ?? "", canStay, { request, with: answerWith });
};

/** One of Google's services, with the keys that somebody gave our app. */
export const openGoogle = ({
  at,
  keys,
  keep,
  fetch,
  callMs = 30_000,
  skills,
}: {
  readonly at: string;
  readonly keys: Keys | undefined;
  readonly keep: (keys: Keys) => Promise<void>;
  readonly fetch: FetchLike;
  readonly callMs?: number;
  readonly skills: (ask: Ask) => Skills;
}): OpenService => {
  let isThere = true;
  const reach: FetchLike = async (to, init) => {
    try {
      const answer = await fetch(to, { ...init, keepalive: false });
      isThere = true;
      return answer;
    } catch (error) {
      if (!init?.signal?.aborted) isThere = false;
      throw error;
    }
  };
  // With `invalid_client`, `deleted_client` and so on, something is wrong with our app and not with somebody's
  // sign-in. A new one wouldn't help then.
  const reachKeys: FetchLike = async (to, init) => {
    const answer = await reach(to, init);
    const said = answer.ok ? "" : await answer.clone().text();
    if (/"error":\s*"\w+_client"/.test(said))
      throw new SwitchedOff("Google doesn't let Boopler in.");
    return answer;
  };
  const held = holdKeys(keys, { keep, fetch: reachKeys });

  const send = async (
    params: { readonly name: string } & Readonly<Record<string, unknown>>,
    signal: AbortSignal,
  ) => {
    const post = async () => {
      const access = await held.access();
      if (!access) throw new SignInNeeded(undefined, undefined);
      return reach(at, {
        method: "POST",
        headers: {
          authorization: `Bearer ${access}`,
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          // Google refuses every request in which these don't say the same as the body.
          "mcp-protocol-version": version,
          "mcp-method": "tools/call",
          "mcp-name": params.name,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { ...params, _meta: about },
        }),
        redirect: "error",
        signal,
      });
    };
    let answer = await post();
    if (answer.status === 401 && (await held.renewed())) answer = await post();
    if (answer.status === 401) throw new SignInError("signed-out", "Google refused the key");
    return resultOf(answer);
  };

  const ask: Ask = async (name, args, { signal, allowed, held: asked, seen } = {}) => {
    const limit = AbortSignal.timeout(callMs);
    const both = signal ? AbortSignal.any([signal, limit]) : limit;
    const call = { name, arguments: args };
    const request = JSON.stringify(call);
    const known = seen?.get(request);
    if (known) return known;
    const before = allowed && asked?.find((one) => one.request === request);
    let result = await send({ ...call, ...before?.with(allowed!) }, both);
    if (result.resultType === "input_required") {
      const wants = wantsYes(request, result);
      // It has asked about something else now, or only after their answer.
      if (!allowed || asked) throw wants;
      result = await send({ ...call, ...wants.held[0]!.with(allowed) }, both);
    }
    const { _meta: more, content = [], isError, resultType, structuredContent } = result;
    const words = content.map(({ text = "" }) => text).join("\n");
    if (isError || resultType === "input_required")
      throw errorFor({
        message: words || "Google didn't allow that.",
        ...(more?.["google.com/error"] as Problem | undefined),
      });
    const found = structuredContent ?? (JSON.parse(words || "{}") as Record<string, unknown>);
    // They may have to say yes to more before he can answer them.
    if (before) seen?.set(request, found);
    return found;
  };

  const { abilities, abilitiesNow, account, call, look } = skills(ask);
  return {
    name: async () => undefined,
    abilities: async () => {
      // An office can want a yes for this, too. Then he's in already.
      await look().catch((error: unknown) => {
        if (!(error instanceof WantsYes)) throw error;
      });
      return abilitiesNow?.() ?? abilities;
    },
    call,
    // Every request counts for all of our customers together, so he doesn't ask before each conversation.
    fixed: abilities,
    ...(abilitiesNow ? { abilitiesNow } : {}),
    // Google's key for renewals stays the same.
    renewed: held.renewed,
    account: account ?? (async () => held.keys()?.account),
    keys: held.keys,
    use: held.use,
    isThere: () => isThere,
    close: async () => undefined,
  };
};
