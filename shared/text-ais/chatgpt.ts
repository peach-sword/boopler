import type { webcrypto } from "node:crypto";

import { SignInError } from "../connections/sign-in.ts";
import { ConversationError } from "../v3-engine.ts";

// OpenAI's official "Sign in with ChatGPT", for open-source software that runs on somebody's own computer. Nobody has to register
// it: with the first sign-in, OpenAI gives this program an ID of its own for this account.
// https://developers.openai.com/siwc/token-sharing-open-source/sign-in
//
// It's written from that documentation alone. OpenAI also has a finished kit, but its license excludes products that somebody sells.

/** OpenAI's addresses for it, as in https://auth.openai.com/.well-known/openid-configuration */
export type ChatGptAt = {
  readonly issuer: string;
  /** Where people sign in and say yes. */
  readonly page: string;
  readonly keys: string;
  readonly end: string;
  /** With these, we can tell whether a proof is really from OpenAI. */
  readonly proofs: string;
};
export const chatGptAt: ChatGptAt = {
  issuer: "https://auth.openai.com",
  page: "https://auth.openai.com/api/accounts/authorize",
  keys: "https://auth.openai.com/api/accounts/oauth/token",
  end: "https://auth.openai.com/api/accounts/oauth/revoke",
  proofs: "https://auth.openai.com/.well-known/jwks.json",
};

/** What the sign-in gave us. It belongs in the keyring and nowhere else. */
export type ChatGptKeys = {
  /** What OpenAI calls this program for this account. It stays the same, also after signing out. */
  readonly client: string;
  readonly subject: string;
  readonly email?: string;
  /** With it, the next sign-in doesn't ask for the account again. */
  readonly proof: string;
  readonly access: string;
  readonly refresh: string;
  readonly until: number;
};

export type ChatGptSignIn = {
  readonly page: string;
  readonly isAnswer: (back: URL) => boolean;
  readonly finish: (back: URL) => Promise<ChatGptKeys>;
};

const resource = "https://api.openai.com/v1";
/** Without this one, people are only signed in, and can't use their plan. */
const planScope = "chatgpt.tokens.use.direct";
const scopes = `openid profile email offline_access resource.invoke ${planScope}`;
/** The first sign-in has no ID yet. */
const newClient = "dynamic_agent_client";
const answerMs = 15_000;
/** A key is good for an hour. A new one in time, so nobody ever waits for it. */
const earlyMs = 5 * 60_000;

const random = () => Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");
const digest = (text: string) => new Bun.CryptoHasher("sha256").update(text).digest("base64url");
const isText = (value: unknown): value is string => typeof value === "string" && value !== "";
const read = (part = ""): Readonly<Record<string, unknown>> =>
  JSON.parse(Buffer.from(part, "base64url").toString("utf8"));

/** This computer, for as long as the program is on it. It says nothing about whose computer it is. */
export const newHost = () => `urn:uuid:${crypto.randomUUID()}`;

const sendForm = (to: string, form: Readonly<Record<string, string>>) =>
  fetch(to, {
    method: "POST",
    headers: { accept: "application/json" },
    body: new URLSearchParams(form),
    redirect: "error",
    signal: AbortSignal.timeout(answerMs),
  });

const askForKeys = async (at: ChatGptAt, form: Readonly<Record<string, string>>) => {
  const asked = Date.now();
  const answer = await sendForm(at.keys, { ...form, resource });
  const given = (await answer.json().catch(() => ({}))) as Record<string, unknown>;
  // Only these two mean that the sign-in is over. Anything else can be a bad moment at OpenAI.
  if (answer.status === 400 || answer.status === 401)
    throw new SignInError("signed-out", `OpenAI refused the sign-in: ${String(given.error ?? "")}`);
  const { access_token: access, expires_in: seconds, refresh_token: refresh } = given;
  if (!answer.ok || !isText(access) || !isText(refresh))
    throw new SignInError("failed", `OpenAI gave no key (${answer.status})`);
  return {
    access,
    refresh,
    until: asked + (typeof seconds === "number" ? seconds : 3_600) * 1_000,
    proof: isText(given.id_token) ? given.id_token : undefined,
    scope: isText(given.scope) ? given.scope.split(" ") : [],
  };
};

/** Whose account it is, if the proof is really from OpenAI and for this very sign-in. */
const checkProof = async (
  proof: string | undefined,
  {
    at,
    client,
    nonce,
  }: { readonly at: ChatGptAt; readonly client: string; readonly nonce: string },
) => {
  const [head, body, signature] = proof?.split(".") ?? [];
  if (!proof || !signature) throw new SignInError("failed", "OpenAI gave no proof");
  const { alg, kid } = read(head);
  const answer = await fetch(at.proofs, { signal: AbortSignal.timeout(answerMs) });
  const { keys } = (await answer.json()) as {
    keys: readonly (webcrypto.JsonWebKey & { readonly kid?: string })[];
  };
  const its = keys.find((key) => key.kid === kid);
  if (alg !== "RS256" || !its) throw new SignInError("failed", "nobody knows who made this proof");
  const how = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };
  const isReal = await crypto.subtle.verify(
    how,
    await crypto.subtle.importKey("jwk", its, how, false, ["verify"]),
    Buffer.from(signature, "base64url"),
    new TextEncoder().encode(`${head}.${body}`),
  );
  const says = read(body);
  const isForUs =
    says.iss === at.issuer &&
    [says.aud].flat().includes(client) &&
    typeof says.exp === "number" &&
    says.exp * 1_000 > Date.now() &&
    says.nonce === nonce &&
    isText(says.sub);
  if (!isReal || !isForUs) throw new SignInError("failed", "the proof is wrong");
  return {
    proof,
    subject: says.sub as string,
    ...(isText(says.email) ? { email: says.email } : {}),
  };
};

