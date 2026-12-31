import { createHash } from "node:crypto";
import { join } from "node:path";
import {
  maxImportBytes,
  maxImportListItems,
  maxImportServers,
  maxImportValueChars,
  previewMcpImport,
  type McpImportCandidate,
  type McpImportInput,
  type McpImportResult,
  type McpImportSource,
} from "./mcp-import.ts";
import { mcpEndpointProblem } from "./mcp-client.ts";

type Expect = (label: string, condition: boolean) => void;
type Scenario = {
  readonly name: string;
  readonly covers: string;
  readonly run: (expect: Expect, preview: (input: McpImportInput) => McpImportResult) => void;
};

const secretMarker = "BUTLER-DUMMY-SECRET";
const fixtureDir = join(import.meta.dir, "fixtures", "mcp-import");
const fixtureFiles = {
  codex: "codex-config.toml",
  claude_desktop: "claude-desktop-config.json",
  cursor: "cursor-mcp.json",
} as const satisfies Record<McpImportSource, string>;

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
const readFixtures = async () =>
  Object.fromEntries(
    await Promise.all(
      Object.entries(fixtureFiles).map(async ([source, file]) => [
        source,
        await Bun.file(join(fixtureDir, file)).text(),
      ]),
    ),
  ) as Record<McpImportSource, string>;

const fixtures = await readFixtures();
const fixtureDigests = Object.values(fixtures).map(sha256);

const byLabel = (result: McpImportResult, label: string) =>
  result.preview.candidates.find((candidate) => candidate.label === label);

type Expected = Partial<Pick<McpImportCandidate, "transport" | "state" | "serverName">> & {
  readonly reasons?: readonly string[];
  readonly requirements?: readonly string[];
  readonly allow?: readonly string[] | null;
  readonly deny?: readonly string[];
};

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const selectionOf = (result: McpImportResult, label: string) =>
  result.selections.get(byLabel(result, label)!.id)!;

const expectCandidate = (
  expect: Expect,
  result: McpImportResult,
  label: string,
  expected: Expected,
) => {
  const candidate = byLabel(result, label);
  expect(`${label} present`, candidate !== undefined);
  if (!candidate) return;
  if (expected.transport !== undefined)
    expect(`${label} transport ${expected.transport}`, candidate.transport === expected.transport);
  if (expected.state)
    expect(`${label} state ${expected.state}`, candidate.state === expected.state);
  if (expected.serverName !== undefined)
    expect(`${label} server name`, candidate.serverName === expected.serverName);
  expect(`${label} reasons`, same(candidate.reasons, expected.reasons ?? []));
  expect(`${label} requirements`, same(candidate.requirements, expected.requirements ?? []));
  if (expected.allow !== undefined)
    expect(`${label} allow list`, same(candidate.tools.allow, expected.allow));
  if (expected.deny !== undefined)
    expect(`${label} deny list`, same(candidate.tools.deny, expected.deny));
};

const servers = (count: number) =>
  JSON.stringify({
    mcpServers: Object.fromEntries(
      Array.from({ length: count }, (_, index) => [
        `server${index}`,
        { command: "fixture-server" },
      ]),
    ),
  });

