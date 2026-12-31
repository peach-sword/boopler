export type McpConfig =
  | {
      readonly name: string;
      readonly transport: "stdio";
      readonly command: string;
      readonly args?: readonly string[];
      readonly cwd?: string;
      readonly env?: Readonly<Record<string, string>>;
    }
  | {
      readonly name: string;
      readonly transport: "http";
      readonly url: string;
      readonly headers?: Readonly<Record<string, string>>;
    };

type HttpConfig = Extract<McpConfig, { transport: "http" }>;

export type JsonObject = Readonly<Record<string, unknown>>;
export const objectOf = (value: unknown): JsonObject | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as JsonObject)
    : undefined;

export const maxMcpBytes = 64 * 1024;
const timeoutMs = 15_000;
const identifier = /^[a-zA-Z0-9]+(?:_[a-zA-Z0-9]+)*$/;
export const isMcpIdentifier = (value: string) => identifier.test(value);
export const canonicalTool = (server: string, tool: string) => {
  if (!identifier.test(server) || !identifier.test(tool)) throw new Error("Invalid MCP identity");
  return `mcp__${server}__${tool}`;
};

export const isConnectorTool = (name: string) => name.startsWith("mcp__");

type Rpc = {
  request(method: string, params: JsonObject, signal: AbortSignal): Promise<unknown>;
  notify(method: string, params: JsonObject, signal: AbortSignal): Promise<void>;
  close(): Promise<void>;
  alive(): boolean;
};

// What a server says about one of its tools. Boopler shows it for review and
// never treats a hint, such as readOnlyHint, as a permission.
export type DiscoveredTool = {
  readonly name: string;
  readonly description: string;
  readonly readOnlyHint: boolean;
  readonly destructiveHint: boolean;
  // A digest of everything the server says about the tool, so a review holds
  // only for exactly that tool.
  readonly contract: string;
};

export class McpToolChanged extends Error {}
// The server answered HTTP 401: it doesn't accept the saved value (any more).
export class McpSignInRefused extends Error {}

const stable = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  const object = objectOf(value);
  if (!object) return JSON.stringify(value) ?? "null";
  return `{${Object.keys(object)
    .toSorted()
    .map((key) => `${JSON.stringify(key)}:${stable(object[key])}`)
    .join(",")}}`;
};

const contractOf = (tool: JsonObject) =>
  new Bun.CryptoHasher("sha256")
    .update(
      stable([
        tool.name,
        tool.title,
        tool.description,
        tool.inputSchema,
        tool.outputSchema,
        tool.annotations,
      ]),
    )
    .digest("hex");

export const hiddenValue = "[hidden value]";

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// Shorter text appears in ordinary answers all the time, so Boopler couldn't
// hide it reliably. Setup refuses it instead of saving it unprotected.
const minValueChars = 8;

export type ValueProblem = "value_too_short" | "value_unsupported";
type ValueReading = { readonly secrets: readonly string[] } | { readonly problem: ValueProblem };

const unsupported = { problem: "value_unsupported" } as const;

const base64Text = (text: string) => Buffer.from(text, "base64").toString("utf8");

