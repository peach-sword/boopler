import { readFile, stat } from "node:fs/promises";
import { isAbsolute, join } from "node:path";

import { connectorPresets, type ConnectorPreset } from "./connector-presets.ts";
import {
  configOf,
  connectorEffects,
  connectorsFileName,
  freeTextFields,
  readConnectorRecords,
  recordProblem,
  writeConnectorRecords,
  type ConnectorOrigin,
  type ConnectorRecord,
  type ReviewedField,
  type ReviewedTool,
} from "./connector-store.ts";
import {
  checkLaunch,
  credentialInAddress,
  plainAddress,
  plainArguments,
  type LaunchProblem,
  type LaunchView,
} from "./connector-trust.ts";
import {
  canonicalTool,
  connectMcpServer,
  isMcpIdentifier,
  McpSignInRefused,
  mcpEndpointProblem,
  valueProblem,
  type McpConfig,
} from "./mcp-client.ts";
import {
  maxImportBytes,
  mcpImportSources,
  previewMcpImport,
  readMcpImportEntry,
  type McpImportPreview,
  type McpImportRequirement,
  type McpImportSource,
} from "./mcp-import.ts";
import { reviewSchema, suggestedEffect, type ReviewedProperty } from "./mcp-review.ts";
import type { Effect } from "./tool-hub.ts";

// Host-side setup of MCP connectors for both apps: preview another app's file,
// build a connection only from what the person picked and typed, list the
// server's tools, and save the tools the person reviewed. The renderer gets
// names, states and fixed reason codes; never a value the person typed, a
// header, an environment value or another app's file text.

export type Connect = typeof connectMcpServer;

export type AdminOptions = {
  readonly dir: string;
  // The edition's own account now: a connector is approved for it alone.
  readonly account?: string;
  readonly connect?: Connect;
  readonly searchPath?: string;
};

export type SecretInput = {
  readonly env?: Readonly<Record<string, string>>;
  readonly headers?: Readonly<Record<string, string>>;
};

export type ConnectorDraft =
  | {
      readonly kind: "import";
      readonly source: McpImportSource;
      readonly file: string;
      readonly id: string;
      readonly entryDigest?: string;
      readonly name?: string;
      readonly launch?: string;
    }
  | {
      readonly kind: "custom";
      readonly name: string;
      readonly transport: "stdio";
      readonly command: string;
      readonly args?: readonly string[];
      readonly env?: readonly string[];
      readonly launch?: string;
    }
  | {
      readonly kind: "custom";
      readonly name: string;
      readonly transport: "http";
      readonly url: string;
      readonly headers?: readonly string[];
    };

export type Needs = {
  readonly env: readonly string[];
  readonly headers: readonly { readonly name: string; readonly bearer: boolean }[];
};

export type DraftProblem =
  | "file_unreadable"
  | "file_too_large"
  | "entry_unavailable"
  | "entry_not_found"
  | "entry_changed"
  | "entry_disabled"
  | "invalid_name"
  | "name_taken"
  | "unsupported_requirement"
  | "provider_authorization"
  | "invalid_endpoint"
  | "https_required"
  | "command_not_found"
  | LaunchProblem
  | "missing_value"
  | "invalid_value"
  | "connection_failed"
  | "sign_in_refused"
  | "account_missing"
  | "other_account"
  | "no_reviewed_tools"
  | "invalid_tool_choice"
  | "tool_changed"
  | "not_found";

export type DraftView = {
  readonly name: string;
  readonly transport: "stdio" | "http";
  readonly runs: string;
  readonly needs: Needs;
  // The whole program start, for the person to approve before Boopler runs it.
  readonly launch: LaunchView | null;
  readonly sourceTools: {
    readonly allow: readonly string[] | null;
    readonly deny: readonly string[];
  };
};

