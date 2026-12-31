import { createHash } from "node:crypto";
import { isMcpIdentifier, mcpEndpointProblem, objectOf, type McpConfig } from "./mcp-client.ts";

export const mcpImportSources = ["codex", "claude_desktop", "cursor"] as const;
export type McpImportSource = (typeof mcpImportSources)[number];

export const maxImportBytes = 256 * 1024;
export const maxImportServers = 64;
export const maxImportListItems = 256;
export const maxImportValueChars = 8 * 1024;
const maxNameChars = 64;

export type McpImportFileReason =
  | "unsupported_source"
  | "invalid_input"
  | "too_large"
  | "invalid_syntax"
  | "invalid_shape"
  | "duplicate_key"
  | "too_many_servers";

export type McpImportReason =
  | "disabled_in_source"
  | "invalid_name"
  | "duplicate_name"
  | "duplicate_field"
  | "malformed_entry"
  | "malformed_field"
  | "field_too_large"
  | "missing_transport"
  | "ambiguous_transport"
  | "unsupported_transport"
  | "unsupported_option"
  | "unsupported_auth"
  | "invalid_endpoint"
  | "https_required";

export type McpImportRequirement =
  | "env_values"
  | "env_passthrough"
  | "env_file"
  | "header_values"
  | "header_env_references"
  | "bearer_token_env_reference"
  | "provider_authorization"
  | "variable_references"
  | "source_tool_rules";

export type McpImportState = "ready_for_review" | "needs_setup" | "disabled" | "unavailable";

export type McpImportCandidate = {
  readonly id: string;
  readonly source: McpImportSource;
  readonly label: string | null;
  readonly serverName: string | null;
  readonly transport: McpConfig["transport"] | null;
  readonly state: McpImportState;
  readonly reasons: readonly McpImportReason[];
  readonly requirements: readonly McpImportRequirement[];
  readonly tools: {
    readonly allow: readonly string[] | null;
    readonly deny: readonly string[];
  };
};

export type McpImportPreview = {
  readonly source: McpImportSource | null;
  readonly status: "read" | "unavailable";
  readonly reason: McpImportFileReason | null;
  readonly candidates: readonly McpImportCandidate[];
};

export type McpImportSelection = {
  readonly id: string;
  readonly source: McpImportSource;
  readonly serverKey: string;
  readonly entryDigest: string;
};

export type McpImportResult = {
  readonly preview: McpImportPreview;
  readonly selections: ReadonlyMap<string, McpImportSelection>;
};

export type McpImportInput = {
  readonly source: McpImportSource;
  readonly content: string;
};

type Problem = "malformed_field" | "field_too_large";
type Check = (value: unknown) => Problem | undefined;

type Draft = {
  readonly reasons: Set<McpImportReason>;
  readonly requirements: Set<McpImportRequirement>;
  readonly transports: Set<McpConfig["transport"]>;
  allow: string[] | null;
  deny: string[];
  url: string | undefined;
};

type Field = {
  readonly check: Check;
  readonly transport?: McpConfig["transport"];
  readonly apply?: (value: never, draft: Draft) => void;
};

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

const text: Check = (value) => {
  if (typeof value !== "string" || value.includes("\0")) return "malformed_field";
  return value.length > maxImportValueChars ? "field_too_large" : undefined;
};
const first = (problems: Iterable<Problem | undefined>) => {
  let found: Problem | undefined;
  for (const problem of problems) {
    if (problem === "malformed_field") return problem;
    found ??= problem;
  }
  return found;
};
const listOf =
  (item: Check): Check =>
  (value) => {
    if (!Array.isArray(value)) return "malformed_field";
    if (value.length > maxImportListItems) return "field_too_large";
    return first(value.map(item));
  };
const mapOf =
  (item: Check): Check =>
  (value) => {
    const object = objectOf(value);
    if (!object) return "malformed_field";
    const entries = Object.entries(object);
    if (entries.length > maxImportListItems) return "field_too_large";
    return first(entries.flatMap(([key, entry]) => [text(key), item(entry)]));
  };