// Some words hold parts of their own in base64: a bare `name:password`, or the
// JSON inside a signed token (JWT).
const wrapsParts = (text: string) => {
  const inner = base64Text(text);
  return (
    (inner.includes(":") && !/[\p{Cc}\uFFFD]/u.test(inner)) ||
    [text, ...text.split("."), ...text.split(/[._~-]/)].some((part) =>
      /^\s*\{\s*"/.test(base64Text(part)),
    )
  );
};

// One key or token: a single word in the alphabet of RFC 6750's tokens. It has
// no parts that Boopler would have to know, so hiding the word hides the secret.
const readSingle = (text: string): ValueReading => {
  if (!/^[A-Za-z0-9._~+/-]+=*$/.test(text)) return unsupported;
  if (text.length < minValueChars) return { problem: "value_too_short" };
  return wrapsParts(text) ? unsupported : { secrets: [text] };
};

// `Basic` holds base64 of `name:password`. The password is the secret and has
// to be a single credential itself. Some services expect their key as the name,
// so a name as long as a key is hidden too.
const readBasic = (encoded: string): ValueReading => {
  const decoded = Buffer.from(encoded, "base64");
  const [, name, password] = /^([^:\p{Cc}\uFFFD]+):(.*)$/su.exec(decoded.toString("utf8")) ?? [];
  if (decoded.toString("base64") !== encoded || name === undefined || password === undefined)
    return unsupported;
  const read = readSingle(password);
  return "problem" in read
    ? read
    : { secrets: [encoded, ...read.secrets, ...(name.length >= minValueChars ? [name] : [])] };
};

// The only reader of entered values. Setup accepts exactly the formats it
// reads, and the guard below hides exactly the secrets it names, so what's
// accepted and what's protected can't differ.
const readValue = (value: string): ValueReading => {
  const [, scheme, rest] = /^(bearer|basic) (\S+)$/i.exec(value) ?? [];
  if (scheme === undefined || rest === undefined) return readSingle(value);
  const read = scheme.toLowerCase() === "basic" ? readBasic(rest) : readSingle(rest);
  return "problem" in read ? read : { secrets: [value, ...read.secrets] };
};

const readValues = (config: McpConfig) =>
  Object.values((config.transport === "stdio" ? config.env : config.headers) ?? {}).map(readValue);

export const valueProblem = (config: McpConfig): ValueProblem | undefined =>
  readValues(config).flatMap((read) => ("problem" in read ? [read.problem] : []))[0];

// base64 of a longer text holds the secret in one of three alignments; the
// characters that also depend on its neighbours are left out.
const base64Forms = (secret: string) => {
  const bytes = Buffer.from(secret);
  return [0, 1, 2].map((offset) =>
    Buffer.concat([Buffer.alloc(offset), bytes])
      .toString("base64")
      .slice(Math.ceil((offset * 8) / 6), Math.floor(((offset + bytes.length) * 8) / 6)),
  );
};

const formsOf = (secret: string) => {
  const base64 = base64Forms(secret);
  return [
    secret,
    JSON.stringify(secret).slice(1, -1),
    encodeURIComponent(secret),
    ...base64,
    ...base64.map((form) => form.replaceAll("+", "-").replaceAll("/", "_")),
    Buffer.from(secret).toString("hex"),
  ].flatMap((form) => [form, form.replaceAll("/", "\\/")]);
};

// Finds the secrets of the connector's saved values in what its server sends
// back, plain or encoded. A value it can't protect stops the connection.
const createValueGuard = (config: McpConfig) => {
  const secrets = readValues(config).flatMap((read) => {
    if ("problem" in read)
      throw connectorError(config.name, "a value has a format Boopler can't protect");
    return read.secrets;
  });
  const forms = [...new Set(secrets.flatMap(formsOf))]
    .toSorted((a, b) => b.length - a.length)
    .map(escapeRegExp);
  const pattern = forms.length ? new RegExp(forms.join("|"), "giu") : undefined;
  const hide = (value: unknown): unknown => {
    if (!pattern) return value;
    if (typeof value === "string") return value.replace(pattern, hiddenValue);
    if (typeof value === "number")
      return String(value).replace(pattern, "") === String(value) ? value : hiddenValue;
    if (Array.isArray(value)) return value.map(hide);
    const object = objectOf(value);
    return object
      ? Object.fromEntries(
          Object.entries(object).map(([key, entry]) => [
            key.replace(pattern, hiddenValue),
            hide(entry),
          ]),
        )
      : value;
  };
  return { hide, holds: (value: unknown) => stable(hide(value)) !== stable(value) };
};

const maxDescriptionChars = 300;
const plainDescription = (value: unknown) =>
  typeof value === "string"
    ? value
        .replace(/[\p{Cc}\p{Cf}]/gu, " ")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, maxDescriptionChars)
    : "";

const connectorError = (name: string, reason: string) =>
  new Error(`MCP connector ${name}: ${reason}`);

const endpointOf = (url: string) => {
  const endpoint = URL.canParse(url) ? new URL(url) : undefined;
  return endpoint && !endpoint.username && !endpoint.password ? endpoint : undefined;
};

// The whole address is fixed except its port, so no part of it can hold a credential.
const endpointAllowed = (endpoint: URL, withHeaders: boolean) =>
  endpoint.protocol === "https:" ||
  (endpoint.hostname === "127.0.0.1" &&
    endpoint.href === `http://${endpoint.host}/mcp` &&
    !withHeaders);