/** Prepares OpenAI's page. Whoever has signed in here before gets there with the same ID, and has less to click. */
export const startChatGptSignIn = ({
  at = chatGptAt,
  backTo,
  before,
  host,
}: {
  readonly at?: ChatGptAt;
  /** Such as `http://127.0.0.1:9000/connected`. OpenAI wants exactly this host, and always the same path. */
  readonly backTo: string;
  /** The proof is missing once somebody has signed out. */
  readonly before?: Pick<ChatGptKeys, "client"> & Partial<Pick<ChatGptKeys, "proof">>;
  readonly host: string;
}): ChatGptSignIn => {
  const [state, nonce, verifier] = [random(), random(), random()];
  const page = new URL(at.page);
  page.search = String(
    new URLSearchParams({
      client_id: before?.client ?? newClient,
      ...(before ? {} : { agent_name_hint: "Boopler" }),
      ...(before?.proof ? { id_token_hint: before.proof } : {}),
      ext_agent_host_id: host,
      response_type: "code",
      redirect_uri: backTo,
      scope: scopes,
      resource,
      state,
      nonce,
      code_challenge_method: "S256",
      code_challenge: digest(verifier),
    }),
  );
  return {
    page: page.href,
    isAnswer: (back) => back.searchParams.get("state") === state,
    finish: async (back) => {
      const says = (name: string) => back.searchParams.get(name) ?? undefined;
      if (says("iss") !== undefined && says("iss") !== at.issuer)
        throw new SignInError("failed", "the answer is from somebody else");
      const code = says("code");
      if (!code) throw new SignInError("refused", "somebody said no, or OpenAI did");
      const client = says("client_id") ?? before?.client;
      if (!client || client === newClient || (before && client !== before.client))
        throw new SignInError("failed", "OpenAI gave this program no ID");
      const { proof, scope, ...keys } = await askForKeys(at, {
        grant_type: "authorization_code",
        client_id: client,
        code,
        code_verifier: verifier,
        redirect_uri: backTo,
      });
      const who = await checkProof(proof, { at, client, nonce });
      // On OpenAI's page, people can sign in without giving away their plan.
      if (!scope.includes(planScope))
        throw new SignInError("incomplete", "somebody didn't allow the plan");
      return { client, ...keys, ...who };
    },
  };
};

/** Asks OpenAI something with the key for the plan. If it takes that one no more, a new one shows whether somebody took the plan away. */
export const withPlanKey = async <Result>(
  token: (refused?: string) => Promise<string>,
  ask: (key: string) => Promise<Result>,
): Promise<Result> => {
  const key = await token();
  return ask(key).catch(async (error: unknown) => {
    if (!(error instanceof ConversationError) || error.code !== "account-changed") throw error;
    return ask(await token(key));
  });
};

/** Tells OpenAI that this program doesn't use the sign-in any more. */
export const endChatGpt = async ({ client, refresh }: ChatGptKeys, at = chatGptAt) => {
  const form = { token: refresh, token_type_hint: "refresh_token", client_id: client };
  return (await sendForm(at.end, form).catch(() => undefined))?.ok === true;
};

/**
 * Gives the key for each request, and gets a new one in time. OpenAI takes each old one only once, so nobody asks twice at the same time.
 * `refused` is a key that OpenAI didn't take any more. It never tells us when somebody takes the plan away, and only a new key shows that.
 */
export const keepChatGptKeys = (
  first: ChatGptKeys,
  save: (keys: ChatGptKeys) => Promise<unknown>,
  at = chatGptAt,
) => {
  let keys = first;
  let renewing: Promise<unknown> | undefined;

  const renew = async () => {
    const { client, refresh } = keys;
    const {
      proof,
      scope: _,
      ...fresh
    } = await askForKeys(at, {
      grant_type: "refresh_token",
      client_id: client,
      refresh_token: refresh,
    });
    keys = { ...keys, ...fresh, ...(proof ? { proof } : {}) };
    await save(keys);
  };

  return async (refused?: string): Promise<string> => {
    if (keys.access !== refused && Date.now() < keys.until - earlyMs) return keys.access;
    renewing ??= renew().finally(() => (renewing = undefined));
    try {
      await renewing;
    } catch (error) {
      // The old one is still good for a few minutes.
      if (keys.access !== refused && Date.now() < keys.until) return keys.access;
      throw new ConversationError(
        error instanceof SignInError && error.why === "signed-out"
          ? "account-changed"
          : "provider-unavailable",
        "OpenAI gave no new key",
      );
    }
    return keys.access;
  };
};
