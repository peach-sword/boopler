export const v2SessionPath = "/v2/session";
export const v2ProtocolVersion = 2;
export const butlerSampleRate = 16_000;

export const binaryChannel = {
  clientAudioPcm16: 0x01,
  serverAudioPcm16: 0x02,
} as const;

export type BinaryChannel = (typeof binaryChannel)[keyof typeof binaryChannel];

export const streamLimits = {
  frameBytes: 640,
  maxFrameBytes: 1280,
  headerBytes: 9,
  windowFrames: 8,
  maxMessageBytes: 2048,
  maxCaptureBytes: 400_000,
  helloMs: 5_000,
  cleanupMs: 1_000,
  captureMs: 15_000,
  turnMs: 90_000,
  idleMs: 300_000,
  confirmationMs: 10_000,
  maxSessions: 16,
  contextTurns: 8,
  contextChars: 1_000,
} as const;

export const isPcmFrame = (bytes: Uint8Array) =>
  bytes.byteLength === streamLimits.frameBytes || bytes.byteLength === streamLimits.maxFrameBytes;

const isCounter = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value > 0 && value <= 0xffff_ffff;

export const encodeBinaryFrame = (
  channel: BinaryChannel,
  turnId: number,
  sequence: number,
  payload: Uint8Array,
): Uint8Array => {
  if (!isCounter(turnId) || !isCounter(sequence) || !isPcmFrame(payload))
    throw new Error("invalid PCM frame");
  const frame = new Uint8Array(streamLimits.headerBytes + payload.byteLength);
  const view = new DataView(frame.buffer);
  frame[0] = channel;
  view.setUint32(1, turnId);
  view.setUint32(5, sequence);
  frame.set(payload, streamLimits.headerBytes);
  return frame;
};

export const decodeBinaryFrame = (raw: Uint8Array) => {
  const payload = raw.subarray(streamLimits.headerBytes);
  if (!isPcmFrame(payload)) return undefined;
  const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  const channel = raw[0];
  const turnId = view.getUint32(1);
  const sequence = view.getUint32(5);
  if (
    (channel !== binaryChannel.clientAudioPcm16 && channel !== binaryChannel.serverAudioPcm16) ||
    !isCounter(turnId) ||
    !isCounter(sequence)
  )
    return undefined;
  return { channel, turnId, sequence, payload };
};

export type PuckCue =
  | "idle"
  | "listening"
  | "thinking"
  | "working"
  | "speaking"
  | "confirming"
  | "failure";

export type SpeechStage = "preamble" | "progress" | "answer" | "confirmation";
export type CapturePurpose =
  | { readonly kind: "voice" }
  | {
      readonly kind: "confirmation";
      readonly challengeId: string;
    };

// How the puck expects a capture to end: by itself once the talker stops, or by the button.
export type TurnEnding = "silence" | "button";

export type ClientMessage =
  | {
      readonly type: "session.hello";
      readonly protocolVersion: 2;
      readonly resumeConversationId?: string;
    }
  | { readonly type: "turn.start"; readonly turnId: number; readonly purpose: CapturePurpose }
  // Sent only to a companion whose session.ready asked for it.
  | { readonly type: "turn.ending"; readonly turnId: number; readonly by: TurnEnding }
  | { readonly type: "turn.commit"; readonly turnId: number }
  | { readonly type: "turn.cancel"; readonly turnId: number }
  | { readonly type: "audio.ack"; readonly turnId: number; readonly sequence: number };

export const isChallengeId = (value: unknown): value is string =>
  typeof value === "string" && /^[a-zA-Z0-9_-]{1,64}$/.test(value);

export const isConversationId = (value: unknown): value is string =>
  typeof value === "string" &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);

export const isConnectionId = isConversationId;

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export const parseClientMessage = (raw: string): ClientMessage | undefined => {
  if (new TextEncoder().encode(raw).byteLength > streamLimits.maxMessageBytes) return undefined;
  try {
    const value: unknown = JSON.parse(raw);
    if (!record(value)) return undefined;
    const { type, turnId } = value;
    if (type === "session.hello" && value.protocolVersion === v2ProtocolVersion) {
      if (Object.keys(value).length === 2) return { type, protocolVersion: v2ProtocolVersion };
      if (Object.keys(value).length === 3 && isConversationId(value.resumeConversationId))
        return {
          type,
          protocolVersion: v2ProtocolVersion,
          resumeConversationId: value.resumeConversationId,
        };
      return undefined;
    }
    if (!isCounter(turnId)) return undefined;
    if ((type === "turn.commit" || type === "turn.cancel") && Object.keys(value).length === 2)
      return { type, turnId };
    if (Object.keys(value).length !== 3) return undefined;
    if (type === "audio.ack" && isCounter(value.sequence))
      return { type, turnId, sequence: value.sequence };
    if (type === "turn.ending" && (value.by === "silence" || value.by === "button"))
      return { type, turnId, by: value.by };
    if (type === "turn.start" && record(value.purpose)) {
      if (value.purpose.kind === "voice" && Object.keys(value.purpose).length === 1)
        return { type, turnId, purpose: { kind: "voice" } };
      if (
        value.purpose.kind === "confirmation" &&
        isChallengeId(value.purpose.challengeId) &&
        Object.keys(value.purpose).length === 2
      )
        return {
          type,
          turnId,
          purpose: { kind: "confirmation", challengeId: value.purpose.challengeId },
        };
    }
  } catch {
    return undefined;
  }
  return undefined;
};

