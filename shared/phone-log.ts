export const phoneLogPath = "/v1/logs";
export const phoneLogVersion = 1;
export const maxBatchBytes = 64 * 1024;
export const maxBatchEntries = 400;
export const maxEntryBytes = 2048;
export const revisionHeader = "x-butler-revision";
export const turnIdHeader = "x-butler-turn-id";

export const logCodes = [
  "app-start",
  "app-foreground",
  "app-background",
  "settings-saved",
  "settings-forgotten",
  "companion-revision",
  "turn-start",
  "turn-refused",
  "permission",
  "microphone-started",
  "gesture",
  "speech",
  "capture-end",
  "connection-attempt",
  "connection-ready",
  "connection-failed",
  "request-start",
  "response-headers",
  "reply-body",
  "reply-wav",
  "reply-file",
  "playback-start",
  "playback-playing",
  "playback-end",
  "cancel",
  "failure",
  "turn-summary",
  "companion-done",
  "sync-sent",
  "sync-stored",
  "sync-failed",
  "events-dropped",
  "reply",
  "confirmation",
  "empty",
  "cleared",
  "cancelled",
  "permission-granted",
  "granted",
  "just-granted",
  "denied",
  "log-full",
  "no-companion",
  "pressed",
  "tap",
  "hold",
  "undecided",
  "tail",
  "release",
  "second-tap",
  "silence",
  "cap",
  "no-speech",
  "press",
  "background",
  "closed",
  "settings",
  "listening",
  "waiting",
  "playing",
  "unreachable",
  "no-reply",
  "http-status",
  "bad-reply",
  "playback",
  "microphone-denied",
  "microphone-start",
  "microphone-stalled",
  "tls",
  "timeout",
  "refused",
  "network",
  "send-failed",
  "input-stalled",
  "aborted",
  "redirect",
  "other",
  "receipt-mismatch",
  "storage-failed",
  "unauthorized",
  "rejected",
  "expo-go",
  "native",
  "unknown",
  "ios",
  "android",
  "manual",
  "reachable",
  "foreground",
  "turn-end",
  "retry",
  "start",
  "pending",
  "sending",
  "stored",
  "hello",
  "session-ready",
  "commit-sent",
  "cue",
  "reply-start",
  "question-open",
  "question-end",
  "ready",
  "thinking",
  "working",
  "speaking",
  "confirming",
  "resumed",
  "fresh",
  "answered",
  "link-lost",
  "expired",
  "deadline",
  "preamble",
  "progress",
  "answer",
  "failed",
  "render-estimate",
  "conversation",
  "conversation-summary",
  "open",
  "microphone",
  "light",
  "listening",
  "first-sent",
  "first-voice",
  "warning",
  "warning-reset",
  "closing",
  "ended",
  "retired",
  "pressed",
  "press-answered",
  "twice",
  "three-times",
  "held",
  "done",
  "talk",
  "continued",
  "unavailable",
  "client-stopped",
  "voice",
  "inactivity",
  "limit",
  "memory-cleared",
  "locked",
  "microphone-lost",
  "audio-fault",
  "connection-lost",
  "update-companion",
  "update-app",
  "unsupported",
  "superseded",
  "account",
  "usage",
  "content-filtered",
  "provider",
  "interrupted",
  "busy",
] as const;

export type LogCode = (typeof logCodes)[number];

const codeSet: ReadonlySet<string> = new Set(logCodes);

type FieldKind = "int" | "code" | "id" | "text" | "time" | "bool";

const markFields = [
  "press",
  "firstUsableAudio",
  "microphoneStarted",
  "speechDetected",
  "lastSpeech",
  "connectionReady",
  "connectionFailed",
  "turnAccepted",
  "captureEnd",
  "requestStart",
  "responseHeaders",
  "replyReceived",
  "transcriptionDone",
  "synthesisDone",
  "playbackStart",
  "playbackPlaying",
  "playbackEnd",
  "commitSent",
] as const;