export const mcpEndpointProblem = (url: string, withHeaders: boolean) => {
  const endpoint = endpointOf(url);
  if (!endpoint) return "invalid_endpoint" as const;
  return endpointAllowed(endpoint, withHeaders) ? undefined : ("https_required" as const);
};

const secureHttpTarget = ({ name, url, headers: configured }: HttpConfig) => {
  const endpoint = endpointOf(url);
  if (!endpoint)
    throw connectorError(
      name,
      "invalid endpoint, use an https URL without a user name or password",
    );
  let headers: Headers;
  try {
    headers = new Headers(configured);
  } catch {
    throw connectorError(name, "invalid headers");
  }
  if (!endpointAllowed(endpoint, [...headers].length > 0))
    throw connectorError(
      name,
      "HTTPS required, plain HTTP works only for http://127.0.0.1:<port>/mcp without headers",
    );
  if (endpoint.protocol === "https:") return { endpoint, headers, proxy: undefined };
  // Without this, Bun sends loopback requests to a proxy from the environment.
  return { endpoint, headers, proxy: false as const };
};

// Bun's fetch errors carry the full URL, so only a fixed reason leaves this module.
const connectionFailure = (error: unknown) => {
  const code = String(objectOf(error)?.code);
  if (code === "UnexpectedRedirect") return "redirect refused";
  return /CERT|VERIFY/.test(code) ? "server certificate not verified" : "connection failed";
};

const parseMessage = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    throw new Error("Malformed MCP response");
  }
};

const readResponse = async (response: Response, id: number, signal: AbortSignal) => {
  if (!response.body) throw new Error("Empty MCP response");
  const reader = response.body.getReader();
  const sse = (response.headers.get("content-type") ?? "").includes("text/event-stream");
  const decoder = new TextDecoder();
  let text = "";
  let bytes = 0;
  const cancel = () => {
    void reader.cancel().catch(() => {});
  };
  signal.addEventListener("abort", cancel, { once: true });
  try {
    while (!signal.aborted) {
      const { done, value } = await reader.read().catch(() => {
        signal.throwIfAborted();
        throw new Error("MCP connection interrupted");
      });
      signal.throwIfAborted();
      if (done) {
        if (sse) throw new Error("Missing MCP result");
        return resultOf(parseMessage(text + decoder.decode()), id);
      }
      bytes += value.byteLength;
      if (bytes > maxMcpBytes) throw new Error("MCP response too large");
      text += decoder.decode(value, { stream: true });
      if (!sse) continue;
      let separator: RegExpMatchArray | null;
      while ((separator = text.match(/\r?\n\r?\n/))) {
        const event = text.slice(0, separator.index);
        text = text.slice(separator.index! + separator[0].length);
        const data = event
          .split(/\r?\n/)
          .filter((line) => line.startsWith("data:"))
          .map((line) => line.slice(5).trimStart())
          .join("\n");
        if (!data) continue;
        const message = objectOf(parseMessage(data));
        if (message?.id === id) return resultOf(message, id);
      }
    }
    throw new Error("MCP cancelled");
  } finally {
    signal.removeEventListener("abort", cancel);
    cancel();
    reader.releaseLock();
  }
};

const resultOf = (value: unknown, id: number) => {
  const message = objectOf(value);
  if (message?.jsonrpc !== "2.0" || message.id !== id || message.error || !("result" in message))
    throw new Error("MCP request refused or malformed");
  return message.result;
};

const rootFolder = process.platform === "win32" ? `${process.env.SystemDrive ?? "C:"}\\` : "/";

