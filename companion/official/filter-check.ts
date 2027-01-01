import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { hostClock } from "../../shared/clock.ts";
import { createConversationMemory } from "../../shared/memory/conversations.ts";
import { createMemoryFiles } from "../../shared/memory/files.ts";
import type { PuckLight } from "../../shared/puck-light.ts";
import type { ToolHub } from "../../shared/tool-hub.ts";
import { createConversationClient, type ClientView } from "../../shared/v3-client.ts";
import { createConversationSession } from "../../shared/v3-session.ts";
import { hostWords, type SpokenLanguage } from "../../shared/v3-words.ts";
import { fixtureKey, officialAccount } from "./account.ts";
import {
  createOfficialConversationEngine,
  type OfficialConversationOptions,
} from "./conversation-engine.ts";
import { openHiddenNotes } from "./hidden-notes.ts";
import { field } from "./live-protocol.ts";
import { fixturePrices, startLiveFixture, type FixtureScript } from "./live-fixture.ts";
import { monthAllowance } from "./month-allowance.ts";
import { realtimeModel } from "./realtime.ts";
import { createResponses } from "./responses.ts";
import { fixtureSessionProvider, fixtureUsageProvider, openUsageStore } from "./usage-store.ts";

const root = await mkdtemp(join(process.env.TMPDIR ?? tmpdir(), "boopler-filter-check-"));
const deviceId = "b-11223344";
const credential = "c".repeat(64);
const account = officialAccount(fixtureKey);
const quiet = new Uint8Array(640);
const shortTone = Int16Array.from({ length: 3_200 }, (_, i) =>
  Math.round(5_000 * Math.sin((2 * Math.PI * 440 * i) / 16_000)),
);

const allMemoryText = async (profileDir: string) => {
  const files = (
    await readdir(join(profileDir, "memory"), { recursive: true, withFileTypes: true })
  )
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name));
  return (await Promise.all(files.map((file) => readFile(file, "utf8")))).join("\n");
};

const sessionStarts = (received: readonly Readonly<Record<string, unknown>>[]) =>
  received.filter(({ type }) => type === "session.start");

const startVoices = (received: readonly Readonly<Record<string, unknown>>[]) =>
  sessionStarts(received).map(({ session }) => field(session, "audio", "output", "voice"));

const startInputs = (event: Readonly<Record<string, unknown>>) => {
  const session = event.session as {
    input?: readonly { content?: readonly { text?: string }[] }[];
  };
  return (session.input ?? []).flatMap((item) =>
    (item.content ?? []).map(({ text }) => text ?? ""),
  );
};

const commentaries = (received: readonly Readonly<Record<string, unknown>>[]) =>
  received
    .filter(({ type }) => type === "session.commentary.append")
    .map(({ content }) => String(content ?? ""));

const waitFor = async (predicate: () => boolean, label: string, ms = 8_000) => {
  const deadline = performance.now() + ms;
  while (performance.now() < deadline) {
    if (predicate()) return;
    await Bun.sleep(20);
  }
  throw new Error(`timed out waiting for ${label}`);
};

