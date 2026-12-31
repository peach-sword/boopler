import assert from "node:assert/strict";

import { streamLimits, type EngineTurnContext } from "../../shared/v2-protocol.ts";
import {
  createOfficialEngineFactory,
  providerVadSettings,
  type ProviderVadMode,
} from "./realtime-engine.ts";
import { startRealtimeFixture } from "./realtime-fixture.ts";

// Offline wiring check of the trial-only provider speech detection: the Official engine
// against the local Realtime fixture, with scripted speech events. It proves the settings, the
// event handling and the one answer per phone turn; it says nothing about the real provider's
// detection, which only a live block measures.

const key = "sk-butler-dummy-official-vad-check";
const frameMs = 20;
const tone = (amplitude: number) => {
  const samples = new Int16Array(streamLimits.frameBytes / 2);
  for (let index = 0; index < samples.length; index += 1)
    samples[index] = Math.round(amplitude * Math.sin((2 * Math.PI * 220 * index) / 16_000));
  return new Uint8Array(samples.buffer);
};
const speech = tone(8_000);
const silence = tone(0);

const running = new Set<() => Promise<void>>();
let passed = 0;
let failed = 0;
const check = async (name: string, run: () => Promise<Record<string, unknown> | void>) => {
  try {
    const details = await Promise.race([
      run(),
      Bun.sleep(15_000).then(() => {
        throw new Error("timed out after 15 s");
      }),
    ]);
    passed += 1;
    console.log(JSON.stringify({ scenario: name, pass: true, ...details }));
  } catch (error) {
    failed += 1;
    console.error(JSON.stringify({ scenario: name, pass: false, error: String(error) }));
  } finally {
    for (const stop of running) await stop();
  }
};

type Line = { readonly event: string; readonly fields: Record<string, unknown> };

const harness = (mode?: ProviderVadMode) => {
  const realtime = startRealtimeFixture({ key, transcript: () => "Fixture question" });
  const lines: Line[] = [];
  const engines = createOfficialEngineFactory({
    key,
    url: realtime.url,
    log: (event, fields) => lines.push({ event, fields }),
    ...(mode ? { turnDetection: mode } : {}),
  });
  let turnId = 0;
  const engine = engines({ deviceId: "b-0000000a", conversationId: "c-vad-check" });
  // A phone turn: speech and pause frames as the gateway passes them, then the release.
  const turn = (
    plan: readonly ("speech" | "pause")[],
    options: { interruptAfter?: number } = {},
  ) => {
    const controller = new AbortController();
    const user: string[] = [];
    let frames = 0;
    const context: EngineTurnContext = {
      turnId: ++turnId,
      purpose: { kind: "voice" },
      signal: controller.signal,
      progress: () => undefined,
      transcript: (role, text, final) => {
        if (role === "user" && final) user.push(text);
      },
      sendAudio: async () => {
        frames += 1;
      },
    };
    const active = engine.startTurn(context);
    return (async () => {
      let sent = 0;
      for (const part of plan) {
        await active.appendAudio(part === "speech" ? speech : silence);
        sent += 1;
        if (options.interruptAfter === sent) {
          await Bun.sleep(30);
          controller.abort();
          active.interrupt();
          active.close();
          return { outcome: "interrupted", user, frames };
        }
      }
      try {
        const result = await active.commit();
        return { outcome: result.outcome, user, frames };
      } catch (error) {
        return { outcome: "failed", error: String(error), user, frames };
      } finally {
        controller.abort();
        active.close();
      }
    })();
  };
  const summary = async () => {
    await Bun.sleep(20);
    return lines.filter((line) => line.event === "official-turn").at(-1)!.fields;
  };
  const count = (type: string) => realtime.events().filter((event) => event === type).length;
  const stop = async () => {
    running.delete(stop);
    engine.close();
    engines.closeAll();
    await realtime.stop();
  };
  running.add(stop);
  return { realtime, lines, turn, summary, count, stop, engines };
};

// About 2.7 s of question with a 0.5 s pause in it, then the phone's 1.2 s of silence.
const frames = (ms: number, part: "speech" | "pause") =>
  Array.from({ length: ms / frameMs }, () => part);
const question = [
  ...frames(1_000, "speech"),
  ...frames(500, "pause"),
  ...frames(1_200, "speech"),
  ...frames(1_200, "pause"),
];

await check("default: manual commit, turn detection off", async () => {
  const run = harness();
  const result = await run.turn(question);
  const summary = await run.summary();
  assert.equal(result.outcome, "reply");
  assert.deepEqual(
    run.realtime.sessions().map(({ turnDetection }) => turnDetection),
    [null],
  );
  assert.equal(run.count("input_audio_buffer.commit"), 1);
  assert.equal(run.count("response.create"), 1);
  assert.equal(summary.vadMode, undefined);
  assert.deepEqual(result.user, ["Fixture question"]);
  await run.stop();
  return { commits: 1, responses: 1, turnDetection: null };
});

