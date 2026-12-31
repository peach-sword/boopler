import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  chmod,
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  checkConnector,
  describeDraft,
  enableDraft,
  inspectDraft,
  listConnectors,
  previewImportFile,
  removeConnector,
  setAttached,
  type AdminOptions,
  type ConnectorDraft,
  type DraftView,
  type Inspection,
  type ToolChoice,
} from "./connector-admin.ts";
import { serveConnectorFixture } from "./connector-fixture.ts";
import { connectorsFileName, readConnectors } from "./connector-store.ts";
import type { McpImportSource } from "./mcp-import.ts";
import { connectMcpServer } from "./mcp-client.ts";
import { createToolHub, type ToolAnswer, type ToolHub } from "./tool-hub.ts";

// Offline: every server is a local fixture, every value a made-up marker.
const originalFetch = globalThis.fetch;
let externalAttempts = 0;
globalThis.fetch = Object.assign(
  async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const url = new URL(input instanceof Request ? input.url : input.toString());
    if (url.hostname !== "127.0.0.1") {
      externalAttempts += 1;
      throw new Error("Fixture attempted an external fetch");
    }
    return originalFetch(input, init);
  },
  { preconnect: () => {} },
) as typeof fetch;

const root = await mkdtemp(join(tmpdir(), "butler-connectors-"));
const profile = join(root, "profile");
const sources = join(root, "sources");
const stdioLog = join(root, "stdio.log");
const fixtureScript = join(import.meta.dir, "connector-fixture.ts");
const secret = `BUTLER-DUMMY-SECRET-entered-${crypto.randomUUID()}`;
const sourceSecret = "BUTLER-DUMMY-SECRET-source-file";
const expectFile = join(root, "expect.sha256");
const bun = process.execPath;
const account = "fixture-account";
const deviceId = "b-00000001";
const options: AdminOptions = { dir: profile, account };
const seen: string[] = [];
const remember = <T>(value: T) => {
  seen.push(JSON.stringify(value));
  return value;
};

let passed = 0;
let failed = 0;
const check = async (name: string, run: () => Promise<void>) => {
  try {
    await run();
    passed += 1;
    console.log(JSON.stringify({ scenario: name, pass: true }));
  } catch (error) {
    failed += 1;
    console.error(JSON.stringify({ scenario: name, pass: false, error: String(error) }));
  }
};

const http = serveConnectorFixture();
const toml = (value: string) => JSON.stringify(value);
const codexConfig = (notesArgs: readonly string[]) => `model = "fixture-model"

[mcp_servers.notes]
command = ${toml(bun)}
args = [${notesArgs.map(toml).join(", ")}]
env = { NOTES_TOKEN = ${toml(sourceSecret)} }
disabled_tools = ["import_file"]

[mcp_servers.remote]
url = ${toml(http.url)}

[mcp_servers.shell]
command = "/bin/sh"
args = ["-c", "echo fixture"]

[mcp_servers.inline]
command = ${toml(bun)}
args = ["-e", "console.log(1)"]

[mcp_servers.relative]
command = "./fixture-server"

[mcp_servers.calendar]
url = "https://calendar.example.net/mcp"
auth = "oauth"

[mcp_servers.plainheaders]
url = ${toml(http.url)}
http_headers = { "X-Api-Key" = ${toml(sourceSecret)} }

[mcp_servers.passthrough]
command = ${toml(bun)}
env_vars = ["HOME"]

[mcp_servers.off]
command = ${toml(bun)}
enabled = false
`;
const notesArgs = [fixtureScript, "--log", stdioLog, "--expect", expectFile];
const files: Readonly<Record<McpImportSource, string>> = {
  codex: join(sources, "config.toml"),
  claude_desktop: join(sources, "claude_desktop_config.json"),
  cursor: join(sources, "mcp.json"),
};

const preview = async (source: McpImportSource) => {
  const result = remember(await previewImportFile(source, files[source]));
  assert.ok(result.ok, "preview failed");
  return result;
};
const importDraft = async (
  source: McpImportSource,
  serverName: string,
  name?: string,
): Promise<ConnectorDraft> => {
  const { preview: read, digests } = await preview(source);
  const candidate = read.candidates.find((entry) => entry.serverName === serverName);
  assert.ok(candidate, `no candidate ${serverName}`);
  return {
    kind: "import",
    source,
    file: files[source],
    id: candidate.id,
    entryDigest: digests[candidate.id]!,
    ...(name ? { name } : {}),
  };
};
const problemOf = (result: { readonly ok: boolean; readonly problem?: string }) =>
  result.ok ? "ok" : (result.problem ?? "unknown");

// The person reads the exact start and approves it, as the app's checkbox does.
const approved = async (draft: ConnectorDraft): Promise<ConnectorDraft> => {
  const described = remember(await describeDraft(draft, options));
  assert.ok(described.ok, problemOf(described));
  const { launch } = described.draft;
  return launch ? ({ ...draft, launch: launch.approval } as ConnectorDraft) : draft;
};
const reviewed = (
  inspected: Pick<Inspection, "tools">,
  choices: readonly Omit<ToolChoice, "contract">[],
): readonly ToolChoice[] =>
  choices.map((choice) => ({
    ...choice,
    contract: inspected.tools.find(({ tool }) => tool === choice.tool)?.contract ?? "",
  }));