const openHarness = async ({
  profileDir,
  script,
  defaultLanguage = "en",
  toolHub,
  speak,
  voice,
}: {
  profileDir: string;
  script: FixtureScript;
  defaultLanguage?: SpokenLanguage;
  toolHub?: ToolHub;
  speak?: OfficialConversationOptions["speak"];
  voice?: () => string;
}) => {
  await mkdir(profileDir, { recursive: true, mode: 0o700 });
  const fixture = startLiveFixture(script);
  const hiddenNotes = await openHiddenNotes(profileDir);
  const memory = createConversationMemory({
    files: createMemoryFiles({ profileDir, edition: "official" }),
    owns: (owner) => owner.deviceId === deviceId && owner.account === account,
    hides: (owner) => hiddenNotes.hides(owner),
  });
  const usage = await openUsageStore({
    profileDir,
    provider: fixtureUsageProvider,
    model: realtimeModel,
    table: fixturePrices,
    log: () => undefined,
  });
  const engine = createOfficialConversationEngine({
    endpoint: { kind: "stand-in", url: fixture.url },
    responses: createResponses({ key: fixtureKey, url: fixture.responsesUrl }),
    account,
    store: usage,
    allowance: () =>
      monthAllowance(usage.ledger(), { provider: fixtureSessionProvider, now: new Date() }),
    ...(toolHub ? { toolHub } : {}),
    memory,
    defaultLanguage: () => defaultLanguage,
    onNotesFiltered: (owner, stretch) => hiddenNotes.hide(owner, stretch),
    ...(speak ? { speak } : {}),
    ...(voice ? { voice } : {}),
  });

  const views: ClientView[] = [];
  const captions: { role: string; text: string }[] = [];
  const endedMessages: Record<string, unknown>[] = [];
  let audioPlayed = 0;

  const client = createConversationClient<string>({
    clock: hostClock,
    companion: () => "local",
    captions: true,
    connect: (_companion, sock) => {
      let live = true;
      const session = createConversationSession({
        deviceId,
        credential,
        engine,
        clock: hostClock,
        transport: {
          json: (message) => {
            if (message.type === "conversation.ended")
              endedMessages.push(message as Record<string, unknown>);
            queueMicrotask(() => live && sock.message(JSON.stringify(message)));
            return true;
          },
          binary: (frame) => {
            queueMicrotask(() => live && sock.message(frame));
            return true;
          },
          close: (_code, reason) =>
            queueMicrotask(() => {
              if (!live) return;
              live = false;
              sock.closed(reason);
            }),
        },
      });
      queueMicrotask(() => live && sock.open());
      return {
        send: (raw) => queueMicrotask(() => session.receive(raw)),
        close: () => {
          if (!live) return;
          live = false;
          void session.close(1000, "closed");
        },
      };
    },
    openAudio: (events) => {
      let closed = false;
      const timer = setInterval(() => !closed && events.heard(quiet), 20);
      return {
        ready: Promise.resolve(),
        play: (seq) => {
          if (closed) return;
          audioPlayed += 1;
          setTimeout(() => !closed && events.played(seq), 5);
        },
        clear: () => undefined,
        close: () => {
          closed = true;
          clearInterval(timer);
        },
      };
    },
    onView: (view) => views.push(view),
    sound: () => undefined,
    caption: (role, text) => captions.push({ role, text }),
  });

  return {
    fixture,
    views,
    captions,
    endedMessages,
    client,
    audioPlayed: () => audioPlayed,
    lights: (): PuckLight[] =>
      views.map(({ light }) => light).filter((light, i, all) => light !== all[i - 1]),
    close: async () => {
      client.dispose();
      await engine.closeAll();
      await hiddenNotes.saved();
      await usage.close();
      await fixture.stop();
    },
  };
};

const seedMemory = async (profileDir: string, entries: readonly (readonly [string, string])[]) => {
  const memory = createConversationMemory({
    files: createMemoryFiles({ profileDir, edition: "official" }),
    owns: () => true,
  });
  let atMs = Date.parse("2026-06-01T10:00:00.000Z");
  for (const [user, assistant] of entries) {
    const conv = await memory.open({ deviceId, credential, account });
    await conv.save({ at: new Date((atMs += 60_000)).toISOString(), source: "user", text: user });
    await conv.save({
      at: new Date((atMs += 2_000)).toISOString(),
      source: "assistant",
      text: assistant,
    });
    conv.end();
    conv.release();
  }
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
  "another voice counts from the next conversation, also if a content filter restarts this one",
  async () => {
    let voice = "marin";
    const h = await openHarness({
      profileDir: join(root, "case-voice"),
      voice: () => voice,
      script: {
        conversations: [
          [
            { atMs: 120, hear: "What is the capital of France?" },
            { atMs: 300, error: "content_filter", ends: "content" },
          ],
          [{ atMs: 200, say: "The capital of France is Paris." }],
          [{ atMs: 200, say: "Hello." }],
        ],
      },
    });
    const starts = (count: number) =>
      waitFor(() => startVoices(h.fixture.received()).length === count, `start ${count}`);
    try {
      h.client.tap();
      await starts(1);
      voice = "cedar";
      await starts(2);
      await waitFor(() => h.captions.some(({ text }) => text.includes("Paris")), "the answer");
      await Bun.sleep(250);
      h.client.tap();
      await waitFor(() => !h.client.busy(), "the end");
      await Bun.sleep(250);
      h.client.tap();
      await starts(3);
      assert.deepEqual(startVoices(h.fixture.received()), ["marin", "marin", "cedar"]);
    } finally {
      await h.close();
    }
  },
);

