import { createHash, randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { rm } from "node:fs/promises";

import { readPrivateJson, writePrivateJson } from "./private-file.ts";

export const calendarScope = "https://www.googleapis.com/auth/calendar.events";
const requestedScopes = ["openid", "email", calendarScope];

export type GoogleEndpoints = {
  readonly authorize: string;
  readonly token: string;
  readonly revoke: string;
  readonly calendar: string;
};

export const googleEndpoints: GoogleEndpoints = {
  authorize: "https://accounts.google.com/o/oauth2/v2/auth",
  token: "https://oauth2.googleapis.com/token",
  revoke: "https://oauth2.googleapis.com/revoke",
  calendar: "https://calendarmcp.googleapis.com/mcp/v1",
};

export type OAuthClient = { readonly clientId: string; readonly clientSecret: string };

// The refresh token stays in this mode 600 file. Access tokens stay in memory.
export type GoogleLink = OAuthClient & {
  readonly version: 1;
  readonly email: string;
  readonly calendarId: string;
  readonly conversationAccount: string;
  readonly refreshToken: string;
  readonly savedAt: string;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const text = (value: unknown) => (typeof value === "string" && value !== "" ? value : undefined);

export const readOAuthClient = async (path: string): Promise<OAuthClient> => {
  const file = await readPrivateJson(path);
  if (!file) throw new Error(`Google OAuth client file ${path} doesn't exist`);
  const installed = isRecord(file.installed) ? file.installed : undefined;
  const clientId = text(installed?.client_id);
  const clientSecret = text(installed?.client_secret);
  if (!clientId || !clientSecret)
    throw new Error(`${path} is not a Google OAuth client of the type "Desktop app"`);
  return { clientId, clientSecret };
};

export const readGoogleLink = async (path: string): Promise<GoogleLink | undefined> => {
  const file = await readPrivateJson(path);
  if (!file) return undefined;
  const fields = [
    "email",
    "calendarId",
    "conversationAccount",
    "clientId",
    "clientSecret",
    "refreshToken",
    "savedAt",
  ];
  if (file.version !== 1 || fields.some((name) => !text(file[name])))
    throw new Error(`${path} is not a Boopler Google Calendar link; run google-sign-out`);
  return file as GoogleLink;
};

const postForm = (url: string, fields: Readonly<Record<string, string>>, signal: AbortSignal) =>
  fetch(url, {
    method: "POST",
    redirect: "error",
    signal,
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      accept: "application/json",
    },
    body: new URLSearchParams(fields).toString(),
  });

const randomToken = () => randomBytes(32).toString("base64url");

// Google's token endpoint delivers this ID token directly over verified TLS,
// so its claims need checks but no separate signature check (OpenID Connect Core 3.1.3.7).
const emailFrom = (idToken: unknown, clientId: string, nonce: string) => {
  const payload = text(idToken)?.split(".")[1];
  if (!payload) throw new Error("Google sent no account identity, so nothing is saved");
  const claims: unknown = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  if (
    !isRecord(claims) ||
    !["https://accounts.google.com", "accounts.google.com"].includes(String(claims.iss)) ||
    claims.aud !== clientId ||
    claims.nonce !== nonce ||
    typeof claims.exp !== "number" ||
    claims.exp * 1000 < Date.now() ||
    claims.email_verified !== true ||
    !text(claims.email)
  )
    throw new Error("Google's account identity doesn't match this sign-in, so nothing is saved");
  return claims.email as string;
};

const waitForCode = (state: string, timeoutMs: number) => {
  const answer = Promise.withResolvers<string>();
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (request) => {
      const url = new URL(request.url);
      if (url.pathname !== "/" || url.searchParams.get("state") !== state)
        return new Response("not found", { status: 404 });
      const code = url.searchParams.get("code");
      if (code) answer.resolve(code);
      else answer.reject(new Error("Google refused the sign-in, so nothing is saved"));
      return new Response(
        "Boopler received the answer. Close this tab and go back to the terminal.",
        {
          headers: { "content-type": "text/plain; charset=utf-8" },
        },
      );
    },
  });
  const timer = setTimeout(
    () => answer.reject(new Error(`no Google sign-in within ${timeoutMs / 1000} s`)),
    timeoutMs,
  );
  void answer.promise.catch(() => undefined);
  return {
    redirectUri: `http://127.0.0.1:${server.port}`,
    code: answer.promise,
    close: async () => {
      clearTimeout(timer);
      await Promise.race([server.stop(), Bun.sleep(2_000)]);
    },
  };
};

export type GoogleGrant = OAuthClient & {
  readonly email: string;
  readonly refreshToken: string;
  readonly accessToken: string;
};