const strictObject =
  (fields: Readonly<Record<string, Check>>): Check =>
  (value) => {
    const object = objectOf(value);
    if (!object) return "malformed_field";
    return first(
      Object.entries(object).map(([key, entry]) =>
        Object.hasOwn(fields, key) ? fields[key]!(entry) : "malformed_field",
      ),
    );
  };
const texts = listOf(text);
const textMap = mapOf(text);
const command: Check = (value) =>
  text(value) ?? ((value as string).trim() === "" ? "malformed_field" : undefined);
const flag: Check = (value) => (typeof value === "boolean" ? undefined : "malformed_field");
const amount: Check = (value) =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? undefined : "malformed_field";
const oneOf =
  (...allowed: readonly string[]): Check =>
  (value) =>
    typeof value === "string" && allowed.includes(value) ? undefined : "malformed_field";
const any: Check = () => undefined;

const toolName = /^[A-Za-z0-9_./-]{1,128}$/;
const toolList = (names: readonly string[], draft: Draft) => {
  if (names.every((name) => toolName.test(name))) return [...new Set(names)].toSorted();
  draft.requirements.add("source_tool_rules");
  return undefined;
};

const need =
  (requirement: McpImportRequirement) =>
  (value: unknown, draft: Draft): void => {
    if (Array.isArray(value) ? value.length > 0 : Object.keys(objectOf(value) ?? {}).length > 0)
      draft.requirements.add(requirement);
  };
const always = (requirement: McpImportRequirement) => (_: unknown, draft: Draft) => {
  draft.requirements.add(requirement);
};
const refuse = (reason: McpImportReason) => (_: unknown, draft: Draft) => {
  draft.reasons.add(reason);
};
const setUrl = (value: string, draft: Draft) => {
  draft.url = value;
};

const stdio = (check: Check, apply?: Field["apply"]): Field => ({
  check,
  transport: "stdio",
  apply,
});
const http = (check: Check, apply?: Field["apply"]): Field => ({ check, transport: "http", apply });

const codexEnvVar: Check = (value) =>
  typeof value === "string" ? text(value) : strictObject({ name: text, source: text })(value);

const codexFields: Readonly<Record<string, Field>> = {
  command: stdio(command),
  args: stdio(texts),
  cwd: stdio(text),
  env: stdio(textMap, need("env_values")),
  env_vars: stdio(listOf(codexEnvVar), need("env_passthrough")),
  url: http(text, setUrl),
  http_headers: http(textMap, need("header_values")),
  env_http_headers: http(textMap, need("header_env_references")),
  bearer_token_env_var: http(text, always("bearer_token_env_reference")),
  auth: http(oneOf("oauth", "chatgpt", "ema_auth"), (value: string, draft) =>
    value === "oauth"
      ? draft.requirements.add("provider_authorization")
      : draft.reasons.add("unsupported_auth"),
  ),
  oauth: http(
    strictObject({
      authorization_server_issuer: text,
      callback_port: amount,
      callback_url: text,
      client_id: text,
      client_secret: text,
      token_endpoint_auth_method: text,
    }),
    always("provider_authorization"),
  ),
  oauth_resource: http(text, always("provider_authorization")),
  scopes: http(texts, always("provider_authorization")),
  http_headers_helper: http(any, refuse("unsupported_option")),
  http_headers_helper_env_vars: http(any, refuse("unsupported_option")),
  environment_id: { check: any, apply: refuse("unsupported_option") },
  enabled: {
    check: flag,
    apply: (value: boolean, draft) => {
      if (!value) draft.reasons.add("disabled_in_source");
    },
  },
  enabled_tools: {
    check: texts,
    apply: (value: string[], draft) => {
      draft.allow = toolList(value, draft) ?? [];
    },
  },
  disabled_tools: {
    check: texts,
    apply: (value: string[], draft) => {
      draft.deny = toolList(value, draft) ?? [];
    },
  },
  tools: {
    check: mapOf(
      strictObject({
        approval_mode: oneOf("auto", "prompt", "writes", "approve"),
        output_token_limit: amount,
      }),
    ),
    apply: need("source_tool_rules"),
  },
  default_tools_approval_mode: {
    check: oneOf("auto", "prompt", "writes", "approve"),
    apply: always("source_tool_rules"),
  },
  name: { check: text },
  required: { check: flag },
  startup_timeout_sec: { check: amount },
  startup_timeout_ms: { check: amount },
  tool_timeout_sec: { check: amount },
  supports_parallel_tool_calls: { check: flag },
  tool_input_schema_max_bytes: { check: amount },
  startup_readiness: { check: oneOf("connection", "catalog") },
  omit_tools_from: {
    check: listOf(oneOf("code_mode", "deferred", "direct")),
    apply: need("source_tool_rules"),
  },
};

