import { butlerSampleRate, bytesToInt16, realtimeSampleRate } from "../../shared/pcm.ts";
import {
  captureLimits,
  frameDbfs,
  inputFormat,
  speechThreshold,
  startSpeechGate,
  stepSpeechGate,
  type SpeechGate,
} from "../../shared/protocol.ts";

// The experiment behind `start --early-answer`: after this much silence the desktop asks OpenAI
// for the answer and keeps it to itself, while the puck goes on listening. Only the puck's own
// end of the question, after captureLimits.silenceAfterSpeechMs, lets the answer out. Earlier
// trials measured the cost and the gain of this threshold.
export const earlyAnswerSilenceMs = 800;

// How long the provider may take to stop and forget an answer that isn't wanted, before Boopler
// leaves that session for a clean one.
export const earlyCleanupMs = 2_000;

// The most answer data that waits for the puck's confirmation.
export const earlyHeldBytes = 16 * 1024 * 1024;

const frameSamples = (inputFormat.sampleRate * captureLimits.frameMs) / 1000;

// Where the question's speech lies in the frames the desktop received. It applies the puck's own
// speech rule to the same frames, so both count the same silence.
export type SpeechCoverage = {
  readonly gate: SpeechGate;
  readonly frames: number;
  readonly run: number;
  readonly seen: boolean;
  readonly lastLoud?: number;
  readonly lastSpeech?: number;
};

export const startCoverage = (): SpeechCoverage => ({
  gate: startSpeechGate(),
  frames: 0,
  run: 0,
  seen: false,
});

const stepFrame = (coverage: SpeechCoverage, level: number): SpeechCoverage => {
  const { gate, speech, continues } = stepSpeechGate(coverage.gate, level);
  const frames = coverage.frames + 1;
  const run = speech ? coverage.run + 1 : 0;
  const seen = coverage.seen || run >= speechThreshold.minSpeechFrames;
  const loud = speech && seen;
  const trailing =
    coverage.seen &&
    continues &&
    coverage.lastLoud !== undefined &&
    (frames - coverage.lastLoud) * captureLimits.frameMs <= speechThreshold.continueForMs;
  return {
    ...coverage,
    gate,
    frames,
    run,
    seen,
    ...(loud ? { lastLoud: frames } : {}),
    ...(loud || trailing ? { lastSpeech: frames } : {}),
  };
};

// One wire frame holds one or two of the 20 ms frames the speech rule counts.
export const coverFrame = (coverage: SpeechCoverage, pcm16: Uint8Array): SpeechCoverage => {
  const samples = bytesToInt16(pcm16);
  let next = coverage;
  for (let at = 0; at + frameSamples <= samples.length; at += frameSamples)
    next = stepFrame(next, frameDbfs(samples, at, at + frameSamples));
  return next;
};

export const quietMs = ({ frames, lastSpeech }: SpeechCoverage) =>
  lastSpeech === undefined ? 0 : (frames - lastSpeech) * captureLimits.frameMs;

export const mayPrepare = (coverage: SpeechCoverage) => quietMs(coverage) >= earlyAnswerSilenceMs;

export const spokeAfter = ({ lastSpeech = 0 }: SpeechCoverage, prefixFrames: number) =>
  lastSpeech > prefixFrames;

// What the speech rule can say about a prepared answer: it heard nothing after its part, and the
// desktop counted the puck's full silence itself. The rule misses quiet speech, so this alone never
// lets an answer out.
export const heardWhole = (coverage: SpeechCoverage, prefixFrames: number) =>
  !spokeAfter(coverage, prefixFrames) && quietMs(coverage) >= captureLimits.silenceAfterSpeechMs;

// The question's audio, counted in samples from its first one: what the puck sent, and the same
// audio in OpenAI's format. `Sound` is where the last sample other than zero ended.
export type QuestionInput = {
  readonly captured: number;
  readonly capturedSound: number;
  readonly provided: number;
  readonly providedSound: number;
};

export const startInput = (): QuestionInput => ({
  captured: 0,
  capturedSound: 0,
  provided: 0,
  providedSound: 0,
});

const soundEnd = (samples: Int16Array, before: number, sound: number) => {
  const last = samples.findLastIndex((sample) => sample !== 0);
  return last < 0 ? sound : before + last + 1;
};

export const countInput = (
  input: QuestionInput,
  captured: Int16Array,
  provided: Int16Array,
): QuestionInput => ({
  captured: input.captured + captured.length,
  capturedSound: soundEnd(captured, input.captured, input.capturedSound),
  provided: input.provided + provided.length,
  providedSound: soundEnd(provided, input.provided, input.providedSound),
});

// The part of the question a prepared answer heard.
export type PreparedPart = { readonly frames: number; readonly input: QuestionInput };

// When the part is committed, the resampler still holds back output that depends on the last 48
// captured samples. The last frame therefore counts as heard only in part.
const overlapSamples = frameSamples;

const restIsSilent = (input: QuestionInput, part: QuestionInput) =>
  input.capturedSound <= part.captured - overlapSamples && input.providedSound <= part.provided;

// Why a prepared answer can't stand any more, as soon as one later frame shows it. Every sample
// after its part must be zero: anything else may be speech too quiet for the speech rule.
export const lostBy = (coverage: SpeechCoverage, input: QuestionInput, part: PreparedPart) =>
  spokeAfter(coverage, part.frames)
    ? "speech-resumed"
    : restIsSilent(input, part.input)
      ? undefined
      : "not-silent";

// The proof that lets a prepared answer out, once the puck ended the question and the resampler was
// flushed: all captured audio is accounted for, and all of it that the answer didn't hear is zero.
export const coversQuestion = (
  coverage: SpeechCoverage,
  input: QuestionInput,
  part: PreparedPart,
) =>
  heardWhole(coverage, part.frames) &&
  lostBy(coverage, input, part) === undefined &&
  input.provided === Math.floor((input.captured * realtimeSampleRate) / butlerSampleRate);

export type EarlyAnswerOff = "needs-live-turns" | "provider-vad";

// Whether a start that asked for early answers gets them. Anything else runs the ordinary route,
// and says why.
export const earlyAnswerSetting = ({
  asked,
  live,
  liveTurns,
  providerVad,
}: {
  readonly asked: boolean;
  readonly live: boolean;
  readonly liveTurns: number | undefined;
  readonly providerVad: boolean;
}): { readonly on: boolean; readonly reason?: EarlyAnswerOff } => {
  if (!asked) return { on: false };
  if (providerVad) return { on: false, reason: "provider-vad" };
  if (live && liveTurns === undefined) return { on: false, reason: "needs-live-turns" };
  return { on: true };
};