export type ToolReview = {
  readonly tool: string;
  readonly contract: string;
  readonly description: string;
  readonly serverSaysReadOnly: boolean;
  readonly serverSaysDestructive: boolean;
  readonly suggestedEffect: Effect;
  readonly available: boolean;
  readonly problem:
    | "opaque_tool"
    | "unsupported_schema"
    | "required_field_unusable"
    | "not_allowed_in_source"
    | null;
  readonly fields: readonly (ReviewedProperty & { readonly freeText: boolean })[];
};

export type Inspection = DraftView & {
  readonly tools: readonly ToolReview[];
  readonly unnamedTools: number;
  readonly withheldTools: number;
};

export type ToolChoice = {
  readonly tool: string;
  // From the review the person saw; enabling refuses a tool that differs now.
  readonly contract: string;
  readonly effect: Effect;
  readonly fields: readonly { readonly name: string; readonly values?: readonly string[] }[];
};

export type ConnectorView = {
  readonly name: string;
  readonly transport: "stdio" | "http";
  readonly runs: string;
  readonly origin: ConnectorOrigin;
  readonly attached: boolean;
  // Whose approval it carries, next to the account asked about. The IDs stay here.
  readonly account: "current" | "other" | "unknown";
  readonly valueNames: readonly string[];
  readonly tools: readonly {
    readonly tool: string;
    readonly effect: Effect;
    readonly fields: readonly {
      readonly name: string;
      readonly values: readonly string[] | null;
    }[];
  }[];
};

export type ConnectorStatus = {
  readonly name: string;
  readonly state: "connected" | "unavailable" | "detached";
  readonly problem: DraftProblem | null;
  readonly available: readonly string[];
  readonly unavailable: readonly { readonly tool: string; readonly reason: string }[];
};

type Result<T> =
  | ({ readonly ok: true } & T)
  | { readonly ok: false; readonly problem: DraftProblem };

const fail = (problem: DraftProblem) => ({ ok: false as const, problem });

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const maxValueBytes = 8 * 1024;
// A pasted value often carries a space or line end that isn't part of it.
const enteredText = (value: unknown) => {
  const text = typeof value === "string" ? value.trim() : "";
  return text === "" || Buffer.byteLength(text) > maxValueBytes ? undefined : text;
};
const enteredTexts = (values: Readonly<Record<string, unknown>>, names: readonly string[]) => {
  const entries = names.map((name) => [name, enteredText(values[name])] as const);
  return entries.some(([, text]) => text === undefined)
    ? undefined
    : (Object.fromEntries(entries) as Readonly<Record<string, string>>);
};

const headerName = /^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,64}$/;
const envName = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;

const unsupportedRequirements: readonly McpImportRequirement[] = [
  "env_passthrough",
  "env_file",
  "variable_references",
];

const textKeys = (value: unknown) => (isRecord(value) ? Object.keys(value).toSorted() : []);

const resolveCommand = (command: string, searchPath: string | undefined) => {
  if (isAbsolute(command)) return command;
  if (command.includes("/") || command.includes("\\")) return undefined;
  return Bun.which(command, { PATH: searchPath ?? process.env.PATH ?? "" }) ?? undefined;
};

const hostOf = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return "";
  }
};

const runsOf = (config: McpConfig) =>
  config.transport === "stdio"
    ? `${config.command}${config.args?.length ? ` with ${config.args.length} argument${config.args.length === 1 ? "" : "s"}` : ""}`
    : hostOf(config.url);

const readSourceFile = async (file: string) => {
  if (!isAbsolute(file)) return fail("file_unreadable");
  const info = await stat(file).catch(() => undefined);
  if (!info?.isFile()) return fail("file_unreadable");
  if (info.size > maxImportBytes) return fail("file_too_large");
  const content = await readFile(file, "utf8").catch(() => undefined);
  return content === undefined ? fail("file_unreadable") : { ok: true as const, content };
};

export const previewImportFile = async (
  source: McpImportSource,
  file: string,
): Promise<
  Result<{
    readonly preview: McpImportPreview;
    readonly digests: Readonly<Record<string, string>>;
  }>