await check(
  "a voice that OpenAI doesn't have any more becomes Marin, and isn't asked for again",
  async () => {
    const h = await openHarness({
      profileDir: join(root, "case-voice-gone"),
      voice: () => "gone",
      script: { startRefused: ["forbidden"], conversations: [[{ atMs: 200, say: "Hello." }]] },
    });
    try {
      for (const starts of [2, 3]) {
        h.client.tap();
        await waitFor(() => startVoices(h.fixture.received()).length === starts, "a start");
        await waitFor(() => h.lights().at(-1) === "listening", "he listens");
        await Bun.sleep(250);
        h.client.tap();
        await waitFor(() => !h.client.busy(), "the end");
        await Bun.sleep(250);
      }
      assert.deepEqual(startVoices(h.fixture.received()), ["gone", "marin", "marin"]);
      assert.ok(h.endedMessages.every(({ reason }) => reason === "tap"));
    } finally {
      await h.close();
    }
  },
);

await check(
  "if OpenAI refuses Marin, too, it wasn't the voice, and he stops after two tries",
  async () => {
    const h = await openHarness({
      profileDir: join(root, "case-voice-refused"),
      voice: () => "cedar",
      script: { startRefused: ["forbidden", "forbidden"], conversations: [[]] },
    });
    try {
      h.client.tap();
      await waitFor(() => startVoices(h.fixture.received()).length === 2, "the second try");
      await waitFor(() => !h.client.busy(), "the end");
      await Bun.sleep(250);
      assert.deepEqual(startVoices(h.fixture.received()), ["cedar", "marin"]);
      assert.ok(!h.lights().includes("listening"));
    } finally {
      await h.close();
    }
  },
);

await check(
  "content filter retries once without saved notes, answers known question, hides old notes on future starts, counts both sessions in usage",
  async () => {
    const profileDir = join(root, "case-1");
    await mkdir(profileDir, { recursive: true, mode: 0o700 });
    await seedMemory(profileDir, [
      ["My favorite soup is tomato soup.", "Good to know, tomato soup is a classic."],
      ["My umbrella is bright green.", "I will remember your green umbrella."],
    ]);

    const h = await openHarness({
      profileDir,
      script: {
        conversations: [
          [
            { atMs: 120, hear: "What is the capital of France?" },
            { atMs: 300, error: "content_filter", ends: "content" },
          ],
          [{ atMs: 200, say: "The capital of France is Paris." }],
        ],
      },
    });
    try {
      h.client.tap();
      await waitFor(() => sessionStarts(h.fixture.received()).length === 2, "replacement start");
      await waitFor(
        () => h.captions.some(({ text }) => text.includes("Paris")),
        "replacement answer",
      );
      await Bun.sleep(250);
      h.client.tap();
      await waitFor(() => !h.client.busy(), "clean tap end");

      const starts = sessionStarts(h.fixture.received());
      assert.equal(starts.length, 2);
      assert.ok(startInputs(starts[0]!).some((t) => t.includes("tomato soup")));
      assert.deepEqual(startInputs(starts[1]!), ["What is the capital of France?"]);
      assert.ok(
        commentaries(h.fixture.received()).some((t) =>
          t.includes("Answer the person's message above"),
        ),
      );
      assert.ok(h.lights().includes("thinking"));
      assert.equal(h.endedMessages.at(-1)?.reason, "tap");

      await h.close();
      const usageAfter = await openUsageStore({
        profileDir,
        provider: fixtureUsageProvider,
        model: realtimeModel,
        table: fixturePrices,
        log: () => undefined,
      });
      const liveEntries = [...usageAfter.ledger().entries.values()].filter(
        ({ kind }) => kind === "live",
      );
      assert.equal(liveEntries.length, 2);
      assert.equal(new Set(liveEntries.map(({ responseId }) => responseId)).size, 2);
      assert.ok(
        liveEntries.every(
          ({ estimate }) => estimate.kind === "known" && BigInt(estimate.picoUnits) > 0n,
        ),
      );
      await usageAfter.close();

      // Hidden notes stay on disk, stay out of later starts, and new exchanges after the filter are remembered.
      const onDisk = await allMemoryText(profileDir);
      assert.match(onDisk, /tomato soup/i);
      assert.match(onDisk, /umbrella/i);

      const next = await openHarness({
        profileDir,
        script: { conversations: [[{ atMs: 120, hear: "Hello again." }]] },
      });
      try {
        next.client.tap();
        await waitFor(() => sessionStarts(next.fixture.received()).length === 1, "next start");
        const input = startInputs(sessionStarts(next.fixture.received())[0]!);
        assert.ok(!input.some((t) => /tomato soup|umbrella/i.test(t)));
        assert.ok(input.some((t) => t.includes("capital of France")));
        await Bun.sleep(200);
        next.client.tap();
        await waitFor(() => !next.client.busy(), "close reopened");
      } finally {
        await next.close();
      }
    } finally {
      await h.close().catch(() => undefined);
    }
  },
);

