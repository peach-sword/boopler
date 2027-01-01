import { isShow, readSettings, readStatus } from "./adding/messages.ts";
import type { DeviceSettings, DeviceStatus, Show } from "./adding/steps.ts";
import {
  binaryChannel,
  decodeBinaryFrame,
  encodeBinaryFrame,
  isConversationId,
  isRevision,
} from "./v2-protocol.ts";
import { isPress, pressResults, type Press, type PressResult } from "./press.ts";

// The wire contract of protocol/puck-protocol-v3.md: one tap opens a conversation, sound flows both
// ways at once, and neither side ever says that a question is over.
export const v3SessionPath = "/v3/session";
export const v3ProtocolVersion = 3;

const bytesPerSecond = 32_000;

export const v3Limits = {
  frameBytes: 640,
  // The microphone's side. The speaker's side holds one second.
  windowFrames: 8,
  speakerWindowFrames: 50,
  // What a socket may still hold back for the client: that second of sound and some messages.
  socketQueueBytes: 65_536,
  maxMessageBytes: 2_048,
  captionChars: 480,
  inputQueueBytes: 15 * bytesPerSecond,
  outputQueueBytes: 60 * bytesPerSecond,
  phoneRingBytes: 10 * bytesPerSecond,
  jitterMs: 40,
  helloMs: 5_000,
  openMs: 20_000,
  inputStallMs: 12_000,
  playbackStallMs: 12_000,
  workStallMs: 30_000,
  farewellMs: 4_000,
  providerCloseMs: 5_000,
  cleanupMs: 8_000,
  clientOpenMs: 25_000,
  clientRetiredMs: 10_000,
  conversationMs: 60 * 60_000,
  conversationMaxMs: 65 * 60_000,
  idleConnectionMs: 5 * 60_000,
  tapDebounceMs: 150,
} as const;

export const inactivityLimits = { defaultSeconds: 30, minSeconds: 10, maxSeconds: 120 } as const;

export const isInactivitySeconds = (value: unknown): value is number =>
  typeof value === "number" &&
  Number.isInteger(value) &&
  value >= inactivityLimits.minSeconds &&
  value <= inactivityLimits.maxSeconds;

export const isCounter = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value > 0 && value <= 0xffff_ffff;

const isCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

export const clientCloseReasons = [
  "tap",
  "background",
  "locked",
  "microphone-lost",
  "audio-fault",
  "settings",
] as const;
export type ClientCloseReason = (typeof clientCloseReasons)[number];

export const endReasons = [
  "tap",
  "client-stopped",
  "voice",
  "inactivity",
  "limit",
  "memory-cleared",
  "failed",
] as const;
export type EndReason = (typeof endReasons)[number];

export const failureCodes = [
  "open-timeout",
  "provider-unavailable",
  "account-changed",
  "usage-stopped",
  "activity-unsupported",
  "content-filtered",
  "provider-ended",
  "provider-error",
  "input-backlog",
  "input-stalled",
  "input-overrun",
  "output-overflow",
  "playback-stalled",
  "internal",
] as const;
export type FailureCode = (typeof failureCodes)[number];

export type ProtocolErrorCode =
  | "bad-message"
  | "hello-order"
  | "conversation-order"
  | "audio-order"
  | "ack-order"
  | "version-unsupported"
  | "update-required";

export type MemoryState = "continued" | "fresh" | "unavailable";

export type V3ClientMessage =
  | { readonly type: "session.hello"; readonly protocolVersion: 3; readonly captions?: boolean }
  | {
      readonly type: "conversation.start";
      readonly generation: number;
      readonly inactivitySeconds?: number;
      // The number of the press that was answered with "talk".
      readonly press?: number;
      // Another press may follow, and then nobody wanted to talk. So nothing that costs something begins before "conversation.sure".
      readonly waits?: true;
    }
  | { readonly type: "conversation.sure"; readonly generation: number }
  | {
      readonly type: "conversation.close";
      readonly generation: number;
      readonly reason: ClientCloseReason;
    }
  | { readonly type: "output.ack"; readonly generation: number; readonly sequence: number }
  | {
      readonly type: "output.cleared";
      readonly generation: number;
      readonly throughSequence: number;
      readonly playedSequence: number;
    }
  | { readonly type: "device.status"; readonly status: DeviceStatus }
  | { readonly type: "button.pressed"; readonly number: number; readonly press: Press };