const scenarios: readonly Scenario[] = [
  {
    name: "codex documented shapes",
    covers: "stdio, HTTPS, loopback fixture, disabled, auth references, tool restrictions",
    run: (expect, preview) => {
      const result = preview({ source: "codex", content: fixtures.codex });
      expect("read", result.preview.status === "read");
      expect("candidate count", result.preview.candidates.length === 13);
      expectCandidate(expect, result, "docs", { transport: "stdio", state: "ready_for_review" });
      expectCandidate(expect, result, "notes", {
        transport: "stdio",
        state: "needs_setup",
        requirements: ["env_values"],
        allow: ["read_note", "search_notes"],
        deny: ["delete_note"],
      });
      expectCandidate(expect, result, "tickets", {
        transport: "http",
        state: "needs_setup",
        requirements: ["bearer_token_env_reference"],
      });
      expectCandidate(expect, result, "wiki", {
        transport: "http",
        state: "disabled",
        reasons: ["disabled_in_source"],
        requirements: ["header_env_references", "header_values"],
      });
      expectCandidate(expect, result, "calendar", {
        transport: "http",
        state: "needs_setup",
        requirements: ["provider_authorization"],
      });
      expectCandidate(expect, result, "plain", {
        state: "unavailable",
        reasons: ["https_required"],
      });
      expectCandidate(expect, result, "helper", {
        state: "unavailable",
        reasons: ["unsupported_option"],
      });
      expectCandidate(expect, result, "both", {
        transport: null,
        state: "unavailable",
        reasons: ["ambiguous_transport"],
      });
      expectCandidate(expect, result, "firstparty", {
        state: "unavailable",
        reasons: ["unsupported_auth"],
        requirements: [],
      });
      expectCandidate(expect, result, "rules", {
        state: "needs_setup",
        requirements: ["source_tool_rules"],
        allow: null,
      });
      expectCandidate(expect, result, "locked", { state: "ready_for_review", allow: [], deny: [] });
      expectCandidate(expect, result, "local-fixture", {
        transport: "http",
        state: "ready_for_review",
        serverName: "local_fixture",
      });
      expectCandidate(expect, result, "typo", {
        state: "unavailable",
        reasons: ["malformed_field"],
      });
      expect(
        "a selection for every candidate",
        result.preview.candidates.every((candidate) => result.selections.has(candidate.id)),
      );
    },
  },
  {
    name: "claude desktop documented shapes",
    covers: "stdio with env, remote URL not in this file, malformed and unknown fields",
    run: (expect, preview) => {
      const result = preview({ source: "claude_desktop", content: fixtures.claude_desktop });
      expect("read", result.preview.status === "read");
      expect("candidate count", result.preview.candidates.length === 6);
      expectCandidate(expect, result, "filesystem", {
        transport: "stdio",
        state: "ready_for_review",
      });
      expectCandidate(expect, result, "weather", {
        state: "needs_setup",
        requirements: ["env_values"],
      });
      expectCandidate(expect, result, "remote", {
        transport: null,
        state: "unavailable",
        reasons: ["unsupported_transport"],
      });
      expectCandidate(expect, result, "broken", {
        state: "unavailable",
        reasons: ["malformed_field"],
      });
      expectCandidate(expect, result, "extra", {
        state: "unavailable",
        reasons: ["unsupported_option"],
      });
      expectCandidate(expect, result, "empty", {
        transport: null,
        state: "unavailable",
        reasons: ["missing_transport"],
      });
    },
  },
  {
    name: "cursor documented shapes",
    covers: "stdio, HTTPS with headers and OAuth, SSE, URL credentials, variables, duplicates",
    run: (expect, preview) => {
      const result = preview({ source: "cursor", content: fixtures.cursor });
      expect("read", result.preview.status === "read");
      expect("candidate count", result.preview.candidates.length === 8);
      expectCandidate(expect, result, "search", {
        transport: "stdio",
        state: "needs_setup",
        requirements: ["env_file", "variable_references"],
      });
      expectCandidate(expect, result, "issues", {
        transport: "http",
        state: "needs_setup",
        requirements: ["header_values", "variable_references"],
      });
      expectCandidate(expect, result, "design", {
        transport: "http",
        state: "needs_setup",
        requirements: ["provider_authorization"],
      });
      expectCandidate(expect, result, "stream", {
        transport: null,
        state: "unavailable",
        reasons: ["unsupported_transport"],
      });
      expectCandidate(expect, result, "leaky", {
        state: "unavailable",
        reasons: ["invalid_endpoint"],
      });
      expectCandidate(expect, result, "templated", {
        state: "needs_setup",
        requirements: ["variable_references"],
      });
      expectCandidate(expect, result, "clock", {
        state: "unavailable",
        reasons: ["duplicate_name"],
      });
      expectCandidate(expect, result, "twice", {
        state: "unavailable",
        reasons: ["duplicate_field"],
      });
    },
  },
  {
    name: "empty configurations",
    covers: "empty file, no server table, empty server table",
    run: (expect, preview) => {
      for (const input of [
        { source: "codex", content: "" },
        { source: "codex", content: 'model = "fixture-model"\n' },
        { source: "codex", content: "[mcp_servers]\n" },
        { source: "claude_desktop", content: "{}" },
        { source: "cursor", content: '﻿{ "mcpServers": {} }' },
      ] as const) {
        const { preview: found } = preview(input);
        expect(
          `${input.source} empty reads as no candidates`,
          found.status === "read" && found.candidates.length === 0,
        );
      }
    },
  },
  {
    name: "invalid syntax and shape",
    covers: "broken TOML and JSON, redefined TOML keys, wrong roots, unknown source",
    run: (expect, preview) => {
      const cases: readonly [unknown, string][] = [
        [
          { source: "codex", content: `[mcp_servers.x\ncommand = "${secretMarker}-toml"` },
          "invalid_syntax",
        ],
        [
          {
            source: "codex",
            content: `[mcp_servers.x]\ncommand = "a"\ncommand = "${secretMarker}-redefined"`,
          },
          "invalid_syntax",
        ],
        [{ source: "codex", content: `a = ${"[".repeat(50_000)}` }, "invalid_syntax"],
        [
          { source: "cursor", content: `{"mcpServers": {"x": {"command": "${secretMarker}-json"` },
          "invalid_syntax",
        ],
        [{ source: "cursor", content: '{"mcpServers": []}' }, "invalid_shape"],
        [{ source: "claude_desktop", content: "[]" }, "invalid_shape"],
        [{ source: "codex", content: 'mcp_servers = "none"' }, "invalid_shape"],
        [
          {
            source: "cursor",
            content: '{"mcpServers": {}, "mcpServers": {"x": {"command": "y"}}}',
          },
          "duplicate_key",
        ],
        [{ source: "vscode", content: "{}" }, "unsupported_source"],
        [{ source: "cursor", content: { mcpServers: {} } }, "invalid_input"],
      ];
      for (const [input, reason] of cases) {
        const { preview: found } = preview(input as McpImportInput);
        expect(
          `refused as ${reason}`,
          found.status === "unavailable" &&
            found.reason === reason &&
            found.candidates.length === 0,
        );
      }
    },
  },
  {
    name: "size limits",
    covers: "file bytes, server count, list length, value length",
    run: (expect, preview) => {
      const padding = "x".repeat(maxImportBytes);
      expect(
        "oversized file refused",
        preview({ source: "cursor", content: `{"pad": "${padding}", "mcpServers": {}}` }).preview
          .reason === "too_large",
      );
      expect(
        "multi-byte file measured in bytes",
        preview({ source: "cursor", content: `{"pad": "${"é".repeat(maxImportBytes / 2)}"}` })
          .preview.reason === "too_large",
      );
      expect(
        "server limit holds",
        preview({ source: "cursor", content: servers(maxImportServers) }).preview.status === "read",
      );
      expect(
        "too many servers refused",
        preview({ source: "cursor", content: servers(maxImportServers + 1) }).preview.reason ===
          "too_many_servers",
      );
      const long = preview({
        source: "claude_desktop",
        content: JSON.stringify({
          mcpServers: {
            args: {
              command: "fixture-server",
              args: Array.from({ length: maxImportListItems + 1 }, () => "a"),
            },
            value: { command: "x".repeat(maxImportValueChars + 1) },
          },
        }),
      });
      expectCandidate(expect, long, "args", { state: "unavailable", reasons: ["field_too_large"] });
      expectCandidate(expect, long, "value", {
        state: "unavailable",
        reasons: ["field_too_large"],
      });
    },
  },
  {
    name: "names and identities",
    covers: "deterministic IDs, name mapping, colliding names, unsafe labels",
    run: (expect, preview) => {
      const content =
        '[mcp_servers."my-server"]\ncommand = "a"\n[mcp_servers.my_server]\ncommand = "b"\n[mcp_servers."???"]\ncommand = "c"\n[mcp_servers."ok/name"]\ncommand = "d"\n';
      const first = preview({ source: "codex", content });
      const again = preview({ source: "codex", content });
      expect(
        "same input gives the same preview",
        JSON.stringify(first.preview) === JSON.stringify(again.preview),
      );
      const reordered = preview({
        source: "codex",
        content:
          '[mcp_servers."ok/name"]\ncommand = "d"\n[mcp_servers."???"]\ncommand = "c"\n[mcp_servers.my_server]\ncommand = "b"\n[mcp_servers."my-server"]\ncommand = "a"\n',
      });
      expect(
        "entry order does not matter",
        JSON.stringify(first.preview) === JSON.stringify(reordered.preview),
      );
      expectCandidate(expect, first, "my-server", {
        serverName: "my_server",
        reasons: ["duplicate_name"],
      });
      expectCandidate(expect, first, "my_server", {
        serverName: "my_server",
        reasons: ["duplicate_name"],
      });
      const unnamed = first.preview.candidates.find((candidate) => candidate.serverName === null);
      expect(
        "unmappable name unavailable",
        unnamed?.label === null && unnamed.reasons.includes("invalid_name"),
      );
      const slashed = first.preview.candidates.find(
        (candidate) => candidate.serverName === "ok_name",
      );
      expect(
        "unsafe label hidden, name still mapped",
        slashed?.label === null && slashed.state === "ready_for_review",
      );
      const ids = first.preview.candidates.map((candidate) => candidate.id);
      expect("ids unique", new Set(ids).size === ids.length);
      expect(
        "ids carry the source and a hash",
        ids.every((id) => /^codex:[0-9a-f]{16}$/.test(id)),
      );
      const cursor = preview({
        source: "cursor",
        content: '{"mcpServers": {"my-server": {"command": "a"}}}',
      });
      expect(
        "same name in another source gets another id",
        !ids.includes(cursor.preview.candidates[0]!.id),
      );
    },
  },
  {
    name: "no widened permissions",
    covers: "empty and unrepresentable allow lists, deny lists, frozen preview",
    run: (expect, preview) => {
      const result = preview({
        source: "codex",
        content: [
          '[mcp_servers.none]\ncommand = "a"\nenabled_tools = []',
          '[mcp_servers.spaced]\ncommand = "a"\nenabled_tools = ["read note"]',
          '[mcp_servers.denied]\ncommand = "a"\ndisabled_tools = ["drop table"]',
        ].join("\n"),
      });
      expectCandidate(expect, result, "none", { state: "ready_for_review", allow: [] });
      expectCandidate(expect, result, "spaced", {
        state: "needs_setup",
        requirements: ["source_tool_rules"],
        allow: [],
      });
      expectCandidate(expect, result, "denied", {
        state: "needs_setup",
        requirements: ["source_tool_rules"],
        allow: null,
      });
      expect("preview is frozen", Object.isFrozen(result.preview.candidates[0]?.tools.allow));
      let changed = true;
      try {
        (result.preview.candidates as McpImportCandidate[]).push(result.preview.candidates[0]!);
      } catch {
        changed = false;
      }
      expect("preview cannot be extended", !changed);
    },
  },
  {
    name: "source tool exposure rules",
    covers: "Codex omit_tools_from needs manual setup when it withholds tools",
    run: (expect, preview) => {
      const result = preview({
        source: "codex",
        content: [
          '[mcp_servers.hidden]\ncommand = "a"\nomit_tools_from = ["code_mode", "deferred", "direct"]',
          '[mcp_servers.shown]\ncommand = "a"\nomit_tools_from = []',
        ].join("\n"),
      });
      expectCandidate(expect, result, "hidden", {
        state: "needs_setup",
        requirements: ["source_tool_rules"],
      });
      expectCandidate(expect, result, "shown", { state: "ready_for_review" });
    },
  },
  {
    name: "endpoint parity",
    covers: "the transport's endpoint rule, deferred only for Cursor's documented variables",
    run: (expect, preview) => {
      const urls = [
        "http://plain.example.com/${env:FIXTURE_HOST}/mcp",
        "http://plain.example.com/${unknown}/mcp",
        "https://ada:secret@host.example.com/${userHome}/mcp",
        "http://127.0.0.1:8123/mcp",
        "https://host.example.com/mcp",
      ];
      for (const [index, url] of urls.entries()) {
        const expected = mcpEndpointProblem(url, false);
        for (const source of ["codex", "cursor"] as const) {
          const content =
            source === "codex"
              ? `[mcp_servers.remote]\nurl = ${JSON.stringify(url)}`
              : JSON.stringify({ mcpServers: { remote: { url } } });
          const candidate = preview({ source, content }).preview.candidates[0];
          const deferred = source === "cursor" && index !== 1 && url.includes("${");
          expect(
            `${source} url ${index} follows the shared rule`,
            deferred
              ? candidate?.state === "needs_setup" &&
                  candidate.requirements.includes("variable_references") &&
                  candidate.reasons.length === 0
              : JSON.stringify(candidate?.reasons) === JSON.stringify(expected ? [expected] : []) &&
                  !candidate?.requirements.includes("variable_references"),
          );
        }
      }
    },
  },
  {
    name: "unusable stdio commands",
    covers: "empty and blank commands are malformed in all three formats",
    run: (expect, preview) => {
      for (const [source, content] of [
        ["codex", '[mcp_servers.blank]\ncommand = ""'],
        ["claude_desktop", '{"mcpServers": {"blank": {"command": ""}}}'],
        ["cursor", '{"mcpServers": {"blank": {"type": "stdio", "command": "   "}}}'],
      ] as const)
        expectCandidate(expect, preview({ source, content }), "blank", {
          state: "unavailable",
          reasons: ["malformed_field"],
        });
    },
  },
  {
    name: "selection digests",
    covers: "host-side selection identifies the reviewed entry only",
    run: (expect, preview) => {
      const before = preview({ source: "codex", content: fixtures.codex });
      const edited = preview({
        source: "codex",
        content: fixtures.codex.replace('args = ["--stdio"]', 'args = ["--stdio", "--verbose"]'),
      });
      expect(
        "edited entry changes its digest",
        selectionOf(before, "docs").entryDigest !== selectionOf(edited, "docs").entryDigest,
      );
      expect(
        "other entries keep theirs",
        selectionOf(before, "notes").entryDigest === selectionOf(edited, "notes").entryDigest,
      );
      expect("selection names the source key", selectionOf(before, "docs").serverKey === "docs");
    },
  },
];

