import { existsSync } from "node:fs";
import { rm } from "node:fs/promises";
import { cpus } from "node:os";
import { basename, extname, join, resolve } from "node:path";

import { createEars } from "../../shared/computer-voice/ears.ts";
import {
  computerVoiceFiles,
  computerVoicePlaces,
  betterEarFiles,
} from "../../shared/computer-voice/files.ts";
import {
  placesOn,
  recognizerArgs,
  threadsFor,
  tryOut,
  type EarSize,
  type Place,
  type Tried,
} from "../../shared/computer-voice/place.ts";
import { staysLoaded } from "../../shared/computer-voice/rest.ts";
import { createServerRecognizer } from "../../shared/computer-voice/server-recognizer.ts";
import { readWeights } from "../../shared/computer-voice/speech-detector.ts";
import {
  createSpeechProgram,
  findSpeechProgram,
} from "../../shared/computer-voice/speech-program.ts";
import type { Ears, Mouth } from "../../shared/computer-voice/types.ts";
import type { SpokenLanguage } from "../../shared/v3-words.ts";
import { llamaServerFor, startLlamaServer } from "../../shared/models/llama-server.ts";
import { DownloadError, type DownloadProblem, type Models } from "../../shared/models/models.ts";
import { readPrivateJson, writePrivateJson } from "../../shared/private-file.ts";
import {
  ownVoice,
  voices,
  type BetterEars,
  type ComputerVoice,
  type HearingProblem,
  type Language,
} from "../app/state.ts";
import type { Log } from "./voice.ts";

export interface HearingOptions {
  folder: string;
  models: Models;
  language: () => Language;
  /** Somebody's own voice file (`.safetensors`, relative to `folder` or absolute). */
  voiceFile?: string | undefined;
  /** The voice that somebody has picked. It can be their own one, if they have one. */
  voice: (hasOwn: boolean) => string;
  onChange: () => void;
  /** Everything has arrived and works, so he can begin to talk. */
  onReady: () => void;
  log: Log;
}

/** What the test has found, with which ears, and for which computer. */
type Saved = Tried & { size: EarSize; computer: string; at: number };

const problems: Record<DownloadProblem, HearingProblem> = {
  offline: "offline",
  "no-room": "no-room",
  "wrong-sum": "failed",
  failed: "failed",
};

/** He needed longer than this for the words of most of the last sentences. Then something else keeps the computer busy. */
const slowMs = 800;
const lastOnes = 6;
/** So often he looks for a better place at most. */
const againMs = 60 * 60_000;