export type ConversationMetrics = {
  readonly openMs: number;
  readonly durationMs: number;
  readonly inputFrames: number;
  readonly outputFrames: number;
  readonly playedFrames: number;
  readonly clearedFrames: number;
  // Absent from a companion that doesn't count them.
  readonly interruptions?: number;
  readonly unverifiedInterruptions?: number;
  // How many output.clear went out, and how many frames of unwanted replies were left out.
  readonly clears?: number;
  readonly stoppedFrames?: number;
};

export type V3ServerMessage =
  | {
      readonly type: "session.ready";
      readonly protocolVersion: 3;
      readonly connectionId: string;
      readonly revision?: string;
      // This companion sends conversation.interrupted. Without it, output.clear is all a client can count.
      readonly countsInterruptions?: true;
      // This companion wants to hear device.status. An older one would refuse it.
      readonly takesStatus?: true;
      // This companion knows what people have put on two presses, three, or a long one.
      readonly takesPresses?: true;
      readonly inactivity: {
        readonly defaultSeconds: number;
        readonly minSeconds: number;
        readonly maxSeconds: number;
      };
    }
  | {
      readonly type: "conversation.open";
      readonly generation: number;
      readonly conversationId: string;
      readonly inactivitySeconds: number;
      readonly memory: MemoryState;
    }
  | { readonly type: "input.ack"; readonly generation: number; readonly sequence: number }
  | { readonly type: "output.clear"; readonly generation: number; readonly throughSequence: number }
  | {
      readonly type: "conversation.interrupted";
      readonly generation: number;
      readonly utterance: number;
    }
  | {
      // He's at work on something, or he begins to answer.
      readonly type: "conversation.thinking";
      readonly generation: number;
      readonly thinking: boolean;
    }
  | {
      readonly type: "inactivity.warning";
      readonly generation: number;
      readonly warningId: number;
      readonly remainingMs: number;
    }
  | { readonly type: "inactivity.reset"; readonly generation: number; readonly warningId: number }
  | {
      readonly type: "conversation.closing";
      readonly generation: number;
      readonly reason: "voice";
    }
  | {
      readonly type: "conversation.ended";
      readonly generation: number;
      readonly reason: EndReason;
      readonly error?: string;
      // Present when the device's latest status had battery <= 5% and not charging.
      readonly lowBattery?: true;
    }
  | {
      readonly type: "conversation.retired";
      readonly generation: number;
      readonly unresolvedWork: boolean;
      readonly metrics: ConversationMetrics;
    }
  | {
      readonly type: "caption";
      readonly generation: number;
      readonly role: "user" | "assistant";
      readonly text: string;
    }
  | {
      readonly type: "error";
      readonly code: string;
      readonly supportedVersions?: readonly number[];
    }
  | {
      readonly type: "device.settings";
      // Only what this companion knows. Whatever is missing stays as it was.
      readonly settings: Partial<DeviceSettings>;
      // What he shows for a moment, because somebody is looking at him right now.
      readonly show?: Show;
    }
  | {
      readonly type: "button.answered";
      readonly number: number;
      readonly result: PressResult;
    };

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const parseObject = (raw: string) => {
  try {
    const value: unknown = JSON.parse(raw);
    return record(value) ? value : undefined;
  } catch {
    return undefined;
  }
};

const hasOnly = (
  value: Record<string, unknown>,
  required: readonly string[],
  optional: readonly string[] = [],
) =>
  required.every((key) => Object.hasOwn(value, key)) &&
  Object.keys(value).every((key) => required.includes(key) || optional.includes(key));

export type ParsedClientMessage =
  | V3ClientMessage
  | { readonly type: "unsupported-version" }
  | undefined;