const guard = () => {
  const counts = { network: 0, processes: 0, files: 0, environment: 0, logs: 0 };
  const bun = Bun as unknown as Record<string, unknown>;
  const consoleRecord = console as unknown as Record<string, unknown>;
  const restore: (() => void)[] = [];
  const replace = (target: Record<string, unknown>, key: string, counter: keyof typeof counts) => {
    const original = target[key];
    target[key] = () => {
      counts[counter] += 1;
      throw new Error("mcp-import-check refuses this call");
    };
    restore.push(() => (target[key] = original));
  };
  const blocked = Object.assign(
    async () => {
      counts.network += 1;
      throw new Error("mcp-import-check makes no network calls");
    },
    { preconnect: () => {} },
  );
  const originalFetch = globalThis.fetch;
  globalThis.fetch = blocked as unknown as typeof fetch;
  restore.push(() => (globalThis.fetch = originalFetch));
  for (const key of ["connect", "listen", "serve", "udpSocket"]) replace(bun, key, "network");
  for (const key of ["spawn", "spawnSync", "$"]) replace(bun, key, "processes");
  for (const key of ["file", "write"]) replace(bun, key, "files");
  const originalConsole = { ...console };
  const originalEnv = process.env;
  const env = new Proxy(originalEnv, {
    get: (target, key) => {
      counts.environment += 1;
      return Reflect.get(target, key);
    },
    ownKeys: (target) => {
      counts.environment += 1;
      return Reflect.ownKeys(target);
    },
  });
  (process as { env: NodeJS.ProcessEnv }).env = env;
  restore.push(() => ((process as { env: NodeJS.ProcessEnv }).env = originalEnv));
  for (const key of ["log", "info", "warn", "error", "debug", "trace"])
    consoleRecord[key] = () => {
      counts.logs += 1;
    };
  restore.push(() => Object.assign(console, originalConsole));
  return {
    counts,
    restore: () => {
      for (const undo of restore.toReversed()) undo();
    },
  };
};

