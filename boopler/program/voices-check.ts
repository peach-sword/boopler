import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { texts } from "../app/locales/texts.ts";
import { languages, ownVoice, voices } from "../app/state.ts";
import { openSettings } from "./settings.ts";

// Which voice he has: after a restart, with old settings, with one that's gone from the list, and with somebody's own file. Run it with
// `bun run voices-check`.

const folder = await mkdtemp(join(process.env.TMPDIR ?? tmpdir(), "boopler-voices-check-"));
const file = join(folder, "settings.json");
const open = () =>
  openSettings(
    folder,
    () => undefined,
    (error) => {
      throw error;
    },
  );
const openWith = async (saved: object) => {
  await writeFile(file, JSON.stringify({ version: 1, ...saved }), { mode: 0o600 });
  return open();
};
const [firstOpenAi] = voices.openai;
const [firstHere, secondHere] = voices.computer;

const checks: Record<string, () => Promise<void>> = {
  "old settings get the first voice of each kind, and keep everything else": async () => {
    let old = await openWith({
      ai: "openai",
      offAfterSeconds: 60,
      voice: "voices/mine.safetensors",
    });
    assert.equal(old.voice("openai"), firstOpenAi);
    assert.equal(old.voice("computer"), firstHere);
    assert.equal(old.ai(), "openai");
    assert.equal(old.all().offAfterSeconds, 60);
    assert.equal(old.voiceFile(), "voices/mine.safetensors");
  },
  "each kind keeps its own voice after a restart": async () => {
    let before = await openWith({});
    assert.ok(before.chooseVoice("openai", "cedar"));
    assert.ok(before.chooseVoice("computer", secondHere));
    before.runOn("claude");
    await before.saved();
    let after = await open();
    assert.equal(after.voice("openai"), "cedar");
    assert.equal(after.voice("computer"), secondHere);
  },
  "a voice that's gone from the list becomes the first one": async () => {
    let its = await openWith({ voices: { openai: "gone", computer: 7 } });
    assert.equal(its.voice("openai"), firstOpenAi);
    assert.equal(its.voice("computer"), firstHere);
    assert.ok(!its.chooseVoice("openai", "gone"));
    assert.ok(!its.chooseVoice("computer", "cedar"));
    assert.ok(!its.chooseVoice("toString" as "openai", "cedar"));
  },
  "somebody's own file is the chosen one until they pick another, and only if it's there":
    async () => {
      let its = await openWith({ voice: "mine.safetensors" });
      assert.equal(its.voice("computer", true), ownVoice);
      assert.ok(its.chooseVoice("computer", secondHere, true));
      assert.equal(its.voice("computer", true), secondHere);
      assert.ok(its.chooseVoice("computer", ownVoice, true));
      assert.equal(its.voice("computer", false), firstHere);
      assert.ok(!its.chooseVoice("computer", ownVoice, false));
      await its.saved();
      assert.equal(JSON.parse(await readFile(file, "utf8")).voice, "mine.safetensors");
    },
  "every voice has its words, and its sounds or its file": async () => {
    let root = join(import.meta.dir, "../..");
    for (let language of languages) {
      let about: Record<string, string> = texts[language].runsOn.voices.about;
      for (let voice of [ownVoice, ...voices.openai, ...voices.computer]) assert.ok(about[voice]);
      for (let voice of voices.openai) {
        let sound = join(root, `boopler/app/actions/public/voices/${voice}-${language}.mp3`);
        assert.ok(await Bun.file(sound).exists(), sound);
      }
    }
    let program = await readFile(join(root, "shared/computer-voice/program/src/main.rs"), "utf8");
    for (let voice of voices.computer) assert.ok(program.includes(`("${voice}", include_bytes!`));
  },
};

let failed = 0;
for (let [name, run] of Object.entries(checks))
  try {
    await run();
    console.log(`PASS  ${name}`);
  } catch (error) {
    failed += 1;
    console.log(`FAIL  ${name}`);
    console.log(error instanceof Error ? error.stack : error);
  }
await rm(folder, { recursive: true, force: true });
console.log(`${Object.keys(checks).length - failed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
