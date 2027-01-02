import type { Quarters, Show } from "./adding/steps.ts";
import { pressTimes, type PressCount } from "./press.ts";

// What the puck's ring says, for the phone, the desktop simulator and both desktop windows. The
// colours and times are the approved ones of the landing page's button.
export type PuckLight = "off" | "connecting" | "thinking" | "listening";
export type LitPuckLight = Exclude<PuckLight, "off">;

type LightLook = {
  readonly label: string;
  readonly color: string;
  readonly motion: "comet" | "breath";
};

const peach = "#ff7d52";
const green = "#129c6e";
const lowBatteryRed = "#e0301e";

/** Battery level at or below which the Boopler warns with 3 red blinks at the end of a conversation. */
export const lowBatteryPercent = 5;

/**
 * Low-battery warning played once right as a conversation ends when battery is <= 5% and not charging:
 * 3 short crisp red pulses, then completely off. Under reduced motion, a single calm red fade instead.
 */
export const lowBatteryBlink = {
  color: lowBatteryRed,
  pulses: 3,
  pulseOnMs: 180,
  pulseOffMs: 180,
  edgeMs: 25,
  totalMs: 3 * (180 + 180),
  reducedMs: 900,
} as const;

export const isLowBattery = (battery?: {
  readonly percent?: number | undefined;
  readonly isCharging?: boolean | undefined;
}): boolean =>
  battery !== undefined &&
  battery.percent !== undefined &&
  battery.percent <= lowBatteryPercent &&
  !battery.isCharging;

export const lowBatteryBlinkMs = (isReduced = false) =>
  isReduced ? lowBatteryBlink.reducedMs : lowBatteryBlink.totalMs;

/** Brightness (0 to 1) of the low-battery end-of-talk warning at `elapsedMs` since it started. */
export const lowBatteryBlinkLevel = (elapsedMs: number, isReduced = false): number => {
  const duration = lowBatteryBlinkMs(isReduced);
  if (elapsedMs < 0 || elapsedMs >= duration) return 0;
  if (isReduced) {
    const progress = elapsedMs / duration;
    if (progress < 0.15) return progress / 0.15;
    if (progress <= 0.65) return 1;
    return (1 - progress) / 0.35;
  }
  const period = lowBatteryBlink.pulseOnMs + lowBatteryBlink.pulseOffMs;
  const inPeriod = elapsedMs % period;
  if (inPeriod >= lowBatteryBlink.pulseOnMs) return 0;
  if (inPeriod < lowBatteryBlink.edgeMs) return inPeriod / lowBatteryBlink.edgeMs;
  if (inPeriod > lowBatteryBlink.pulseOnMs - lowBatteryBlink.edgeMs)
    return (lowBatteryBlink.pulseOnMs - inPeriod) / lowBatteryBlink.edgeMs;
  return 1;
};

/** Strictly monotonic normalized curve (0..1 -> 0..1, always ending at 0) for animated ring renderers. */
export const lowBatteryBlinkCurve = (
  isReduced = false,
): { readonly inputRange: readonly number[]; readonly outputRange: readonly number[] } => {
  if (isReduced) return { inputRange: [0, 0.15, 0.65, 1], outputRange: [0, 1, 1, 0] };
  const period = lowBatteryBlink.pulseOnMs + lowBatteryBlink.pulseOffMs;
  const { edgeMs, pulseOnMs, pulses, totalMs } = lowBatteryBlink;
  const inputRange: number[] = [];
  const outputRange: number[] = [];
  for (let index = 0; index < pulses; index += 1) {
    const start = index * period;
    inputRange.push(
      start / totalMs,
      (start + edgeMs) / totalMs,
      (start + pulseOnMs - edgeMs) / totalMs,
      (start + pulseOnMs) / totalMs,
    );
    outputRange.push(0, 1, 1, 0);
  }
  inputRange.push(1);
  outputRange.push(0);
  return { inputRange, outputRange };
};

export const puckLights: Readonly<Record<LitPuckLight, LightLook>> = {
  connecting: { label: "Connecting", color: peach, motion: "comet" },
  thinking: { label: "Thinking", color: peach, motion: "comet" },
  listening: { label: "Listening", color: green, motion: "breath" },
};

// His own colors, if somebody has chosen them. A new one has none yet.
export type OwnColors = {
  readonly color?: string | undefined;
  readonly thinkingColor?: string | undefined;
};
export const colorOf = (light: LitPuckLight, { color, thinkingColor }: OwnColors = {}) =>
  (light === "listening" ? color : thinkingColor) ?? puckLights[light].color;

export const puckMotion = {
  // One turn of the comet, at an even speed.
  cometMs: 1_150,
  // One breath, easing in and out, down to this brightness and back.
  breathMs: 1_700,
  breathLow: 0.62,
} as const;