const claudeDesktopFields: Readonly<Record<string, Field>> = {
  command: stdio(command),
  args: stdio(texts),
  env: stdio(textMap, need("env_values")),
  url: { check: any, apply: refuse("unsupported_transport") },
};

const cursorFields: Readonly<Record<string, Field>> = {
  type: {
    check: text,
    apply: (value: string, draft) => {
      if (value === "stdio") draft.transports.add("stdio");
      else draft.reasons.add("unsupported_transport");
    },
  },
  command: stdio(command),
  args: stdio(texts),
  env: stdio(textMap, need("env_values")),
  envFile: stdio(text, always("env_file")),
  url: http(text, setUrl),
  headers: http(textMap, need("header_values")),
  auth: http(
    strictObject({ CLIENT_ID: text, CLIENT_SECRET: text, scopes: texts }),
    always("provider_authorization"),
  ),
};

const interpolated = ["command", "args", "env", "envFile", "url", "headers"];
const cursorVariable =
  /\$\{(?:env:[A-Za-z_][A-Za-z0-9_]*|userHome|workspaceFolder|workspaceFolderBasename|pathSeparator|\/)\}/;

const sourceFormats = {
  codex: { root: "mcp_servers", fields: codexFields, variables: false },
  claude_desktop: { root: "mcpServers", fields: claudeDesktopFields, variables: false },
  cursor: { root: "mcpServers", fields: cursorFields, variables: true },
} as const satisfies Record<
  McpImportSource,
  { root: string; fields: Readonly<Record<string, Field>>; variables: boolean }
>;

const credentialed: readonly McpImportRequirement[] = [
  "header_values",
  "header_env_references",
  "bearer_token_env_reference",
  "provider_authorization",
];

const unavailableReasons = (reasons: ReadonlySet<McpImportReason>) =>
  [...reasons].filter((reason) => reason !== "disabled_in_source");

const analyse = (
  source: McpImportSource,
  raw: unknown,
  duplicateFields: boolean,
): Omit<McpImportCandidate, "id" | "source" | "label" | "serverName" | "state"> => {
  const { fields, variables } = sourceFormats[source];
  const draft: Draft = {
    reasons: new Set(),
    requirements: new Set(),
    transports: new Set(),
    allow: null,
    deny: [],
    url: undefined,
  };
  if (duplicateFields) draft.reasons.add("duplicate_field");
  const entry = objectOf(raw);
  if (!entry) draft.reasons.add("malformed_entry");
  const fieldTransports = new Set<McpConfig["transport"]>();
  for (const [key, value] of Object.entries(entry ?? {})) {
    if (!Object.hasOwn(fields, key)) {
      draft.reasons.add("unsupported_option");
      continue;
    }
    const field = fields[key]!;
    const problem = field.check(value);
    if (problem) {
      draft.reasons.add(problem);
      continue;
    }
    if (field.transport) fieldTransports.add(field.transport);
    field.apply?.(value as never, draft);
    if (variables && interpolated.includes(key) && cursorVariable.test(JSON.stringify(value)))
      draft.requirements.add("variable_references");
  }
  const hasCommand = entry !== undefined && Object.hasOwn(entry, "command");
  const hasUrl = entry !== undefined && Object.hasOwn(entry, "url");
  let transport: McpConfig["transport"] | null = null;
  if (hasCommand && hasUrl) draft.reasons.add("ambiguous_transport");
  else if (!hasCommand && !hasUrl) {
    if (entry && !draft.reasons.has("unsupported_transport"))
      draft.reasons.add("missing_transport");
  } else transport = hasCommand ? "stdio" : "http";
  if (transport) {
    for (const used of [...fieldTransports, ...draft.transports])
      if (used !== transport) draft.reasons.add("unsupported_option");
  }
  if (
    transport === "http" &&
    draft.url !== undefined &&
    !(variables && cursorVariable.test(draft.url))
  ) {
    const problem = mcpEndpointProblem(
      draft.url,
      credentialed.some((requirement) => draft.requirements.has(requirement)),
    );
    if (problem) draft.reasons.add(problem);
  }
  if (draft.reasons.has("unsupported_transport") || draft.reasons.has("ambiguous_transport"))
    transport = null;
  return {
    transport,
    reasons: [...draft.reasons].toSorted(),
    requirements: [...draft.requirements].toSorted(),
    tools: { allow: draft.allow, deny: draft.deny },
  };
};

