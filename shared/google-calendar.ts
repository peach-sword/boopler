import {
  contentOf,
  type CalendarTool,
  type CalendarTransport,
  type ProviderChallenge,
  type ToolResult,
  type TransportReply,
} from "./calendar.ts";
import { googleEndpoints, type GoogleEndpoints, type GoogleSession } from "./google-account.ts";
import { objectOf, type JsonObject } from "./mcp-client.ts";

const protocolVersion = "2026-07-28";
const maxResponseBytes = 1024 * 1024;
const maxChallenges = 3;
const invalidRequestCodes = new Set([-32600, -32601, -32602]);
const unsupportedChallengeCode = -32021;
const refusedStatuses = new Set(["PERMISSION_DENIED", "UNAUTHENTICATED", "INVALID_ARGUMENT"]);
const refusedReasons = new Set(["UserDeniedAction", "AdminPolicyBlock"]);

// These happen before a connection exists, so Google got nothing of the call.
const neverSentCodes = new Set([
  "ECONNREFUSED",
  "ENOTFOUND",
  "EAI_AGAIN",
  "ENETUNREACH",
  "EHOSTUNREACH",
]);

type Token = (signal: AbortSignal, rejected?: string) => Promise<string | undefined>;

const readBounded = async (response: Response) => {
  if (!response.body) throw new Error("Empty Calendar answer");
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.byteLength;
    if (size > maxResponseBytes) throw new Error("Calendar answer too large");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
};

const messageFor = (body: string, sse: boolean, id: number) => {
  if (!sse) return objectOf(JSON.parse(body));
  for (const event of body.split(/\r?\n\r?\n/)) {
    const data = event
      .split(/\r?\n/)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trimStart())
      .join("\n");
    if (!data) continue;
    const message = objectOf(JSON.parse(data));
    if (message?.id === id) return message;
  }
  return undefined;
};

type Answer =
  | { readonly kind: "result"; readonly result: JsonObject }
  | { readonly kind: "refused"; readonly reason: string }
  | { readonly kind: "blocked" };

