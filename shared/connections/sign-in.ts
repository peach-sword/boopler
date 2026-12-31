import {
  checkResourceAllowed,
  discoverOAuthProtectedResourceMetadata,
  discoverOAuthServerInfo,
  registerClient,
  startAuthorization,
  validateAuthorizationResponseIssuer,
  type FetchLike,
  type OAuthServerInfo,
} from "@modelcontextprotocol/client";

import { mayName } from "./addresses.ts";

/** What it takes to use a service in somebody's name. It belongs in the keyring and nowhere else. */
export type Keys = {
  readonly client: { readonly id: string; readonly secret?: string; readonly isBasic?: boolean };
  // Where the service gives out keys and renews them, and where it takes them back.
  readonly keysAt: string;
  readonly endAt?: string;
  readonly resource?: string;
  readonly access: string;
  readonly refresh?: string;
  // Until when the access works, if the service says so.
  readonly until?: number;
  // The number of the account, if the service says who has signed in.
  readonly account?: string;
};

export type SignInProblem = "not-open" | "refused" | "incomplete" | "signed-out" | "failed";

export class SignInError extends Error {
  constructor(
    readonly why: SignInProblem,
    message: string,
    // What the service answered, if that was the reason.
    readonly status?: number,
  ) {
    super(message);
  }
}

const answerMs = 15_000;

const isText = (value: unknown): value is string => typeof value === "string" && value !== "";

/**
 * How this program introduces itself. A service that lets every app register gives it a name of its own.
 * Home Assistant takes any app by its address, as long as the browser comes back to that same address.
 * All others want to know their apps beforehand.
 */
const introduce = async (
  { authorizationServerUrl, authorizationServerMetadata: metadata }: OAuthServerInfo,
  {
    backTo,
    fetch,
    isHomeAssistant,
  }: { readonly backTo: string; readonly fetch: FetchLike; readonly isHomeAssistant: boolean },
): Promise<Keys["client"]> => {
  if (isHomeAssistant) return { id: new URL("/", backTo).href };
  if (metadata?.registration_endpoint) {
    const given = await registerClient(authorizationServerUrl, {
      metadata,
      clientMetadata: {
        client_name: "Boopler",
        redirect_uris: [backTo],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
      },
      fetchFn: fetch,
    });
    return {
      id: given.client_id,
      ...(given.client_secret === undefined ? {} : { secret: given.client_secret }),
      ...(given.token_endpoint_auth_method === "client_secret_basic" ? { isBasic: true } : {}),
    };
  }
  throw new SignInError("not-open", "this service wants its apps to register first");
};

const send = (
  to: string,
  client: Keys["client"],
  form: Readonly<Record<string, string | undefined>>,
  fetch: FetchLike,
) => {
  const body = new URLSearchParams(
    Object.entries(form).filter((entry): entry is [string, string] => entry[1] !== undefined),
  );
  const headers: Record<string, string> = { accept: "application/json" };
  if (client.secret && client.isBasic)
    headers.authorization = `Basic ${btoa([client.id, client.secret].map(encodeURIComponent).join(":"))}`;
  else {
    body.set("client_id", client.id);
    if (client.secret) body.set("client_secret", client.secret);
  }
  return fetch(to, {
    method: "POST",
    headers,
    body,
    redirect: "error",
    signal: AbortSignal.timeout(answerMs),
  });
};

/** Whose account it is. That comes straight from the service, so nobody has to check the signature. */
const accountIn = (token: unknown) => {
  try {
    const [, about = ""] = String(token).split(".");
    const { sub } = JSON.parse(Buffer.from(about, "base64url").toString()) as { sub?: unknown };
    return isText(sub) ? sub : undefined;
  } catch {
    return undefined;
  }
};

const askForKeys = async (
  { client, keysAt }: Pick<Keys, "client" | "keysAt">,
  form: Readonly<Record<string, string | undefined>>,
  fetch: FetchLike,
): Promise<
  Pick<Keys, "access" | "refresh" | "until" | "account"> & { readonly scope?: string }