// The companion is strict: an unknown type, a missing or extra field or a wrong value is refused.
export const parseV3ClientMessage = (raw: string): ParsedClientMessage => {
  if (new TextEncoder().encode(raw).byteLength > v3Limits.maxMessageBytes) return undefined;
  const value = parseObject(raw);
  if (!value) return undefined;
  const { type, generation } = value;
  if (type === "session.hello") {
    if (typeof value.protocolVersion !== "number") return undefined;
    if (value.protocolVersion !== v3ProtocolVersion) return { type: "unsupported-version" };
    if (!hasOnly(value, ["type", "protocolVersion"], ["captions"])) return undefined;
    if (value.captions !== undefined && typeof value.captions !== "boolean") return undefined;
    return {
      type,
      protocolVersion: v3ProtocolVersion,
      ...(value.captions === true ? { captions: true } : {}),
    };
  }
  if (type === "device.status") {
    const status = readStatus(value.status);
    return status && hasOnly(value, ["type", "status"]) ? { type, status } : undefined;
  }
  if (type === "button.pressed") {
    const { number, press } = value;
    return isCounter(number) && isPress(press) && hasOnly(value, ["type", "number", "press"])
      ? { type, number, press }
      : undefined;
  }
  if (!isCounter(generation)) return undefined;
  if (type === "conversation.start") {
    if (!hasOnly(value, ["type", "generation"], ["inactivitySeconds", "press", "waits"]))
      return undefined;
    const { inactivitySeconds, press, waits } = value;
    if (Object.hasOwn(value, "inactivitySeconds") && !isInactivitySeconds(inactivitySeconds))
      return undefined;
    if (Object.hasOwn(value, "press") && !isCounter(press)) return undefined;
    if (Object.hasOwn(value, "waits") && waits !== true) return undefined;
    return {
      type,
      generation,
      ...(isInactivitySeconds(inactivitySeconds) ? { inactivitySeconds } : {}),
      ...(isCounter(press) ? { press } : {}),
      ...(waits === true ? { waits } : {}),
    };
  }
  if (type === "conversation.sure")
    return hasOnly(value, ["type", "generation"]) ? { type, generation } : undefined;
  if (type === "conversation.close") {
    const reason = clientCloseReasons.find((known) => known === value.reason);
    return reason && hasOnly(value, ["type", "generation", "reason"])
      ? { type, generation, reason }
      : undefined;
  }
  if (type === "output.ack")
    return isCounter(value.sequence) && hasOnly(value, ["type", "generation", "sequence"])
      ? { type, generation, sequence: value.sequence }
      : undefined;
  if (type === "output.cleared") {
    const { throughSequence, playedSequence } = value;
    return isCounter(throughSequence) &&
      isCount(playedSequence) &&
      playedSequence <= throughSequence &&
      hasOnly(value, ["type", "generation", "throughSequence", "playedSequence"])
      ? { type, generation, throughSequence, playedSequence }
      : undefined;
  }
  return undefined;
};

const metricNames = [
  "openMs",
  "durationMs",
  "inputFrames",
  "outputFrames",
  "playedFrames",
  "clearedFrames",
] as const;

const newerMetricNames = [
  "interruptions",
  "unverifiedInterruptions",
  "clears",
  "stoppedFrames",
] as const;

const readMetrics = (value: unknown): ConversationMetrics | undefined => {
  if (!record(value) || !metricNames.every((name) => isCount(value[name]))) return undefined;
  return Object.fromEntries(
    [...metricNames, ...newerMetricNames.filter((name) => isCount(value[name]))].map((name) => [
      name,
      value[name],
    ]),
  ) as unknown as ConversationMetrics;
};