/** The ears and the voice that this computer has for the AIs that only know text. Undefined if it can't have any. */
export async function openHearing(options: HearingOptions) {
  let { folder, language, log, models, onChange, onReady } = options;
  let server = llamaServerFor();
  let program = findSpeechProgram();
  let files = computerVoiceFiles(server);
  if (!server || !program || !files) return undefined;

  let file = join(folder, "hearing.json");
  let at = computerVoicePlaces(models, server);
  let threads = threadsFor(cpus().length);
  let filesFor = { small: files, large: betterEarFiles } satisfies Record<EarSize, unknown>;
  const bytesFor = (size: EarSize) => filesFor[size].reduce((sum, one) => sum + one.bytes, 0);
  // On another computer, or with other models, the test would find something else.
  const nameFor = (size: EarSize) =>
    [
      cpus()[0]?.model,
      cpus().length,
      ...[...files, ...(size === "large" ? betterEarFiles : [])].map((one) =>
        one.sha256.slice(0, 8),
      ),
    ].join(" ");

  let saved = (await readPrivateJson(file).catch(() => undefined)) as Saved | undefined;
  let isHere = await models.have(files);
  let tried =
    saved?.computer === nameFor(saved?.size ?? "small") && (await models.have(filesFor[saved.size]))
      ? saved
      : undefined;
  let isWeak = false;
  let problem: HearingProblem | "too-slow" | undefined;
  /** Somebody wants him to hear and speak, or to have better ears, and it isn't done yet. */
  let getting: { size: EarSize; stop: AbortController } | undefined;
  let work: Promise<void> | undefined;
  let done: number | undefined;

  let own = options.voiceFile && resolve(folder, options.voiceFile);
  if (own && !existsSync(own)) {
    own = undefined;
    log("voice-file-missing", {});
  }
  const voice = () => options.voice(own !== undefined);

  let { judge, mouth } = createSpeechProgram({
    program,
    folder: at.voice,
    turns: at.turns,
    voices: {
      ...Object.fromEntries(voices.computer.map((name) => [name, name])),
      ...(own ? { [ownVoice]: own } : {}),
    },
    threads,
  });
  const recognizerIn = (now: () => { place: Place; size: EarSize }) =>
    createServerRecognizer({
      start: () => {
        let { place, size } = now();
        return startLlamaServer({
          program: at.server,
          args: recognizerArgs(at.recognizer[size], place, threads),
        });
      },
    });
  let recognizer = recognizerIn(() => tried ?? { place: "processor", size: "small" });
  let ears: Ears | undefined;
  let isTalking = false;
  /** How long the recognizer needed for the last ones. */
  let recent: number[] = [];
  /** A test while nobody talks to him. */
  let looking: AbortController | undefined;

  async function note(next: Saved) {
    tried = next;
    await writePrivateJson(file, { version: 1, ...next });
  }

  /** Says whether he can hear and speak here with these ears. */
  async function tryIt(size: EarSize, signal: AbortSignal) {
    let found = await tryOut({
      places: await placesOn(at.server),
      recognizerIn: (place) => recognizerIn(() => ({ place, size })),
      mouth,
      language: language(),
      signal,
      size,
      log,
    });
    if (!found) return false;
    let isOther = tried?.place !== found.place || tried.size !== size;
    recent = [];
    await note({ ...found, size, computer: nameFor(size), at: Date.now() });
    // It starts again in its new place as soon as somebody needs it.
    if (isOther) await recognizer.close();
    if (isOther && ears && staysLoaded) void startAhead();
    return true;
  }

  /** During a conversation, every computer would look slow. So he waits, and begins again if somebody presses him meanwhile. */
  async function tryInPeace(size: EarSize, signal: AbortSignal) {
    for (;;) {
      signal.throwIfAborted();
      if (!isTalking) {
        let quiet = (looking = new AbortController());
        try {
          return await tryIt(size, AbortSignal.any([signal, quiet.signal]));
        } catch (error) {
          if (!quiet.signal.aborted) throw error;
        }
      }
      await Bun.sleep(1_000);
    }
  }

  /** Something else keeps this computer busy. Maybe there's a better place now. If not, everything stays as it is. */
  function lookAgain() {
    if (getting || recent.length < lastOnes || !tried) return;
    if (Date.now() - tried.at < againMs) return;
    if (recent.toSorted((a, b) => a - b)[lastOnes >> 1]! < slowMs) return;
    log("computer-is-busy", { recent });
    recent = [];
    looking = new AbortController();
    void tryIt(tried.size, looking.signal).then(onChange, () => undefined);
  }

  async function open() {
    if (ears || !isHere || !tried) return;
    let its = createEars({
      weights: readWeights(await Bun.file(at.detector).arrayBuffer()),
      recognizer,
      judge,
      onIdle() {
        isTalking = false;
        lookAgain();
      },
      log(event, fields) {
        log(event, fields);
        if (event === "pause") recent = [...recent, Number(fields.recognizeMs)].slice(-lastOnes);
      },
    });
    ears = {
      ...its,
      warm() {
        // Somebody has pressed him, and that comes first.
        looking?.abort();
        return its.warm();
      },
      listen(heard) {
        isTalking = true;
        return its.listen(heard);
      },
    };
  }
  await open();

  function get(size: EarSize) {
    if (!getting) work = fetchAndTry(size);
  }
  async function fetchAndTry(size: EarSize) {
    let stop = new AbortController();
    let { signal } = stop;
    let hadEars = ears !== undefined;
    getting = { size, stop };
    problem = undefined;
    isWeak = false;
    onChange();
    try {
      if (!(await models.have(filesFor[size]))) {
        done = 0;
        await models.fetch(filesFor[size], {
          signal,
          onProgress(progress) {
            done = progress.done;
            onChange();
          },
        });
      }
      if (size === "small") isHere = true;
      done = undefined;
      onChange();
      let isFast = await tryInPeace(size, signal);
      if (size === "small") isWeak = !isFast;
      else if (!isFast) {
        problem = "too-slow";
        if (tried) await note({ ...tried, couldBeBetter: false });
        await models.remove(filesFor[size]);
      }
      await open();
    } catch (error) {
      if (!signal.aborted) {
        problem = error instanceof DownloadError ? problems[error.why] : "failed";
        log("no-hearing", { size, problem });
      }
    }
    getting = undefined;
    done = undefined;
    onChange();
    if (ears && !hadEars) onReady();
  }

  /** The programs stay in memory anyway. So they start now, and the recognizer hears a second of silence, because its first time takes long. */
  async function startAhead() {
    let soon = AbortSignal.timeout(60_000);
    let silence = new Int16Array(16_000);
    await Promise.allSettled([recognizer.write(silence, soon), mouth.warm()]);
  }

  async function rest() {
    looking?.abort();
    await Promise.all([recognizer.close(), mouth.close()]);
  }

  async function close() {
    getting?.stop.abort();
    await rest();
  }

  function betterEars({ couldBeBetter, size }: Saved): BetterEars | undefined {
    let bytes = bytesFor("large");
    if (getting) return done === undefined ? { step: "trying" } : { step: "getting", bytes, done };
    if (size === "large") return { step: "in-use" };
    if (problem === "too-slow") return { step: "too-slow" };
    return couldBeBetter ? { step: "offered", bytes, problem } : undefined;
  }

  return {
    state(): ComputerVoice {
      if (ears && tried && getting?.size !== "small")
        return { step: "ready", seconds: tried.answerMs / 1_000, better: betterEars(tried) };
      let bytes = bytesFor("small");
      if (getting)
        return done === undefined ? { step: "trying" } : { step: "getting", bytes, done };
      if (isWeak) return { step: "too-weak" };
      return { step: "missing", bytes, problem: problem === "too-slow" ? undefined : problem };
    },
    /**
     * Once the program is ready. After an update, he can need newer models, and somebody has said yes to that before. Or everything is
     * here, and nobody has tried it on this computer yet.
     */
    begin() {
      if ((saved || isHere) && !tried) get("small");
    },
    /** Goes on where it stopped the last time. */
    get,
    stop: () => getting?.stop.abort(),
    /** Back to the small ears, which are still here. */
    async leaveBetter() {
      get("small");
      await work;
      if (tried?.size !== "large") await models.remove(betterEarFiles);
    },
    /** Undefined until he can hear and speak here. */
    parts(): { ears: Ears; mouth: Mouth; voice: () => string } | undefined {
      if (ears && staysLoaded) void startAhead();
      return ears && { ears, mouth, voice };
    },
    /** What their own voice is called: like its file. Undefined if they have none. */
    ownVoice: () => own && basename(own, extname(own)),
    voice,
    /** For the page, so people hear a voice before they pick it. Undefined until he can speak here. */
    async sayAs(name: string, text: string, lang: Language) {
      let isThere =
        voices.computer.some((one) => one === name) || (name === ownVoice && own !== undefined);
      if (!ears || !isThere) return undefined;
      let signal = AbortSignal.timeout(20_000);
      let samples: number[] = [];
      for await (let part of mouth.say({ text, language: lang, voice: name, signal }))
        samples.push(...part);
      return signal.aborted ? undefined : Int16Array.from(samples);
    },
    async *speak(text: string, lang: SpokenLanguage, signal: AbortSignal) {
      if (!isHere) return;
      try {
        yield* mouth.say({ text, language: lang, voice: voice(), signal });
      } finally {
        void mouth.close();
      }
    },
    /** He runs on something that hears and speaks by itself now, so both programs go. */
    rest,
    /** Gives the room on the disk back. `leave` is for whoever still uses these ears. */
    async remove(leave: () => Promise<void>) {
      // A download that's just over would still say that everything is here.
      getting?.stop.abort();
      await work;
      ears = undefined;
      tried = undefined;
      isHere = false;
      await leave();
      await close();
      await rm(file, { force: true });
      await models.remove([...files, ...betterEarFiles]);
      onChange();
    },
    close,
  };
}
