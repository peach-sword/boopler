import { rmsDbfs } from "./wav.ts";

export const inputFormat = { sampleRate: 16_000, channels: 1, bitsPerSample: 16 } as const;

export const captureLimits = {
  frameMs: 20,
  holdThresholdMs: 500,
  stopTailMs: 300,
  silenceAfterSpeechMs: 1_200,
  noSpeechClearMs: 8_000,
  captureCapMs: 12_000,
  minTapGapMs: 150,
} as const;

export const speechThreshold = {
  dbfs: -42,
  quietestDbfs: -60,
  aboveNoiseDb: 10,
  continueAboveNoiseDb: 3,
  continueQuietestDbfs: -72,
  continueForMs: 600,
  noiseWindowMs: 2_000,
  digitalSilenceDbfs: -90,
  minSpeechFrames: 3,
} as const;

export type SpeechThreshold = { readonly [Key in keyof typeof speechThreshold]: number };

export const maxInputAudioMs = captureLimits.captureCapMs + captureLimits.stopTailMs + 200;
export const maxInputBytes = 44 + (maxInputAudioMs / 1000) * inputFormat.sampleRate * 2 + 1024;

export const turnPath = "/v1/turn";
export const tokenHeader = "authorization";

export const frameDbfs = (samples: Int16Array, start = 0, end = samples.length) =>
  rmsDbfs(samples, start, end);

export type SpeechGate = { readonly recent: readonly number[] };

export const startSpeechGate = (): SpeechGate => ({ recent: [] });

export const stepSpeechGate = (
  gate: SpeechGate,
  level: number,
  threshold: SpeechThreshold = speechThreshold,
) => {
  const window = Math.max(1, Math.round(threshold.noiseWindowMs / captureLimits.frameMs));
  const recent =
    level > threshold.digitalSilenceDbfs ? [...gate.recent, level].slice(-window) : gate.recent;
  const noise = recent.length > 0 ? Math.min(...recent) : -Infinity;
  const above = (quietest: number, margin: number) =>
    level > Math.min(threshold.dbfs, Math.max(quietest, noise + margin));
  return {
    gate: { recent },
    speech: above(threshold.quietestDbfs, threshold.aboveNoiseDb),
    continues: above(threshold.continueQuietestDbfs, threshold.continueAboveNoiseDb),
  };
};

export const containsSpeech = (samples: Int16Array, sampleRate: number) => {
  const frame = Math.round((sampleRate * captureLimits.frameMs) / 1000);
  let gate = startSpeechGate();
  let run = 0;
  for (let start = 0; start + frame <= samples.length; start += frame) {
    const step = stepSpeechGate(gate, frameDbfs(samples, start, start + frame));
    gate = step.gate;
    run = step.speech ? run + 1 : 0;
    if (run >= speechThreshold.minSpeechFrames) return true;
  }
  return false;
};

export const turnKindHeader = "x-butler-turn";

export const turnFailureStatus = {
  deviceNotPaired: 401,
  busy: 409,
  providerKeyRejected: 424,
  providerUsageExhausted: 429,
  providerUnavailable: 503,
  timeout: 504,
} as const;

const failureCodes: Readonly<Record<number, string>> = {
  [turnFailureStatus.deviceNotPaired]: "not-paired",
  [turnFailureStatus.busy]: "busy",
  [turnFailureStatus.providerKeyRejected]: "provider-key-rejected",
  [turnFailureStatus.providerUsageExhausted]: "provider-usage-exhausted",
  [turnFailureStatus.providerUnavailable]: "provider-unavailable",
  [turnFailureStatus.timeout]: "timeout",
};

export const failureCodeFor = (status: number) => failureCodes[status] ?? `http-${status}`;