const stdio = (config: Extract<McpConfig, { transport: "stdio" }>): Rpc => {
  const child = Bun.spawn([config.command, ...(config.args ?? [])], {
    // Without a folder of its own a server gets the root folder, never the one
    // Boopler happens to run in: interpreters load settings from there.
    cwd: config.cwd ?? rootFolder,
    env: { PATH: process.env.PATH ?? "", ...config.env },
    stdin: "pipe",
    stdout: "pipe",
    stderr: "ignore",
  });
  let id = 0;
  let closed = false;
  const pending = new Map<number, PromiseWithResolvers<unknown>>();
  const stop = () => {
    if (closed) return;
    closed = true;
    for (const waiter of pending.values()) waiter.reject(new Error("MCP closed"));
    pending.clear();
    child.kill("SIGKILL");
  };
  const send = (message: JsonObject) => {
    if (closed) throw new Error("MCP closed");
    const line = JSON.stringify({ jsonrpc: "2.0", ...message });
    if (Buffer.byteLength(line) > maxMcpBytes) throw new Error("MCP request too large");
    child.stdin.write(line + "\n");
    void child.stdin.flush();
  };
  void (async () => {
    let text = "";
    const decoder = new TextDecoder();
    try {
      for await (const chunk of child.stdout) {
        text += decoder.decode(chunk, { stream: true });
        if (Buffer.byteLength(text) > maxMcpBytes) throw new Error("MCP response too large");
        let newline: number;
        while ((newline = text.indexOf("\n")) !== -1) {
          const line = text.slice(0, newline);
          text = text.slice(newline + 1);
          if (!line.trim()) continue;
          const message = objectOf(JSON.parse(line));
          if (typeof message?.id !== "number") continue;
          const waiter = pending.get(message.id);
          if (!waiter) continue;
          pending.delete(message.id);
          try {
            waiter.resolve(resultOf(message, message.id));
          } catch (error) {
            waiter.reject(error);
          }
        }
      }
    } catch {
      // A broken stream retires this connection.
    } finally {
      stop();
    }
  })();
  return {
    request: async (method, params, signal) => {
      signal.throwIfAborted();
      const requestId = ++id;
      const waiter = Promise.withResolvers<unknown>();
      pending.set(requestId, waiter);
      const abort = () => {
        pending.delete(requestId);
        try {
          send({ method: "notifications/cancelled", params: { requestId } });
        } catch {}
        waiter.reject(new Error("MCP cancelled"));
      };
      signal.addEventListener("abort", abort, { once: true });
      try {
        send({ id: requestId, method, params });
        return await waiter.promise;
      } finally {
        pending.delete(requestId);
        signal.removeEventListener("abort", abort);
      }
    },
    notify: async (method, params, signal) => {
      signal.throwIfAborted();
      send({ method, params });
    },
    close: async () => {
      stop();
      await child.exited;
    },
    alive: () => !closed,
  };
};

const http = (config: HttpConfig): Rpc => {
  const target = secureHttpTarget(config);
  let id = 0;
  let session: string | null = null;
  let version = "2025-03-26";
  let closed = false;

  const exchange = async (
    method: "POST" | "DELETE",
    protocolHeaders: Readonly<Record<string, string>>,
    signal: AbortSignal,
    body?: string,
  ) => {
    const headers = new Headers(target.headers);
    for (const [key, value] of Object.entries(protocolHeaders)) headers.set(key, value);
    headers.set("mcp-protocol-version", version);
    if (session) headers.set("mcp-session-id", session);
    try {
      return await fetch(target.endpoint, {
        method,
        headers,
        body,
        signal,
        redirect: "error",
        proxy: target.proxy,
        // Explicit, so NODE_TLS_REJECT_UNAUTHORIZED=0 can't turn verification off.
        tls: { rejectUnauthorized: true },
      });
    } catch (error) {
      signal.throwIfAborted();
      throw connectorError(config.name, connectionFailure(error));
    }
  };

  const post = async (
    method: string,
    params: JsonObject,
    signal: AbortSignal,
    requestId?: number,
  ) => {
    if (closed) throw new Error("MCP closed");
    const body = JSON.stringify({
      jsonrpc: "2.0",
      method,
      params,
      ...(requestId === undefined ? {} : { id: requestId }),
    });
    if (Buffer.byteLength(body) > maxMcpBytes) throw new Error("MCP request too large");
    const response = await exchange(
      "POST",
      { "content-type": "application/json", accept: "application/json, text/event-stream" },
      signal,
      body,
    );
    if (!response.ok) {
      await response.body?.cancel();
      if (response.status === 401) throw new McpSignInRefused("MCP sign-in refused");
      throw new Error("MCP HTTP refused");
    }
    if (method === "initialize") session = response.headers.get("mcp-session-id");
    if (requestId === undefined) {
      await response.body?.cancel();
      return;
    }
    return readResponse(response, requestId, signal);
  };
  return {
    request: async (method, params, signal) => {
      const requestId = ++id;
      let result: unknown;
      try {
        result = await post(method, params, signal, requestId);
      } catch (error) {
        if (signal.aborted && method === "tools/call") {
          await post("notifications/cancelled", { requestId }, AbortSignal.timeout(1_000)).catch(
            () => undefined,
          );
        }
        throw error;
      }
      if (method === "initialize") {
        const negotiated = objectOf(result)?.protocolVersion;
        if (typeof negotiated === "string") version = negotiated;
      }
      return result;
    },
    notify: async (method, params, signal) => {
      await post(method, params, signal);
    },
    close: async () => {
      if (closed) return;
      closed = true;
      if (session) {
        const response = await exchange("DELETE", {}, AbortSignal.timeout(2_000)).catch(
          () => undefined,
        );
        await response?.body?.cancel();
      }
    },
    alive: () => !closed,
  };
};

