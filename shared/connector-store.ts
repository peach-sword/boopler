import { isAbsolute } from "node:path";
import { isDeepStrictEqual } from "node:util";

import { commandProblem, connectionProblem } from "./connector-trust.ts";
import { mcpImportSources, type McpImportSource } from "./mcp-import.ts";
import { isMcpIdentifier, mcpEndpointProblem, type McpConfig } from "./mcp-client.ts";
import { readPrivateJson, writePrivateJson } from "./private-file.ts";
import type { Effect, Field, HubOptions, McpPermission } from "./tool-hub.ts";

export type HubConnector = HubOptions["connectors"][number];

export const connectorEffects = [
  "read",
  "write",
  "delete",
  "move",
  "copy",
  "rename",
  "undo",
  "send",
  "open",
] as const satisfies readonly Effect[];

// Only these fields take free text. Every other field names a resource, so the
// person lists the values Boopler may use, such as one Slack channel.
export const freeTextFields: ReadonlySet<string> = new Set(["text", "content", "title", "query"]);

export type ReviewedField = {
  readonly name: string;
  readonly required: boolean;
  readonly description?: string;
  readonly values?: readonly string[];
};

export type ReviewedTool = {
  readonly tool: string;
  readonly effect: Effect;
  readonly description: string;
  // The digest of the tool as the person reviewed it. Without one, such as in
  // a file written by hand, the tool stays unavailable until it's reviewed.
  readonly contract: string | null;
  readonly fields: readonly ReviewedField[];
};

export type ConnectorOrigin =
  | {
      readonly kind: "import";
      readonly source: McpImportSource;
      readonly candidate: string;
      readonly entryDigest: string;
    }
  | { readonly kind: "preset"; readonly preset: string }
  | { readonly kind: "custom" };

export type ConnectorRecord = McpConfig & {
  readonly attached: boolean;
  // The exact program start the person approved; null needs a new approval.
  readonly launch: string | null;
  readonly origin: ConnectorOrigin;
  // The edition's own account that approved this connector, as an opaque ID.
  // Only that account's conversations may use it; null matches no account.
  readonly account: string | null;
  readonly tools: readonly ReviewedTool[];
};

export const connectorsFileName = "connectors.json";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isText = (value: unknown): value is string =>
  typeof value === "string" && value.trim() !== "";

const isTextRecord = (value: unknown): value is Record<string, string> =>
  isRecord(value) && Object.values(value).every((entry) => typeof entry === "string");

const readServer = (server: Record<string, unknown>): McpConfig => {
  const { name, transport } = server;
  if (!isText(name) || !isMcpIdentifier(name))
    throw new Error("each connector needs a name of letters, digits and single underscores");
  if (transport === "stdio") {
    const { command, args = [], cwd, env = {} } = server;
    if (!Array.isArray(args) || !args.every((arg) => typeof arg === "string") || !isTextRecord(env))
      throw new Error(`connector ${name}: args and env hold only text`);
    if (!isText(command) || commandProblem(command, args) !== undefined)
      throw new Error(
        `connector ${name}: command must be an absolute path to the server's own program, not a shell or inline code`,
      );
    if (cwd !== undefined && (!isText(cwd) || !isAbsolute(cwd)))
      throw new Error(`connector ${name}: cwd must be an absolute path`);
    return { name, transport, command, args, env, ...(isText(cwd) ? { cwd } : {}) };
  }
  if (transport === "http") {
    const { url, headers = {} } = server;
    if (!isText(url) || !isTextRecord(headers))
      throw new Error(`connector ${name}: url and headers hold only text`);
    if (mcpEndpointProblem(url, Object.keys(headers).length > 0) !== undefined)
      throw new Error(
        `connector ${name}: url must use HTTPS, or http://127.0.0.1:<port>/mcp without headers`,
      );
    return { name, transport, url, headers };
  }
  throw new Error(`connector ${name}: transport is stdio or http`);
};

const readTool = (server: string, raw: unknown): ReviewedTool => {
  if (!isRecord(raw) || !isText(raw.tool) || !isText(raw.description))
    throw new Error(`connector ${server}: each tool needs its name and a description`);
  const where = `connector ${server}, tool ${raw.tool}`;
  if (!(connectorEffects as readonly unknown[]).includes(raw.effect))
    throw new Error(`${where}: unknown effect`);
  const fields = (Array.isArray(raw.fields) ? raw.fields : []).map((field: unknown) => {
    if (!isRecord(field) || !isText(field.name)) throw new Error(`${where}: unnamed field`);
    if (Array.isArray(field.values)) {
      if (!field.values.every(isText)) throw new Error(`${where}: values hold only text`);
    } else if (!freeTextFields.has(field.name)) {
      throw new Error(`${where}: field ${field.name} needs the list of allowed values`);
    }
    return {
      name: field.name,
      required: field.required === true,
      ...(isText(field.description) ? { description: field.description } : {}),
      ...(Array.isArray(field.values) ? { values: field.values as string[] } : {}),
    };
  });
  return {
    tool: raw.tool,
    effect: raw.effect as Effect,
    description: raw.description,
    contract: isText(raw.contract) ? raw.contract : null,
    fields,
  };
};