> => {
  const asked = Date.now();
  const answer = await send(keysAt, client, form, fetch);
  const given = (await answer.json().catch(() => ({}))) as Record<string, unknown>;
  // Only these mean that the sign-in is over. Anything else can be a bad moment of the service.
  if (answer.status === 400 || answer.status === 401)
    throw new SignInError("signed-out", "the service refused its key");
  if (!answer.ok || !isText(given.access_token))
    throw new SignInError("failed", `the service gave no key (${answer.status})`, answer.status);
  const account = accountIn(given.id_token);
  return {
    access: given.access_token,
    ...(isText(given.refresh_token) ? { refresh: given.refresh_token } : {}),
    ...(typeof given.expires_in === "number" ? { until: asked + given.expires_in * 1_000 } : {}),
    ...(isText(given.scope) ? { scope: given.scope } : {}),
    ...(account === undefined ? {} : { account }),
  };
};

/** Whether a service says that people sign in there, also if it answered without that. */
export const wantsSignIn = (server: URL, fetch: FetchLike) =>
  discoverOAuthProtectedResourceMetadata(server, {}, fetch).then(
    ({ authorization_servers }) => !!authorization_servers?.length,
    () => false,
  );

const random = () => Buffer.from(crypto.getRandomValues(new Uint8Array(24))).toString("base64url");

export type SignIn = {
  // The service's own page, where somebody signs in and says yes.
  readonly page: string;
  readonly isAnswer: (back: URL) => boolean;
  readonly finish: (back: URL) => Promise<Keys>;
};

type Page = {
  readonly client: Keys["client"];
  readonly at: string | URL;
  readonly metadata?: OAuthServerInfo["authorizationServerMetadata"];
  readonly keysAt: string;
  readonly endAt?: string | undefined;
  readonly resource?: string | undefined;
  readonly scope?: string | undefined;
  readonly backTo: string;
  readonly fetch: FetchLike;
};

const preparePage = async ({
  client,
  at,
  metadata,
  keysAt,
  endAt,
  resource,
  scope,
  backTo,
  fetch,
}: Page) => {
  const state = random();
  const { authorizationUrl, codeVerifier } = await startAuthorization(at, {
    ...(metadata ? { metadata } : {}),
    clientInformation: { client_id: client.id },
    redirectUrl: backTo,
    state,
    ...(scope ? { scope } : {}),
    ...(resource === undefined ? {} : { resource }),
  });
  return {
    page: authorizationUrl,
    isAnswer: (back: URL) => back.searchParams.get("state") === state,
    finish: async (back: URL) => {
      validateAuthorizationResponseIssuer({
        iss: back.searchParams.get("iss") ?? undefined,
        expectedIssuer: metadata?.issuer,
        issParameterSupported: metadata?.authorization_response_iss_parameter_supported === true,
      });
      const code = back.searchParams.get("code");
      if (!code) throw new SignInError("refused", "somebody said no, or the service did");
      const { scope: given, ...fresh } = await askForKeys(
        { client, keysAt },
        {
          grant_type: "authorization_code",
          code,
          redirect_uri: backTo,
          code_verifier: codeVerifier,
          resource,
        },
        fetch,
      );
      const keys: Keys = {
        client,
        keysAt,
        ...(endAt === undefined ? {} : { endAt }),
        ...(resource === undefined ? {} : { resource }),
        ...fresh,
      };
      return { keys, scope: given };
    },
  };
};

/**
 * Where somebody signs in at a Home Assistant: always at the address by which they reach it. It would also say that itself, but
 * only if it knows this address. In a container or by another name than its own, it only answers "/auth/authorize", or names the
 * port that it has inside.
 */
const atHomeAssistant = ({ origin }: URL): OAuthServerInfo => ({
  authorizationServerUrl: origin,
  authorizationServerMetadata: {
    issuer: origin,
    authorization_endpoint: `${origin}/auth/authorize`,
    token_endpoint: `${origin}/auth/token`,
    revocation_endpoint: `${origin}/auth/revoke`,
    response_types_supported: ["code"],
    code_challenge_methods_supported: ["S256"],
  },
});