> => {
  if (!(mcpImportSources as readonly unknown[]).includes(source)) return fail("entry_unavailable");
  const read = await readSourceFile(file);
  if (!read.ok) return read;
  const { preview, selections } = previewMcpImport({ source, content: read.content });
  return {
    ok: true,
    preview,
    digests: Object.fromEntries([...selections].map(([id, { entryDigest }]) => [id, entryDigest])),
  };
};

type Plan = {
  readonly config: McpConfig;
  readonly needs: Needs;
  readonly launch: LaunchView | null;
  readonly origin: ConnectorOrigin;
  readonly allow: readonly string[] | null;
  readonly deny: readonly string[];
};

const planImport = async (
  draft: Extract<ConnectorDraft, { kind: "import" }>,
  options: AdminOptions,
): Promise<Result<{ readonly plan: Plan }>> => {
  const read = await readSourceFile(draft.file);
  if (!read.ok) return read;
  const found = readMcpImportEntry(
    { source: draft.source, content: read.content },
    draft.id,
    draft.entryDigest,
  );
  if (!found.ok)
    return fail(
      found.reason === "changed"
        ? "entry_changed"
        : found.reason === "not_found"
          ? "entry_not_found"
          : "entry_unavailable",
    );
  const { candidate, selection, entry } = found;
  if (candidate.state === "disabled") return fail("entry_disabled");
  if (candidate.state === "unavailable" || !candidate.transport) return fail("entry_unavailable");
  if (candidate.requirements.includes("provider_authorization"))
    return fail("provider_authorization");
  if (candidate.requirements.some((need) => unsupportedRequirements.includes(need)))
    return fail("unsupported_requirement");
  const name = draft.name ?? candidate.serverName;
  if (!name || !isMcpIdentifier(name) || name.length > 64) return fail("invalid_name");
  const origin: ConnectorOrigin = {
    kind: "import",
    source: draft.source,
    candidate: candidate.id,
    entryDigest: selection.entryDigest,
  };
  const tools = { allow: candidate.tools.allow, deny: candidate.tools.deny };
  if (candidate.transport === "stdio") {
    const command = resolveCommand(String(entry.command).trim(), options.searchPath);
    if (!command) return fail("command_not_found");
    const args = Array.isArray(entry.args) ? (entry.args as string[]) : [];
    const cwd = typeof entry.cwd === "string" ? entry.cwd : undefined;
    if (cwd !== undefined && !isAbsolute(cwd)) return fail("entry_unavailable");
    const valueNames = textKeys(entry.env);
    const checked = await checkLaunch({ command, args, ...(cwd ? { cwd } : {}), valueNames });
    if (!checked.ok) return fail(checked.problem);
    if (!(await plainArguments(args))) return fail("argument_needs_entry");
    return {
      ok: true,
      plan: {
        config: { name, transport: "stdio", command, args, ...(cwd ? { cwd } : {}) },
        needs: { env: valueNames, headers: [] },
        launch: checked.launch,
        origin,
        ...tools,
      },
    };
  }
  const url = String(entry.url);
  const headers = [
    ...textKeys(entry.http_headers),
    ...textKeys(entry.env_http_headers),
    ...textKeys(entry.headers),
  ].map((header) => ({ name: header, bearer: false }));
  if (typeof entry.bearer_token_env_var === "string")
    headers.push({ name: "Authorization", bearer: true });
  if (new Set(headers.map(({ name: header }) => header.toLowerCase())).size !== headers.length)
    return fail("unsupported_requirement");
  const endpoint = mcpEndpointProblem(url, headers.length > 0);
  if (endpoint) return fail(endpoint);
  if (credentialInAddress(url)) return fail("credential_in_address");
  if (!plainAddress(url)) return fail("address_needs_entry");
  return {
    ok: true,
    plan: {
      config: { name, transport: "http", url },
      needs: { env: [], headers },
      launch: null,
      origin,
      ...tools,
    },
  };
};