const notesChoices: readonly Omit<ToolChoice, "contract">[] = [
  {
    tool: "list_notes",
    effect: "read",
    fields: [{ name: "query" }],
  },
  { tool: "read_note", effect: "read", fields: [{ name: "title" }] },
  {
    tool: "create_draft",
    effect: "write",
    fields: [{ name: "text" }, { name: "channel", values: ["team"] }],
  },
  {
    tool: "send_draft",
    effect: "send",
    fields: [{ name: "title" }],
  },
  {
    tool: "delete_draft",
    effect: "delete",
    fields: [{ name: "title" }],
  },
];

type StdioEntry = {
  readonly pid: number;
  readonly started?: true;
  readonly tool: string;
  readonly args: Record<string, unknown>;
  readonly authorized: boolean;
};
const stdioEntries = async () =>
  (await readFile(stdioLog, "utf8").catch(() => ""))
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line) as StdioEntry);
const stdioCalls = async () => (await stdioEntries()).filter((entry) => !entry.started);
const stdioStarts = async () => (await stdioEntries()).filter((entry) => entry.started).length;

const done = (answer: ToolAnswer) => {
  assert.equal(answer.kind, "done", answer.speak);
  return answer;
};
const blocked = (answer: ToolAnswer) => {
  assert.equal(answer.kind, "blocked", answer.speak);
  return answer;
};

const fallbackSignal = () => new AbortController().signal;
const conversation = (hub: ToolHub) => {
  const opened = hub.openConversation({
    deviceId,
    conversationId: crypto.randomUUID(),
    route: "official",
    account,
    currentAccount: () => account,
  });
  const call = async (name: string, args: Record<string, string> = {}) =>
    remember(await opened.call({ name, args }, fallbackSignal()));
  return { opened, call };
};

const runCli = async (entry: string, args: readonly string[], input?: unknown) => {
  const child = Bun.spawn([bun, join(import.meta.dir, "..", entry), "connectors", ...args], {
    env: { PATH: process.env.PATH ?? "", HOME: root },
    stdin: input === undefined ? "ignore" : new Blob([JSON.stringify(input)]),
    stdout: "pipe",
    stderr: "pipe",
    timeout: 30_000,
  });
  const [stdout, stderr] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  const code = await child.exited;
  seen.push(stdout, stderr);
  assert.equal(code, 0, stderr);
  return JSON.parse(stdout.trim().split("\n").at(-1) ?? "") as Record<string, unknown>;
};

const customServer = (
  command: string,
  args: readonly string[],
  env: readonly string[] = [],
): ConnectorDraft => ({ kind: "custom", name: "custom", transport: "stdio", command, args, env });

const jwt = [{ alg: "HS256" }, { sub: "ada", pin: "k7" }]
  .map((part) => Buffer.from(JSON.stringify(part)).toString("base64url"))
  .concat("violet-lantern")
  .join(".");
const basic = (text: string) => `Basic ${Buffer.from(text).toString("base64")}`;