const countFields = [
  "seq",
  "uptimeMs",
  "turn",
  "wireTurn",
  "ms",
  "status",
  "attempt",
  "attempts",
  "connectionAttempts",
  "requestBytes",
  "replyBytes",
  "bytes",
  "sampleRate",
  "channels",
  "bitsPerSample",
  "durationMs",
  "fileSampleRate",
  "fileChannels",
  "fileDurationMs",
  "playerDurationMs",
  "playedMs",
  "capturedAudioMs",
  "heardSpeechMs",
  "heldMs",
  "delayMs",
  "entries",
  "droppedEvents",
  "maxInputBufferedBytes",
  "maxInputQueuedBytes",
  "inputAckedFrames",
  "maxOutputBufferedBytes",
  "serverFirstAudioMs",
  "serverFirstAudioAfterCommitMs",
  "serverTotalMs",
  "serverFirstByteMs",
  "serverReceiveMs",
  "serverValidateMs",
  "serverTranscribeMs",
  "serverSynthesizeMs",
  "serverReadyMs",
  "serverProviderMs",
  "serverDecisionMs",
  "serverAnswerMs",
  "windowMs",
  "cueChanges",
  "generation",
  "inactivitySeconds",
  "tapToCaptureMs",
  "tapToLightMs",
  "tapToOpenMs",
  "tapToFirstFrameMs",
  "tapToListeningMs",
  "openForMs",
  "firstVoiceMs",
  "sentFrames",
  "playedFrames",
  "interruptions",
  "clears",
  "clearedFrames",
  "warnings",
] as const;

export const logFields: Readonly<Record<string, FieldKind>> = {
  ...Object.fromEntries(markFields.map((key) => [key, "int" as const])),
  ...Object.fromEntries(countFields.map((key) => [key, "int" as const])),
  event: "code",
  outcome: "code",
  reason: "code",
  phase: "code",
  gesture: "code",
  captureEndReason: "code",
  errorClass: "code",
  runtime: "code",
  platform: "code",
  state: "code",
  trigger: "code",
  conversation: "code",
  stage: "code",
  press: "code",
  result: "code",
  basis: "code",
  session: "id",
  turnId: "id",
  conversationId: "id",
  connectionId: "id",
  batchId: "id",
  byTurnId: "id",
  questionTurnId: "id",
  at: "time",
  appVersion: "text",
  appRevision: "text",
  companionRevision: "text",
  receiverRevision: "text",
  nativeVersion: "text",
  nativeBuild: "text",
  expoGoVersion: "text",
  model: "text",
  osName: "text",
  osVersion: "text",
  fileMatchesReply: "bool",
  resumeRequested: "bool",
  connectionIdKnown: "bool",
  unresolvedWork: "bool",
};

export type LogValue = number | string | boolean;
export type LogEntry = Readonly<Record<string, LogValue>>;

const idPattern = /^[A-Za-z0-9-]{8,64}$/;
const textPattern = /^[A-Za-z0-9 ._+()/:-]{0,64}$/;
const timePattern = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/;
const asciiPattern = /^[\x20-\x7e\n]*$/;

export const isLogId = (value: string) => idPattern.test(value);

const validValue = (kind: FieldKind, value: unknown) => {
  switch (kind) {
    case "int":
      return typeof value === "number" && Number.isSafeInteger(value) && Math.abs(value) < 1e12;
    case "code":
      return typeof value === "string" && codeSet.has(value);
    case "id":
      return typeof value === "string" && idPattern.test(value);
    case "text":
      return typeof value === "string" && textPattern.test(value);
    case "time":
      return typeof value === "string" && timePattern.test(value);
    case "bool":
      return typeof value === "boolean";
  }
};

export type FieldCheck = { readonly ok: true } | { readonly ok: false; readonly code: string };

