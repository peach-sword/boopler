import { stat } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { parseArgs } from "node:util";

import {
  checkConnector,
  describeDraft,
  enableDraft,
  inspectDraft,
  isConnectorDraft,
  listConnectors,
  previewImportFile,
  removeConnector,
  setAttached,
  type AdminOptions,
  type SecretInput,
  type ToolChoice,
} from "./connector-admin.ts";
import { mcpImportSources, type McpImportSource } from "./mcp-import.ts";

export const connectorUsage = `connectors list|status|attach|detach|remove|preview|describe|inspect|enable --dir <folder> [--account <ID>]
  list                                   enabled connectors and presets
  status --name <connector>              connect and compare the reviewed tools
  attach|detach|remove --name <connector>
  preview --source codex|claude_desktop|cursor --file <absolute path>
  describe|inspect|enable                read one JSON request from standard input

A connector belongs to the account that enables it. Without --account the command asks this
edition's stored key or sign-in; list shows the account's match only with --account.

Each value is one key or token of 8 or more letters, digits and . _ ~ + / - (= at the end), alone,
as "Bearer <token>" or as "Basic <base64 of name:password>". Other formats, such as addresses,
JSON, cookies, signed tokens (JWT), key files and text with spaces, aren't available yet.`;

const maxInputBytes = 256 * 1024;

const readInput = async (): Promise<Record<string, unknown>> => {
  const text = await Bun.stdin.text();
  if (Buffer.byteLength(text) > maxInputBytes) throw new Error("the request is too large");
  const value: unknown = JSON.parse(text);
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new Error("the request must be a JSON object");
  return value as Record<string, unknown>;
};

const secretsOf = (value: unknown): SecretInput =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as SecretInput)
    : {};

// One JSON answer on standard output. A refusal is an answer with a fixed
// problem code; an error names no value the person typed.
export const runConnectorCli = async (
  argv: readonly string[],
  extra: Omit<AdminOptions, "dir" | "account"> & {
    readonly currentAccount: (dir: string) => Promise<string | undefined>;
  },
) => {
  const [action, ...rest] = argv;
  const { values } = parseArgs({
    args: rest,
    options: {
      dir: { type: "string" },
      name: { type: "string" },
      source: { type: "string" },
      file: { type: "string" },
      account: { type: "string" },
    },
    strict: true,
  });
  const dir = values.dir;
  if (!dir || !isAbsolute(dir) || !(await stat(dir).catch(() => undefined))?.isDirectory())
    throw new Error("--dir must name an existing profile folder");
  if (values.account !== undefined && !/^[\w:.-]{1,100}$/.test(values.account))
    throw new Error("--account must be an account ID");
  const { currentAccount, ...rules } = extra;
  const account =
    values.account ??
    (action === "status" || action === "describe" || action === "enable"
      ? await currentAccount(dir)
      : undefined);
  const options: AdminOptions = { dir, ...rules, ...(account ? { account } : {}) };
  const answer = await (async (): Promise<unknown> => {
    if (action === "list") return { ok: true, ...(await listConnectors(options)) };
    if (action === "preview") {
      if (!(mcpImportSources as readonly unknown[]).includes(values.source))
        throw new Error("--source is codex, claude_desktop or cursor");
      return previewImportFile(values.source as McpImportSource, values.file ?? "");
    }
    if (action === "status" || action === "attach" || action === "detach" || action === "remove") {
      const name = values.name;
      if (!name) throw new Error("--name names one connector");
      if (action === "status") return checkConnector(options, name);
      if (action === "remove") return removeConnector(options, name);
      return setAttached(options, name, action === "attach");
    }
    if (action === "describe" || action === "inspect" || action === "enable") {
      const input = await readInput();
      if (!isConnectorDraft(input.draft)) return { ok: false, problem: "invalid_value" };
      if (action === "describe") return describeDraft(input.draft, options);
      if (action === "inspect") return inspectDraft(input.draft, secretsOf(input.values), options);
      return enableDraft(
        input.draft,
        secretsOf(input.values),
        (Array.isArray(input.tools) ? input.tools : []) as ToolChoice[],
        options,
      );
    }
    throw new Error(connectorUsage);
  })();
  console.log(JSON.stringify(answer));
};