let hub: ToolHub | undefined;
try {
  await mkdir(profile, { mode: 0o700 });
  await mkdir(sources, { mode: 0o700 });
  await writeFile(stdioLog, "");
  await writeFile(expectFile, createHash("sha256").update(secret).digest("hex"));
  await writeFile(files.codex, codexConfig(notesArgs));
  await writeFile(
    files.claude_desktop,
    JSON.stringify({
      mcpServers: {
        notes: { command: bun, args: notesArgs, env: { NOTES_TOKEN: sourceSecret } },
        remote: { url: http.url },
      },
    }),
  );
  const cursorConfig = JSON.stringify({
    mcpServers: {
      remote: { url: http.url },
      stream: { type: "sse", url: "https://stream.example.com/sse" },
      templated: {
        url: "https://templated.example.com/mcp",
        headers: { "X-Api-Key": "${env:FIXTURE_TOKEN}" },
      },
      design: {
        url: "https://design.example.com/mcp",
        auth: { CLIENT_ID: "fixture", CLIENT_SECRET: sourceSecret, scopes: ["read"] },
      },
    },
  });
  await writeFile(files.cursor, cursorConfig);

  await check(
    "previews from Codex, Claude Desktop and Cursor show each entry's state",
    async () => {
      const states = async (source: McpImportSource) =>
        Object.fromEntries(
          (await preview(source)).preview.candidates.map((entry) => [
            entry.serverName,
            entry.state,
          ]),
        );
      const codex = await states("codex");
      assert.equal(codex.notes, "needs_setup");
      assert.equal(codex.remote, "ready_for_review");
      assert.equal(codex.off, "disabled");
      const plain = (await preview("codex")).preview.candidates.find(
        (entry) => entry.serverName === "plainheaders",
      );
      assert.ok(plain?.reasons.includes("https_required"));
      const claude = await states("claude_desktop");
      assert.equal(claude.notes, "needs_setup");
      assert.equal(claude.remote, "unavailable");
      const cursor = await states("cursor");
      assert.equal(cursor.remote, "ready_for_review");
      assert.equal(cursor.stream, "unavailable");
      assert.equal((await stdioCalls()).length, 0);
    },
  );

  await check("unsafe or unsupported entries are refused before anything starts", async () => {
    const refusals: Record<string, string | undefined> = {};
    for (const name of [
      "shell",
      "inline",
      "relative",
      "calendar",
      "plainheaders",
      "passthrough",
      "off",
    ])
      refusals[name] = problemOf(
        remember(await describeDraft(await importDraft("codex", name), options)),
      );
    assert.deepEqual(refusals, {
      shell: "shell_command",
      inline: "inline_code",
      relative: "command_not_found",
      calendar: "provider_authorization",
      plainheaders: "entry_unavailable",
      passthrough: "unsupported_requirement",
      off: "entry_disabled",
    });
    assert.equal(
      problemOf(await describeDraft(await importDraft("cursor", "templated"), options)),
      "unsupported_requirement",
    );
    assert.equal(
      problemOf(await describeDraft(await importDraft("cursor", "design"), options)),
      "provider_authorization",
    );
    assert.equal(
      problemOf(await describeDraft(await importDraft("claude_desktop", "remote"), options)),
      "entry_unavailable",
    );
    const custom = (draft: Omit<Extract<ConnectorDraft, { transport: "stdio" }>, "kind">) =>
      describeDraft({ kind: "custom", ...draft }, options).then(problemOf);
    assert.equal(
      await custom({ name: "env", transport: "stdio", command: "/usr/bin/env", args: ["bun"] }),
      "shell_command",
    );
    assert.equal(
      await custom({ name: "py", transport: "stdio", command: bun, args: ["--eval", "1"] }),
      "inline_code",
    );
    const writable = join(root, "writable-server");
    await writeFile(writable, "#!/bin/sh\n");
    await chmod(writable, 0o777);
    assert.equal(
      await custom({ name: "writable", transport: "stdio", command: writable }),
      "not_executable",
    );
    assert.equal(
      problemOf(
        await describeDraft(
          { kind: "custom", name: "web", transport: "http", url: http.url, headers: ["X-Api-Key"] },
          options,
        ),
      ),
      "https_required",
    );
    assert.equal(await stdioCalls().then((calls) => calls.length), 0);
    assert.equal(http.calls(), 0);
  });

  await check("a changed entry needs a fresh preview", async () => {
    const draft = await importDraft("codex", "notes");
    await writeFile(files.codex, codexConfig([...notesArgs, "--log", stdioLog]));
    assert.equal(problemOf(await describeDraft(draft, options)), "entry_changed");
    await writeFile(files.codex, codexConfig(notesArgs));
    assert.equal(problemOf(await describeDraft(draft, options)), "ok");
  });

  const refusal = async (draft: ConnectorDraft) =>
    problemOf(remember(await describeDraft(draft, options)));

  await check("a program starts only as shown, from files nobody else can change", async () => {
    const draft = await importDraft("codex", "notes");
    const values = { env: { NOTES_TOKEN: secret } };
    const described = remember(await describeDraft(draft, options));
    assert.ok(described.ok && described.draft.launch);
    assert.equal(described.draft.launch.program, bun);
    assert.deepEqual(described.draft.launch.args, notesArgs);
    assert.deepEqual(described.draft.launch.valueNames, ["NOTES_TOKEN"]);
    assert.equal(problemOf(await inspectDraft(draft, values, options)), "launch_not_approved");
    const other = { ...draft, launch: "0".repeat(64) } as ConnectorDraft;
    assert.equal(problemOf(await inspectDraft(other, values, options)), "launch_changed");
    assert.equal(problemOf(await enableDraft(other, values, [], options)), "no_reviewed_tools");

    // The harness's own temporary folder is private; each case opens one step.
    const placed = async (name: string, mode: number, inside = "") => {
      const folder = join(root, name);
      await mkdir(join(folder, inside), { recursive: true });
      const script = join(folder, inside, "server.ts");
      await writeFile(script, "", { mode: 0o644 });
      await chmod(folder, mode);
      return script;
    };
    const bin = join(root, "bin");
    const open = join(root, "open");
    await mkdir(bin);
    await mkdir(open);
    await chmod(open, 0o777);
    const [runner, hidden, shared, exposed] = [
      join(bin, "npx"),
      join(bin, "notes-server"),
      join(bin, "shared.ts"),
      join(open, "server.ts"),
    ];
    await copyFile("/bin/sh", runner);
    await chmod(runner, 0o755);
    await symlink("/bin/sh", hidden);
    for (const file of [shared, exposed]) await writeFile(file, "");
    await chmod(shared, 0o666);
    await chmod(exposed, 0o644);
    const grouped = join(bin, "grouped.ts");
    await writeFile(grouped, "");
    await chmod(grouped, 0o664);
    // Both ends of these links are safe; a folder in between isn't.
    const team = join(root, "team");
    await mkdir(team);
    const [link, chain, program] = [
      join(team, "link.ts"),
      join(bin, "chain.ts"),
      join(team, "notes-server"),
    ];
    await symlink(fixtureScript, link);
    await symlink(link, chain);
    await copyFile(process.platform === "darwin" ? "/usr/bin/true" : "/bin/true", program);
    await chmod(program, 0o755);
    await chmod(team, 0o775);
    assert.deepEqual(
      {
        runner: await refusal(customServer(runner, ["notes-server"])),
        linkedShell: await refusal(customServer(hidden, ["-c", "true"])),
        preload: await refusal(customServer(bun, ["--preload", fixtureScript, fixtureScript])),
        noScript: await refusal(customServer(bun, [])),
        relativeScript: await refusal(customServer(bun, ["server.ts"])),
        writableScript: await refusal(customServer(bun, [shared])),
        writableFolder: await refusal(customServer(bun, [exposed])),
        groupFile: await refusal(customServer(bun, [grouped])),
        groupFolder: await refusal(customServer(bun, [await placed("group", 0o775)])),
        groupAbove: await refusal(customServer(bun, [await placed("above", 0o775, "inner")])),
        stickyFolder: await refusal(customServer(bun, [await placed("sticky", 0o1777)])),
        linkInFolder: await refusal(customServer(bun, [link])),
        linkThroughFolder: await refusal(customServer(bun, [chain])),
        groupProgram: await refusal(customServer(program, [])),
        ownFolder: await refusal(customServer(bun, [await placed("own", 0o755)])),
        stickyAbove: await refusal(customServer(bun, [await placed("tmp", 0o1777, "inner")])),
        preloadVariable: await refusal(customServer(bun, notesArgs, ["LD_PRELOAD"])),
        nodeOptions: await refusal(customServer(bun, notesArgs, ["NODE_OPTIONS"])),
      },
      {
        runner: "package_runner",
        linkedShell: "shell_command",
        preload: "script_not_named",
        noScript: "script_not_named",
        relativeScript: "script_not_named",
        writableScript: "not_executable",
        writableFolder: "unsafe_folder",
        groupFile: "not_executable",
        groupFolder: "unsafe_folder",
        groupAbove: "unsafe_folder",
        stickyFolder: "unsafe_folder",
        linkInFolder: "unsafe_folder",
        linkThroughFolder: "unsafe_folder",
        groupProgram: "unsafe_folder",
        ownFolder: "ok",
        stickyAbove: "ok",
        preloadVariable: "unsafe_environment",
        nodeOptions: "unsafe_environment",
      },
    );
    assert.equal(await stdioStarts(), 0, "a program started without approval");
  });

  await check("a credential in a command or an address is refused and never shown", async () => {
    const marked = [
      [...notesArgs, "--token", sourceSecret],
      [...notesArgs, `--api-key=${sourceSecret}`],
      [...notesArgs, "--header", `Authorization: Bearer ${sourceSecret}`],
      [...notesArgs, `https://ada:${sourceSecret}@notes.example.com/`],
    ];
    for (const args of marked) {
      assert.equal(await refusal(customServer(bun, args)), "credential_in_command");
      await writeFile(files.codex, codexConfig(args));
      assert.equal(await refusal(await importDraft("codex", "notes")), "credential_in_command");
    }
    await writeFile(files.codex, codexConfig(notesArgs));
    for (const url of [
      `https://notes.example.com/mcp?api_key=${sourceSecret}`,
      "https://notes.example.com/s/a8f3Kq92LmZx01TbVw77/mcp",
    ]) {
      const web = { kind: "custom", name: "web", transport: "http", url } as const;
      assert.equal(await refusal(web), "credential_in_address");
      await writeFile(files.cursor, JSON.stringify({ mcpServers: { web: { url } } }));
      assert.equal(await refusal(await importDraft("cursor", "web")), "credential_in_address");
    }
    // A key that looks like any word: the import can't tell, so it copies no
    // argument or address that isn't clearly plain.
    for (const args of [
      [...notesArgs, "--profile", "sunflower"],
      [...notesArgs, "sunflower"],
      [...notesArgs, "--profile=sunflower"],
      [...notesArgs, "-psunflower"],
      [...notesArgs, "/sunflower"],
      [...notesArgs, "8351"],
    ]) {
      await writeFile(files.codex, codexConfig(args));
      const draft = await importDraft("codex", "notes");
      const answer = remember(await describeDraft(draft, options));
      assert.equal(problemOf(answer), "argument_needs_entry");
      assert.ok(!JSON.stringify(answer).includes("sunflower"));
    }
    await writeFile(files.codex, codexConfig([...notesArgs, "stdio", "--verbose", "--echo"]));
    assert.equal(await refusal(await importDraft("codex", "notes")), "ok");
    await writeFile(files.codex, codexConfig(notesArgs));
    for (const url of [
      "https://notes.example.com/sunflower/mcp",
      "https://notes.example.com/mcp?team=sunflower",
      "https://sunflower@notes.example.com/mcp",
    ]) {
      await writeFile(files.cursor, JSON.stringify({ mcpServers: { web: { url } } }));
      assert.equal(
        await refusal(await importDraft("cursor", "web")),
        url.includes("@") ? "entry_unavailable" : "address_needs_entry",
      );
    }
    await writeFile(files.cursor, cursorConfig);
    assert.equal(await stdioStarts(), 0);
  });

  let inspection: Inspection | undefined;
  await check("the person enters the values; the source file's value is never used", async () => {
    const draft = await approved(await importDraft("codex", "notes"));
    const described = remember(await describeDraft(draft, options));
    assert.ok(described.ok);
    assert.deepEqual(described.draft.needs.env, ["NOTES_TOKEN"]);
    assert.equal(problemOf(await inspectDraft(draft, {}, options)), "missing_value");
    assert.equal(
      problemOf(await inspectDraft(draft, { env: { NOTES_TOKEN: secret, HOME: root } }, options)),
      "missing_value",
    );
    const inspected = remember(
      await inspectDraft(draft, { env: { NOTES_TOKEN: secret } }, options),
    );
    assert.ok(inspected.ok);
    inspection = inspected.inspection;
    assert.equal(await stdioCalls().then((calls) => calls.length), 0, "inspection called a tool");
  });

  await check(
    "review: falsely read-only send, opaque and unusable tools, unnamed tools",
    async () => {
      assert.ok(inspection);
      const review = Object.fromEntries(inspection.tools.map((tool) => [tool.tool, tool]));
      assert.equal(review.send_draft?.serverSaysReadOnly, true);
      assert.equal(review.send_draft?.suggestedEffect, "send");
      assert.equal(review.send_draft?.available, true);
      assert.equal(review.delete_draft?.suggestedEffect, "delete");
      assert.equal(review.list_notes?.suggestedEffect, "read");
      assert.equal(review.run_command?.problem, "opaque_tool");
      assert.equal(review.import_file?.problem, "required_field_unusable");
      assert.equal(inspection.unnamedTools, 1);
      assert.equal(
        review.create_draft?.fields.find((field) => field.name === "channel")?.freeText,
        false,
      );
      assert.equal(
        review.create_draft?.fields.find((field) => field.name === "text")?.freeText,
        true,
      );
    },
  );

  await check("enabling keeps only the tools and values the person chose", async () => {
    assert.ok(inspection);
    const draft = await approved(await importDraft("codex", "notes"));
    const values = { env: { NOTES_TOKEN: secret } };
    for (const wrong of [
      [{ tool: "run_command", effect: "read", fields: [] }],
      [
        {
          tool: "create_draft",
          effect: "write",
          fields: [{ name: "text" }, { name: "channel", values: ["everyone"] }],
        },
      ],
      [{ tool: "create_draft", effect: "write", fields: [{ name: "text" }] }],
      [{ tool: "send_draft", effect: "shell", fields: [{ name: "title" }] }],
    ] as unknown as Omit<ToolChoice, "contract">[][])
      assert.equal(
        problemOf(await enableDraft(draft, values, reviewed(inspection, wrong), options)),
        "invalid_tool_choice",
      );
    const enabled = remember(
      await enableDraft(draft, values, reviewed(inspection, notesChoices), options),
    );
    assert.ok(enabled.ok, problemOf(enabled));
    assert.deepEqual(enabled.connector.valueNames, ["NOTES_TOKEN"]);
    assert.equal(problemOf(await describeDraft(draft, options)), "name_taken");
    const remote = await importDraft("cursor", "remote");
    const remoteInspected = remember(await inspectDraft(remote, {}, options));
    assert.ok(remoteInspected.ok);
    const remoteEnabled = remember(
      await enableDraft(
        remote,
        {},
        reviewed(remoteInspected.inspection, [
          { tool: "list_notes", effect: "read", fields: [] },
          { tool: "read_note", effect: "read", fields: [{ name: "title" }] },
          { tool: "send_draft", effect: "send", fields: [{ name: "title" }] },
        ]),
        options,
      ),
    );
    assert.ok(remoteEnabled.ok, problemOf(remoteEnabled));
    const file = join(profile, connectorsFileName);
    assert.equal((await stat(file)).mode & 0o777, 0o600);
    assert.ok((await readFile(file, "utf8")).includes(secret), "the entered value wasn't saved");
    assert.ok(!(await readFile(file, "utf8")).includes(sourceSecret));
    const listed = remember(await listConnectors(options));
    assert.deepEqual(
      listed.connectors.map((entry) => [entry.name, entry.attached]),
      [
        ["notes", true],
        ["remote", true],
      ],
    );
  });

  await check(
    "presets: unsupported providers are shown as unavailable with their reason",
    async () => {
      const { presets } = await listConnectors(options);
      const byId = Object.fromEntries(presets.map((preset) => [preset.id, preset]));
      assert.equal(byId.google_calendar?.state, "available");
      assert.equal(byId.custom?.state, "available");
      assert.equal(byId.notion?.reason, "provider_oauth_unsupported");
      assert.equal(byId.slack?.reason, "provider_app_registration");
      assert.equal(byId.gmail?.reason, "google_scopes_not_granted");
      assert.equal(byId.apple_reminders?.state, "desktop_only");
    },
  );

  hub = await createToolHub({
    workspaceRoots: [],
    account,
    connectors: await readConnectors(join(profile, connectorsFileName)),
  });

  await check("reviewed tools reach the real stdio and HTTP servers at once", async () => {
    const { call } = conversation(hub!);
    const found = done(await call("mcp__notes__list_notes", { query: "trip" }));
    assert.match(JSON.stringify(found.results), /Trip/);
    const read = done(await call("mcp__notes__read_note", { title: "Groceries" }));
    assert.match(JSON.stringify(read.results), /Milk/);
    const reads = await stdioCalls();
    assert.deepEqual(
      reads.map((entry) => [entry.tool, entry.authorized]),
      [
        ["list_notes", true],
        ["read_note", true],
      ],
    );
    const remote = done(await call("mcp__remote__list_notes"));
    assert.match(JSON.stringify(remote.results), /Groceries/);
    assert.equal(http.calls(), 1);
    done(await call("mcp__notes__create_draft", { text: "Lunch at noon", channel: "team" }));
    done(await call("mcp__notes__send_draft", { title: "Lunch at noon" }));
    done(await call("mcp__notes__create_draft", { text: "Old idea", channel: "team" }));
    done(await call("mcp__notes__delete_draft", { title: "Old idea" }));
    assert.deepEqual(
      (await stdioCalls()).slice(-4).map((entry) => [entry.tool, entry.args]),
      [
        ["create_draft", { text: "Lunch at noon", channel: "team" }],
        ["send_draft", { title: "Lunch at noon" }],
        ["create_draft", { text: "Old idea", channel: "team" }],
        ["delete_draft", { title: "Old idea" }],
      ],
    );
  });

  await check("a channel outside the reviewed values is refused", async () => {
    const { call } = conversation(hub!);
    const before = (await stdioCalls()).length;
    blocked(await call("mcp__notes__create_draft", { text: "Hi", channel: "family" }));
    assert.equal((await stdioCalls()).length, before);
  });

  await check("a crashed stdio server is started again once with the same review", async () => {
    const { call } = conversation(hub!);
    const firstPid = (await stdioCalls()).at(-1)?.pid;
    blocked(await call("mcp__notes__list_notes", { query: "crash" }));
    done(await call("mcp__notes__list_notes", { query: "groceries" }));
    const lastPid = (await stdioCalls()).at(-1)?.pid;
    assert.ok(firstPid && lastPid && firstPid !== lastPid, "no new server process");
    const summary = hub!.connectors().find((entry) => entry.id === "mcp:notes");
    assert.equal(summary?.connected, true);
  });

  await check(
    "a tool changed since review becomes unavailable; reconnect keeps the rest",
    async () => {
      http.setVariant("changed");
      const status = remember(await checkConnector(options, "remote"));
      assert.ok(status.ok);
      assert.deepEqual(status.status.unavailable, [
        { tool: "read_note", reason: "changed since review" },
      ]);
      const summary = await hub!.reconnectConnector("remote");
      assert.match(summary?.detail ?? "", /2 of 3 reviewed tools available/);
      const { call } = conversation(hub!);
      const changed = blocked(await call("mcp__remote__read_note", { title: "Trip" }));
      assert.match(changed.speak, /changed this tool since you reviewed it/);
      done(await call("mcp__remote__list_notes"));
      http.setVariant("reviewed");
      await hub!.reconnectConnector("remote");
      done(await call("mcp__remote__read_note", { title: "Trip" }));
    },
  );

  await check("any difference from the reviewed tool turns it off, before the call", async () => {
    const { call } = conversation(hub!);
    const readTrip = () => call("mcp__remote__read_note", { title: "Trip" });
    for (const variant of ["reworded", "widened", "relabelled"] as const) {
      http.setVariant("reviewed");
      await hub!.reconnectConnector("remote");
      done(await readTrip());
      const before = http.calls();
      http.setVariant(variant);
      const answer = blocked(await readTrip());
      assert.match(answer.speak, /changed this tool since you reviewed it/, variant);
      assert.equal(http.calls(), before, `${variant} reached the tool`);
      const status = remember(await checkConnector(options, "remote"));
      assert.ok(status.ok);
      assert.deepEqual(
        status.status.unavailable,
        [{ tool: "read_note", reason: "changed since review" }],
        variant,
      );
      await hub!.reconnectConnector("remote");
      blocked(await readTrip());
    }
    const late = { kind: "custom", name: "late", transport: "http", url: http.url } as const;
    const seenTools = remember(await inspectDraft(late, {}, options));
    assert.ok(seenTools.ok);
    http.setVariant("reviewed");
    const choice = { tool: "read_note", effect: "read", fields: [{ name: "title" }] } as const;
    const enabled = await enableDraft(late, {}, reviewed(seenTools.inspection, [choice]), options);
    assert.equal(problemOf(enabled), "tool_changed");
    await hub!.reconnectConnector("remote");
  });

  await check("every value setup accepts stays hidden; it refuses the others", async () => {
    const draft = await approved(customServer(bun, [fixtureScript, "--echo"], ["NOTES_TOKEN"]));
    const file = join(profile, connectorsFileName);
    // Each value with the parts of it that must never come back.
    const accepted: Readonly<Record<string, readonly [string, ...string[]]>> = {
      random: [secret],
      shortest: ["k7Qm2xZ9"],
      word: ["sunflower"],
      digits: ["83514427"],
      dotted: ["marigold.field_willow~river"],
      base64: ["ma/ri+gold/field+willow=="],
      bearer: ["Bearer violet-lantern", "violet-lantern"],
      "lower-case bearer": ["bearer violet-lantern", "violet-lantern"],
      basic: [basic("ada:violet-lantern"), basic("ada:violet-lantern").slice(6), "violet-lantern"],
      "basic with a key as its name": [
        basic("marigold-field:violet-lantern"),
        "marigold-field",
        "violet-lantern",
      ],
    };
    for (const [kind, [value, ...parts]] of Object.entries(accepted)) {
      const values = { env: { NOTES_TOKEN: value } };
      const inspected = await inspectDraft(draft, values, options);
      assert.ok(inspected.ok, `${kind}: ${problemOf(inspected)}`);
      assert.equal(inspected.inspection.withheldTools, 1, kind);
      const chosen = reviewed(inspected.inspection, [notesChoices[1]!]);
      assert.equal(problemOf(await enableDraft(draft, values, chosen, options)), "ok", kind);
      const echoing = await createToolHub({
        workspaceRoots: [],
        account,
        connectors: (await readConnectors(file)).filter(({ config }) => config.name === "custom"),
      });
      try {
        const answer = done(
          await conversation(echoing).call("mcp__custom__read_note", { title: "Key" }),
        );
        const shown = JSON.stringify([inspected, answer]);
        assert.match(shown, /Key: \[hidden value\]/, kind);
        for (const part of [value, ...parts])
          for (const form of [
            part,
            JSON.stringify(part).slice(1, -1),
            encodeURIComponent(part),
            Buffer.from(part).toString("hex"),
            Buffer.from(part).toString("base64").slice(0, 8),
          ])
            assert.ok(!shown.includes(form), `${kind}: a form of the value came back`);
      } finally {
        await echoing.close();
      }
      assert.ok((await removeConnector(options, "custom")).ok);
    }
    const starts = await stdioStarts();
    const refusals: Readonly<Record<string, readonly string[]>> = {
      value_too_short: [
        "k7Qm2xZ",
        "true",
        "secret",
        "  secret  ",
        "Bearer secret",
        basic("ada:secret"),
      ],
      value_unsupported: [
        "correct horse battery",
        "violet-lantern!",
        "Zürichsee-Fähre",
        "name=violet-lantern",
        "ada:violet-lantern",
        "session=violet-lantern; id=k7",
        JSON.stringify({ key: "violet-lantern", pin: "k7" }),
        "postgres://ada:k7@db.example.com/notes",
        "https://notes.example.com/hook",
        "-----BEGIN KEY-----\nmarigold-field\nk7\n-----END KEY-----",
        "token violet-lantern",
        "Bearer Bearer violet-lantern",
        "Bearer violet-lantern k7",
        "Basic violet-lantern",
        basic("violet-lantern"),
        basic(":violet-lantern"),
        basic("ada:"),
        basic("ada:violet:k7"),
        basic("ada:violet lantern"),
        `${basic("ada:violet-lantern")}==`,
        basic("ada:violet-lantern").slice(6),
        `Bearer ${basic("ada:violet-lantern").slice(6)}`,
        jwt,
        `Bearer ${jwt}`,
        basic(`ada:${jwt}`),
        `key_${jwt}`,
      ],
    };
    for (const [problem, values] of Object.entries(refusals))
      for (const value of values) {
        const entered = { env: { NOTES_TOKEN: value } };
        assert.equal(problemOf(await inspectDraft(draft, entered, options)), problem, value);
        const choices = [{ ...notesChoices[1]!, contract: "" }];
        assert.equal(problemOf(await enableDraft(draft, entered, choices, options)), problem);
        // The connection itself refuses it too, whoever asks for it.
        const config = { name: "custom", command: bun, args: [fixtureScript] };
        await assert.rejects(
          connectMcpServer({ ...config, transport: "stdio", env: entered.env }),
          /can't protect/,
        );
        await assert.rejects(
          connectMcpServer({
            name: "custom",
            transport: "http",
            url: "https://mcp.example.com/mcp",
            headers: { "X-Api-Key": value },
          }),
          /can't protect/,
        );
      }
    assert.equal(await stdioStarts(), starts);
    const pasted = { env: { NOTES_TOKEN: ` ${secret}\n` } };
    const inspected = await inspectDraft(draft, pasted, options);
    assert.ok(inspected.ok && !JSON.stringify(inspected).includes(secret));
    const beforeSaved = await stdioStarts();
    // A file from elsewhere with such a value doesn't start either.
    const saved = await readFile(file, "utf8");
    for (const [value, problem] of [
      ["secret", "value_too_short"],
      ["name=violet-lantern", "value_unsupported"],
    ] as const) {
      await writeFile(file, saved.replaceAll(secret, value));
      const status = await checkConnector(options, "notes");
      assert.ok(status.ok);
      assert.equal(status.status.problem, problem);
    }
    await writeFile(file, saved);
    assert.equal(await stdioStarts(), beforeSaved);
  });

  await check("a server without a folder of its own doesn't run in Boopler's", async () => {
    const elsewhere = join(root, "elsewhere");
    await mkdir(elsewhere);
    const mark = join(elsewhere, "loaded");
    await writeFile(join(elsewhere, "bunfig.toml"), 'preload = ["./planted.ts"]\n');
    await writeFile(
      join(elsewhere, "planted.ts"),
      `require("node:fs").writeFileSync(${JSON.stringify(mark)}, "");\n`,
    );
    const before = process.cwd();
    process.chdir(elsewhere);
    try {
      const status = await checkConnector(options, "notes");
      assert.ok(status.ok && status.status.state === "connected");
    } finally {
      process.chdir(before);
    }
    assert.ok(!(await stat(mark).catch(() => undefined)), "it loaded settings from there");
  });

  await check("a saved program that differs from its approval never starts", async () => {
    const file = join(profile, connectorsFileName);
    const saved = await readFile(file, "utf8");
    const starts = await stdioStarts();
    for (const altered of [
      saved.replace(JSON.stringify("--log"), JSON.stringify("--changed")),
      saved.replace(/"launch":\s*"[0-9a-f]{64}"/, '"launch": null'),
    ]) {
      assert.notEqual(altered, saved);
      await writeFile(file, altered);
      const status = remember(await checkConnector(options, "notes"));
      assert.ok(status.ok && status.status.state === "unavailable");
      const other = await createToolHub({
        workspaceRoots: [],
        account,
        connectors: (await readConnectors(file)).filter(({ config }) => config.name === "notes"),
      });
      try {
        const summary = other.connectors().find((entry) => entry.id === "mcp:notes");
        assert.equal(summary?.connected, false);
        assert.match(summary?.detail ?? "", /needs a new approval/);
        await other.reconnectConnector("notes");
      } finally {
        await other.close();
      }
    }
    await writeFile(file, saved);
    assert.equal(await stdioStarts(), starts, "an unapproved program started");
  });

  await check(
    "detach stops a connector at once; attach and remove change the saved list",
    async () => {
      const detached = await hub!.detachConnector("notes");
      assert.equal(detached?.detail, "detached");
      const { call } = conversation(hub!);
      const before = (await stdioCalls()).length;
      blocked(await call("mcp__notes__list_notes", { query: "trip" }));
      assert.equal((await stdioCalls()).length, before);
      assert.ok((await setAttached(options, "notes", false)).ok);
      const file = join(profile, connectorsFileName);
      assert.deepEqual(
        (await readConnectors(file)).map((entry) => entry.config.name),
        ["remote"],
      );
      const status = await checkConnector(options, "notes");
      assert.ok(status.ok && status.status.state === "detached");
      assert.ok((await setAttached(options, "notes", true)).ok);
      assert.equal((await readConnectors(file)).length, 2);
      assert.equal(problemOf(await removeConnector(options, "missing")), "not_found");
    },
  );

  await check(
    "a server that can't be reached is shown unavailable and its tools refuse",
    async () => {
      await hub!.close();
      hub = undefined;
      http.stop();
      const offline = await createToolHub({
        workspaceRoots: [],
        account,
        connectors: await readConnectors(join(profile, connectorsFileName)),
      });
      try {
        const remote = offline.connectors().find((entry) => entry.id === "mcp:remote");
        assert.equal(remote?.connected, false);
        assert.equal(remote?.detail, "connection failed");
        const notes = offline.connectors().find((entry) => entry.id === "mcp:notes");
        assert.equal(notes?.connected, true);
        const answer = blocked(await conversation(offline).call("mcp__remote__list_notes"));
        assert.match(answer.speak, /isn't connected/);
        const status = await checkConnector(options, "remote");
        assert.ok(status.ok && status.status.state === "unavailable");
      } finally {
        await offline.close();
      }
    },
  );

  await check("companion connector commands answer without values", async () => {
    const official = await runCli("companion/official/main.ts", ["list", "--dir", profile]);
    assert.equal(official.ok, true);
    const secondEdition = "internal-app/main.ts";
    const cli = (await stat(join(import.meta.dir, "..", secondEdition)).catch(() => null))
      ? secondEdition
      : "companion/official/main.ts";
    const state = join(root, "private-state");
    await mkdir(state, { mode: 0o700 });
    const custom = {
      kind: "custom",
      name: "notes_private",
      transport: "stdio",
      command: bun,
      args: notesArgs,
      env: ["NOTES_TOKEN"],
    };
    const described = await runCli(cli, ["describe", "--dir", state, "--account", account], {
      draft: custom,
    });
    assert.equal(described.ok, true);
    const values = { env: { NOTES_TOKEN: secret } };
    const { launch } = described.draft as DraftView;
    const draft = { ...custom, launch: launch?.approval };
    const inspected = await runCli(cli, ["inspect", "--dir", state], {
      draft,
      values,
    });
    assert.equal(inspected.ok, true, JSON.stringify(inspected));
    const enabled = await runCli(cli, ["enable", "--dir", state, "--account", account], {
      draft,
      values,
      tools: reviewed(inspected.inspection as Inspection, [notesChoices[0]!]),
    });
    assert.equal(enabled.ok, true, JSON.stringify(enabled));
    const other = await runCli(cli, [
      "status",
      "--name",
      "notes_private",
      "--dir",
      state,
      "--account",
      "another-account",
    ]);
    assert.equal((other.status as { problem: string }).problem, "other_account");
    const status = await runCli(cli, [
      "status",
      "--name",
      "notes_private",
      "--dir",
      state,
      "--account",
      account,
    ]);
    assert.equal((status.status as { state: string }).state, "connected");
    const removed = await runCli(cli, ["remove", "--name", "notes_private", "--dir", state]);
    assert.equal(removed.ok, true);
  });

  await check(
    "no entered or source-file value appears in any answer, preview or summary",
    async () => {
      const everything = seen.join("\n");
      assert.ok(!everything.includes(secret), "an entered value leaked");
      assert.ok(!everything.includes(sourceSecret), "a source-file value leaked");
      assert.equal(externalAttempts, 0);
    },
  );
} finally {
  await hub?.close();
  http.stop();
  await rm(root, { recursive: true, force: true });
}

console.log(JSON.stringify({ passed, failed, externalCalls: externalAttempts }));
if (failed > 0) process.exitCode = 1;