export const checkEntry = (entry: unknown): FieldCheck => {
  if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
    return { ok: false, code: "entry-not-object" };
  }
  for (const [key, value] of Object.entries(entry)) {
    const kind = logFields[key];
    if (kind === undefined) return { ok: false, code: "field-not-allowed" };
    if (!validValue(kind, value)) return { ok: false, code: "field-value-invalid" };
  }
  for (const required of ["seq", "at", "uptimeMs", "session", "event"]) {
    if (!(required in entry)) return { ok: false, code: "field-missing" };
  }
  return { ok: true };
};

export const cleanEntry = (entry: Readonly<Record<string, unknown>>): LogEntry =>
  Object.fromEntries(
    Object.entries(entry).filter(([key, value]) => {
      const kind = logFields[key];
      return kind !== undefined && validValue(kind, value);
    }),
  ) as LogEntry;

export type BatchHeader = {
  readonly v: typeof phoneLogVersion;
  readonly batchId: string;
  readonly entries: number;
};

export const batchHeaderLine = (header: BatchHeader) => JSON.stringify(header);

export type BatchCheck =
  | { readonly ok: true; readonly batchId: string; readonly entries: number }
  | { readonly ok: false; readonly code: string };

export const checkBatch = (text: string): BatchCheck => {
  if (text.length > maxBatchBytes) return { ok: false, code: "batch-too-large" };
  if (!asciiPattern.test(text)) return { ok: false, code: "batch-not-ascii" };
  const lines = text.endsWith("\n") ? text.slice(0, -1).split("\n") : text.split("\n");
  const [first, ...rest] = lines;
  let header: unknown;
  try {
    header = JSON.parse(first ?? "");
  } catch {
    return { ok: false, code: "header-not-json" };
  }
  if (typeof header !== "object" || header === null) return { ok: false, code: "header-invalid" };
  const { v, batchId, entries, ...extra } = header as Record<string, unknown>;
  if (
    v !== phoneLogVersion ||
    typeof batchId !== "string" ||
    !idPattern.test(batchId) ||
    typeof entries !== "number" ||
    !Number.isSafeInteger(entries) ||
    entries < 1 ||
    entries > maxBatchEntries ||
    Object.keys(extra).length > 0
  ) {
    return { ok: false, code: "header-invalid" };
  }
  if (rest.length !== entries) return { ok: false, code: "entry-count-mismatch" };
  for (const line of rest) {
    if (line.length > maxEntryBytes) return { ok: false, code: "entry-too-large" };
    let entry: unknown;
    try {
      entry = JSON.parse(line);
    } catch {
      return { ok: false, code: "entry-not-json" };
    }
    const check = checkEntry(entry);
    if (!check.ok) return check;
  }
  return { ok: true, batchId, entries };
};

export type Receipt = {
  readonly batchId: string;
  readonly entries: number;
  readonly sha256: string;
};

export const isReceipt = (value: unknown): value is Receipt => {
  if (typeof value !== "object" || value === null) return false;
  const { batchId, entries, sha256 } = value as Record<string, unknown>;
  return (
    typeof batchId === "string" &&
    typeof entries === "number" &&
    typeof sha256 === "string" &&
    /^[0-9a-f]{64}$/.test(sha256)
  );
};

export const serverTimingNames = {
  firstbyte: "serverFirstByteMs",
  receive: "serverReceiveMs",
  validate: "serverValidateMs",
  transcribe: "serverTranscribeMs",
  synthesize: "serverSynthesizeMs",
  ready: "serverReadyMs",
  provider: "serverProviderMs",
  decision: "serverDecisionMs",
  answer: "serverAnswerMs",
} as const;

// Reads a Server-Timing header into the phone log's field names. A name the
// log doesn't know is left out, never guessed.
export const readServerTiming = (header: string | null): Record<string, number> =>
  Object.fromEntries(
    (header ?? "").split(",").flatMap((part) => {
      const match = /^\s*([a-z]+);dur=(\d{1,9})\s*$/.exec(part);
      const name = match?.[1];
      const field =
        name !== undefined && Object.hasOwn(serverTimingNames, name)
          ? serverTimingNames[name as keyof typeof serverTimingNames]
          : undefined;
      return field === undefined ? [] : [[field, Number(match![2])]];
    }),
  );
