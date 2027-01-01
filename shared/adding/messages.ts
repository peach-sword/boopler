import { presses } from "../press.ts";
import type { DeviceSettings, DeviceStatus, Show } from "./steps.ts";

// The messages of protocol/puck-protocol-v3.md, section 15: how a Boopler that belongs to nobody yet
// gets to know the software. Both sides use this file, also the phone app, so it imports nothing from
// Bun or Node.
export const v3AddPath = "/v3/add";
// DELETE with his secret: he belongs to nobody from now on, and he has erased everything already. Somebody has made him new with his button, or
// has removed him in the program, and he has just heard it. GET with his secret says why he's refused: 410 if somebody has removed him.
export const v3PairingPath = "/v3/pairing";
export const programService = "_boopler._tcp";
// The one name in every program's server certificate. He checks this instead of an address, so a new
// address changes nothing for him.
export const programName = "boopler.internal";

export const addingLimits = {
  messageBytes: 2_048,
  helloMs: 5_000,
  // For how long a press counts. In between, somebody has to click in the software.
  pressMs: 120_000,
  // From the secret to the first connection with it.
  claimMs: 20_000,
  // The same once he has gone without a word.
  lostMs: 3_000,
  // How long his last request may take, once he belongs to nobody.
  leaveMs: 3_000,
  // How long nobody answers before the page says so.
  nobodyMs: 25_000,
  // How long the software waits for a press after the last click or the last try. Then nobody remembers any more that it still does.
  openMs: 10 * 60_000,
  // One connection that waits. He may come back after it.
  waitMs: 15 * 60_000,
  guests: 8,
} as const;

export type NewcomerMessage =
  | {
      readonly type: "add.hello";
      readonly protocolVersion: 3;
      // His own number, the same for ever. It's no secret.
      readonly number: string;
      readonly model: string;
      // He belongs to another program and only says why he can't be added.
      readonly taken?: true;
    }
  | { readonly type: "add.press" }
  // Whether another program in the network adds one at this moment, too.
  | { readonly type: "add.rival"; readonly rival: boolean };

export type ProgramMessage =
  | {
      readonly type: "add.ready";
      readonly protocolVersion: 3;
      readonly program: string;
      readonly adding: boolean;
    }
  | { readonly type: "add.state"; readonly adding: boolean }
  | { readonly type: "add.key"; readonly credential: string; readonly ca: string };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const parseObject = (raw: string) => {
  try {
    const value: unknown = JSON.parse(raw);
    return isRecord(value) ? value : undefined;
  } catch {
    return undefined;
  }
};

const hasOnly = (value: Record<string, unknown>, allowed: readonly string[]) =>
  Object.keys(value).every((key) => allowed.includes(key));

const numberPattern = /^[0-9A-Z][0-9A-Z-]{3,31}$/;
const modelPattern = /^[a-z0-9][a-z0-9 ._-]{0,31}$/;
const programPattern = /^[0-9a-f]{16}$/;
const credentialPattern = /^[0-9a-f]{64}$/;

export const isProgramId = (value: unknown): value is string =>
  typeof value === "string" && programPattern.test(value);

// The program is strict: anything it doesn't know ends the connection.
export const parseNewcomerMessage = (
  raw: string,
): NewcomerMessage | { readonly type: "unsupported-version" } | undefined => {
  if (raw.length > addingLimits.messageBytes) return undefined;
  const value = parseObject(raw);
  if (!value) return undefined;
  const { type } = value;
  if (type === "add.hello") {
    const { protocolVersion, number, model, taken } = value;
    if (typeof protocolVersion === "number" && protocolVersion !== 3)
      return { type: "unsupported-version" };
    return hasOnly(value, ["type", "protocolVersion", "number", "model", "taken"]) &&
      protocolVersion === 3 &&
      typeof number === "string" &&
      numberPattern.test(number) &&
      typeof model === "string" &&
      modelPattern.test(model) &&
      (taken === undefined || typeof taken === "boolean")
      ? { type, protocolVersion, number, model, ...(taken ? { taken } : {}) }
      : undefined;
  }
  if (type === "add.press") return hasOnly(value, ["type"]) ? { type } : undefined;
  if (type === "add.rival")
    return hasOnly(value, ["type", "rival"]) && typeof value.rival === "boolean"
      ? { type, rival: value.rival }
      : undefined;
  return undefined;
};

// He ignores what he doesn't know, because the program may be newer than he is.
export const parseProgramMessage = (raw: string): ProgramMessage | undefined => {
  const value = parseObject(raw);
  if (!value) return undefined;
  const { type, adding } = value;
  if (type === "add.ready")
    return value.protocolVersion === 3 && isProgramId(value.program) && typeof adding === "boolean"
      ? { type, protocolVersion: 3, program: value.program, adding }
      : undefined;
  if (type === "add.state") return typeof adding === "boolean" ? { type, adding } : undefined;
  if (type === "add.key")
    return typeof value.credential === "string" &&
      credentialPattern.test(value.credential) &&
      typeof value.ca === "string" &&
      value.ca.includes("BEGIN CERTIFICATE")
      ? { type, credential: value.credential, ca: value.ca }
      : undefined;
  return undefined;
};

const colorPattern = /^#[0-9a-f]{6}$/;
const isColor = (value: unknown): value is string =>
  typeof value === "string" && colorPattern.test(value);
const isWhole = (value: unknown, low: number, high: number): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= low && value <= high;

// Takes what's right and leaves out the rest, so a program with more settings still works with him.
export const readSettings = (value: unknown): Partial<DeviceSettings> => {
  if (!isRecord(value)) return {};
  const { name, color, thinkingColor, offAfterSeconds, quieterDb, shortcuts } = value;
  return {
    ...(typeof name === "string" ? { name } : {}),
    ...(isColor(color) ? { color } : {}),
    ...(isColor(thinkingColor) ? { thinkingColor } : {}),
    ...(isWhole(offAfterSeconds, 10, 120) ? { offAfterSeconds } : {}),
    ...(isWhole(quieterDb, 0, 40) ? { quieterDb } : {}),
    ...(Array.isArray(shortcuts)
      ? { shortcuts: presses.filter((one) => shortcuts.includes(one)) }
      : {}),
  };
};

export const isShow = (value: unknown): value is Show =>
  value === true || value === "thinking" || isWhole(value, 1, 4);

const firmwarePattern = /^[0-9A-Za-z][0-9A-Za-z._+-]{0,31}$/;

export const readStatus = (value: unknown): DeviceStatus | undefined => {
  if (!isRecord(value) || !hasOnly(value, ["battery", "isCharging", "firmware"])) return undefined;
  const { battery, isCharging, firmware } = value;
  if (battery !== undefined && !isWhole(battery, 0, 100)) return undefined;
  if (isCharging !== undefined && typeof isCharging !== "boolean") return undefined;
  if (firmware !== undefined && !(typeof firmware === "string" && firmwarePattern.test(firmware)))
    return undefined;
  return {
    ...(battery === undefined ? {} : { battery }),
    ...(isCharging === undefined ? {} : { isCharging }),
    ...(firmware === undefined ? {} : { firmware }),
  };
};