const leaks = (text: string) =>
  [
    secretMarker,
    "fixture-server",
    "example.",
    "127.0.0.1",
    "/home/",
    "/srv/",
    "${",
    "FIXTURE_",
  ].filter((marker) => text.includes(marker));

const importsOf = async (file: string) =>
  new Bun.Transpiler({ loader: "ts" })
    .scanImports(await Bun.file(join(import.meta.dir, file)).text())
    .map(({ path }) => path)
    .toSorted();

const main = async () => {
  const outcomes: { name: string; covers: string; failed: string[] }[] = [];
  const outputs: string[] = [];
  const isolation = guard();
  try {
    for (const scenario of scenarios) {
      const failed: string[] = [];
      const expect: Expect = (label, condition) => {
        if (!condition) failed.push(label);
      };
      const preview = (input: McpImportInput) => {
        try {
          const result = previewMcpImport(input);
          outputs.push(JSON.stringify(result.preview));
          return result;
        } catch (error) {
          outputs.push(error instanceof Error ? `${error.name}: ${error.message}` : String(error));
          failed.push("preview threw");
          throw error;
        }
      };
      try {
        scenario.run(expect, preview);
      } catch (error) {
        failed.push(`threw: ${error instanceof Error ? error.name : "error"}`);
      }
      outcomes.push({ name: scenario.name, covers: scenario.covers, failed });
    }
  } finally {
    isolation.restore();
  }
  const leaked = [...new Set(outputs.flatMap(leaks))];
  const unchanged = (await readFixtures().then((after) => Object.values(after).map(sha256))).every(
    (digest, index) => digest === fixtureDigests[index],
  );
  const imports = await importsOf("mcp-import.ts");
  const clientImports = await importsOf("mcp-client.ts");
  const isolatedImports =
    JSON.stringify(imports) === JSON.stringify(["./mcp-client.ts", "node:crypto"]) &&
    clientImports.length === 0;
  for (const { name, covers, failed } of outcomes)
    console.log(
      JSON.stringify({
        scenario: name,
        covers,
        pass: failed.length === 0,
        ...(failed.length > 0 ? { failed } : {}),
      }),
    );
  const failures = outcomes.filter(({ failed }) => failed.length > 0).length;
  const { counts } = isolation;
  console.log(
    JSON.stringify({
      summary: true,
      scenarios: outcomes.length,
      passed: outcomes.length - failures,
      failed: failures,
      previews: outputs.length,
      networkCalls: counts.network,
      processLaunches: counts.processes,
      fileAccess: counts.files,
      environmentReads: counts.environment,
      logLines: counts.logs,
      leakedValues: leaked,
      fixturesUnchanged: unchanged,
      importsOnly: imports,
      importsIsolated: isolatedImports,
    }),
  );
  const isolated =
    Object.values(counts).every((count) => count === 0) &&
    leaked.length === 0 &&
    unchanged &&
    isolatedImports;
  if (failures > 0 || !isolated) process.exitCode = 1;
};

await main();