await check(
  "content filter with incomplete or missing words asks to say it again in the person's language",
  async () => {
    for (const [lang, partial, expected] of [
      ["de", "Erzähl mir etwas über", hostWords.sayAgain.de],
      ["en", undefined, hostWords.sayAgain.en],
    ] as const) {
      const h = await openHarness({
        profileDir: join(root, `case-repeat-${lang}`),
        defaultLanguage: lang,
        script: {
          conversations: [
            [
              ...(partial ? [{ atMs: 100, hear: partial }] : []),
              { atMs: 260, error: "content_filter", ends: "content" },
            ],
            [],
          ],
        },
      });
      try {
        h.client.tap();
        await waitFor(
          () => commentaries(h.fixture.received()).some((t) => t.includes(expected)),
          `repeat ${lang}`,
        );
        const starts = sessionStarts(h.fixture.received());
        assert.equal(starts.length, 2);
        assert.deepEqual(startInputs(starts[1]!), []);
        h.client.tap();
        await waitFor(() => !h.client.busy(), "tap close");
      } finally {
        await h.close();
      }
    }
  },
);

await check("mutating action that already started is never carried out twice", async () => {
  let writeCalls = 0;
  const toolHub = {
    definitions: () => [
      {
        name: "calendar_create",
        description: "Creates an appointment.",
        effect: "write" as const,
        parameters: { type: "object", properties: {}, required: [] },
      },
    ],
    knowsTool: (name: string) => name === "calendar_create",
    openConversation: () => ({
      call: async () => {
        writeCalls += 1;
        await Bun.sleep(40);
        return { kind: "done" as const, results: [{ ok: true }], speak: "Created." };
      },
      close: () => undefined,
    }),
  } as unknown as ToolHub;

  const h = await openHarness({
    profileDir: join(root, "case-no-double-action"),
    toolHub,
    script: {
      conversations: [
        [
          { atMs: 80, hear: "Add a dentist appointment tomorrow at nine." },
          {
            atMs: 160,
            turn: { id: "add-event", ms: 200, calls: [{ tool: "calendar_create" }], say: "Added." },
          },
          { atMs: 1_000, error: "content_filter", ends: "content" },
        ],
        [],
      ],
    },
  });
  try {
    h.client.tap();
    await waitFor(
      () =>
        commentaries(h.fixture.received()).some((t) => t.includes(hostWords.restartedChanged.en)),
      "restartedChanged notice",
    );
    await Bun.sleep(150);
    assert.equal(writeCalls, 1);
    assert.deepEqual(startInputs(sessionStarts(h.fixture.received())[1]!), []);
    h.client.tap();
    await waitFor(() => !h.client.busy(), "tap close");
  } finally {
    await h.close();
  }
});