const planCustom = async (
  draft: Extract<ConnectorDraft, { kind: "custom" }>,
  options: AdminOptions,
): Promise<Result<{ readonly plan: Plan }>> => {
  if (!isMcpIdentifier(draft.name) || draft.name.length > 64) return fail("invalid_name");
  const origin = { kind: "custom" } as const;
  if (draft.transport === "stdio") {
    const args = draft.args ?? [];
    const env = draft.env ?? [];
    if (!args.every((arg) => typeof arg === "string" && !arg.includes("\0")))
      return fail("invalid_value");
    if (!env.every((name) => envName.test(name)) || new Set(env).size !== env.length)
      return fail("invalid_value");
    const command = resolveCommand(draft.command.trim(), options.searchPath);
    if (!command) return fail("command_not_found");
    const checked = await checkLaunch({ command, args, valueNames: env });
    if (!checked.ok) return fail(checked.problem);
    return {
      ok: true,
      plan: {
        config: { name: draft.name, transport: "stdio", command, args },
        needs: { env: env.toSorted(), headers: [] },
        launch: checked.launch,
        origin,
        allow: null,
        deny: [],
      },
    };
  }
  const headers = draft.headers ?? [];
  if (
    !headers.every((name) => headerName.test(name)) ||
    new Set(headers.map((name) => name.toLowerCase())).size !== headers.length
  )
    return fail("invalid_value");
  const endpoint = mcpEndpointProblem(draft.url, headers.length > 0);
  if (endpoint) return fail(endpoint);
  if (credentialInAddress(draft.url)) return fail("credential_in_address");
  return {
    ok: true,
    plan: {
      config: { name: draft.name, transport: "http", url: draft.url },
      needs: { env: [], headers: headers.map((name) => ({ name, bearer: false })) },
      launch: null,
      origin,
      allow: null,
      deny: [],
    },
  };
};

const plan = (draft: ConnectorDraft, options: AdminOptions) =>
  draft.kind === "import" ? planImport(draft, options) : planCustom(draft, options);

// Only the exact start the person saw and approved may run.
const approvalProblem = (planned: Plan, draft: ConnectorDraft) => {
  if (planned.launch === null) return undefined;
  const given = "launch" in draft ? draft.launch : undefined;
  if (given === undefined) return "launch_not_approved" as const;
  return given === planned.launch.approval ? undefined : ("launch_changed" as const);
};

// Every listed value must be typed by the person, and nothing else is accepted.
const withValues = (planned: Plan, secrets: SecretInput): McpConfig | undefined => {
  const env = secrets.env ?? {};
  const headers = secrets.headers ?? {};
  if (!isRecord(env) || !isRecord(headers)) return undefined;
  const wantedEnv = new Set(planned.needs.env);
  const wantedHeaders = new Map(planned.needs.headers.map((entry) => [entry.name, entry.bearer]));
  if (Object.keys(env).some((name) => !wantedEnv.has(name))) return undefined;
  if (Object.keys(headers).some((name) => !wantedHeaders.has(name))) return undefined;
  const envTexts = enteredTexts(env, [...wantedEnv]);
  const headerTexts = enteredTexts(headers, [...wantedHeaders.keys()]);
  if (!envTexts || !headerTexts) return undefined;
  const { config } = planned;
  if (config.transport === "stdio") return wantedEnv.size ? { ...config, env: envTexts } : config;
  if (!wantedHeaders.size) return config;
  return {
    ...config,
    headers: Object.fromEntries(
      [...wantedHeaders].map(([name, bearer]) => [
        name,
        bearer ? `Bearer ${headerTexts[name]}` : headerTexts[name]!,
      ]),
    ),
  };
};