const readOrigin = (raw: unknown): ConnectorOrigin => {
  if (!isRecord(raw)) return { kind: "custom" };
  if (
    raw.kind === "import" &&
    (mcpImportSources as readonly unknown[]).includes(raw.source) &&
    isText(raw.candidate) &&
    isText(raw.entryDigest)
  )
    return {
      kind: "import",
      source: raw.source as McpImportSource,
      candidate: raw.candidate,
      entryDigest: raw.entryDigest,
    };
  if (raw.kind === "preset" && isText(raw.preset)) return { kind: "preset", preset: raw.preset };
  return { kind: "custom" };
};

export const readConnectorRecords = async (path: string): Promise<readonly ConnectorRecord[]> => {
  const file = await readPrivateJson(path);
  if (!file) return [];
  if (!Array.isArray(file.servers)) throw new Error(`${path} needs a list of servers`);
  const records = file.servers.map((server: unknown): ConnectorRecord => {
    if (!isRecord(server) || !Array.isArray(server.tools))
      throw new Error(`${path}: each server needs a list of tools`);
    const config = readServer(server);
    return {
      ...config,
      attached: server.attached !== false,
      launch: isText(server.launch) ? server.launch : null,
      origin: readOrigin(server.origin),
      account: isText(server.account) ? server.account : null,
      tools: server.tools.map((tool) => readTool(config.name, tool)),
    };
  });
  const names = records.map(({ name }) => name);
  if (new Set(names).size !== names.length) throw new Error(`${path}: two connectors share a name`);
  return records;
};

export const writeConnectorRecords = (path: string, records: readonly ConnectorRecord[]) =>
  writePrivateJson(path, { servers: records });

export const permissionOf = (server: string, tool: ReviewedTool): McpPermission => {
  const allowed = new Map(
    tool.fields.flatMap((field) => (field.values ? [[field.name, field.values] as const] : [])),
  );
  const fields: Field[] = tool.fields.map(({ name, required, description }) => ({
    name,
    required,
    ...(description ? { description } : {}),
  }));
  return {
    tool: tool.tool,
    effect: tool.effect,
    description: tool.description,
    fields,
    contract: tool.contract ?? "",
    authorize: (args) =>
      Object.entries(args).every(
        ([key, value]) => allowed.get(key)?.includes(String(value)) ?? freeTextFields.has(key),
      )
        ? `${server}.${tool.tool}`
        : undefined,
  };
};

export const configOf = (record: ConnectorRecord): McpConfig =>
  record.transport === "stdio"
    ? {
        name: record.name,
        transport: "stdio",
        command: record.command,
        ...(record.args ? { args: record.args } : {}),
        ...(record.cwd ? { cwd: record.cwd } : {}),
        ...(record.env ? { env: record.env } : {}),
      }
    : {
        name: record.name,
        transport: "http",
        url: record.url,
        ...(record.headers ? { headers: record.headers } : {}),
      };

export const recordProblem = (record: ConnectorRecord) =>
  connectionProblem(configOf(record), record.launch ?? undefined);

// Whether the file still holds exactly this approval, so a connector that was
// detached, removed or set up again stops at once in a running companion.
const stillSaved = async (path: string, record: ConnectorRecord) =>
  isDeepStrictEqual(
    (await readConnectorRecords(path)).find(({ name }) => name === record.name),
    record,
  );

const hubConnectorOf = (path: string, record: ConnectorRecord): HubConnector => ({
  config: configOf(record),
  account: record.account ?? "",
  stillApproved: () => stillSaved(path, record),
  mayConnect: async () => (await recordProblem(record)) === undefined,
  allowed: record.tools.map((tool) => permissionOf(record.name, tool)),
});

// The tools of attached connectors, as the shared gate takes them. A tool that
// isn't listed stays unavailable, also when the server offers it.
export const readConnectors = async (path: string): Promise<readonly HubConnector[]> =>
  (await readConnectorRecords(path))
    .filter(({ attached }) => attached)
    .map((record) => hubConnectorOf(path, record));