await check(
  "if the second session is also stopped by the filter, never loop and tell the truth in the person's language",
  async () => {
    for (const [lang, question, expected] of [
      ["de", "Wie wird das Wetter morgen in Bern?", hostWords.contentFiltered.de],
      ["en", "What will the weather be like tomorrow?", hostWords.contentFiltered.en],
    ] as const) {
      const spoken: { text: string; lang: SpokenLanguage }[] = [];
      const h = await openHarness({
        profileDir: join(root, `case-double-filter-${lang}`),
        speak: async function* (text, language) {
          spoken.push({ text, lang: language });
          yield shortTone;
        },
        script: {
          conversations: [
            [
              { atMs: 100, hear: question },
              { atMs: 260, error: "content_filter", ends: "content" },
            ],
            [{ atMs: 120, error: "content_filter", ends: "content" }],
          ],
        },
      });
      try {
        h.client.tap();
        await waitFor(() => h.endedMessages.length === 1, `double-filter end ${lang}`);
        await Bun.sleep(150);
        assert.equal(sessionStarts(h.fixture.received()).length, 2);
        assert.deepEqual(spoken, [{ text: expected, lang }]);
        assert.ok(h.captions.some(({ role, text }) => role === "assistant" && text === expected));
        assert.ok(h.audioPlayed() > 0);
        assert.equal(h.endedMessages[0]?.reason, "failed");
        assert.equal(h.endedMessages[0]?.error, "content-filtered");
        assert.equal(h.views.at(-1)?.problem, "content-filtered");
      } finally {
        await h.close();
      }
    }
  },
);

await check("other provider faults still end immediately without retrying", async () => {
  for (const [label, step] of [
    ["expired", { atMs: 160, ends: "expired" }],
    ["disconnected", { atMs: 160, drops: true }],
  ] as const) {
    const h = await openHarness({
      profileDir: join(root, `case-other-${label}`),
      script: { conversations: [[{ atMs: 80, hear: "Hello there." }, step], []] },
    });
    try {
      h.client.tap();
      await waitFor(() => h.endedMessages.length === 1, `end on ${label}`);
      assert.equal(sessionStarts(h.fixture.received()).length, 1);
      assert.equal(h.endedMessages[0]?.error, "provider-ended");
    } finally {
      await h.close();
    }
  }
});

await check(
  "content filter at session start retries once without saved notes, and stops cleanly if refused twice",
  async () => {
    const okDir = join(root, "case-startup-once");
    await mkdir(okDir, { recursive: true, mode: 0o700 });
    await seedMemory(okDir, [["My teapot is ceramic.", "Good to know."]]);
    const recovered = await openHarness({
      profileDir: okDir,
      script: {
        startRefused: ["content_filter", undefined],
        conversations: [[], [{ atMs: 120, hear: "Good morning.", say: "Good morning!" }]],
      },
    });
    try {
      recovered.client.tap();
      await waitFor(
        () => recovered.captions.some(({ text }) => text.includes("Good morning!")),
        "recovered",
      );
      const starts = sessionStarts(recovered.fixture.received());
      assert.equal(starts.length, 2);
      assert.ok(startInputs(starts[0]!).some((t) => t.includes("teapot")));
      assert.deepEqual(startInputs(starts[1]!), []);
      await Bun.sleep(200);
      recovered.client.tap();
      await waitFor(() => !recovered.client.busy(), "close recovered");
    } finally {
      await recovered.close();
    }

    const twice = await openHarness({
      profileDir: join(root, "case-startup-twice"),
      script: { startRefused: ["content_filter", "content_filter"], conversations: [[], []] },
    });
    try {
      twice.client.tap();
      await waitFor(() => twice.endedMessages.length === 1, "startup double filter end");
      assert.equal(sessionStarts(twice.fixture.received()).length, 2);
      assert.equal(twice.endedMessages[0]?.error, "content-filtered");
      assert.equal(twice.views.at(-1)?.problem, "content-filtered");
    } finally {
      await twice.close();
    }
  },
);

await rm(root, { recursive: true, force: true });
console.log(`${passed} of ${passed + failed} content-filter checks passed`);
process.exit(failed === 0 ? 0 : 1);
