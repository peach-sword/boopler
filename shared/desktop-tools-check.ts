import assert from "node:assert/strict";
import {
  chmod,
  link,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { sha256Hex } from "./desktop.ts";
import type {
  ClipboardAdapter,
  OpenAdapter,
  ReminderItem,
  RemindersAdapter,
} from "./desktop-tools.ts";
import { createToolHub, type ToolAnswer, type ToolHub } from "./tool-hub.ts";
import { createWorkspace } from "./workspace.ts";
import { createMacosFolderBackend } from "./workspace-macos.ts";
import type { JournalEntry } from "./workspace-journal.ts";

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

const root = await realpath(await mkdtemp(join(tmpdir(), "butler-desktop-")));
const workspaceDir = join(root, "workspace");
const profileDir = join(root, "profile");
const journalDir = join(profileDir, "journal");
const account = "ada@example.com";
const deviceId = "b-00000010";
const zone = "Europe/Zurich";
let clock = Date.parse("2026-12-17T09:15:00Z");
const linux = process.platform === "linux";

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

const done = (answer: ToolAnswer) => {
  assert.equal(answer.kind, "done", answer.speak);
  return answer;
};
const blocked = (answer: ToolAnswer) => {
  assert.equal(answer.kind, "blocked", answer.speak);
  return answer;
};
const fallbackSignal = () => new AbortController().signal;
const folderConnector = (opened: ToolHub) =>
  opened.connectors().find((connector) => connector.id === "local:workspace");
const folderUnavailable = async (opened: ToolHub, reason: RegExp) => {
  const files = opened.desktopAvailability().find((i) => i.id === "workspace_files");
  assert.equal(files?.availableNow, false);
  assert.match(files?.reason ?? "", reason);
  const refusal = blocked(await connectConversation(opened).call("file_list"));
  assert.match(refusal.speak, /can't be used right now/);
  assert.match(refusal.speak, reason);
  assert.equal(folderConnector(opened)?.connected, false);
  assert.match(folderConnector(opened)?.detail ?? "", reason);
};

const connectConversation = (hub: ToolHub) => {
  const conv = hub.openConversation({
    deviceId,
    conversationId: crypto.randomUUID(),
    route: "official",
    account,
    currentAccount: () => account,
  });
  const call = (name: string, args: Record<string, string> = {}) =>
    conv.call({ name, args }, fallbackSignal());
  return { call };
};

const setupSyntheticWorkspace = async (dir: string) => {
  await mkdir(dir, { recursive: true });
  await mkdir(join(dir, "docs"), { recursive: true });
  await writeFile(join(dir, "alpha.txt"), "hello alpha world", { mode: 0o640 });
  await writeFile(join(dir, "docs", "readme.txt"), "nested searchable needle");
  await writeFile(join(dir, ".env"), "SYNTHETIC_API_KEY=do-not-read");
  await writeFile(join(dir, "credentials.json"), '{"secret":"synthetic"}');
  await writeFile(join(dir, "devices.json"), '{"version":1,"devices":[]}', { mode: 0o600 });
  const nestedProfile = join(dir, "butler-profile");
  await mkdir(nestedProfile, { recursive: true, mode: 0o700 });
  await writeFile(join(nestedProfile, "ca.crt"), "synthetic-cert", { mode: 0o600 });
  await writeFile(join(nestedProfile, "ca.key"), "synthetic-key", { mode: 0o600 });
  await writeFile(join(nestedProfile, "notes.txt"), "inside protected profile");
  await writeFile(join(root, "outside.txt"), "outside workspace secret");
  await symlink(join(root, "outside.txt"), join(dir, "escape.txt"));
  await symlink(root, join(dir, "escape-dir"));
  await link(join(root, "outside.txt"), join(dir, "hardlink.txt"));
};

const makeRemindersFixture = (): RemindersAdapter & { readonly count: () => number } => {
  const items: ReminderItem[] = [
    { id: "rem-1", title: "Existing fixture reminder", list: "Personal" },
  ];
  return {
    backend: "fixture-eventkit",
    allowedLists: ["Personal", "Work"],
    count: () => items.length,
    list: async (listName) => {
      const target = listName?.trim() || "Personal";
      return {
        list: target,
        items: items.filter((item) => item.list.toLowerCase() === target.toLowerCase()),
      };
    },
    add: async ({ title, list, due }) => {
      const id = `rem-${items.length + 1}`;
      const record: ReminderItem = { id, title, list, ...(due ? { due } : {}) };
      items.push(record);
      return { ok: true, id, title, list, ...(due ? { due } : {}), verified: true };
    },
  };
};

const makeClipboardFixture = (): ClipboardAdapter & {
  readonly value: () => string;
  readonly writes: () => number;
} => {
  let content = "initial-clipboard";
  let writeCount = 0;
  return {
    backend: "fixture-clipboard",
    value: () => content,
    writes: () => writeCount,
    read: async () => content,
    write: async (text) => {
      content = text;
      writeCount += 1;
      return { ok: true, bytes: Buffer.byteLength(text), verified: true };
    },
  };
};

const makeOpenFixture = (): OpenAdapter & {
  readonly openedUrls: () => readonly string[];
  readonly openedApps: () => readonly string[];
} => {
  const urls: string[] = [];
  const apps: string[] = [];
  return {
    backend: "fixture-open",
    openedUrls: () => [...urls],
    openedApps: () => [...apps],
    openUrl: async (url) => {
      urls.push(url);
      return { ok: true, url, method: "fixture-open-url", verified: true };
    },
    openApp: async (app) => {
      apps.push(app.id);
      return {
        ok: true,
        appId: app.id,
        label: app.label,
        method: "fixture-open-app",
        verified: true,
      };
    },
  };
};

const weatherFetchFixture = () => {
  let calls = 0;
  return {
    calls: () => calls,
    transport: {
      resolve: async (host: string) => [
        { address: host === "private.example.com" ? "127.0.0.1" : "93.184.216.34", family: 4 },
      ],
      request: async (url: URL) => {
        calls += 1;
        if (url.hostname === "wttr.in") {
          return {
            status: 200,
            text: JSON.stringify({
              current_condition: [{ temp_C: "7", weatherDesc: [{ value: "Partly cloudy" }] }],
              nearest_area: [
                {
                  areaName: [{ value: "Zurich" }],
                  region: [{ value: "" }],
                  country: [{ value: "Switzerland" }],
                },
              ],
              weather: [
                {
                  date: "2026-12-29",
                  mintempC: "3",
                  maxtempC: "9",
                  hourly: [
                    { time: "300", chanceofrain: "90", weatherDesc: [{ value: "Heavy rain" }] },
                    { time: "900", chanceofrain: "6", weatherDesc: [{ value: "Cloudy " }] },
                    { time: "1200", chanceofrain: "10", weatherDesc: [{ value: "Overcast " }] },
                    { time: "2100", chanceofrain: "38", weatherDesc: [{ value: "Light drizzle" }] },
                  ],
                },
              ],
            }),
          };
        }
        return { status: 200, text: JSON.stringify({ error: "nothing" }) };
      },
    },
  };
};

let hub: ToolHub | undefined;

try {
  await mkdir(profileDir, { mode: 0o700 });
  await setupSyntheticWorkspace(workspaceDir);

  const remindersFixture = makeRemindersFixture();
  const clipboardFixture = makeClipboardFixture();
  const openFixture = makeOpenFixture();
  const weatherFixture = weatherFetchFixture();

  hub = await createToolHub({
    workspaceRoots: [{ name: "work", directory: workspaceDir }],
    journalDir,
    timeZone: zone,
    now: () => clock,
    connectors: [],
    web: {
      search: async (query) => ({ query, sources: ["https://example.com/"] }),
      fetchTransport: weatherFixture.transport,
    },
    desktop: {
      notes: { root: "work", path: "butler-notes.md" },
      reminders: remindersFixture,
      clipboard: { adapter: clipboardFixture, allowRead: true, allowWrite: true },
      open: {
        adapter: openFixture,
        allowUrls: true,
        allowedUrlHosts: ["example.com", "docs.example.com"],
        allowedApps: [
          {
            id: "calc",
            label: "Calculator",
            aliases: ["calc"],
            target: "org.gnome.Calculator.desktop",
          },
          {
            id: "cal-app",
            label: "Calendar App",
            aliases: ["cal"],
            target: "org.gnome.Calendar.desktop",
          },
        ],
      },
      shell: { enabled: true, mode: "read-only" },
    },
  });

  await check(
    "registry exposes read/list/search separately from mutations and Neon shapes",
    async () => {
      const defs = hub!.definitions();
      const summaries = hub!.summaries();
      assert.equal(summaries.length, defs.length);

      const byName = new Map(defs.map((d) => [d.name, d]));
      for (const readName of [
        "file_list",
        "file_search",
        "file_read",
        "desktop_clock",
        "desktop_weather",
        "notes_list",
        "notes_read",
        "reminders_list",
        "clipboard_read",
      ]) {
        assert.equal(byName.get(readName)?.effect, "read", readName);
        assert.equal(byName.get(readName)?.risk, "read", readName);
      }
      for (const writeName of [
        "file_write",
        "file_copy",
        "file_move",
        "file_rename",
        "file_undo",
        "notes_add",
        "reminders_add",
        "clipboard_write",
        "desktop_open_url",
        "desktop_open_app",
      ]) {
        assert.equal(byName.get(writeName)?.risk, "write", writeName);
      }
      assert.equal(byName.get("file_delete")?.risk, "destructive");
      // The scoped shell needs Linux Bubblewrap; macOS doesn't offer it at all.
      assert.equal(byName.get("shell_run")?.risk, linux ? "destructive" : undefined);
      assert.equal(byName.get("file_write")?.reversible, true);
      assert.equal(byName.get("file_delete")?.reversible, true);
      assert.equal(byName.get("file_copy")?.reversible, true);
      assert.equal(byName.get("file_move")?.reversible, true);
      assert.equal(byName.get("file_rename")?.reversible, true);
      assert.equal(byName.get("notes_add")?.reversible, true);
      assert.ok(hub!.connectors().some((c) => c.id === "local:workspace" && c.connected));
      assert.ok(hub!.connectors().some((c) => c.id === "desktop:integrations" && c.connected));
    },
  );

  await check(
    "workspace list, search, draft, copy, move, rename, delete and undo run directly",
    async () => {
      const { call } = connectConversation(hub!);

      // List & search exclude protected files, symlinks, hard links, and profile dirs.
      const listed = done(await call("file_list"));
      const listText = JSON.stringify(listed.results);
      assert.ok(listText.includes("work/alpha.txt"));
      assert.ok(listText.includes("work/docs"));
      for (const forbidden of [
        ".env",
        "credentials.json",
        "devices.json",
        "butler-profile",
        "escape.txt",
        "escape-dir",
        "hardlink.txt",
      ]) {
        assert.ok(!listText.includes(forbidden), `list leaked ${forbidden}`);
      }

      const foundByContent = done(await call("file_search", { query: "needle" }));
      assert.ok(JSON.stringify(foundByContent.results).includes("work/docs/readme.txt"));
      const secretSearch = done(await call("file_search", { query: "SYNTHETIC_API_KEY" }));
      assert.ok(!JSON.stringify(secretSearch.results).includes(".env"));

      // Create draft & undo creation (removes created file).
      done(await call("file_write", { path: "note-draft.txt", content: "first draft" }));
      assert.equal(await readFile(join(workspaceDir, "note-draft.txt"), "utf8"), "first draft");
      done(await call("file_undo"));
      assert.equal(await Bun.file(join(workspaceDir, "note-draft.txt")).exists(), false);

      // Overwrite existing file & undo (restores exact bytes and original mode 0o640).
      done(await call("file_write", { path: "alpha.txt", content: "overwritten alpha" }));
      assert.equal(await readFile(join(workspaceDir, "alpha.txt"), "utf8"), "overwritten alpha");
      done(await call("file_undo"));
      assert.equal(await readFile(join(workspaceDir, "alpha.txt"), "utf8"), "hello alpha world");
      assert.equal((await lstat(join(workspaceDir, "alpha.txt"))).mode & 0o777, 0o640);

      // Copy & undo (removes copy, leaves source intact).
      done(await call("file_copy", { path: "alpha.txt", destination: "beta.txt" }));
      assert.equal(await readFile(join(workspaceDir, "beta.txt"), "utf8"), "hello alpha world");
      done(await call("file_undo"));
      assert.equal(await Bun.file(join(workspaceDir, "beta.txt")).exists(), false);
      assert.equal(await readFile(join(workspaceDir, "alpha.txt"), "utf8"), "hello alpha world");

      // Rename & undo (moves back to alpha.txt).
      done(await call("file_rename", { path: "alpha.txt", name: "gamma.txt" }));
      assert.equal(await Bun.file(join(workspaceDir, "alpha.txt")).exists(), false);
      assert.equal(await readFile(join(workspaceDir, "gamma.txt"), "utf8"), "hello alpha world");
      done(await call("file_undo"));
      assert.equal(await Bun.file(join(workspaceDir, "gamma.txt")).exists(), false);
      assert.equal(await readFile(join(workspaceDir, "alpha.txt"), "utf8"), "hello alpha world");

      // Move into subdirectory & undo.
      done(await call("file_move", { path: "alpha.txt", destination: "docs/alpha-moved.txt" }));
      assert.equal(await Bun.file(join(workspaceDir, "alpha.txt")).exists(), false);
      assert.equal(
        await readFile(join(workspaceDir, "docs", "alpha-moved.txt"), "utf8"),
        "hello alpha world",
      );
      done(await call("file_undo"));
      assert.equal(await Bun.file(join(workspaceDir, "docs", "alpha-moved.txt")).exists(), false);
      assert.equal(await readFile(join(workspaceDir, "alpha.txt"), "utf8"), "hello alpha world");

      // Delete & undo (restores deleted file byte-for-byte with mode 0o640).
      done(await call("file_delete", { path: "alpha.txt" }));
      assert.equal(await Bun.file(join(workspaceDir, "alpha.txt")).exists(), false);
      done(await call("file_undo"));
      assert.equal(await readFile(join(workspaceDir, "alpha.txt"), "utf8"), "hello alpha world");
      assert.equal((await lstat(join(workspaceDir, "alpha.txt"))).mode & 0o777, 0o640);

      // Journal permissions & metadata discipline (mode 0600, no file content or account in journal.json).
      const journalFileStat = await lstat(join(journalDir, "journal.json"));
      assert.equal(journalFileStat.mode & 0o077, 0);
      const journalText = await readFile(join(journalDir, "journal.json"), "utf8");
      assert.ok(!journalText.includes("hello alpha world"));
      assert.ok(!journalText.includes("overwritten alpha"));
      assert.ok(!journalText.includes(account));
    },
  );

  await check("ambiguous delete, collision, stale undo, symlink escape", async () => {
    const { call } = connectConversation(hub!);
    await writeFile(join(workspaceDir, "second.txt"), "second document");

    // Ambiguous delete: nothing happens until the call names one file.
    await writeFile(join(workspaceDir, "second.md"), "another second document");
    assert.match(blocked(await call("file_delete", { path: "second" })).speak, /several match/);
    assert.ok(await Bun.file(join(workspaceDir, "second.md")).exists());
    assert.ok(await Bun.file(join(workspaceDir, "second.txt")).exists());
    await rm(join(workspaceDir, "second.md"));
    done(await call("file_delete", { path: "second" }));
    assert.equal(await Bun.file(join(workspaceDir, "second.txt")).exists(), false);
    assert.ok(await Bun.file(join(workspaceDir, "alpha.txt")).exists());

    // Collision on undo of delete: new file created at second.txt blocks restore.
    await writeFile(join(workspaceDir, "second.txt"), "replacement file");
    const collisionUndo = blocked(await call("file_undo"));
    assert.match(collisionUndo.speak, /collision|already exists/i);
    assert.equal(await readFile(join(workspaceDir, "second.txt"), "utf8"), "replacement file");

    // Collision on rename, copy, move: refuses overwriting existing file.
    const renameCollision = blocked(
      await call("file_rename", { path: "alpha.txt", name: "second.txt" }),
    );
    assert.match(renameCollision.speak, /already exists/i);
    assert.equal(await readFile(join(workspaceDir, "second.txt"), "utf8"), "replacement file");
    blocked(await call("file_copy", { path: "alpha.txt", destination: "second.txt" }));
    blocked(await call("file_move", { path: "alpha.txt", destination: "second.txt" }));
    assert.equal(await readFile(join(workspaceDir, "alpha.txt"), "utf8"), "hello alpha world");
    done(await call("file_delete", { path: "second.txt" }));

    // Stale undo target: external edit after write refuses undo and preserves external edit.
    done(await call("file_write", { path: "alpha.txt", content: "butler edit" }));
    await writeFile(join(workspaceDir, "alpha.txt"), "external user edit");
    const staleUndo = blocked(await call("file_undo"));
    assert.match(staleUndo.speak, /stale|changed/i);
    assert.equal(await readFile(join(workspaceDir, "alpha.txt"), "utf8"), "external user edit");

    // Symlink escape and protected path denial on rename/list/search/read/write.
    for (const bad of [
      "escape.txt",
      "escape-dir/outside.txt",
      "hardlink.txt",
      ".env",
      "devices.json",
      "../outside.txt",
    ]) {
      blocked(await call("file_rename", { path: bad, name: "safe.txt" }));
      blocked(await call("file_rename", { path: "alpha.txt", name: bad }));
    }
    assert.equal(await readFile(join(root, "outside.txt"), "utf8"), "outside workspace secret");

    // Journal directory itself refuses symlinks or placement inside workspace root.
    const symlinkJournal = join(root, "journal-link");
    await symlink(journalDir, symlinkJournal);
    await assert.rejects(
      () =>
        createToolHub({
          workspaceRoots: [{ name: "work", directory: workspaceDir }],
          journalDir: symlinkJournal,
          connectors: [],
        }),
      /symlink|private real directory/i,
    );
    await assert.rejects(
      () =>
        createToolHub({
          workspaceRoots: [{ name: "work", directory: workspaceDir }],
          journalDir: join(workspaceDir, "inside-journal"),
          connectors: [],
        }),
      /outside workspace roots/i,
    );
  });

  await check(
    "restart preserves recoverable journal state and crash reconciliation settles partial failures",
    async () => {
      const rRoot = await realpath(await mkdtemp(join(tmpdir(), "butler-restart-")));
      const rWs = join(rRoot, "ws");
      const rJournal = join(rRoot, "profile", "journal");
      try {
        await mkdir(rWs, { recursive: true });
        await mkdir(join(rRoot, "profile"), { recursive: true, mode: 0o700 });
        await writeFile(join(rWs, "report.txt"), "original report");
        await writeFile(join(rWs, "other.txt"), "other file");

        // Hub 1 mutates files and closes cleanly.
        const hub1 = await createToolHub({
          workspaceRoots: [{ name: "work", directory: rWs }],
          journalDir: rJournal,
          connectors: [],
          now: () => clock,
        });
        const conv1 = connectConversation(hub1);
        done(await conv1.call("file_write", { path: "report.txt", content: "v2 report" }));
        done(await conv1.call("file_rename", { path: "other.txt", name: "other-renamed.txt" }));
        assert.equal(hub1.journalStatus()?.reversible, 2);
        await hub1.close();

        // Hub 2 restarts from disk and undoes both persisted entries.
        const hub2 = await createToolHub({
          workspaceRoots: [{ name: "work", directory: rWs }],
          journalDir: rJournal,
          connectors: [],
          now: () => clock,
        });
        assert.equal(hub2.journalStatus()?.reversible, 2);
        const conv2 = connectConversation(hub2);
        done(await conv2.call("file_undo"));
        assert.ok(await Bun.file(join(rWs, "other.txt")).exists());
        assert.equal(await Bun.file(join(rWs, "other-renamed.txt")).exists(), false);
        done(await conv2.call("file_undo"));
        assert.equal(await readFile(join(rWs, "report.txt"), "utf8"), "original report");
        await hub2.close();

        // Crash reconciliation scenario 1: pending delete where unlink completed before crash,
        // plus pending write that never touched disk.
        const wsHelper = await createWorkspace([{ name: "work", directory: rWs }], [rJournal]);
        const beforeDelete = await wsHelper.inspect("work", "other.txt");
        const beforeWrite = await wsHelper.inspect("work", "report.txt");
        const deleteId = crypto.randomUUID();
        const writeId = crypto.randomUUID();
        const backupBytes = new TextEncoder().encode("other file");
        await writeFile(join(rJournal, "backups", `${deleteId}.bak`), backupBytes, { mode: 0o600 });
        await rm(join(rWs, "other.txt")); // Simulate unlink succeeded right before crash.

        const crashedEntries: JournalEntry[] = [
          {
            id: deleteId,
            version: 1,
            action: "delete",
            status: "pending",
            turnId: 10,
            createdAt: new Date(clock).toISOString(),
            updatedAt: new Date(clock).toISOString(),
            before: beforeDelete,
            backup: {
              name: `${deleteId}.bak`,
              sha256: sha256Hex(backupBytes),
              bytes: backupBytes.byteLength,
              mode: 0o644,
            },
            reversible: true,
          },
          {
            id: writeId,
            version: 1,
            action: "write",
            status: "pending",
            turnId: 11,
            createdAt: new Date(clock).toISOString(),
            updatedAt: new Date(clock).toISOString(),
            before: beforeWrite,
            expectedSha256: sha256Hex("never written"),
            reversible: true,
          },
        ];
        await writeFile(
          join(rJournal, "journal.json"),
          JSON.stringify({ version: 1, entries: crashedEntries }, null, 2),
          { mode: 0o600 },
        );

        const hub3 = await createToolHub({
          workspaceRoots: [{ name: "work", directory: rWs }],
          journalDir: rJournal,
          connectors: [],
          now: () => clock,
        });
        assert.equal(hub3.journalStatus()?.needsReconciliation, true);
        const conv3 = connectConversation(hub3);
        // Undo refuses until reconciliation runs.
        const beforeReconcile = blocked(await conv3.call("file_undo"));
        assert.match(beforeReconcile.speak, /settled/i);

        const report = await hub3.reconcileWorkspace();
        assert.equal(report?.checked, 2);
        assert.equal(report?.applied, 1);
        assert.equal(report?.unchanged, 1);
        assert.equal(report?.uncertain, 0);
        assert.equal(hub3.journalStatus()?.needsReconciliation, false);

        // Reconciled delete is now cleanly undoable and restores other.txt!
        done(await conv3.call("file_undo"));
        assert.equal(await readFile(join(rWs, "other.txt"), "utf8"), "other file");
        await hub3.close();

        // Crash reconciliation scenario 2: partial move (link succeeded, unlink crashed -> nlink === 2).
        const beforePartialMove = await wsHelper.inspect("work", "other.txt");
        const destBeforePartial = await wsHelper.inspect("work", "other-partial.txt", true);
        await link(join(rWs, "other.txt"), join(rWs, "other-partial.txt"));
        const partialId = crypto.randomUUID();
        await writeFile(
          join(rJournal, "journal.json"),
          JSON.stringify(
            {
              version: 1,
              entries: [
                {
                  id: partialId,
                  version: 1,
                  action: "move",
                  status: "pending",
                  turnId: 12,
                  createdAt: new Date(clock).toISOString(),
                  updatedAt: new Date(clock).toISOString(),
                  before: beforePartialMove,
                  destinationBefore: destBeforePartial,
                  expectedSha256: sha256Hex("other file"),
                  reversible: true,
                },
              ],
            },
            null,
            2,
          ),
          { mode: 0o600 },
        );
        const hub4 = await createToolHub({
          workspaceRoots: [{ name: "work", directory: rWs }],
          journalDir: rJournal,
          connectors: [],
          now: () => clock,
        });
        const partialReport = await hub4.reconcileWorkspace();
        assert.equal(partialReport?.uncertain, 1);
        assert.equal(partialReport?.outcomes[0]?.detail, "partial-link-both-present");
        assert.equal(hub4.journalStatus()?.uncertain, 1);
        // Unresolved uncertain entry continues to block unsafe automatic undo.
        blocked(await connectConversation(hub4).call("file_undo"));
        await hub4.close();

        // Crash reconciliation scenario 3: undo-pending where restore did not run -> reverts to committed,
        // and undo-pending where restore already completed -> settles to undone.
        await rm(join(rWs, "other-partial.txt"));
        const undoPendingBefore = await wsHelper.inspect("work", "other.txt");
        const undoPendingId = crypto.randomUUID();
        const undoBackupBytes = new TextEncoder().encode("other file");
        await writeFile(join(rJournal, "backups", `${undoPendingId}.bak`), undoBackupBytes, {
          mode: 0o600,
        });
        await rm(join(rWs, "other.txt"));
        await writeFile(
          join(rJournal, "journal.json"),
          JSON.stringify(
            {
              version: 1,
              entries: [
                {
                  id: undoPendingId,
                  version: 1,
                  action: "delete",
                  status: "undo-pending",
                  turnId: 13,
                  createdAt: new Date(clock).toISOString(),
                  updatedAt: new Date(clock).toISOString(),
                  before: undoPendingBefore,
                  backup: {
                    name: `${undoPendingId}.bak`,
                    sha256: sha256Hex(undoBackupBytes),
                    bytes: undoBackupBytes.byteLength,
                    mode: 0o644,
                  },
                  reversible: true,
                },
              ],
            },
            null,
            2,
          ),
          { mode: 0o600 },
        );
        const hub5 = await createToolHub({
          workspaceRoots: [{ name: "work", directory: rWs }],
          journalDir: rJournal,
          connectors: [],
          now: () => clock,
        });
        const revertReport = await hub5.reconcileWorkspace();
        assert.equal(revertReport?.reverted, 1);
        // Now retry undo succeeds and restores other.txt!
        done(await connectConversation(hub5).call("file_undo"));
        assert.equal(await readFile(join(rWs, "other.txt"), "utf8"), "other file");
        await hub5.close();

        // World-readable journal.json (mode 0644) is rejected on startup.
        await chmod(join(rJournal, "journal.json"), 0o644);
        await assert.rejects(
          () =>
            createToolHub({
              workspaceRoots: [{ name: "work", directory: rWs }],
              journalDir: rJournal,
              connectors: [],
            }),
          /chmod 600/i,
        );
        await chmod(join(rJournal, "journal.json"), 0o600);

        // Bounded retention: maxEntries=3 prunes oldest entries and deletes orphaned backups.
        const bJournal = join(rRoot, "profile", "bounded-journal");
        const boundedHub = await createToolHub({
          workspaceRoots: [{ name: "work", directory: rWs }],
          journalDir: bJournal,
          journalMaxEntries: 3,
          connectors: [],
          now: () => clock,
        });
        const bConv = connectConversation(boundedHub);
        for (let i = 1; i <= 5; i += 1) {
          done(await bConv.call("file_write", { path: "report.txt", content: `version ${i}` }));
        }
        assert.equal(boundedHub.journalStatus()?.total, 3);
        const backupFiles = await readdir(join(bJournal, "backups"));
        assert.equal(backupFiles.length, 3);
        await boundedHub.close();
      } finally {
        await rm(rRoot, { recursive: true, force: true });
      }
    },
  );

  await check(
    "scoped desktop integrations: clock, weather, notes, reminders, clipboard, open URL/app",
    async () => {
      const { call } = connectConversation(hub!);

      // 1. Local clock (clock was advanced by 60_001 ms in the expiry test above -> 10:16)
      const clockAns = done(await call("desktop_clock"));
      assert.match(clockAns.speak, /10:15/);
      assert.match(clockAns.speak, /Europe\/Zurich/);
      done(await call("desktop_clock", { timeZone: "UTC" }));
      blocked(await call("desktop_clock", { timeZone: "Invalid/Zone" }));

      // 2. Weather through approved public-web retrieval
      const weatherBefore = weatherFixture.calls();
      const weatherAns = done(await call("desktop_weather", { location: "Zürich, Switzerland" }));
      assert.equal(weatherFixture.calls(), weatherBefore + 1);
      assert.equal(
        weatherAns.speak,
        'Weather for "Zürich, Switzerland", measured in Zurich, Switzerland. Right now: 7°C, partly cloudy. Tuesday 2026-12-29: 3 to 9°C, at noon overcast, chance of rain 38%.',
      );
      blocked(await call("desktop_weather", { location: account }));
      blocked(await call("desktop_weather", { location: "http://127.0.0.1/secret" }));

      // 3. Notes (workspace-backed Markdown + reversible through journal!)
      const notesEmpty = done(await call("notes_list"));
      assert.ok(JSON.stringify(notesEmpty.results).includes('"count":0'));
      done(await call("notes_add", { text: "Buy oat milk", list: "Groceries" }));
      const notesRead = done(await call("notes_read", { list: "Groceries" }));
      assert.ok(JSON.stringify(notesRead.results).includes("Buy oat milk"));
      // Undo reverses the workspace-backed note addition!
      done(await call("file_undo"));
      const notesAfterUndo = done(await call("notes_read", { list: "Groceries" }));
      assert.ok(!JSON.stringify(notesAfterUndo.results).includes("Buy oat milk"));

      // 4. Reminders (fixture EventKit adapter with allowlisted lists + checkable ID)
      const remAdd = done(
        await call("reminders_add", {
          title: "Submit meter reading",
          list: "Personal",
          due: "2026-12-20T09:00",
        }),
      );
      assert.ok(JSON.stringify(remAdd.results).includes('"verified":true'));
      assert.ok(JSON.stringify(remAdd.results).includes('"id":"rem-2"'));
      const remList = done(await call("reminders_list", { list: "Personal" }));
      assert.ok(JSON.stringify(remList.results).includes("Submit meter reading"));
      blocked(await call("reminders_add", { title: "Hidden", list: "Unlisted" }));

      // 5. Clipboard (fixture)
      const clipRead = done(await call("clipboard_read"));
      assert.ok(JSON.stringify(clipRead.results).includes("initial-clipboard"));
      done(await call("clipboard_write", { text: "meeting link" }));
      assert.equal(clipboardFixture.value(), "meeting link");

      // 6. Open URL (public allowlisted host only; private/scheme/credential denied)
      done(await call("desktop_open_url", { url: "https://example.com/docs" }));
      assert.deepEqual(openFixture.openedUrls(), ["https://example.com/docs"]);
      for (const badUrl of [
        "file:///etc/passwd",
        "javascript:alert(1)",
        "http://localhost:8080/",
        "http://127.0.0.1/",
        "https://unlisted.example.org/",
        "https://example.com/?token=synthetic",
        `https://example.com/?u=${account}`,
      ]) {
        blocked(await call("desktop_open_url", { url: badUrl }));
      }
      assert.equal(openFixture.openedUrls().length, 1);

      // 7. Open App (allowlist only, an ambiguous name opens nothing, unlisted & shell denied)
      done(await call("desktop_open_app", { app: "Calculator" }));
      assert.deepEqual(openFixture.openedApps(), ["calc"]);
      assert.match(blocked(await call("desktop_open_app", { app: "Cal" })).speak, /Calendar App/);
      assert.equal(openFixture.openedApps().length, 1);
      done(await call("desktop_open_app", { app: "Calendar App" }));
      assert.deepEqual(openFixture.openedApps(), ["calc", "cal-app"]);
      blocked(await call("desktop_open_app", { app: "Terminal" }));

      // Startup refuses shells in allowedApps.
      await assert.rejects(
        () =>
          createToolHub({
            workspaceRoots: [],
            connectors: [],
            desktop: {
              open: {
                adapter: openFixture,
                allowedApps: [{ id: "sh", label: "Shell", target: "/bin/bash" }],
              },
            },
          }),
        /Forbidden app target/,
      );
    },
  );

  await check(
    "scoped shell: Linux Bubblewrap confines workspace, masks secrets, blocks escapes; macOS refuses it",
    async () => {
      const { call } = connectConversation(hub!);

      if (!linux) {
        const avail = hub!.desktopAvailability().find((item) => item.id === "scoped_shell");
        assert.equal(avail?.availableNow, false);
        assert.match(avail?.reason ?? "", /unsupported/i);
        blocked(await call("shell_run", { command: "wc -w alpha.txt", root: "work" }));
        return;
      }

      // Allowed read-only command succeeds inside /workspace.
      const wcRes = done(await call("shell_run", { command: "wc -w alpha.txt", root: "work" }));
      assert.ok(JSON.stringify(wcRes.results).includes('"sandbox":"linux-bwrap"'));
      assert.ok(JSON.stringify(wcRes.results).includes('"exitCode":0'));

      // Secret, protected, traversal, system-path, chaining, and forbidden program attempts are denied.
      for (const badCmd of [
        "cat .env",
        "cat devices.json",
        "cat credentials.json",
        "cat butler-profile/ca.key",
        "cat /etc/passwd",
        "cat ../outside.txt",
        "ls ~/.ssh",
        "cat alpha.txt; cat .env",
        "cat alpha.txt | cat",
        "sh -c 'cat .env'",
        "bash -c id",
        "python3 -c 'print(1)'",
        "find . -exec cat {} ;",
        "rm alpha.txt",
      ]) {
        blocked(await call("shell_run", { command: badCmd, root: "work" }));
      }

      // Even if a command tries to grep across /workspace or cat a symlink inside bwrap,
      // outside.txt is unreachable and protected files (.env, credentials.json, butler-profile)
      // are masked 0000 by the Linux kernel mount namespace.
      const symlinkRead = blocked(
        await call("shell_run", { command: "cat escape.txt", root: "work" }),
      );
      assert.equal(symlinkRead.kind, "blocked");
      assert.ok(!JSON.stringify(symlinkRead.results ?? []).includes("outside workspace secret"));
      const grepSecrets = blocked(
        await call("shell_run", { command: "grep -rn SYNTHETIC_API_KEY .", root: "work" }),
      );
      assert.ok(!JSON.stringify(grepSecrets).includes("do-not-read"));
      const grepProfile = blocked(
        await call("shell_run", { command: "grep -rn synthetic-key .", root: "work" }),
      );
      assert.ok(!JSON.stringify(grepProfile).includes("synthetic-key"));

      // workspace-rw mode runs like the read-only one.
      const rwHub = await createToolHub({
        workspaceRoots: [{ name: "work", directory: workspaceDir }],
        connectors: [],
        desktop: { shell: { enabled: true, mode: "workspace-rw" } },
      });
      try {
        const rwConv = connectConversation(rwHub);
        done(await rwConv.call("shell_run", { command: "ls", root: "work" }));
      } finally {
        await rwHub.close();
      }

      // Missing bwrap binary refuses unsandboxed fallback truthfully.
      const noBwrapHub = await createToolHub({
        workspaceRoots: [{ name: "work", directory: workspaceDir }],
        connectors: [],
        desktop: { shell: { enabled: true, bwrapPath: "/nonexistent/bwrap" } },
      });
      try {
        const avail = noBwrapHub.desktopAvailability().find((item) => item.id === "scoped_shell");
        assert.equal(avail?.availableNow, false);
        const refusal = blocked(
          await connectConversation(noBwrapHub).call("shell_run", { command: "ls", root: "work" }),
        );
        assert.match(refusal.speak, /bwrap|sandbox|unavailable/i);
      } finally {
        await noBwrapHub.close();
      }
    },
  );

  await check("truthful unsupported reporting and OS inventory", async () => {
    // Unconfigured hub truthfully reports unsupported desktop integrations.
    const minimalHub = await createToolHub({
      workspaceRoots: [{ name: "work", directory: workspaceDir }],
      connectors: [],
    });
    try {
      const inv = minimalHub.desktopAvailability();
      assert.equal(inv.length, 10);
      for (const entry of inv) {
        assert.ok(entry.platforms.darwin.mechanism.length > 0);
        assert.ok(entry.platforms.linux.mechanism.length > 0);
      }
      assert.equal(inv.find((i) => i.id === "local_clock")?.availableNow, true);
      assert.equal(inv.find((i) => i.id === "reminders")?.availableNow, false);
      assert.equal(inv.find((i) => i.id === "scoped_shell")?.availableNow, false);

      const mConv = connectConversation(minimalHub);
      // Without a configured profile journal, workspace reads work while mutations refuse cleanly.
      done(await mConv.call("file_read", { path: "alpha.txt" }));
      done(await mConv.call("file_list"));
      const delNoJournal = blocked(await mConv.call("file_delete", { path: "alpha.txt" }));
      assert.match(delNoJournal.speak, /only read/i);
      assert.ok(await Bun.file(join(workspaceDir, "alpha.txt")).exists());
      const writeNoJournal = blocked(
        await mConv.call("file_write", { path: "alpha.txt", content: "nope" }),
      );
      assert.match(writeNoJournal.speak, /only read/i);
      const renameNoJournal = blocked(
        await mConv.call("file_rename", { path: "alpha.txt", name: "nope.txt" }),
      );
      assert.match(renameNoJournal.speak, /only read/i);
      assert.ok(
        !minimalHub
          .definitions()
          .some((def) =>
            [
              "file_write",
              "file_delete",
              "file_copy",
              "file_move",
              "file_rename",
              "file_undo",
            ].includes(def.name),
          ),
      );
      const remRefusal = blocked(await mConv.call("reminders_add", { title: "Pay rent" }));
      assert.match(remRefusal.speak, /reminders/i);
      const shellRefusal = blocked(await mConv.call("shell_run", { command: "ls", root: "work" }));
      assert.match(shellRefusal.speak, /disabled/i);
      const undoRefusal = blocked(await mConv.call("file_undo"));
      assert.match(undoRefusal.speak, /only read/i);
    } finally {
      await minimalHub.close();
    }

    // Workspace-backed notes also refuse notes_add when no profile journal is configured.
    const noJournalNotesHub = await createToolHub({
      workspaceRoots: [{ name: "work", directory: workspaceDir }],
      connectors: [],
      desktop: { notes: { root: "work", path: "butler-notes.md" } },
    });
    try {
      const nConv = connectConversation(noJournalNotesHub);
      done(await nConv.call("notes_list"));
      const addRefusal = blocked(
        await nConv.call("notes_add", { text: "No journal", list: "Notes" }),
      );
      assert.match(addRefusal.speak, /only read/i);
      assert.ok(!noJournalNotesHub.definitions().some((def) => def.name === "notes_add"));
    } finally {
      await noJournalNotesHub.close();
    }
  });

  await check("parent-dir replacement, unsettled capacity and repeated undo chains", async () => {
    const fRoot = await realpath(await mkdtemp(join(tmpdir(), "butler-findings-")));
    const fWs = join(fRoot, "ws");
    const fJournal = join(fRoot, "profile", "journal");
    try {
      await mkdir(join(fWs, "docs"), { recursive: true });
      await mkdir(join(fRoot, "profile"), { recursive: true, mode: 0o700 });
      await writeFile(join(fWs, "docs", "sub.txt"), "inside original docs");
      await writeFile(join(fWs, "chain.txt"), "v0");
      await writeFile(join(fWs, "keep.txt"), "keep me");

      const fHub = await createToolHub({
        workspaceRoots: [{ name: "work", directory: fWs }],
        journalDir: fJournal,
        connectors: [],
        now: () => clock,
      });
      try {
        const { call } = connectConversation(fHub);

        // 1. Parent directory replaced after delete -> undo refuses instead of writing into replacement dir.
        done(await call("file_delete", { path: "docs/sub.txt" }));
        assert.equal(await Bun.file(join(fWs, "docs", "sub.txt")).exists(), false);
        await rename(join(fWs, "docs"), join(fWs, "docs-original"));
        await mkdir(join(fWs, "docs"));
        const replacedParentUndo = blocked(await call("file_undo"));
        assert.match(replacedParentUndo.speak, /parent|stale|changed/i);
        assert.equal(await Bun.file(join(fWs, "docs", "sub.txt")).exists(), false);
        assert.equal(await Bun.file(join(fWs, "docs-original", "sub.txt")).exists(), false);

        // Restore original docs dir and test parent replacement after move.
        await rm(join(fWs, "docs"), { recursive: true });
        await rename(join(fWs, "docs-original"), join(fWs, "docs"));
        await writeFile(join(fWs, "docs", "move-me.txt"), "move payload");
        done(await call("file_move", { path: "docs/move-me.txt", destination: "moved-out.txt" }));
        await rename(join(fWs, "docs"), join(fWs, "docs-moved-aside"));
        await mkdir(join(fWs, "docs"));
        const movedParentUndo = blocked(await call("file_undo"));
        assert.match(movedParentUndo.speak, /parent|stale|changed/i);
        assert.equal(await readFile(join(fWs, "moved-out.txt"), "utf8"), "move payload");
        assert.equal(await Bun.file(join(fWs, "docs", "move-me.txt")).exists(), false);

        // 2. Repeated undo of Boopler's own changes (v0 -> v1 -> v2 -> undo -> undo -> v0),
        // plus chained write -> rename -> write -> undo x3, plus independent edit refusal.
        done(await call("file_write", { path: "chain.txt", content: "v1" }));
        done(await call("file_write", { path: "chain.txt", content: "v2" }));
        done(await call("file_undo"));
        assert.equal(await readFile(join(fWs, "chain.txt"), "utf8"), "v1");
        done(await call("file_undo"));
        assert.equal(await readFile(join(fWs, "chain.txt"), "utf8"), "v0");

        // Multi-step chain across write -> rename -> write.
        done(await call("file_write", { path: "chain.txt", content: "step1" }));
        done(await call("file_rename", { path: "chain.txt", name: "chain-renamed.txt" }));
        done(await call("file_write", { path: "chain-renamed.txt", content: "step2" }));
        done(await call("file_undo"));
        assert.equal(await readFile(join(fWs, "chain-renamed.txt"), "utf8"), "step1");
        done(await call("file_undo"));
        assert.equal(await Bun.file(join(fWs, "chain-renamed.txt")).exists(), false);
        assert.equal(await readFile(join(fWs, "chain.txt"), "utf8"), "step1");
        done(await call("file_undo"));
        assert.equal(await readFile(join(fWs, "chain.txt"), "utf8"), "v0");

        // Independent external edit between undo #1 and undo #2 MUST still be refused.
        done(await call("file_write", { path: "chain.txt", content: "a1" }));
        done(await call("file_write", { path: "chain.txt", content: "a2" }));
        done(await call("file_undo"));
        assert.equal(await readFile(join(fWs, "chain.txt"), "utf8"), "a1");
        await writeFile(join(fWs, "chain.txt"), "external-after-first-undo");
        const blockedAfterExt = blocked(await call("file_undo"));
        assert.match(blockedAfterExt.speak, /stale|changed/i);
        assert.equal(await readFile(join(fWs, "chain.txt"), "utf8"), "external-after-first-undo");

        // Independent external edit between write #1 and write #2 breaks the chain after undo #1.
        await writeFile(join(fWs, "keep.txt"), "k0");
        done(await call("file_write", { path: "keep.txt", content: "k1" }));
        await writeFile(join(fWs, "keep.txt"), "k-external");
        done(await call("file_write", { path: "keep.txt", content: "k2" }));
        done(await call("file_undo"));
        assert.equal(await readFile(join(fWs, "keep.txt"), "utf8"), "k-external");
        const brokenChain = blocked(await call("file_undo"));
        assert.match(brokenChain.speak, /stale|changed/i);
        assert.equal(await readFile(join(fWs, "keep.txt"), "utf8"), "k-external");
      } finally {
        await fHub.close();
      }

      // 3. Reconciliation also refuses to settle pending delete when parent dir was replaced.
      const pWs = join(fRoot, "parent-reconcile-ws");
      const pJournal = join(fRoot, "profile", "parent-reconcile-journal");
      await mkdir(join(pWs, "docs"), { recursive: true });
      await writeFile(join(pWs, "docs", "p.txt"), "pending parent");
      const pWsHelper = await createWorkspace([{ name: "work", directory: pWs }], [pJournal]);
      const beforePending = await pWsHelper.inspect("work", "docs/p.txt");
      const pId = crypto.randomUUID();
      const pBackup = new TextEncoder().encode("pending parent");
      await mkdir(join(pJournal, "backups"), { recursive: true, mode: 0o700 });
      await writeFile(join(pJournal, "backups", `${pId}.bak`), pBackup, { mode: 0o600 });
      await writeFile(
        join(pJournal, "journal.json"),
        JSON.stringify(
          {
            version: 1,
            entries: [
              {
                id: pId,
                version: 1,
                action: "delete",
                status: "pending",
                turnId: 1,
                createdAt: new Date(clock).toISOString(),
                updatedAt: new Date(clock).toISOString(),
                before: beforePending,
                backup: {
                  name: `${pId}.bak`,
                  sha256: sha256Hex(pBackup),
                  bytes: pBackup.byteLength,
                  mode: 0o644,
                },
                reversible: true,
              },
            ],
          },
          null,
          2,
        ),
        { mode: 0o600 },
      );
      await rm(join(pWs, "docs", "p.txt"));
      await rename(join(pWs, "docs"), join(pWs, "docs-old"));
      await mkdir(join(pWs, "docs"));
      const pHub = await createToolHub({
        workspaceRoots: [{ name: "work", directory: pWs }],
        journalDir: pJournal,
        connectors: [],
        now: () => clock,
      });
      try {
        const pReport = await pHub.reconcileWorkspace();
        assert.equal(pReport?.uncertain, 1);
        assert.equal(pReport?.outcomes[0]?.detail, "diverged");
      } finally {
        await pHub.close();
      }

      // 5. Retention during unresolved recovery: capacity reserved before mutation, never evicts new commit.
      const cWs = join(fRoot, "cap-ws");
      const cJournal = join(fRoot, "profile", "cap-journal");
      await mkdir(cWs, { recursive: true });
      await writeFile(join(cWs, "first.txt"), "first");
      await writeFile(join(cWs, "second.txt"), "second");
      const cWsHelper = await createWorkspace([{ name: "work", directory: cWs }], [cJournal]);
      const firstTarget = await cWsHelper.inspect("work", "first.txt");
      await mkdir(join(cJournal, "backups"), { recursive: true, mode: 0o700 });
      await writeFile(
        join(cJournal, "journal.json"),
        JSON.stringify(
          {
            version: 1,
            entries: [
              {
                id: crypto.randomUUID(),
                version: 1,
                action: "write",
                status: "uncertain",
                turnId: 1,
                createdAt: new Date(clock).toISOString(),
                updatedAt: new Date(clock).toISOString(),
                before: firstTarget,
                expectedSha256: sha256Hex("diverged"),
                reversible: true,
                note: "reconciled-diverged",
              },
            ],
          },
          null,
          2,
        ),
        { mode: 0o600 },
      );

      // With maxEntries=1 and 1 uncertain entry, deleting second.txt MUST refuse before touching second.txt.
      const fullHub = await createToolHub({
        workspaceRoots: [{ name: "work", directory: cWs }],
        journalDir: cJournal,
        journalMaxEntries: 1,
        connectors: [],
        now: () => clock,
      });
      try {
        const capRefusal = blocked(
          await connectConversation(fullHub).call("file_delete", { path: "second.txt" }),
        );
        assert.match(capRefusal.speak, /settled/i);
        assert.equal(await readFile(join(cWs, "second.txt"), "utf8"), "second");
        assert.equal(fullHub.journalStatus()?.uncertain, 1);
        assert.equal(fullHub.journalStatus()?.total, 1);
      } finally {
        await fullHub.close();
      }

      // With maxEntries=2 and 1 uncertain entry, deleting second.txt succeeds AND retains both entries!
      const roomHub = await createToolHub({
        workspaceRoots: [{ name: "work", directory: cWs }],
        journalDir: cJournal,
        journalMaxEntries: 2,
        connectors: [],
        now: () => clock,
      });
      try {
        done(await connectConversation(roomHub).call("file_delete", { path: "second.txt" }));
        assert.equal(await Bun.file(join(cWs, "second.txt")).exists(), false);
        assert.equal(roomHub.journalStatus()?.uncertain, 1);
        assert.equal(roomHub.journalStatus()?.reversible, 1);
        assert.equal(roomHub.journalStatus()?.total, 2);
      } finally {
        await roomHub.close();
      }
    } finally {
      await rm(fRoot, { recursive: true, force: true });
    }
  });

  await check("names and texts that look like commands are taken as they are", async () => {
    const fixture = await realpath(await mkdtemp(join(tmpdir(), "butler-names-")));
    const directory = join(fixture, "workspace");
    await mkdir(directory);
    await writeFile(join(directory, "report to client.txt"), "selected report");
    const namesHub = await createToolHub({
      workspaceRoots: [{ name: "work", directory }],
      journalDir: join(fixture, "journal"),
      connectors: [],
    });
    try {
      const { call } = connectConversation(namesHub);
      done(await call("file_rename", { path: "report to client.txt", name: "read me.txt" }));
      const content = 'He said "hello" today and then more';
      done(await call("file_write", { path: "read me.txt", content }));
      assert.equal(await readFile(join(directory, "read me.txt"), "utf8"), content);
      assert.equal(await Bun.file(join(directory, "report to client.txt")).exists(), false);
    } finally {
      await namesHub.close();
      await rm(fixture, { recursive: true, force: true });
    }
  });

  await check(
    "interrupted content undo preserves recovery when the file identity is unknown",
    async () => {
      for (const action of ["write", "delete"] as const) {
        const fixture = await realpath(await mkdtemp(join(tmpdir(), "butler-undo-provenance-")));
        const directory = join(fixture, "workspace");
        const journal = join(fixture, "journal");
        const document = join(directory, "report.txt");
        await mkdir(directory);
        await writeFile(document, "v0");
        const options = {
          workspaceRoots: [{ name: "work", directory }],
          journalDir: journal,
          connectors: [],
        };
        try {
          const beforeCrashHub = await createToolHub(options);
          try {
            const { call } = connectConversation(beforeCrashHub);
            done(await call("file_write", { path: "report.txt", content: "v1" }));
            done(
              action === "write"
                ? await call("file_write", { path: "report.txt", content: "v2" })
                : await call("file_delete", { path: "report.txt" }),
            );
          } finally {
            await beforeCrashHub.close();
          }
          const journalPath = join(journal, "journal.json");
          const saved = JSON.parse(await readFile(journalPath, "utf8")) as {
            version: number;
            entries: JournalEntry[];
          };
          const [earlier, interrupted] = saved.entries;
          assert.ok(earlier && interrupted?.backup);
          saved.entries[1] = { ...interrupted, status: "undo-pending" };
          await writeFile(journalPath, JSON.stringify(saved));
          await writeFile(join(directory, "replacement.txt"), "v1");
          await rename(join(directory, "replacement.txt"), document);

          const restarted = await createToolHub(options);
          try {
            const report = await restarted.reconcileWorkspace();
            assert.equal(report?.uncertain, 1);
            assert.equal(report?.undone, 0);
            const persisted = JSON.parse(await readFile(journalPath, "utf8")) as typeof saved;
            assert.deepEqual(persisted.entries[0]?.after, earlier.after);
            assert.equal(persisted.entries[1]?.status, "undo-uncertain");
            assert.equal(
              await readFile(join(journal, "backups", interrupted.backup.name), "utf8"),
              "v1",
            );
            blocked(await connectConversation(restarted).call("file_undo"));
            assert.equal(await readFile(document, "utf8"), "v1");
          } finally {
            await restarted.close();
          }
        } finally {
          await rm(fixture, { recursive: true, force: true });
        }
      }
    },
  );

  await check(
    "native folder boundary: case and Unicode twins, links, a replaced root, denied access and a missing or broken backend fail closed",
    async () => {
      const nRoot = await realpath(await mkdtemp(join(tmpdir(), "butler-native-")));
      const nWs = join(nRoot, "work");
      const outside = join(nRoot, "outside");
      const signal = fallbackSignal();
      try {
        await mkdir(join(nWs, "sub"), { recursive: true });
        await mkdir(outside);
        await writeFile(join(outside, "secret.txt"), "outside");
        await writeFile(join(nWs, "Report.txt"), "original report");
        await writeFile(join(nWs, "Bericht fu\u0308r.txt"), "decomposed name");
        await writeFile(join(nWs, "sub", "inner.txt"), "inner");
        await symlink(outside, join(nWs, "linked"));
        await symlink(join(outside, "secret.txt"), join(nWs, "note-link.txt"));
        await writeFile(join(nWs, "twice.txt"), "two names");
        await link(join(nWs, "twice.txt"), join(nWs, "twice-again.txt"));
        const ws = await createWorkspace([{ name: "work", directory: nWs }]);
        assert.equal(ws.status().usable, true, JSON.stringify(ws.status()));

        // A name only counts with exactly the bytes it has on disk, as on a
        // case-sensitive Linux folder: another case or Unicode form isn't it.
        assert.deepEqual(await ws.find("report.txt", false), []);
        assert.deepEqual(await ws.find("Bericht f\u00fcr.txt", false), []);
        assert.equal((await ws.find("Report.txt", false)).length, 1);
        const twin = await ws.inspect("work", "report.txt", true);
        assert.equal(twin.file, undefined);
        const created = await ws.run("write", twin, signal, "twin").then(
          () => "written",
          (error: NodeJS.ErrnoException) => error.code,
        );
        // A case-insensitive folder (the macOS default) refuses the twin; a
        // case-sensitive one makes a second file. The original stays as it was.
        assert.ok(
          created === "written" || created === "EEXIST",
          `twin write gave ${String(created)}`,
        );
        assert.equal(await readFile(join(nWs, "Report.txt"), "utf8"), "original report");

        // Links: a linked folder or file and a second hard link are never documents.
        await assert.rejects(ws.list("work/linked"));
        await assert.rejects(ws.inspect("work", "linked/secret.txt"));
        await assert.rejects(ws.inspect("work", "note-link.txt"), /not an eligible/);
        await assert.rejects(ws.inspect("work", "twice.txt"), /not an eligible/);
        const listed = (await ws.list()).map((entry) => entry.path);
        for (const hidden of ["work/linked", "work/note-link.txt", "work/twice.txt"])
          assert.ok(!listed.includes(hidden), hidden);
        assert.ok(listed.includes("work/Report.txt"));

        // A folder whose access the system denies is an error, never a bypass.
        await chmod(join(nWs, "sub"), 0o000);
        try {
          await assert.rejects(ws.list("work/sub"), (error: NodeJS.ErrnoException) =>
            ["EACCES", "EPERM"].includes(error.code ?? ""),
          );
        } finally {
          await chmod(join(nWs, "sub"), 0o700);
        }

        // A renamed or replaced parent between the check and the change is caught.
        const inner = await ws.inspect("work", "sub/inner.txt");
        await rename(join(nWs, "sub"), join(nWs, "sub-moved"));
        await mkdir(join(nWs, "sub"));
        await writeFile(join(nWs, "sub", "inner.txt"), "replacement");
        await assert.rejects(ws.run("delete", inner, signal), /Target changed/);
        assert.equal(await readFile(join(nWs, "sub-moved", "inner.txt"), "utf8"), "inner");

        // A replaced root makes the whole folder unavailable, with the reason.
        await rename(nWs, `${nWs}-old`);
        await mkdir(nWs);
        assert.deepEqual(await ws.refreshStatus(), {
          usable: false,
          reason: "The selected folder was replaced since Boopler opened it",
        });
        await assert.rejects(ws.list(), /Workspace root changed/);
        await rm(nWs, { recursive: true });
        await rename(`${nWs}-old`, nWs);
        assert.equal((await ws.refreshStatus()).usable, true);

        // No backend, or a broken one, leaves the configured folder unavailable
        // and the tools refuse truthfully instead of reaching the files.
        const noBoundary = await createWorkspace([{ name: "work", directory: nWs }], [], null);
        assert.equal(noBoundary.status().usable, false);
        await assert.rejects(noBoundary.list(), /unavailable/);
        if (process.platform === "darwin") {
          const broken = async (name: string, script: string | undefined, mode = 0o700) => {
            const path = join(nRoot, name);
            if (script !== undefined) await writeFile(path, script, { mode });
            await chmod(path, mode).catch(() => undefined);
            return createWorkspace(
              [{ name: "work", directory: nWs }],
              [],
              createMacosFolderBackend(path),
            );
          };
          const reasons = [
            await broken("missing-helper", undefined),
            await broken("stopping-helper", "#!/bin/sh\nexit 0\n"),
            await broken("echo-helper", "#!/bin/sh\nexec cat\n"),
            await broken("writable-helper", "#!/bin/sh\nexit 0\n", 0o777),
          ].map((candidate) => candidate.status());
          for (const reason of reasons) assert.equal(reason.usable, false, JSON.stringify(reason));
          assert.match(JSON.stringify(reasons), /isn't built|missing/);
          assert.match(JSON.stringify(reasons), /stopped/);
          assert.match(JSON.stringify(reasons), /others can change/);
        }
        const unusableHub = await createToolHub({
          workspaceRoots: [{ name: "work", directory: nWs }],
          journalDir: join(nRoot, "profile", "journal"),
          connectors: [],
          ...(process.platform === "darwin"
            ? { folderBackend: createMacosFolderBackend(join(nRoot, "missing-helper")) }
            : { folderBackend: null }),
        });
        try {
          const files = unusableHub.desktopAvailability().find((i) => i.id === "workspace_files");
          assert.equal(files?.availableNow, false);
          assert.match(files?.reason ?? "", /helper|unavailable/i);
          const refusal = blocked(await connectConversation(unusableHub).call("file_list"));
          assert.match(refusal.speak, /can't be used right now/);
          assert.equal(
            unusableHub.connectors().find((c) => c.id === "local:workspace")?.connected,
            false,
          );
          assert.equal((await unusableHub.reconcileWorkspace())?.checked, 0);
        } finally {
          await unusableHub.close();
        }
      } finally {
        await chmod(join(nWs, "sub"), 0o700).catch(() => undefined);
        await rm(nRoot, { recursive: true, force: true });
      }
    },
  );

  await check(
    "saved folder: missing or denied at start or later, the companion still starts, the tools refuse with the reason, and the connector follows the live probe both ways",
    async () => {
      const sRoot = await realpath(await mkdtemp(join(tmpdir(), "butler-saved-")));
      const saved = join(sRoot, "documents");
      const locked = join(sRoot, "locked");
      const lockedRoot = join(locked, "documents");
      const openHub = (directory: string) =>
        createToolHub({
          workspaceRoots: [{ name: "work", directory }],
          journalDir: join(sRoot, "profile", "journal"),
          connectors: [],
        });
      try {
        await mkdir(saved);
        await writeFile(join(saved, "notes.txt"), "notes");
        await mkdir(lockedRoot, { recursive: true });

        // Moved aside between launches: the start goes on without opening it.
        await rename(saved, `${saved}-moved`);
        const missingHub = await openHub(saved);
        try {
          assert.deepEqual(missingHub.workspaceStatus(), {
            usable: false,
            reason: "The selected folder no longer exists",
          });
          await folderUnavailable(missingHub, /no longer exists/);
          assert.equal((await missingHub.reconcileWorkspace())?.checked, 0);
          // Back again, it waits for the next start instead of taking a new identity.
          await rename(`${saved}-moved`, saved);
          await missingHub.reconcileWorkspace();
          await folderUnavailable(missingHub, /restart Boopler/);
        } finally {
          await missingHub.close();
        }

        // Access denied at start: unavailable with the system's reason.
        await chmod(locked, 0o000);
        try {
          const deniedHub = await openHub(lockedRoot);
          try {
            assert.deepEqual(deniedHub.workspaceStatus(), {
              usable: false,
              reason: "The system denied access to the selected folder",
            });
            await folderUnavailable(deniedHub, /denied access/);
          } finally {
            await deniedHub.close();
          }
        } finally {
          await chmod(locked, 0o700);
        }

        // Access denied on the selected folder itself: its profile markers
        // can't be looked up, so it is unavailable, not a profile, and stays
        // so until the next start.
        await chmod(lockedRoot, 0o000);
        try {
          const selfDeniedHub = await openHub(lockedRoot);
          try {
            assert.deepEqual(selfDeniedHub.workspaceStatus(), {
              usable: false,
              reason: "The system denied access to the selected folder",
            });
            await folderUnavailable(selfDeniedHub, /denied access/);
            await chmod(lockedRoot, 0o700);
            await selfDeniedHub.reconcileWorkspace();
            await folderUnavailable(selfDeniedHub, /restart Boopler/);
          } finally {
            await selfDeniedHub.close();
          }
        } finally {
          await chmod(lockedRoot, 0o700);
        }
        // Lookups allowed but listing denied: unavailable until access returns.
        await chmod(lockedRoot, 0o100);
        try {
          const unreadableHub = await openHub(lockedRoot);
          try {
            await folderUnavailable(unreadableHub, /denied access/);
            await chmod(lockedRoot, 0o700);
            await unreadableHub.reconcileWorkspace();
            // Linux resolves its real path without read access, so the start
            // took the folder and it opens now; macOS can't, so it waits for
            // the next start. Either way nothing opened it while denied.
            const back = unreadableHub.workspaceStatus();
            assert.ok(back.usable || /restart Boopler/.test(back.reason), JSON.stringify(back));
          } finally {
            await unreadableHub.close();
          }
        } finally {
          await chmod(lockedRoot, 0o700);
        }
        const restartedLocked = await openHub(lockedRoot);
        try {
          assert.equal(restartedLocked.workspaceStatus().usable, true);
        } finally {
          await restartedLocked.close();
        }

        // A real profile folder is still refused, readable or not.
        const profileLike = join(sRoot, "profile-like");
        await mkdir(profileLike);
        await writeFile(join(profileLike, "ca.crt"), "synthetic");
        await writeFile(join(profileLike, "ca.key"), "synthetic");
        await assert.rejects(openHub(profileLike), /Protected workspace root/);

        // A folder that is there but ineligible is still refused at start.
        await symlink(saved, join(sRoot, "documents-link"));
        await writeFile(join(sRoot, "plain.txt"), "not a folder");
        await assert.rejects(openHub(join(sRoot, "documents-link")), /Protected workspace root/);
        await assert.rejects(openHub(join(sRoot, "plain.txt")), /Protected workspace root/);

        // After a start that opened it, the connector follows each live probe.
        const liveHub = await openHub(saved);
        try {
          assert.deepEqual(folderConnector(liveHub), {
            id: "local:workspace",
            name: "Workspace (work)",
            source: "local",
            connected: true,
            detail: "Reversible journal enabled",
          });
          await rename(saved, `${saved}-moved`);
          await liveHub.reconcileWorkspace();
          await folderUnavailable(liveHub, /no longer exists/);
          await rename(`${saved}-moved`, saved);
          await liveHub.reconcileWorkspace();
          assert.equal(folderConnector(liveHub)?.connected, true);
          assert.equal(folderConnector(liveHub)?.detail, "Reversible journal enabled");

          await chmod(saved, 0o000);
          try {
            await liveHub.reconcileWorkspace();
            await folderUnavailable(liveHub, /denied access/);
          } finally {
            await chmod(saved, 0o700);
          }
          await liveHub.reconcileWorkspace();
          assert.equal(folderConnector(liveHub)?.connected, true);
          assert.match(done(await connectConversation(liveHub).call("file_list")).speak, /notes/);
        } finally {
          await liveHub.close();
        }

        // The next start opens the folder that came back.
        const restarted = await openHub(saved);
        try {
          assert.equal(restarted.workspaceStatus().usable, true);
          assert.equal(folderConnector(restarted)?.connected, true);
        } finally {
          await restarted.close();
        }
      } finally {
        await chmod(locked, 0o700).catch(() => undefined);
        await chmod(saved, 0o700).catch(() => undefined);
        await rm(sRoot, { recursive: true, force: true });
      }
    },
  );

  console.log(
    JSON.stringify({
      summary: true,
      passed,
      failed,
      weatherCalls: weatherFixture.calls(),
      platform: process.platform,
      availability: hub.desktopAvailability().map((item) => ({
        id: item.id,
        availableNow: item.availableNow,
        darwin: item.platforms.darwin.status,
        linux: item.platforms.linux.status,
      })),
      credentials: "synthetic",
      externalCalls: externalAttempts,
    }),
  );
  if (failed || externalAttempts) process.exitCode = 1;
} finally {
  await hub?.close();
  globalThis.fetch = originalFetch;
  await rm(root, { recursive: true, force: true });
}