for (const mode of ["server_vad", "semantic_vad"] as const) {
  await check(
    `${mode}: settings sent and confirmed, early stop, resumed speech, one answer`,
    async () => {
      const run = harness(mode);
      run.realtime.scriptVad([
        { kind: "start", atMs: 100 },
        { kind: "stop", atMs: 1_400, audioMs: 1_100 },
        { kind: "start", atMs: 1_550 },
        { kind: "stop", atMs: 3_100, audioMs: 2_800 },
      ]);
      const result = await run.turn(question);
      const summary = await run.summary();
      assert.equal(result.outcome, "reply");
      assert.deepEqual(run.realtime.sessions()[0]!.turnDetection, providerVadSettings(mode));
      const settings = run.lines.find((line) => line.event === "provider-vad-settings")!.fields;
      assert.equal(settings.accepted, true);
      assert.equal(settings.type, mode);
      assert.equal(run.count("input_audio_buffer.commit"), 1);
      assert.equal(run.count("response.create"), 1);
      assert.equal(summary.vadStarts, 2);
      assert.equal(summary.vadStops, 2);
      assert.equal(summary.vadAutoItems, 2);
      assert.deepEqual(summary.vadStopsMs, [1_100, 2_800]);
      assert.equal(summary.vadCoverage, "complete");
      assert.equal(summary.vadStale, 0);
      assert.deepEqual(result.user, [], "no question text: nothing was transcribed");
      assert.equal(run.realtime.sessions()[0]!.transcription, null);
      assert.equal(summary.transcriptions, 0);
      assert.deepEqual(run.realtime.deleted(), []);
      await run.stop();
      return {
        settings: { ...settings, accepted: undefined },
        stopsMs: summary.vadStopsMs,
        stopsAtMs: summary.vadStopsAtMs,
        commits: 1,
        responses: 1,
      };
    },
  );
}

await check("semantic_vad: no stop before the release, the one commit takes it all", async () => {
  const run = harness("semantic_vad");
  run.realtime.scriptVad([{ kind: "start", atMs: 100 }]);
  const result = await run.turn(question);
  const summary = await run.summary();
  assert.equal(result.outcome, "reply");
  assert.equal(summary.vadStarts, 1);
  assert.equal(summary.vadStops, 0);
  assert.equal(summary.vadCoverage, "complete");
  assert.equal(run.count("response.create"), 1);
  assert.equal(run.count("input_audio_buffer.commit"), 1);
  assert.deepEqual(result.user, []);
  await run.stop();
  return { missedStops: 1 };
});

await check("settings the provider changed: the engine stops before any audio", async () => {
  const run = harness("server_vad");
  run.realtime.reportNextVad({ ...providerVadSettings("server_vad"), create_response: true });
  const result = await run.turn(question);
  assert.equal(result.outcome, "failed");
  assert.equal(run.engines.stoppedBy(), "vad-settings");
  assert.equal(run.count("input_audio_buffer.append"), 0);
  assert.equal(run.count("response.create"), 0);
  const settings = run.lines.find((line) => line.event === "provider-vad-settings")!.fields;
  assert.equal(settings.accepted, false);
  await run.stop();
  return { stoppedBy: "vad-settings", appends: 0, responses: 0 };
});

await check(
  "stop at the very end: the release's commit finds nothing, still one answer",
  async () => {
    const run = harness("server_vad");
    run.realtime.scriptVad([
      { kind: "start", atMs: 100 },
      { kind: "stop", atMs: question.length * frameMs - frameMs, audioMs: 2_800 },
    ]);
    const result = await run.turn(question);
    const summary = await run.summary();
    assert.equal(result.outcome, "reply");
    assert.equal(summary.vadAutoItems, 1);
    assert.equal(summary.vadCoverage, "complete");
    assert.equal(run.count("response.create"), 1);
    assert.deepEqual(result.user, []);
    await run.stop();
    return { emptyCommit: true, responses: 1 };
  },
);