export const authorizeGoogle = async (options: {
  readonly client: OAuthClient;
  readonly endpoints?: GoogleEndpoints;
  readonly open: (url: string) => void;
  readonly timeoutMs?: number;
}): Promise<GoogleGrant> => {
  const { client, endpoints = googleEndpoints, open, timeoutMs = 300_000 } = options;
  const state = randomToken();
  const nonce = randomToken();
  const verifier = randomToken();
  const callback = waitForCode(state, timeoutMs);
  try {
    const url = new URL(endpoints.authorize);
    const query = {
      client_id: client.clientId,
      redirect_uri: callback.redirectUri,
      response_type: "code",
      scope: requestedScopes.join(" "),
      state,
      nonce,
      code_challenge: createHash("sha256").update(verifier).digest("base64url"),
      code_challenge_method: "S256",
      access_type: "offline",
      prompt: "consent",
    };
    for (const [name, value] of Object.entries(query)) url.searchParams.set(name, value);
    open(url.href);
    const code = await callback.code;
    const response = await postForm(
      endpoints.token,
      {
        grant_type: "authorization_code",
        client_id: client.clientId,
        client_secret: client.clientSecret,
        code,
        code_verifier: verifier,
        redirect_uri: callback.redirectUri,
      },
      AbortSignal.timeout(30_000),
    );
    const body: unknown = await response.json().catch(() => undefined);
    const accessToken = isRecord(body) ? text(body.access_token) : undefined;
    const refreshToken = isRecord(body) ? text(body.refresh_token) : undefined;
    if (!response.ok || !isRecord(body) || !accessToken || !refreshToken)
      throw new Error(`Google's token endpoint answered ${response.status}, so nothing is saved`);
    if (!(text(body.scope) ?? "").split(" ").includes(calendarScope))
      throw new Error("Calendar access was not granted, so nothing is saved");
    return {
      ...client,
      email: emailFrom(body.id_token, client.clientId, nonce),
      accessToken,
      refreshToken,
    };
  } finally {
    await callback.close();
  }
};

export const saveGoogleLink = (path: string, link: GoogleLink) => writePrivateJson(path, link);

export const removeGoogleLink = async (
  path: string,
  endpoints: GoogleEndpoints = googleEndpoints,
): Promise<"not-linked" | "revoked" | "unconfirmed"> => {
  const link = await readGoogleLink(path).catch(() => undefined);
  const existed = existsSync(path);
  await rm(path, { force: true });
  if (!link) return existed ? "unconfirmed" : "not-linked";
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const status = await postForm(
      endpoints.revoke,
      { token: link.refreshToken },
      AbortSignal.timeout(10_000),
    ).then(
      (response) => response.status,
      () => 0,
    );
    if (status === 200) return "revoked";
    if (status >= 400 && status < 500) return "unconfirmed";
    if (attempt < 2) await Bun.sleep(500 * 2 ** attempt);
  }
  return "unconfirmed";
};

export type AccessToken =
  | { readonly kind: "token"; readonly value: string }
  | { readonly kind: "revoked" }
  | { readonly kind: "unavailable" };

export type GoogleSession = {
  readonly link: GoogleLink;
  readonly account: () => string | undefined;
  readonly accessToken: (signal: AbortSignal, rejected?: string) => Promise<AccessToken>;
};

const sameLink = (a: GoogleLink, b: GoogleLink | undefined) =>
  b !== undefined &&
  a.email === b.email &&
  a.calendarId === b.calendarId &&
  a.conversationAccount === b.conversationAccount &&
  a.refreshToken === b.refreshToken;

export const openGoogleSession = async (
  path: string,
  options: { readonly endpoints?: GoogleEndpoints; readonly now?: () => number } = {},
): Promise<GoogleSession | undefined> => {
  const { endpoints = googleEndpoints, now = Date.now } = options;
  const link = await readGoogleLink(path);
  if (!link) return undefined;
  let revoked = false;
  let current: { readonly value: string; readonly expiresAt: number } | undefined;
  let refreshing: Promise<AccessToken> | undefined;

  const refresh = async (): Promise<AccessToken> => {
    try {
      const response = await postForm(
        endpoints.token,
        {
          grant_type: "refresh_token",
          client_id: link.clientId,
          client_secret: link.clientSecret,
          refresh_token: link.refreshToken,
        },
        AbortSignal.timeout(10_000),
      );
      const body: unknown = await response.json().catch(() => undefined);
      const value = isRecord(body) ? text(body.access_token) : undefined;
      if (response.ok && isRecord(body) && value) {
        const seconds = typeof body.expires_in === "number" ? body.expires_in : 300;
        current = { value, expiresAt: now() + seconds * 1000 };
        return { kind: "token", value };
      }
      if (
        isRecord(body) &&
        ["invalid_grant", "invalid_client", "unauthorized_client"].includes(String(body.error))
      ) {
        revoked = true;
        current = undefined;
        return { kind: "revoked" };
      }
      return { kind: "unavailable" };
    } catch {
      return { kind: "unavailable" };
    }
  };

  return {
    link,
    // Sign-out in another terminal removes the file and ends this session at once.
    account: () => (revoked || !existsSync(path) ? undefined : link.email),
    accessToken: async (signal, rejected) => {
      if (revoked || !sameLink(link, await readGoogleLink(path).catch(() => undefined))) {
        revoked = true;
        return { kind: "revoked" };
      }
      if (current && current.value !== rejected && current.expiresAt - 60_000 > now())
        return { kind: "token", value: current.value };
      refreshing ??= refresh().finally(() => {
        refreshing = undefined;
      });
      const token = await refreshing;
      return signal.aborted ? { kind: "unavailable" } : token;
    },
  };
};
