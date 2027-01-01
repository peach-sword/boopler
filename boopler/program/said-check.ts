import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createConversationMemory } from "../../shared/memory/conversations.ts";
import { createMemoryFiles } from "../../shared/memory/files.ts";
import { createConversationCore } from "../../shared/v3-conversation.ts";
import { openSaid } from "./said.ts";

const root = await mkdtemp(join(process.env.TMPDIR ?? tmpdir(), "boopler-said-check-"));
const booplerA = "b-aaaaaaaa";
const booplerB = "b-bbbbbbbb";
const ownerA = { deviceId: booplerA, credential: "a".repeat(64), account: "acc-1" };
const ownerB = { deviceId: booplerB, credential: "b".repeat(64), account: "acc-1" };
const nothing = () => undefined;

const memoryTextOf = async (profileDir: string) => {
  const files = (
    await readdir(join(profileDir, "memory"), { recursive: true, withFileTypes: true })
  )
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name));
  return (await Promise.all(files.map((file) => readFile(file, "utf8")))).join("\n");
};

const openCore = async (
  memory: ReturnType<typeof createConversationMemory>,
  said: Awaited<ReturnType<typeof openSaid>>,
  owner: typeof ownerA,
  onClear: () => void = nothing,
) => {
  const conversationId = crypto.randomUUID();
  said.begins(owner.deviceId, conversationId);
  const core = createConversationCore({
    route: "official",
    name: "official",
    deviceId: owner.deviceId,
    credential: owner.credential,
    conversationId,
    generation: 1,
    events: {
      heard: nothing,
      audio: () => 1,
      interrupted: nothing,
      work: nothing,
      goodbye: nothing,
      caption: nothing,
      memoryCleared: onClear,
      failed: nothing,
    },
    memory,
    log: nothing,
    record: said.record,
    provider: { say: nothing, stopWork: nothing },
  });
  await core.openMemory(owner.account);
  core.begin();
  return {
    core,
    end: async () => {
      core.cancelWork();
      await core.endMemory();
      core.dispose()?.release();
      said.ends(conversationId);
    },
  };
};

let passed = 0;
let failed = 0;
const check = async (name: string, run: () => Promise<void>) => {
  try {
    await run();
    passed += 1;
    console.log(`PASS  ${name}`);
  } catch (error) {
    failed += 1;
    console.log(`FAIL  ${name}`);
    console.log(error instanceof Error ? error.stack : error);
  }
};

await check(
  "forgetting one entry removes it from list, latest parts and older extracts without touching neighbours, and ends a running conversation that still knows it",
  async () => {
    const dir = join(root, "case-1");
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const files = createMemoryFiles({ profileDir: dir, edition: "official" });
    const memory = createConversationMemory({ files, owns: () => true });
    const said = await openSaid(dir, nothing, (error) => {
      throw error;
    });

    const talk = async (owner: typeof ownerA, turns: readonly (readonly [string, string])[]) => {
      const open = await openCore(memory, said, owner);
      for (const [question, answer] of turns) {
        open.core.hear("user", question, false);
        await Bun.sleep(5);
        open.core.hear("user", "", true);
        await Bun.sleep(5);
        open.core.hear("assistant", answer, false);
        await Bun.sleep(5);
        open.core.hear("assistant", "", true);
        await Bun.sleep(10);
      }
      await open.end();
    };

    await talk(ownerA, [
      ["My bike is parked near the red maple.", "Got it, by the red maple."],
      ["My favorite tea is peppermint.", "Peppermint tea noted."],
    ]);
    await talk(ownerA, [
      ["When does the ferry to Thun leave?", "The ferry leaves at fourteen ten."],
      ["How tall is Mount Pilatus?", "Two thousand one hundred twenty-eight metres."],
    ]);
    await talk(ownerB, [["What day is the market?", "The market is on Saturday."]]);
    await said.saved();

    // Older extract
    const maple = said.list().find(({ said: q }) => q.includes("red maple"));
    assert.ok(maple);
    await files.forget(ownerA, said.forgetOne(maple.id)!.stretch);
    assert.ok(!said.list().some(({ id }) => id === maple.id));
    assert.doesNotMatch(await memoryTextOf(dir), /red maple/i);
    assert.match(await memoryTextOf(dir), /peppermint/i);

    // Latest parts while conversations on A and B are running
    let clearedA = 0;
    let clearedB = 0;
    const runningA = await openCore(memory, said, ownerA, () => (clearedA += 1));
    const runningB = await openCore(memory, said, ownerB, () => (clearedB += 1));

    const ferry = said.list().find(({ said: q }) => q.includes("ferry to Thun"));
    assert.ok(ferry);
    await files.forget(ownerA, said.forgetOne(ferry.id)!.stretch);
    await memory.check();

    assert.equal(clearedA, 1);
    assert.equal(clearedB, 0);
    assert.ok(!said.list().some(({ id }) => id === ferry.id));
    assert.doesNotMatch(await memoryTextOf(dir), /ferry|fourteen ten/i);
    assert.match(await memoryTextOf(dir), /Pilatus/i);
    assert.match(await memoryTextOf(dir), /Saturday/i);

    await runningA.end();
    await runningB.end();
    await said.saved();
  },
);

