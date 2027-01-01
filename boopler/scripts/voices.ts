import { mkdir } from "node:fs/promises";
import { join } from "node:path";

import { liveUrl } from "../../companion/official/live-protocol.ts";
import { liveModel, liveSampleRate } from "../../shared/live-words.ts";
import { texts } from "../app/locales/texts.ts";
import { languages, voices } from "../app/state.ts";

/*
 * Makes the short sounds with which people choose one of OpenAI's voices, as files in `public/voices`. Each one is a real session of a few
 * seconds and costs about a cent, so that it's free for everybody else. It needs ffmpeg, and the key on standard input:
 *
 *   … | bun scripts/voices.ts          all of them
 *   … | bun scripts/voices.ts marin    only these
 */
const longestMs = 15_000;
/** So long he's quiet before it counts as the end. */
const quietMs = 1_500;
const dollarsPerSecond = 0.05 / 60;

const key = (await Bun.stdin.text()).trim();
if (!key) throw new Error("The key has to come in on standard input");
const asked = process.argv.slice(2);
const wanted = voices.openai.filter((voice) => asked.length === 0 || asked.includes(voice));
const folder = join(import.meta.dir, "../app/actions/public/voices");
await mkdir(folder, { recursive: true });

/** What he says with this voice, as sound and as words. */
async function say(voice: string, text: string) {
  // Only Bun's WebSocket takes headers, and the types are the browser's.
  let options = { headers: { Authorization: `Bearer ${key}` } } as unknown as string[];
  let socket = new WebSocket(liveUrl, options);
  const send = (event: object) => socket.send(JSON.stringify(event));
  let sound: Buffer[] = [];
  let words = "";
  let seconds = 0;
  let over = Promise.withResolvers<void>();
  let quiet: ReturnType<typeof setTimeout> | undefined;
  let microphone: ReturnType<typeof setInterval> | undefined;
  const end = () => socket.readyState === WebSocket.OPEN && send({ type: "session.close" });
  let last = setTimeout(end, longestMs);

  socket.addEventListener("open", () =>
    send({
      type: "session.start",
      session: {
        model: liveModel,
        instructions: "You read out one text, in a friendly and natural way, and say nothing else.",
        audio: { format: { type: "audio/pcm", rate: liveSampleRate }, output: { voice } },
        delegation: { type: "client" },
        store: false,
      },
    }),
  );
  socket.addEventListener("message", ({ data }) => {
    let event = JSON.parse(String(data));
    if (event.type === "session.started") {
      let silence = Buffer.alloc(liveSampleRate / 25).toString("base64");
      microphone = setInterval(
        () => send({ type: "session.input_audio.append", audio: silence }),
        20,
      );
      send({
        type: "session.instructions.append",
        delegation_id: null,
        content: `Say exactly this now, word for word, and then nothing more: ${text}`,
      });
    } else if (event.type === "session.output_audio.delta") {
      let piece = Buffer.from(event.delta, "base64");
      sound.push(piece);
      // Between two words, and after the last one, its sound can go on without any voice in it.
      if (!piece.some((byte, at) => at % 2 === 1 && byte > 2 && byte < 253)) return;
      clearTimeout(quiet);
      quiet = setTimeout(end, quietMs);
    } else if (event.type === "session.output_transcript.delta") words += event.delta;
    else if (event.type === "session.usage.updated") seconds = event.usage.seconds;
    else if (event.type === "session.closed") {
      seconds = event.usage?.seconds ?? seconds;
      socket.close();
    } else if (event.type === "error") over.reject(new Error(event.error?.message));
  });
  socket.addEventListener("close", () => over.resolve());
  socket.addEventListener("error", () => over.reject(new Error("no connection")));
  try {
    await over.promise;
  } finally {
    clearTimeout(last);
    clearTimeout(quiet);
    clearInterval(microphone);
    socket.close();
  }
  return { sound: Buffer.concat(sound), words: words.trim(), seconds };
}

let allSeconds = 0;
for (let voice of wanted)
  for (let language of languages) {
    let text = texts[language].runsOn.voices.sample;
    let { seconds, sound, words } = await say(voice, text);
    allSeconds += seconds;
    // Every one begins at once, ends soon, and is as loud as the others.
    let trim = "silenceremove=start_periods=1:start_threshold=-45dB";
    let filter = `${trim},areverse,${trim},areverse,apad=pad_dur=0.1,loudnorm=I=-18:TP=-2`;
    let from = ["-f", "s16le", "-ar", String(liveSampleRate), "-ac", "1", "-i", "-"];
    let to = ["-ar", "24000", "-b:a", "48k", join(folder, `${voice}-${language}.mp3`)];
    let made = Bun.spawnSync(
      ["ffmpeg", "-v", "error", "-y", ...from, "-af", filter, "-map_metadata", "-1", ...to],
      { stdin: sound, stderr: "inherit" },
    );
    let isRight = made.success && words.replace(/ (?=[!.?])/g, "") === text;
    console.log(`${isRight ? "ok   " : "LOOK "} ${voice} ${language} ${seconds} s: ${words}`);
  }
console.log(`${allSeconds} seconds, about USD ${(allSeconds * dollarsPerSecond).toFixed(3)}`);