await check(
  "stale events change nothing; a stop after the turn ended is logged late for that turn",
  async () => {
    const run = harness("server_vad");
    run.realtime.scriptVad([
      { kind: "start", atMs: 0, audioMs: -2_000 },
      { kind: "start", atMs: 100 },
      { kind: "stop", atMs: 3_500, audioMs: 2_800, delayMs: 400 },
    ]);
    const result = await run.turn(question);
    const summary = await run.summary();
    await Bun.sleep(500);
    assert.equal(result.outcome, "reply");
    assert.equal(summary.vadStale, 1);
    assert.equal(summary.vadStarts, 1);
    assert.equal(summary.vadLate, 0, "the stop came after the turn's line");
    assert.equal(run.count("response.create"), 1);
    const late = run.lines.filter((line) => line.event === "provider-vad-late");
    assert.deepEqual(
      late.map((line) => [line.fields.turnId, line.fields.event]),
      [
        [1, "speech_stopped"],
        [1, "committed"],
      ],
    );
    assert.equal(late[0]!.fields.audioMs, 2_800);
    assert.ok(Number(late[0]!.fields.atMs) > Number(summary.commitMs));
    assert.equal(run.lines.filter((line) => line.event === "provider-vad-stale").length, 0);
    assert.equal(run.realtime.deleted().length, 1);
    await run.stop();
    return {
      stale: summary.vadStale,
      late: late.length,
      lateAudioMs: late[0]!.fields.audioMs,
      lateAtMs: late[0]!.fields.atMs,
      commitMs: summary.commitMs,
      deleted: run.realtime.deleted().length,
    };
  },
);

await check("a stop without its segment: no answer, the turn's items are removed", async () => {
  const run = harness("server_vad");
  run.realtime.scriptVad([
    { kind: "start", atMs: 100 },
    { kind: "stop", atMs: 1_400, audioMs: 1_100, commit: false },
  ]);
  const result = await run.turn(question);
  const summary = await run.summary();
  assert.equal(result.outcome, "failed");
  assert.match(String(result.error), /vad-coverage/);
  assert.equal(summary.vadCoverage, "uncertain");
  assert.equal(run.count("response.create"), 0);
  assert.equal(run.realtime.deleted().length, 1);
  await run.stop();
  return { responses: 0, deleted: 1 };
});

await check(
  "an answer the provider starts by itself: cancelled, its usage kept, no answer, trial stopped",
  async () => {
    const run = harness("server_vad");
    run.realtime.scriptVad([
      { kind: "start", atMs: 100 },
      { kind: "stop", atMs: 1_400, audioMs: 1_100, respond: true },
    ]);
    const result = await run.turn(question);
    const summary = await run.summary();
    assert.equal(result.outcome, "failed");
    assert.match(String(result.error), /vad-unrequested/);
    assert.equal(summary.vadUnrequested, 1);
    assert.equal(summary.vadUnrequestedSettled, 1);
    assert.equal(typeof summary.vadUnrequestedOutputTokens, "number");
    assert.equal(summary.vadCoverage, "uncertain");
    assert.equal(run.count("response.create"), 0);
    assert.equal(run.count("response.cancel"), 1);
    const usage = run.lines.filter((line) => line.event === "provider-usage");
    assert.deepEqual(
      usage.map((line) => line.fields.status),
      ["cancelled"],
    );
    assert.ok(run.realtime.deleted().length >= 1, "the turn's segment left the conversation");
    const appendsBefore = run.count("input_audio_buffer.append");
    const next = await run.turn(question);
    assert.equal(next.outcome, "failed");
    assert.match(String(next.error), /vad-unrequested/);
    assert.equal(run.count("input_audio_buffer.append"), appendsBefore);
    assert.equal(run.count("response.create"), 0);
    await run.stop();
    return {
      unrequested: 1,
      cancelled: 1,
      usageLines: usage.length,
      answersRequested: 0,
      nextTurn: "refused",
    };
  },
);

await check("a stop whose start never came still counts as the turn's segment", async () => {
  const run = harness("server_vad");
  run.realtime.scriptVad([{ kind: "stop", atMs: 1_400, audioMs: 1_100, withoutStart: true }]);
  const result = await run.turn(question);
  const summary = await run.summary();
  assert.equal(result.outcome, "reply");
  assert.equal(summary.vadMissingStarts, 1);
  assert.equal(summary.vadAutoItems, 1);
  assert.equal(summary.vadCoverage, "complete");
  await run.stop();
  return { missingStarts: 1 };
});

await check(
  "interrupted before the release: segments removed, buffer cleared, no answer",
  async () => {
    const run = harness("server_vad");
    run.realtime.scriptVad([
      { kind: "start", atMs: 100 },
      { kind: "stop", atMs: 1_400, audioMs: 1_100 },
    ]);
    const result = await run.turn(question, { interruptAfter: 100 });
    await Bun.sleep(50);
    assert.equal(result.outcome, "interrupted");
    assert.equal(run.count("response.create"), 0);
    assert.equal(run.count("input_audio_buffer.commit"), 0);
    assert.equal(run.realtime.deleted().length, 1);
    await run.stop();
    return { deleted: 1, responses: 0 };
  },
);

console.log(JSON.stringify({ summary: true, passed, failed }));
if (failed) process.exitCode = 1;