await check(
  "forgetting a turn inside an active conversation keeps earlier turns and blocks late parts",
  async () => {
    const dir = join(root, "case-running");
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const said = await openSaid(dir, nothing, (error) => {
      throw error;
    });
    const conversationId = "conv-live-1";
    said.begins(booplerA, conversationId);
    const [t1, t2, t3, t4] = [0, 2, 10, 12].map(
      (sec) => `2026-07-01T09:00:${String(sec).padStart(2, "0")}.000Z`,
    );
    said.record("part", {
      conversationId,
      role: "user",
      part: 1,
      state: "completed",
      at: t1,
      words: { text: "First question?" },
    });
    said.record("part", {
      conversationId,
      role: "assistant",
      part: 1,
      state: "completed",
      at: t2,
      words: { text: "First answer." },
    });
    said.record("part", {
      conversationId,
      role: "user",
      part: 2,
      state: "completed",
      at: t3,
      words: { text: "Second question?" },
    });
    said.record("part", { conversationId, role: "assistant", part: 2, state: "partial", at: t4 });

    const second = said.list().find(({ said: q }) => q === "Second question?");
    assert.ok(second?.isRunning);
    assert.deepEqual(said.forgetOne(second.id), { boopler: booplerA, stretch: { from: t3! } });
    said.record("part", {
      conversationId,
      role: "assistant",
      part: 2,
      state: "completed",
      at: t4,
      words: { text: "Second answer." },
    });
    said.ends(conversationId);
    await said.saved();
    assert.deepEqual(
      said.list().map(({ said: q, done }) => [q, done]),
      [["First question?", "First answer."]],
    );
  },
);

await check(
  "forgetting a legacy entry without `until` covers its answer without taking a neighbour",
  async () => {
    const dir = join(root, "case-legacy");
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const [t1, t1a, t2, t2a] = [0, 4, 10, 12].map(
      (sec) => `2026-07-01T10:00:${String(sec).padStart(2, "0")}.000Z`,
    );
    await writeFile(
      join(dir, "said.json"),
      JSON.stringify({
        version: 1,
        entries: [
          {
            id: "legacy-1",
            boopler: booplerA,
            at: t1,
            said: "Legacy one?",
            done: "Answer one.",
            used: [],
          },
          {
            id: "legacy-2",
            boopler: booplerA,
            at: t2,
            said: "Legacy two?",
            done: "Answer two.",
            used: [],
          },
        ],
      }),
      { mode: 0o600 },
    );
    const files = createMemoryFiles({ profileDir: dir, edition: "official" });
    const memory = createConversationMemory({ files, owns: () => true });
    const conv = await memory.open(ownerA);
    await conv.save({ at: t1!, source: "user", text: "Legacy one?" });
    await conv.save({ at: t1a!, source: "assistant", text: "Answer one." });
    await conv.save({ at: t2!, source: "user", text: "Legacy two?" });
    await conv.save({ at: t2a!, source: "assistant", text: "Answer two." });
    conv.end();
    conv.release();

    const said = await openSaid(dir, nothing, (error) => {
      throw error;
    });
    await files.forget(ownerA, said.forgetOne("legacy-1")!.stretch);
    await said.saved();
    assert.deepEqual(
      said.list().map(({ id }) => id),
      ["legacy-2"],
    );
    const left = await memoryTextOf(dir);
    assert.doesNotMatch(left, /Legacy one|Answer one/);
    assert.match(left, /Legacy two/);
    assert.match(left, /Answer two/);
  },
);

await rm(root, { recursive: true, force: true });
console.log(`${passed} of ${passed + failed} said forgetting checks passed`);
process.exit(failed === 0 ? 0 : 1);