const viewOf = (planned: Plan): DraftView => ({
  name: planned.config.name,
  transport: planned.config.transport,
  runs: runsOf(planned.config),
  needs: planned.needs,
  launch: planned.launch,
  sourceTools: { allow: planned.allow, deny: planned.deny },
});

const recordsFile = (dir: string) => join(dir, connectorsFileName);

export const describeDraft = async (
  draft: ConnectorDraft,
  options: AdminOptions,
): Promise<Result<{ readonly draft: DraftView }>> => {
  if (!options.account) return fail("account_missing");
  const planned = await plan(draft, options);
  if (!planned.ok) return planned;
  const taken = (await readConnectorRecords(recordsFile(options.dir))).some(
    ({ name }) => name === planned.plan.config.name,
  );
  if (taken) return fail("name_taken");
  return { ok: true, draft: viewOf(planned.plan) };
};

type Discovery = Awaited<ReturnType<Connect>>;

const discover = async (config: McpConfig, options: AdminOptions) => {
  const connect = options.connect ?? connectMcpServer;
  try {
    const connection = await connect(config);
    return { ok: true as const, connection };
  } catch (error) {
    return fail(error instanceof McpSignInRefused ? "sign_in_refused" : "connection_failed");
  }
};

const reviewTools = (planned: Plan, connection: Discovery): readonly ToolReview[] =>
  connection.catalog.map((tool): ToolReview => {
    const review = reviewSchema(
      tool.name,
      connection.tools.get(canonicalTool(planned.config.name, tool.name)),
    );
    const outsideSource =
      (planned.allow !== null && !planned.allow.includes(tool.name)) ||
      planned.deny.includes(tool.name);
    const problem = review.problem ?? (outsideSource ? "not_allowed_in_source" : null);
    return {
      tool: tool.name,
      contract: tool.contract,
      description: tool.description,
      serverSaysReadOnly: tool.readOnlyHint,
      serverSaysDestructive: tool.destructiveHint,
      suggestedEffect: suggestedEffect(tool.name),
      available: problem === null,
      problem,
      fields: review.fields.map((field) => ({
        ...field,
        freeText: freeTextFields.has(field.name),
      })),
    };
  });

export const inspectDraft = async (
  draft: ConnectorDraft,
  secrets: SecretInput,
  options: AdminOptions,
): Promise<Result<{ readonly inspection: Inspection }>> => {
  const planned = await plan(draft, options);
  if (!planned.ok) return planned;
  const config = withValues(planned.plan, secrets);
  if (!config) return fail("missing_value");
  const unprotected = valueProblem(config);
  if (unprotected) return fail(unprotected);
  const approval = approvalProblem(planned.plan, draft);
  if (approval) return fail(approval);
  const discovered = await discover(config, options);
  if (!discovered.ok) return discovered;
  try {
    return {
      ok: true,
      inspection: {
        ...viewOf(planned.plan),
        tools: reviewTools(planned.plan, discovered.connection),
        unnamedTools: discovered.connection.unnamed,
        withheldTools: discovered.connection.withheld,
      },
    };
  } finally {
    await discovered.connection.close();
  }
};

const maxAllowedValue = 200;

