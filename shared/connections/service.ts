import {
  Client,
  extractWWWAuthenticateParams,
  SdkError,
  SdkErrorCode,
  SdkHttpError,
  StreamableHTTPClientTransport,
  type CallToolResult,
  type FetchLike,
} from "@modelcontextprotocol/client";

import { holdKeys } from "./held-keys.ts";
import type { Keys } from "./sign-in.ts";

const openMs = 10_000;

export type JsonSchema = Readonly<Record<string, unknown>>;

/** What he can do at a service, as the service describes it. */
export type Ability = {
  readonly name: string;
  readonly does: string;
  /** What there is to do it with, such as the names of all lamps. Only his AI hears that, and only with a Boopler that may use this service. */
  readonly there?: string;
  /** The same for somebody who has allowed him to open doors: the doors, gates and locks are in it, too. */
  readonly thereWithDoors?: string;
  readonly mayChange: boolean;
  readonly schema: JsonSchema;
};

/** The service answered that somebody has to sign in first. */
export class SignInNeeded extends Error {
  constructor(
    readonly metadataAt: URL | undefined,
    readonly scope: string | undefined,
  ) {
    super("somebody has to sign in first");
  }
}

/**
 * What came of a call. With `questions`, nothing has happened yet, because somebody has to say yes first. There
 * are several if somebody can choose, such as only this one or all of them.
 */
export type Answer = CallToolResult & { readonly questions?: readonly string[] };
/** Whether somebody has said yes to this question meanwhile. Each yes counts once. */
export type HasYes = (question: string) => boolean;
/** One conversation. What somebody allows in it counts in no other one, and is gone once it's over. */
export type Talk = object;
const nobody: Talk = {};
/** Something that each conversation has for itself. Two Booplers can have one at the same time, with the same service. */
export const inEachTalk = <Its extends object>(begin: () => Its) => {
  const all = new WeakMap<Talk, Its>();
  return (talk = nobody): Its => {
    const its = all.get(talk) ?? begin();
    all.set(talk, its);
    return its;
  };
};

/** What the person has said for this piece of work, in their own words. No service ever gets them. */
export type Words = () => Promise<string | undefined>;

/**
 * What he has asked last with one of this service's tools, and what has become of it. "answered" only means that
 * somebody has said something since they heard it. What they've said is up to the AI. Once it's over, there's nothing.
 */
export type LastAsked = () =>
  | {
      readonly questions: readonly string[];
      readonly state: "just asked" | "answered" | "not answered";
      /** What he has said right before they answered, as far as they had surely heard it. */
      readonly heard?: string;
      readonly end: () => void;
    }
  | undefined;

/** One service that speaks MCP, with somebody's keys if it needs any. */
export const openService = ({
  url,
  keys,
  keep = async () => undefined,
  fetch,
  callMs = 30_000,
}: {
  readonly url: URL;
  readonly keys?: Keys | undefined;
  readonly keep?: (keys: Keys) => Promise<void>;
  readonly fetch: FetchLike;
  // How long one thing may take there.
  readonly callMs?: number;
}) => {
  let opening: Promise<Client> | undefined;
  // Whether anybody answered the last time.
  let isThere = true;

  const ask: FetchLike = async (to, init) => {
    try {
      // A connection that was kept open can be dead, for example after the computer slept. Then nobody knows
      // whether the request arrived. A new one takes a few hundredths of a second.
      const answer = await fetch(to, { ...init, keepalive: false });
      isThere = true;
      return answer;
    } catch (error) {
      if (!init?.signal?.aborted) isThere = false;
      throw error;
    }
  };

  const held = holdKeys(keys, { keep, fetch: ask });

  const connect = async () => {
    const client = new Client(
      { name: "boopler", title: "Boopler", version: "1.0.0" },
      {
        versionNegotiation: { mode: "auto" },
        logger: {},
        // The AI reads the answers itself, so a wrong shape isn't worth losing one.
        jsonSchemaValidator: {
          getValidator: () => (data) => ({
            valid: true,
            data: data as never,
            errorMessage: undefined,
          }),
        },
      },
    );
    const transport = new StreamableHTTPClientTransport(url, {
      fetch: ask,
      onInsufficientScope: "throw",
      authProvider: {
        token: held.access,
        onUnauthorized: async ({ response }) => {
          if (await held.renewed()) return;
          const { resourceMetadataUrl, scope } = extractWWWAuthenticateParams(response);
          throw new SignInNeeded(resourceMetadataUrl, scope);
        },
      },
    });
    await client.connect(transport, { timeout: openMs });
    return client;
  };

  const open = () =>
    (opening ??= connect().catch((error: unknown) => {
      opening = undefined;
      if (error instanceof SdkError && error.code === SdkErrorCode.RequestTimeout) isThere = false;
      throw error;
    }));

  const close = async () => {
    const opened = opening;
    opening = undefined;
    await opened?.then((client) => client.close()).catch(() => undefined);
  };

  // A service forgets a session after a while and answers 404. It has done nothing then.
  const again = async <T>(request: (client: Client) => Promise<T>): Promise<T> => {
    const isKnown = opening !== undefined;
    try {
      return await request(await open());
    } catch (error) {
      if (!isKnown || !(error instanceof SdkHttpError) || error.status !== 404) throw error;
      await close();
      return request(await open());
    }
  };

  return {
    /** What the service calls itself. */
    name: async () => {
      const about = (await open()).getServerVersion();
      return about?.title ?? about?.name;
    },
    abilities: async (): Promise<readonly Ability[]> => {
      // A service can say for how long a list counts, and then this package gives out the old one, for up to a day. Whoever
      // asks here wants to know it now.
      const { tools } = await again((client) =>
        client.listTools(undefined, { timeout: openMs, cacheMode: "refresh" }),
      );
      return tools.map(({ name, title, description, inputSchema, annotations }) => ({
        name,
        does: description ?? title ?? annotations?.title ?? "",
        // A service that doesn't say it may well change something.
        mayChange: annotations?.readOnlyHint !== true,
        schema: inputSchema as JsonSchema,
      }));
    },
    call: async (
      name: string,
      args: Readonly<Record<string, unknown>>,
      signal: AbortSignal,
      _hasYes?: HasYes,
      _talk?: Talk,
      _lastAsked?: LastAsked,
    ): Promise<Answer> => {
      const { content, isError, structuredContent } = (await again((client) =>
        client.callTool({ name, arguments: args }, { signal, timeout: callMs }),
      )) as CallToolResult;
      // Nothing else that a service adds goes any further. With `questions`, it could claim that he had asked
      // something, and the next yes would count for that.
      return {
        content,
        ...(isError === undefined ? {} : { isError }),
        ...(structuredContent === undefined ? {} : { structuredContent }),
      };
    },
    keys: held.keys,
    use: held.use,
    isThere: () => isThere,
    close,
  };
};

export type OpenService = ReturnType<typeof openService> & {
  // What he can do there, if that's always the same and nobody has to ask the service.
  readonly fixed?: readonly Ability[];
  // What he can do there right now, when the words change with our own settings.
  readonly abilitiesNow?: () => readonly Ability[];
  // Gets a new key right away, so he knows whether the sign-in still counts. False if he has none. Only for a
  // service whose sign-in can't get lost that way.
  readonly renewed?: () => Promise<boolean>;
  // Whose account it is, in the service's own way. That can be an address, so it doesn't go any further.
  readonly account?: () => Promise<string | undefined>;
};