const createRequester = (endpoint: string, token: Token) => {
  let id = 0;
  const send = (bearer: string, requestId: number, params: JsonObject, signal: AbortSignal) =>
    fetch(endpoint, {
      method: "POST",
      redirect: "error",
      signal,
      headers: {
        authorization: `Bearer ${bearer}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": protocolVersion,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: requestId,
        method: "tools/call",
        params: {
          ...params,
          _meta: {
            "io.modelcontextprotocol/protocolVersion": protocolVersion,
            "io.modelcontextprotocol/clientInfo": { name: "Butler", version: "2" },
            "io.modelcontextprotocol/clientCapabilities": { elicitation: { form: {} } },
          },
        },
      }),
    });

  const post = (...call: Parameters<typeof send>) =>
    send(...call).catch((error: unknown) => {
      if (neverSentCodes.has(String(objectOf(error)?.code))) return undefined;
      throw error;
    });

  // A refusal means the provider rejected the call before running it, or never
  // got it. Anything unclear throws, so the caller treats a write as unresolved.
  return async (params: JsonObject, signal: AbortSignal): Promise<Answer> => {
    const requestId = ++id;
    const bearer = await token(signal);
    if (!bearer || signal.aborted) return { kind: "refused", reason: "not-connected" };
    let response = await post(bearer, requestId, params, signal);
    if (!response) return { kind: "refused", reason: "not-sent" };
    if (response.status === 401) {
      await response.body?.cancel();
      const renewed = await token(signal, bearer);
      if (!renewed || renewed === bearer || signal.aborted)
        return { kind: "refused", reason: "not-connected" };
      response = await post(renewed, requestId, params, signal);
      if (!response) return { kind: "refused", reason: "not-sent" };
    }
    const { status } = response;
    if (status >= 400 && status < 500 && status !== 408) {
      await response.body?.cancel();
      return { kind: "refused", reason: String(status) };
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`Calendar answered ${status}`);
    }
    const sse = (response.headers.get("content-type") ?? "").includes("text/event-stream");
    const message = messageFor(await readBounded(response), sse, requestId);
    if (message?.jsonrpc !== "2.0" || message.id !== requestId)
      throw new Error("Malformed Calendar answer");
    const code = objectOf(message.error)?.code;
    if (code === unsupportedChallengeCode) return { kind: "blocked" };
    if (typeof code === "number" && invalidRequestCodes.has(code))
      return { kind: "refused", reason: String(code) };
    const result = objectOf(message.result);
    if (message.error || !result) throw new Error("Calendar call failed");
    return { kind: "result", result };
  };
};

const definiteRefusal = (result: JsonObject) => {
  if (result.isError !== true) return undefined;
  const { _meta: meta } = result;
  const error = objectOf(objectOf(meta)?.["google.com/error"]);
  const reason = (Array.isArray(error?.details) ? error.details : [])
    .map((detail) => objectOf(detail)?.reason)
    .find((value) => typeof value === "string" && refusedReasons.has(value));
  if (typeof reason === "string") return reason;
  const status = error?.status;
  return typeof status === "string" && refusedStatuses.has(status) ? status : undefined;
};

type Elicitation = { readonly key: string; readonly field: string; readonly message: string };

const elicitationOf = (result: JsonObject): Elicitation | undefined => {
  const requests = Object.entries(objectOf(result.inputRequests) ?? {});
  if (requests.length !== 1) return undefined;
  const [key, raw] = requests[0]!;
  const request = objectOf(raw);
  const params = objectOf(request?.params);
  const fields = Object.entries(objectOf(objectOf(params?.requestedSchema)?.properties) ?? {});
  if (request?.method !== "elicitation/create" || params?.mode !== "form" || fields.length !== 1)
    return undefined;
  const [field, schema] = fields[0]!;
  const choices = objectOf(schema)?.enum;
  if (!Array.isArray(choices) || !choices.includes("ALLOW_ONCE")) return undefined;
  return { key, field, message: typeof params.message === "string" ? params.message : "" };
};

const spokenPrompt = (message: string) =>
  message
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[*_`#>]+/g, "")
    .replace(/[\p{Cc}\p{Extended_Pictographic}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 300);

export const createGoogleCalendarTransport = (
  session: GoogleSession,
  endpoints: GoogleEndpoints = googleEndpoints,
): CalendarTransport => {
  const request = createRequester(endpoints.calendar, async (signal, rejected) => {
    const token = await session.accessToken(signal, rejected);
    return token.kind === "token" ? token.value : undefined;
  });

  const replyTo = (answer: Answer, call: JsonObject, challenges: number): TransportReply => {
    if (answer.kind !== "result") return answer;
    const { result } = answer;
    if (result.resultType === "input_required") return challenge(result, call, challenges);
    const refusal = definiteRefusal(result);
    if (refusal) return { kind: "refused", reason: refusal };
    return { kind: "result", result: result as ToolResult };
  };

  const challenge = (
    result: JsonObject,
    call: JsonObject,
    challenges: number,
  ): ProviderChallenge | { readonly kind: "blocked" } => {
    const elicitation = elicitationOf(result);
    const state = result.requestState;
    if (!elicitation || typeof state !== "string" || challenges >= maxChallenges)
      return { kind: "blocked" };
    let pending = true;
    return {
      kind: "challenge",
      prompt: `Google Calendar asks: ${spokenPrompt(elicitation.message)}.`,
      // Google runs nothing until this exact call returns with an answer, so
      // dropping the request state declines it.
      cancel: () => {
        pending = false;
      },
      respond: async (answer, signal) => {
        if (!pending || answer !== "yes") return { kind: "refused", reason: "not-authorized" };
        pending = false;
        const replay = {
          ...call,
          requestState: state,
          inputResponses: {
            [elicitation.key]: {
              action: "accept",
              content: { [elicitation.field]: "ALLOW_ONCE" },
            },
          },
        };
        return replyTo(await request(replay, signal), call, challenges + 1);
      },
    };
  };

  return {
    account: session.account,
    call: async (tool: CalendarTool, args, signal) => {
      const call = { name: tool, arguments: args };
      return replyTo(await request(call, signal), call, 0);
    },
  };
};

export const checkOwnCalendar = async (
  accessToken: string,
  calendarId: string,
  endpoints: GoogleEndpoints = googleEndpoints,
) => {
  if (calendarId.toLowerCase() === "primary" || calendarId.trim() !== calendarId || !calendarId)
    throw new Error("--calendar-id must be the calendar's own ID from its settings, not primary");
  const request = createRequester(endpoints.calendar, async (_signal, rejected) =>
    rejected ? undefined : accessToken,
  );
  const answer = await request(
    { name: "list_events", arguments: { calendarId, pageSize: 1 } },
    AbortSignal.timeout(15_000),
  );
  const result = answer.kind === "result" && !answer.result.isError ? answer.result : undefined;
  if (contentOf((result ?? {}) as ToolResult)?.accessRole !== "owner")
    throw new Error("This Google account doesn't own that calendar, so nothing is saved");
};