// Checks each chosen tool against the fresh review, so a saved tool always
// passes the shared gate as long as the server keeps it the same.
const reviewedChoice = (
  choice: unknown,
  reviews: ReadonlyMap<string, ToolReview>,
): ReviewedTool | undefined => {
  if (!isRecord(choice) || typeof choice.tool !== "string") return undefined;
  const review = reviews.get(choice.tool);
  if (!review?.available) return undefined;
  if (!(connectorEffects as readonly unknown[]).includes(choice.effect)) return undefined;
  if (!Array.isArray(choice.fields)) return undefined;
  const byName = new Map(review.fields.map((field) => [field.name, field]));
  const chosen = new Map<string, ReviewedField>();
  for (const raw of choice.fields as unknown[]) {
    if (!isRecord(raw) || typeof raw.name !== "string" || chosen.has(raw.name)) return undefined;
    const field = byName.get(raw.name);
    if (!field || field.problem !== null) return undefined;
    const freeText = freeTextFields.has(field.name);
    const values = raw.values;
    if (values !== undefined) {
      if (
        !Array.isArray(values) ||
        values.length === 0 ||
        values.length > 50 ||
        !values.every(
          (value) =>
            typeof value === "string" &&
            value.trim() === value &&
            value !== "" &&
            value.length <= maxAllowedValue &&
            (field.values === null || field.values.includes(value)),
        )
      )
        return undefined;
    } else if (!freeText) return undefined;
    chosen.set(field.name, {
      name: field.name,
      required: field.required,
      ...(field.description ? { description: field.description } : {}),
      ...(values === undefined ? {} : { values: [...new Set(values as string[])] }),
    });
  }
  if (review.fields.some((field) => field.required && !chosen.has(field.name))) return undefined;
  return {
    tool: review.tool,
    effect: choice.effect as Effect,
    description: review.description || review.tool.replaceAll("_", " "),
    contract: review.contract,
    fields: [...chosen.values()],
  };
};

export const enableDraft = async (
  draft: ConnectorDraft,
  secrets: SecretInput,
  choices: readonly ToolChoice[],
  options: AdminOptions,
): Promise<Result<{ readonly connector: ConnectorView }>> => {
  const { account } = options;
  if (!account) return fail("account_missing");
  if (!Array.isArray(choices) || choices.length === 0) return fail("no_reviewed_tools");
  const planned = await plan(draft, options);
  if (!planned.ok) return planned;
  const file = recordsFile(options.dir);
  if ((await readConnectorRecords(file)).some(({ name }) => name === planned.plan.config.name))
    return fail("name_taken");
  const config = withValues(planned.plan, secrets);
  if (!config) return fail("missing_value");
  const unprotected = valueProblem(config);
  if (unprotected) return fail(unprotected);
  const approval = approvalProblem(planned.plan, draft);
  if (approval) return fail(approval);
  const discovered = await discover(config, options);
  if (!discovered.ok) return discovered;
  let tools: ReviewedTool[];
  try {
    const reviews = new Map(
      reviewTools(planned.plan, discovered.connection).map((review) => [review.tool, review]),
    );
    const changed = choices.some(
      (choice) =>
        reviews.has(choice?.tool) && reviews.get(choice.tool)!.contract !== choice.contract,
    );
    if (changed) return fail("tool_changed");
    const reviewed = choices.map((choice) => reviewedChoice(choice, reviews));
    if (reviewed.some((tool) => tool === undefined)) return fail("invalid_tool_choice");
    tools = reviewed as ReviewedTool[];
    if (new Set(tools.map(({ tool }) => tool)).size !== tools.length)
      return fail("invalid_tool_choice");
  } finally {
    await discovered.connection.close();
  }
  const record: ConnectorRecord = {
    ...config,
    attached: true,
    launch: planned.plan.launch?.approval ?? null,
    origin: planned.plan.origin,
    account,
    tools,
  };
  const current = await readConnectorRecords(file);
  if (current.some(({ name }) => name === record.name)) return fail("name_taken");
  await writeConnectorRecords(file, [...current, record]);
  return { ok: true, connector: connectorView(record, account) };
};

export const connectorView = (record: ConnectorRecord, account?: string): ConnectorView => ({
  name: record.name,
  transport: record.transport,
  runs: runsOf(record),
  origin: record.origin,
  attached: record.attached,
  account: !account ? "unknown" : record.account === account ? "current" : "other",
  valueNames: Object.keys(
    (record.transport === "stdio" ? record.env : record.headers) ?? {},
  ).toSorted(),
  tools: record.tools.map(({ tool, effect, fields }) => ({
    tool,
    effect,
    fields: fields.map(({ name, values }) => ({ name, values: values ?? null })),
  })),
});