// A companion revision as the phone may log it: a commit, -dirty or unknown.
export const isRevision = (value: unknown): value is string =>
  typeof value === "string" && /^[A-Za-z0-9._+-]{1,64}$/.test(value);

export type TurnMetrics = {
  readonly firstAudioMs?: number;
  readonly firstAudioAfterCommitMs?: number;
  readonly totalMs: number;
  readonly maxInputBufferedBytes: number;
  readonly maxOutputBufferedBytes: number;
};

// An adapter marks a reply that is no completed answer, such as a partial provider
// response or the host's notice after a silent capture, with checkpoint false, so it
// never enters a reconnect checkpoint.
export type TurnResult =
  | { readonly outcome: "reply"; readonly checkpoint?: false }
  | { readonly outcome: "empty" }
  | { readonly outcome: "confirmation"; readonly challengeId: string };

export type ServerMessage =
  | {
      readonly type: "session.ready";
      readonly protocolVersion: 2;
      readonly conversationId: string;
      readonly revision?: string;
      // New for every connection, so a turn's log line on the phone and on the
      // companion join on it and the wire turn ID, also after a resume.
      readonly connectionId?: string;
      // Asks the puck to say how each question's capture will end. A puck that doesn't know the
      // field sends nothing new, and a puck never sends turn.ending without it.
      readonly turnEnding?: true;
    }
  | { readonly type: "cue"; readonly turnId: number; readonly state: PuckCue }
  | {
      readonly type: "transcript";
      readonly turnId: number;
      readonly role: "user" | "assistant";
      readonly text: string;
      readonly final: boolean;
    }
  | { readonly type: "input.ack"; readonly turnId: number; readonly sequence: number }
  | {
      readonly type: "audio.start";
      readonly turnId: number;
      readonly stage: SpeechStage;
      readonly sampleRate: 16000;
      readonly channels: 1;
    }
  | { readonly type: "audio.end"; readonly turnId: number; readonly stage: SpeechStage }
  | {
      readonly type: "confirmation.request";
      readonly turnId: number;
      readonly challengeId: string;
      readonly expiresInMs: number;
    }
  | { readonly type: "confirmation.expired" }
  | {
      readonly type: "turn.done";
      readonly turnId: number;
      readonly outcome: TurnResult["outcome"] | "cancelled" | "failed";
      readonly metrics: TurnMetrics;
      readonly error?: string;
    }
  | { readonly type: "error"; readonly code: string };

export type EngineTurnContext = {
  readonly turnId: number;
  readonly purpose: CapturePurpose;
  readonly signal: AbortSignal;
  readonly progress: () => void;
  readonly transcript: (role: "user" | "assistant", text: string, final: boolean) => void;
  readonly sendAudio: (stage: SpeechStage, pcm16: Uint8Array) => Promise<void>;
};

export type EngineTurn = {
  readonly appendAudio: (pcm16: Uint8Array) => Promise<void>;
  readonly ending?: (by: TurnEnding) => void;
  readonly commit: () => Promise<TurnResult>;
  readonly interrupt: () => void;
  readonly close: () => void;
};

export type ButlerVoiceEngine = {
  readonly startTurn: (context: EngineTurnContext) => EngineTurn;
  readonly discardConfirmation: (challengeId: string) => void;
  readonly close: () => void;
};

// One completed exchange: what the user said and what Boopler answered, as final text.
export type ContextTurn = { readonly user: string; readonly assistant: string };

// Completed dialogue the gateway kept for a reconnect, with the provider identity it
// was completed under. An adapter uses it only while that identity is still its own.
export type ConversationContext = {
  readonly provider: string;
  readonly turns: readonly ContextTurn[];
};

// An adapter whose provider refuses the restored context calls discardContext,
// once, and goes on in a provider session without it. The gateway then forgets
// the record, so no later connection tries to restore it again.
export type EngineIdentity = {
  readonly deviceId: string;
  readonly conversationId: string;
  // The gateway's connection and the companion's build, so engine log lines join the
  // gateway's: turn IDs restart at 1 on each connection of a resumed conversation.
  readonly connectionId?: string;
  readonly revision?: string;
  readonly context?: ConversationContext;
  readonly discardContext?: () => void;
};

export type EngineFactory = ((identity: EngineIdentity) => ButlerVoiceEngine) & {
  readonly providerIdentity?: () => string | undefined;
  // The engine makes use of how a capture will end, so the gateway asks the puck for it.
  readonly usesTurnEnding?: boolean;
};