const stateOf = (
  reasons: ReadonlySet<McpImportReason>,
  requirements: readonly McpImportRequirement[],
): McpImportState => {
  if (unavailableReasons(reasons).length > 0) return "unavailable";
  if (reasons.has("disabled_in_source")) return "disabled";
  return requirements.length > 0 ? "needs_setup" : "ready_for_review";
};

const safeLabel = /^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,63}$/u;
const serverNameOf = (key: string) => {
  const name = key.replace(/[^A-Za-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
  return name.length <= maxNameChars && isMcpIdentifier(name) ? name : null;
};

const stable = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  const object = objectOf(value);
  if (!object) return JSON.stringify(value) ?? "null";
  return `{${Object.keys(object)
    .toSorted()
    .map((key) => `${JSON.stringify(key)}:${stable(object[key])}`)
    .join(",")}}`;
};

type Frame = {
  readonly path: readonly string[];
  readonly keys: Set<string> | null;
  expectKey: boolean;
  key: string;
};

const duplicateKeys = (json: string) => {
  const found: string[][] = [];
  const stack: Frame[] = [];
  for (let at = 0; at < json.length; at += 1) {
    const char = json[at];
    if (char === '"') {
      let end = at + 1;
      while (json[end] !== '"') end += json[end] === "\\" ? 2 : 1;
      const top = stack.at(-1);
      if (top?.keys && top.expectKey) {
        const key = JSON.parse(json.slice(at, end + 1)) as string;
        if (top.keys.has(key)) found.push([...top.path, key]);
        top.keys.add(key);
        top.key = key;
        top.expectKey = false;
      }
      at = end;
    } else if (char === "{" || char === "[") {
      const top = stack.at(-1);
      const path = !top
        ? []
        : top.path.length >= 3
          ? top.path
          : [...top.path, top.keys ? top.key : "*"];
      stack.push({ path, keys: char === "{" ? new Set() : null, expectKey: char === "{", key: "" });
    } else if (char === "}" || char === "]") stack.pop();
    else if (char === ",") {
      const top = stack.at(-1);
      if (top?.keys) top.expectKey = true;
    }
  }
  return found;
};

type Parsed =
  | { readonly ok: true; readonly root: unknown; readonly duplicates: readonly string[][] }
  | { readonly ok: false; readonly reason: McpImportFileReason };

const parse = (source: McpImportSource, content: string): Parsed => {
  if (source === "codex") {
    try {
      return { ok: true, root: Bun.TOML.parse(content), duplicates: [] };
    } catch {
      return { ok: false, reason: "invalid_syntax" };
    }
  }
  const json = content.replace(/^﻿/, "");
  try {
    const root: unknown = JSON.parse(json);
    return { ok: true, root, duplicates: duplicateKeys(json) };
  } catch {
    return { ok: false, reason: "invalid_syntax" };
  }
};

const deepFreeze = <T>(value: T): T => {
  if (typeof value === "object" && value !== null) {
    for (const entry of Object.values(value)) deepFreeze(entry);
    Object.freeze(value);
  }
  return value;
};

const unavailable = (
  source: McpImportSource | null,
  reason: McpImportFileReason,
): McpImportResult => ({
  preview: deepFreeze({ source, status: "unavailable", reason, candidates: [] }),
  selections: new Map(),
});

const byteLength = (content: string) =>
  content.length > maxImportBytes ? content.length : new TextEncoder().encode(content).byteLength;

export const previewMcpImport = (input: McpImportInput): McpImportResult => {
  const source = (mcpImportSources as readonly unknown[]).includes(input?.source)
    ? input.source
    : null;
  if (!source) return unavailable(null, "unsupported_source");
  const content: unknown = input.content;
  if (typeof content !== "string") return unavailable(source, "invalid_input");
  if (byteLength(content) > maxImportBytes) return unavailable(source, "too_large");
  const parsed = parse(source, content);
  if (!parsed.ok) return unavailable(source, parsed.reason);
  const { root: rootKey } = sourceFormats[source];
  try {
    const root = objectOf(parsed.root);
    if (!root) return unavailable(source, "invalid_shape");
    if (parsed.duplicates.some((path) => path.length === 1 && path[0] === rootKey))
      return unavailable(source, "duplicate_key");
    const servers = Object.hasOwn(root, rootKey) ? objectOf(root[rootKey]) : {};
    if (!servers) return unavailable(source, "invalid_shape");
    const keys = Object.keys(servers).toSorted();
    if (keys.length > maxImportServers) return unavailable(source, "too_many_servers");
    const duplicateNames = new Set(
      parsed.duplicates
        .filter((path) => path.length === 2 && path[0] === rootKey)
        .map((path) => path[1]),
    );
    const duplicateFields = new Set(
      parsed.duplicates
        .filter((path) => path.length > 2 && path[0] === rootKey)
        .map((path) => path[1]),
    );
    const names = keys.map(serverNameOf);
    const nameCounts = new Map<string, number>();
    for (const name of names) if (name) nameCounts.set(name, (nameCounts.get(name) ?? 0) + 1);
    const selections = new Map<string, McpImportSelection>();
    const candidates = keys.map((key, index): McpImportCandidate => {
      const id = `${source}:${sha256(`${source}\0${key}`).slice(0, 16)}`;
      const serverName = names[index] ?? null;
      const analysed = analyse(source, servers[key], duplicateFields.has(key));
      const reasons = new Set(analysed.reasons);
      if (!serverName) reasons.add("invalid_name");
      if (duplicateNames.has(key) || (serverName && (nameCounts.get(serverName) ?? 0) > 1))
        reasons.add("duplicate_name");
      selections.set(
        id,
        Object.freeze({ id, source, serverKey: key, entryDigest: sha256(stable(servers[key])) }),
      );
      return {
        id,
        source,
        label: safeLabel.test(key) ? key : null,
        serverName,
        transport: analysed.transport,
        state: stateOf(reasons, analysed.requirements),
        reasons: [...reasons].toSorted(),
        requirements: analysed.requirements,
        tools: analysed.tools,
      };
    });
    return {
      preview: deepFreeze({ source, status: "read", reason: null, candidates }),
      selections,
    };
  } catch {
    return unavailable(source, "invalid_shape");
  }
};

export type McpImportEntry =
  | {
      readonly ok: true;
      readonly candidate: McpImportCandidate;
      readonly selection: McpImportSelection;
      readonly entry: Readonly<Record<string, unknown>>;
    }
  | { readonly ok: false; readonly reason: "unavailable" | "not_found" | "changed" };

// Host only: the picked entry's own fields, read again from the file's current
// text. The entry must still have the digest the person reviewed.
export const readMcpImportEntry = (
  input: McpImportInput,
  id: string,
  entryDigest: string | undefined,
): McpImportEntry => {
  const { preview, selections } = previewMcpImport(input);
  if (preview.status !== "read" || !preview.source) return { ok: false, reason: "unavailable" };
  const selection = selections.get(id);
  const candidate = preview.candidates.find((entry) => entry.id === id);
  if (!selection || !candidate) return { ok: false, reason: "not_found" };
  if (entryDigest !== undefined && selection.entryDigest !== entryDigest)
    return { ok: false, reason: "changed" };
  const parsed = parse(preview.source, input.content);
  if (!parsed.ok) return { ok: false, reason: "unavailable" };
  const servers = objectOf(objectOf(parsed.root)?.[sourceFormats[preview.source].root]);
  const entry = objectOf(servers?.[selection.serverKey]);
  if (!entry || sha256(stable(entry)) !== selection.entryDigest)
    return { ok: false, reason: "changed" };
  return { ok: true, candidate, selection, entry };
};