/** Finds out how to sign in at a service, and prepares its page. */
export const startSignIn = async (
  server: URL,
  {
    backTo,
    fetch,
    metadataAt,
    scope: wanted,
    isHomeAssistant,
  }: {
    // Where the browser comes back to, such as `http://127.0.0.1:9000/connected`.
    readonly backTo: string;
    readonly fetch: FetchLike;
    // What the service said when it refused the first request.
    readonly metadataAt: URL | undefined;
    readonly scope: string | undefined;
    readonly isHomeAssistant: boolean;
  },
): Promise<SignIn> => {
  const info = isHomeAssistant
    ? atHomeAssistant(server)
    : await discoverOAuthServerInfo(server, {
        fetchFn: fetch,
        ...(metadataAt ? { resourceMetadataUrl: metadataAt } : {}),
      });
  const { authorizationServerUrl, authorizationServerMetadata: metadata, resourceMetadata } = info;
  const resource = resourceMetadata?.resource;
  if (
    resource !== undefined &&
    !checkResourceAllowed({ requestedResource: server, configuredResource: resource })
  )
    throw new SignInError("failed", "the service answers for another address");
  const client = await introduce(info, { backTo, fetch, isHomeAssistant });
  const scopes = new Set((wanted ?? resourceMetadata?.scopes_supported?.join(" "))?.split(" "));
  // With this one, he stays signed in.
  if (metadata?.scopes_supported?.includes("offline_access")) scopes.add("offline_access");
  const { page, isAnswer, finish } = await preparePage({
    client,
    at: authorizationServerUrl,
    metadata,
    keysAt: metadata!.token_endpoint,
    endAt: (metadata as { readonly revocation_endpoint?: string }).revocation_endpoint,
    resource,
    scope: [...scopes].join(" "),
    backTo,
    fetch,
  });
  if (!mayName(server, page))
    throw new SignInError("failed", "the page for the sign-in is at a wrong address");
  return { page: page.href, isAnswer, finish: async (back) => (await finish(back)).keys };
};

/** Google's page, where somebody lets our app in. It asks for these permissions and no others. */
export const startGoogleSignIn = async ({
  client,
  at,
  permissions,
  backTo,
  fetch,
}: {
  readonly client: Keys["client"];
  readonly at: { readonly page: string; readonly keys: string; readonly end: string };
  readonly permissions: readonly string[];
  readonly backTo: string;
  readonly fetch: FetchLike;
}): Promise<SignIn> => {
  const { page, isAnswer, finish } = await preparePage({
    client,
    at: at.page,
    metadata: {
      issuer: "https://accounts.google.com",
      authorization_endpoint: at.page,
      token_endpoint: at.keys,
      response_types_supported: ["code"],
      code_challenge_methods_supported: ["S256"],
      authorization_response_iss_parameter_supported: true,
    },
    keysAt: at.keys,
    endAt: at.end,
    scope: permissions.join(" "),
    backTo,
    fetch,
  });
  // Without these two, Google lets him in for one hour only.
  page.searchParams.set("access_type", "offline");
  page.searchParams.set("prompt", "consent");
  return {
    page: page.href,
    isAnswer,
    finish: async (back) => {
      const { keys, scope } = await finish(back);
      // On Google's page, people can leave out each permission.
      const given = scope?.split(" ") ?? [];
      if (!permissions.every((one) => given.includes(one)))
        throw new SignInError("incomplete", "somebody left out a permission");
      return keys;
    },
  };
};

/** Fresh keys for old ones. "signed-out" means that somebody has to sign in again. */
export const renew = async (keys: Keys, fetch: FetchLike): Promise<Keys> => {
  if (!keys.refresh)
    throw new SignInError("signed-out", "the service gave nothing to renew it with");
  const given = await askForKeys(
    keys,
    { grant_type: "refresh_token", refresh_token: keys.refresh, resource: keys.resource },
    fetch,
  );
  const { until: _old, ...rest } = keys;
  const { scope: _same, ...fresh } = given;
  return { ...rest, ...fresh };
};

/** Tells the service that nobody uses these keys any more. It doesn't matter much if that fails. */
export const giveBack = async ({ client, endAt, access, refresh }: Keys, fetch: FetchLike) => {
  if (endAt) await send(endAt, client, { token: refresh ?? access }, fetch).catch(() => undefined);
};
