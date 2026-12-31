import { createHash } from "node:crypto";

import type { CalendarTool, ProviderChallenge, TransportReply } from "./calendar.ts";
import type { CalendarFixture } from "./calendar-fixture.ts";
import { calendarScope, type GoogleEndpoints } from "./google-account.ts";
import { objectOf } from "./mcp-client.ts";

export type WireBehavior =
  | "ok"
  | "sse"
  | "expired-token"
  | "forbidden"
  | "policy-block"
  | "server-error"
  | "apply-then-server-error"
  | "unknown-form";

const idToken = (claims: Record<string, unknown>) =>
  ["{}", JSON.stringify(claims), "signature"]
    .map((part) => Buffer.from(part).toString("base64url"))
    .join(".");

const policyBlock = {
  resultType: "complete",
  isError: true,
  content: [{ type: "text", text: "Blocked by an administrator." }],
  _meta: {
    "google.com/error": {
      code: 403,
      status: "PERMISSION_DENIED",
      details: [{ reason: "AdminPolicyBlock", domain: "mcp.googleapis.com" }],
    },
  },
};

// A local stand-in for Google's sign-in and hosted Calendar MCP endpoints.
export const startGoogleFixture = (
  calendar: CalendarFixture,
  owner: { readonly email: string; readonly calendarId: string },
) => {
  const client = { clientId: "fixture-client", clientSecret: "fixture-client-secret" };
  const refreshToken = "fixture-refresh-token";
  const codes = new Map<string, { challenge: string; nonce: string; redirectUri: string }>();
  const confirmations = new Map<string, { call: string; challenge: ProviderChallenge }>();
  const queued: WireBehavior[] = [];
  const problems: string[] = [];
  let accessToken = "";
  let issued = 0;
  let grantedScope = `openid email ${calendarScope}`;
  let revoked = false;
  let refreshes = 0;
  let revocations = 0;
  let requests = 0;

  const issue = () => {
    issued += 1;
    accessToken = `fixture-access-token-${issued}`;
    return accessToken;
  };

  const token = async (request: Request) => {
    const form = new URLSearchParams(await request.text());
    if (
      form.get("client_id") !== client.clientId ||
      form.get("client_secret") !== client.clientSecret
    )
      return Response.json({ error: "invalid_client" }, { status: 401 });
    if (form.get("grant_type") === "refresh_token") {
      refreshes += 1;
      if (revoked || form.get("refresh_token") !== refreshToken)
        return Response.json({ error: "invalid_grant" }, { status: 400 });
      return Response.json({ access_token: issue(), expires_in: 3600, scope: grantedScope });
    }
    const code = codes.get(form.get("code") ?? "");
    codes.delete(form.get("code") ?? "");
    const verifier = createHash("sha256")
      .update(form.get("code_verifier") ?? "")
      .digest("base64url");
    if (!code || code.challenge !== verifier || code.redirectUri !== form.get("redirect_uri"))
      return Response.json({ error: "invalid_grant" }, { status: 400 });
    return Response.json({
      access_token: issue(),
      refresh_token: refreshToken,
      expires_in: 3600,
      scope: grantedScope,
      id_token: idToken({
        iss: "https://accounts.google.com",
        aud: client.clientId,
        nonce: code.nonce,
        exp: Math.floor(Date.now() / 1000) + 600,
        email: owner.email,
        email_verified: true,
      }),
    });
  };

  const wire = (reply: TransportReply, call: string): Record<string, unknown> => {
    if (reply.kind === "result") return { result: { resultType: "complete", ...reply.result } };
    if (reply.kind === "refused") return { result: policyBlock };
    if (reply.kind === "blocked")
      return { error: { code: -32021, message: "This client does not support confirmation." } };
    const requestState = crypto.randomUUID();
    confirmations.set(requestState, { call, challenge: reply });
    return {
      result: {
        resultType: "input_required",
        requestState,
        inputRequests: {
          approval_choice: {
            method: "elicitation/create",
            params: {
              mode: "form",
              message: "**Fixture event**  \n🟢 No calendar conflicts",
              requestedSchema: {
                type: "object",
                required: ["approval_choice"],
                properties: {
                  approval_choice: {
                    type: "string",
                    enum: ["ALLOW_ONCE", "ALLOW_TOOL_ALWAYS", "DENY_ONCE"],
                  },
                },
              },
            },
          },
        },
      },
    };
  };

  const mcp = async (request: Request) => {
    requests += 1;
    const behavior = queued.shift() ?? "ok";
    if (behavior === "expired-token") accessToken = "";
    const authorization = request.headers.get("authorization");
    if (revoked || !accessToken || authorization !== `Bearer ${accessToken}`)
      return new Response(null, { status: 401 });
    if (behavior === "forbidden") return new Response(null, { status: 403 });
    if (behavior === "server-error") return new Response(null, { status: 503 });
    const message = (await request.json()) as {
      id: number;
      params: Record<string, unknown> & {
        name: CalendarTool;
        arguments: Record<string, unknown>;
      };
    };
    const { params } = message;
    const { _meta: rawMeta } = params;
    const meta = objectOf(rawMeta);
    if (request.headers.get("mcp-protocol-version") !== "2026-07-28")
      problems.push("protocol version header");
    if (
      !objectOf(objectOf(meta?.["io.modelcontextprotocol/clientCapabilities"])?.elicitation)?.form
    )
      problems.push("form confirmation capability");
    const call = JSON.stringify([params.name, params.arguments]);
    const answer = (body: Record<string, unknown>) => {
      const payload = JSON.stringify({ jsonrpc: "2.0", id: message.id, ...body });
      return behavior === "sse"
        ? new Response(`event: message\ndata: ${payload}\n\n`, {
            headers: { "content-type": "text/event-stream" },
          })
        : new Response(payload, { headers: { "content-type": "application/json" } });
    };
    if (behavior === "policy-block") return answer({ result: policyBlock });
    if (behavior === "unknown-form")
      return answer({
        result: {
          resultType: "input_required",
          requestState: "state",
          inputRequests: { other: { method: "elicitation/create", params: { mode: "url" } } },
        },
      });
    if (typeof params.requestState === "string") {
      const waiting = confirmations.get(params.requestState);
      confirmations.delete(params.requestState);
      const choice = objectOf(objectOf(params.inputResponses)?.approval_choice);
      if (
        !waiting ||
        waiting.call !== call ||
        choice?.action !== "accept" ||
        objectOf(choice.content)?.approval_choice !== "ALLOW_ONCE"
      )
        return answer({ result: policyBlock });
      return answer(wire(await waiting.challenge.respond("yes", request.signal), call));
    }
    const reply = await calendar.transport.call(params.name, params.arguments, request.signal);
    if (behavior === "apply-then-server-error") return new Response(null, { status: 500 });
    if (params.name === "list_events" && reply.kind === "result") {
      const accessRole = params.arguments.calendarId === owner.calendarId ? "owner" : "reader";
      const structuredContent = { ...objectOf(reply.result.structuredContent), accessRole };
      return answer(wire({ kind: "result", result: { structuredContent } }, call));
    }
    return answer(wire(reply, call));
  };

  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 30,
    fetch: async (request) => {
      const url = new URL(request.url);
      if (url.pathname === "/authorize") {
        const query = url.searchParams;
        const code = crypto.randomUUID();
        const redirectUri = query.get("redirect_uri") ?? "";
        codes.set(code, {
          challenge: query.get("code_challenge") ?? "",
          nonce: query.get("nonce") ?? "",
          redirectUri,
        });
        return Response.redirect(`${redirectUri}/?state=${query.get("state")}&code=${code}`, 302);
      }
      if (url.pathname === "/token") return token(request);
      if (url.pathname === "/revoke") {
        revocations += 1;
        revoked = true;
        return new Response(null, { status: 200 });
      }
      if (url.pathname === "/mcp") return mcp(request);
      return new Response(null, { status: 404 });
    },
  });
  const base = `http://127.0.0.1:${server.port}`;
  const endpoints: GoogleEndpoints = {
    authorize: `${base}/authorize`,
    token: `${base}/token`,
    revoke: `${base}/revoke`,
    calendar: `${base}/mcp`,
  };

  return {
    client,
    endpoints,
    refreshToken,
    problems,
    refreshes: () => refreshes,
    requests: () => requests,
    revocations: () => revocations,
    next: (...behaviors: WireBehavior[]) => void queued.push(...behaviors),
    grantScope: (scope: string) => {
      grantedScope = scope;
    },
    setRevoked: (value: boolean) => {
      revoked = value;
      if (value) accessToken = "";
    },
    close: () => server.stop(true),
  };
};

export type GoogleFixture = ReturnType<typeof startGoogleFixture>;