export const connectMcpServer = async (config: McpConfig) => {
  canonicalTool(config.name, "test");
  const guard = createValueGuard(config);
  const rpc = config.transport === "stdio" ? stdio(config) : http(config);
  const initSignal = AbortSignal.timeout(timeoutMs);
  const listTools = async (signal: AbortSignal) => {
    const discovered = objectOf(await rpc.request("tools/list", {}, signal));
    if (!Array.isArray(discovered?.tools) || discovered.nextCursor)
      throw new Error("Incomplete MCP discovery");
    const tools = new Map<string, JsonObject>();
    const catalog: DiscoveredTool[] = [];
    let unnamed = 0;
    let withheld = 0;
    for (const raw of discovered.tools) {
      const tool = objectOf(raw);
      if (typeof tool?.name !== "string" || !objectOf(tool.inputSchema)) continue;
      if (guard.holds(tool)) {
        withheld += 1;
        continue;
      }
      if (!isMcpIdentifier(tool.name)) {
        unnamed += 1;
        continue;
      }
      const identity = canonicalTool(config.name, tool.name);
      if (tools.has(identity)) throw new Error("Duplicate MCP tool");
      tools.set(identity, objectOf(tool.inputSchema)!);
      const annotations = objectOf(tool.annotations);
      catalog.push({
        name: tool.name,
        description: plainDescription(tool.description ?? annotations?.title),
        readOnlyHint: annotations?.readOnlyHint === true,
        destructiveHint: annotations?.destructiveHint === true,
        contract: contractOf(tool),
      });
    }
    return {
      tools,
      catalog: Object.freeze(catalog.toSorted((a, b) => a.name.localeCompare(b.name))),
      // Tools whose names Boopler can't represent stay unavailable.
      unnamed,
      // Tools whose definition repeats one of the connector's saved values.
      withheld,
    };
  };
  try {
    const initialized = objectOf(
      await rpc.request(
        "initialize",
        {
          protocolVersion: "2025-03-26",
          capabilities: {},
          clientInfo: { name: "butler", version: "2" },
        },
        initSignal,
      ),
    );
    if (!initialized?.protocolVersion) throw new Error("MCP initialize failed");
    await rpc.notify("notifications/initialized", {}, initSignal);
    const listed = await listTools(initSignal);
    return {
      ...listed,
      alive: rpc.alive,
      // With a reviewed contract, the tool is listed again right before the
      // call and must still be the one the person reviewed.
      call: async (identity: string, args: JsonObject, signal: AbortSignal, contract?: string) => {
        if (!listed.tools.has(identity)) throw new Error("Undiscovered MCP tool");
        const name = identity.slice(`mcp__${config.name}__`.length);
        const combined = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]);
        if (contract !== undefined) {
          const { catalog } = await listTools(combined);
          if (catalog.find((tool) => tool.name === name)?.contract !== contract)
            throw new McpToolChanged("MCP tool changed since its review");
        }
        const result = objectOf(
          await rpc.request("tools/call", { name, arguments: args }, combined),
        );
        combined.throwIfAborted();
        if (!result) throw new Error("Invalid MCP result");
        return objectOf(guard.hide(result))!;
      },
      close: rpc.close,
    };
  } catch (error) {
    await rpc.close();
    throw error;
  }
};