// A client ignores what it doesn't know: "unknown" is a newer companion's message, undefined is one
// that breaks this contract.
export const parseV3ServerMessage = (raw: string): V3ServerMessage | "unknown" | undefined => {
  const value = parseObject(raw);
  if (!value || typeof value.type !== "string") return undefined;
  const { type, generation } = value;
  if (type === "session.ready") {
    const inactivity = record(value.inactivity) ? value.inactivity : {};
    const { defaultSeconds, minSeconds, maxSeconds } = inactivity;
    if (value.protocolVersion !== v3ProtocolVersion || !isConversationId(value.connectionId))
      return undefined;
    if (!isCounter(defaultSeconds) || !isCounter(minSeconds) || !isCounter(maxSeconds))
      return undefined;
    return {
      type,
      protocolVersion: v3ProtocolVersion,
      connectionId: value.connectionId,
      ...(isRevision(value.revision) ? { revision: value.revision } : {}),
      ...(value.countsInterruptions === true ? { countsInterruptions: true } : {}),
      ...(value.takesStatus === true ? { takesStatus: true } : {}),
      ...(value.takesPresses === true ? { takesPresses: true } : {}),
      inactivity: { defaultSeconds, minSeconds, maxSeconds },
    };
  }
  if (type === "error")
    return typeof value.code === "string" ? { type, code: value.code } : undefined;
  if (type === "device.settings")
    return {
      type,
      settings: readSettings(value.settings),
      ...(isShow(value.show) ? { show: value.show } : {}),
    };
  if (type === "button.answered") {
    // A result that this client doesn't know can't be a good one.
    const result = pressResults.find((one) => one === value.result) ?? "failed";
    return isCounter(value.number) ? { type, number: value.number, result } : undefined;
  }
  const known = [
    "conversation.open",
    "input.ack",
    "output.clear",
    "conversation.interrupted",
    "conversation.thinking",
    "inactivity.warning",
    "inactivity.reset",
    "conversation.closing",
    "conversation.ended",
    "conversation.retired",
    "caption",
  ];
  if (!known.includes(type)) return "unknown";
  if (!isCounter(generation)) return undefined;
  if (type === "conversation.open") {
    const memory = (["continued", "fresh", "unavailable"] as const).find(
      (state) => state === value.memory,
    );
    return memory && isConversationId(value.conversationId) && isCounter(value.inactivitySeconds)
      ? {
          type,
          generation,
          conversationId: value.conversationId,
          inactivitySeconds: value.inactivitySeconds,
          memory,
        }
      : undefined;
  }
  if (type === "input.ack")
    return isCounter(value.sequence) ? { type, generation, sequence: value.sequence } : undefined;
  if (type === "output.clear")
    return isCounter(value.throughSequence)
      ? { type, generation, throughSequence: value.throughSequence }
      : undefined;
  if (type === "conversation.interrupted")
    return isCounter(value.utterance)
      ? { type, generation, utterance: value.utterance }
      : undefined;
  if (type === "conversation.thinking")
    return typeof value.thinking === "boolean"
      ? { type, generation, thinking: value.thinking }
      : undefined;
  if (type === "inactivity.warning")
    return isCounter(value.warningId) && isCount(value.remainingMs)
      ? { type, generation, warningId: value.warningId, remainingMs: value.remainingMs }
      : undefined;
  if (type === "inactivity.reset")
    return isCounter(value.warningId)
      ? { type, generation, warningId: value.warningId }
      : undefined;
  if (type === "conversation.closing") return { type, generation, reason: "voice" };
  if (type === "conversation.ended") {
    const reason = endReasons.find((entry) => entry === value.reason);
    // A reason this client doesn't know still closes the microphone.
    return {
      type,
      generation,
      reason: reason ?? "failed",
      ...(typeof value.error === "string" ? { error: value.error } : {}),
      ...(value.lowBattery === true ? { lowBattery: true } : {}),
    };
  }
  if (type === "conversation.retired") {
    const metrics = readMetrics(value.metrics);
    return metrics
      ? { type, generation, unresolvedWork: value.unresolvedWork === true, metrics }
      : undefined;
  }
  return (value.role === "user" || value.role === "assistant") && typeof value.text === "string"
    ? { type: "caption", generation, role: value.role, text: value.text }
    : undefined;
};

export const encodeMicFrame = (generation: number, sequence: number, pcm16: Uint8Array) =>
  encodeBinaryFrame(binaryChannel.clientAudioPcm16, generation, sequence, pcm16);

export const encodeSpeakerFrame = (generation: number, sequence: number, pcm16: Uint8Array) =>
  encodeBinaryFrame(binaryChannel.serverAudioPcm16, generation, sequence, pcm16);

const decodeOn = (channel: number) => (raw: Uint8Array) => {
  const frame = decodeBinaryFrame(raw);
  return frame?.channel === channel
    ? { generation: frame.turnId, sequence: frame.sequence, pcm16: frame.payload }
    : undefined;
};

export const decodeMicFrame = decodeOn(binaryChannel.clientAudioPcm16);
export const decodeSpeakerFrame = decodeOn(binaryChannel.serverAudioPcm16);
