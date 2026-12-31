import { createHash, timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";
import { networkInterfaces } from "node:os";

import { inputFormat, maxInputAudioMs } from "./protocol.ts";
import { durationMs, parsePcmWav } from "./wav.ts";

export type Mode = "loopback" | "private";

const ipv4Parts = (address: string) => address.split(".").map(Number);

export const isLoopbackAddress = (address: string) =>
  address === "::1" || (isIP(address) === 4 && ipv4Parts(address)[0] === 127);

export const isPrivateAddress = (address: string) => {
  if (isIP(address) === 4) {
    const [a = -1, b = -1] = ipv4Parts(address);
    return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
  }
  if (isIP(address) === 6) return /^f[cd][0-9a-f]{2}:/i.test(address);
  return false;
};

export const localAddresses = () =>
  Object.values(networkInterfaces())
    .flat()
    .flatMap((entry) => (entry ? [entry.address] : []));

export const checkBind = (mode: Mode, bind: string, addresses: readonly string[]) => {
  if (mode === "loopback") {
    return isLoopbackAddress(bind)
      ? undefined
      : `loopback mode binds only to a loopback address, not ${bind}`;
  }
  if (!isPrivateAddress(bind)) {
    return `private mode needs an explicit private-network address (10/8, 172.16/12, 192.168/16 or fc00::/7), not ${bind}`;
  }
  if (!addresses.includes(bind)) return `${bind} is not an address of this machine's interfaces`;
  return undefined;
};

const digest = (value: string) => createHash("sha256").update(value).digest();

export const callerTokenMatches = (expected: string, authorization: string | null) => {
  const presented = authorization?.startsWith("Bearer ")
    ? authorization.slice("Bearer ".length)
    : "";
  return timingSafeEqual(digest(expected), digest(presented));
};

export const validateInput = (body: Uint8Array) => {
  const parsed = parsePcmWav(body);
  if (!parsed.ok)
    return { ok: false as const, status: 400 as const, reason: `malformed WAV: ${parsed.error}` };
  const { wav } = parsed;
  if (wav.sampleRate !== inputFormat.sampleRate || wav.channels !== inputFormat.channels) {
    return {
      ok: false as const,
      status: 415 as const,
      reason: `expected mono ${inputFormat.sampleRate} Hz signed 16-bit PCM`,
    };
  }
  const audioMs = Math.round(durationMs(wav));
  if (audioMs < 100)
    return { ok: false as const, status: 422 as const, reason: "audio shorter than 100 ms" };
  if (audioMs > maxInputAudioMs) {
    return {
      ok: false as const,
      status: 413 as const,
      reason: `audio longer than ${maxInputAudioMs} ms`,
    };
  }
  return { ok: true as const, wav, audioMs };
};

export type Received = { readonly bytes: Uint8Array; readonly firstByteAt?: number };

export const readBoundedBody = async (
  request: Request,
  signal: AbortSignal,
  now: () => number,
  limit: number,
): Promise<Received> => {
  const reader = request.body?.getReader();
  if (!reader) return { bytes: new Uint8Array(0) };
  const stop = () => void reader.cancel().catch(() => undefined);
  signal.addEventListener("abort", stop, { once: true });
  const chunks: Uint8Array[] = [];
  let total = 0;
  let firstByteAt: number | undefined;
  try {
    for (;;) {
      if (signal.aborted) throw new Error("body not received in time");
      const { done, value } = await reader.read();
      if (signal.aborted) throw new Error("body not received in time");
      if (done) break;
      if (value.byteLength > 0 && firstByteAt === undefined) firstByteAt = now();
      total += value.byteLength;
      if (total > limit) throw new Error("body too large");
      chunks.push(value);
    }
  } finally {
    signal.removeEventListener("abort", stop);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { bytes, ...(firstByteAt === undefined ? {} : { firstByteAt }) };
};