// What he shows for a moment while he's off. His color for listening goes once around and out again, because it has to
// look different from listening. The one for thinking looks like thinking.
export const showTurns = 2;
export const showMsOf = (show: Show) =>
  show === true
    ? 1_600
    : show === "thinking"
      ? showTurns * puckMotion.cometMs
      : // Only a part of his ring is lit. If the same comes again in time, it stays that way.
        3_000;

/**
 * What came of two presses, three, or a long one. Only the ring says it, because somebody may be asleep. "done" is his color for listening, once and
 * calm. "failed" is the one for thinking, which has just turned, and blinks twice. Red is only for the battery.
 */
export const pressShows = {
  done: { ms: 900, inputRange: [0, 0.15, 0.55, 1], outputRange: [0, 1, 1, 0] },
  failed: {
    ms: 840,
    inputRange: [0, 0.06, 0.3, 0.36, 0.58, 0.64, 0.88, 1],
    outputRange: [0, 1, 1, 0, 0, 1, 1, 0],
  },
} as const;

// What the ring can show briefly while the microphone is off: a settings/setup preview, the low-battery blink, or what came of a press.
export type RingShow = Show | "low-battery" | keyof typeof pressShows;

export const ringShowMsOf = (show: RingShow, isReduced = false) => {
  if (show === "low-battery") return lowBatteryBlinkMs(isReduced);
  return show === "done" || show === "failed" ? pressShows[show].ms : showMsOf(show);
};
export const shownLightOf = (show: RingShow) =>
  show === "thinking" || show === "failed" ? "thinking" : "listening";
export const isInQuarters = (degrees: number, quarters: Quarters) => degrees < quarters * 90;

/** How many lights he has around his button. Whoever draws fewer or more of them says so. */
export const ringLights = 15;

/**
 * Which of his lights are on while the ring counts presses, clockwise from the top. A third of them is spread over the whole ring at the same
 * distance, and never lies on one side. It begins with the light at the bottom, so both sides look the same. Each press adds the next one
 * clockwise of each of these. With a number that three doesn't divide, such as 14 or 16, one of the gaps is one light shorter or longer.
 */
export const countedLights = (count: PressCount, lights = ringLights): readonly boolean[] => {
  const isWhole = count === 3 || count === "hold" || count === "empty";
  const thirds = Math.max(1, Math.round(lights / 3));
  const starts = Array.from({ length: thirds }, (_, n) => Math.round((n * lights) / thirds));
  const bottom = Math.floor(lights / 2);
  return Array.from({ length: lights }, (_, light) => {
    const at = (light - bottom + lights) % lights;
    return isWhole || starts.includes(at) || (count === 2 && starts.includes(at - 1));
  });
};
/** It runs empty clockwise from the top, for somebody who has held him for too long. Without motion, it's dark right away. */
export const isEmptied = (degrees: number, elapsedMs: number, isReduced = false) =>
  isReduced || degrees < (elapsedMs / pressTimes.emptyMs) * 360;

/** What the ring counts has the color for thinking, as the light that follows. Once he hears somebody, nothing may hide that. */
export const countOn = (light: PuckLight, count: PressCount | undefined) =>
  light === "listening" || light === "thinking" ? undefined : count;

// The comet's brightness around the ring, clockwise from its turning point: a long tail, then the head.
export const cometStops = [
  { degrees: 0, level: 0 },
  { degrees: 50, level: 0 },
  { degrees: 275, level: 1 },
  { degrees: 300, level: 1 },
  { degrees: 360, level: 0 },
] as const;

export const cometLevel = (degrees: number) => {
  const at = ((degrees % 360) + 360) % 360;
  const next = cometStops.findIndex((stop) => stop.degrees > at);
  const [from, to] = [cometStops[next - 1]!, cometStops[next]!];
  return from.level + ((to.level - from.level) * (at - from.degrees)) / (to.degrees - from.degrees);
};

export type LightFacts =
  // A continuous conversation. It's heard once the companion accepted sound of its own microphone
  // while the voice service was open. While he's thinking, he still hears everybody.
  | {
      readonly mode: "live";
      readonly isActive: boolean;
      readonly isHeard: boolean;
      readonly isThinking?: boolean;
    }
  // One question at a time, without a live voice: the answer is still being worked out.
  | { readonly mode: "turns"; readonly isAnswerPending: boolean };

export const puckLightOf = (facts: LightFacts): PuckLight => {
  if (facts.mode === "turns") return facts.isAnswerPending ? "thinking" : "off";
  if (!facts.isActive) return "off";
  if (!facts.isHeard) return "connecting";
  return facts.isThinking ? "thinking" : "listening";
};