export const listConnectors = async (
  options: AdminOptions,
): Promise<{
  readonly connectors: readonly ConnectorView[];
  readonly presets: readonly ConnectorPreset[];
}> => ({
  connectors: (await readConnectorRecords(recordsFile(options.dir))).map((record) =>
    connectorView(record, options.account),
  ),
  presets: connectorPresets,
});

const change = async (
  options: AdminOptions,
  name: string,
  update: (record: ConnectorRecord) => ConnectorRecord | undefined,
): Promise<Result<object>> => {
  const file = recordsFile(options.dir);
  const records = await readConnectorRecords(file);
  if (!records.some((record) => record.name === name)) return fail("not_found");
  await writeConnectorRecords(
    file,
    records.flatMap((record) => {
      if (record.name !== name) return [record];
      const next = update(record);
      return next ? [next] : [];
    }),
  );
  return { ok: true };
};

export const setAttached = (options: AdminOptions, name: string, attached: boolean) =>
  change(options, name, (record) => ({ ...record, attached }));

export const removeConnector = (options: AdminOptions, name: string) =>
  change(options, name, () => undefined);

// Connects with the saved review, only for the account that approved it, and
// reports which reviewed tools the server still offers unchanged. It calls no tool.
export const checkConnector = async (
  options: AdminOptions,
  name: string,
): Promise<Result<{ readonly status: ConnectorStatus }>> => {
  const record = (await readConnectorRecords(recordsFile(options.dir))).find(
    (entry) => entry.name === name,
  );
  if (!record) return fail("not_found");
  if (!record.attached)
    return {
      ok: true,
      status: { name, state: "detached", problem: null, available: [], unavailable: [] },
    };
  const { tools } = record;
  const problem = !options.account
    ? "account_missing"
    : record.account !== options.account
      ? "other_account"
      : await recordProblem(record);
  const discovered = problem ? fail(problem) : await discover(configOf(record), options);
  if (!discovered.ok)
    return {
      ok: true,
      status: {
        name,
        state: "unavailable",
        problem: discovered.problem,
        available: [],
        unavailable: tools.map(({ tool }) => ({ tool, reason: "not connected" })),
      },
    };
  try {
    const available: string[] = [];
    const unavailable: { tool: string; reason: string }[] = [];
    for (const tool of tools) {
      const schema = discovered.connection.tools.get(canonicalTool(name, tool.tool));
      const offered = discovered.connection.catalog.find((entry) => entry.name === tool.tool);
      const fits = offered !== undefined && offered.contract === tool.contract;
      if (fits) available.push(tool.tool);
      else
        unavailable.push({
          tool: tool.tool,
          reason: schema === undefined ? "no longer offered" : "changed since review",
        });
    }
    return {
      ok: true,
      status: {
        name,
        state: "connected",
        problem: null,
        available,
        unavailable,
      },
    };
  } finally {
    await discovered.connection.close();
  }
};

export const isConnectorDraft = (value: unknown): value is ConnectorDraft => {
  if (!isRecord(value)) return false;
  if (value.kind === "import")
    return (
      (mcpImportSources as readonly unknown[]).includes(value.source) &&
      typeof value.file === "string" &&
      typeof value.id === "string" &&
      (value.entryDigest === undefined || typeof value.entryDigest === "string") &&
      (value.name === undefined || typeof value.name === "string") &&
      (value.launch === undefined || typeof value.launch === "string")
    );
  if (value.kind !== "custom" || typeof value.name !== "string") return false;
  if (value.transport === "stdio")
    return (
      typeof value.command === "string" &&
      (value.args === undefined || Array.isArray(value.args)) &&
      (value.env === undefined || Array.isArray(value.env)) &&
      (value.launch === undefined || typeof value.launch === "string")
    );
  return (
    value.transport === "http" &&
    typeof value.url === "string" &&
    (value.headers === undefined || Array.isArray(value.headers))
  );
};
