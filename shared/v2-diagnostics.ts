export type V2LogFields = Readonly<Record<string, string | number | boolean>>;

export type V2Log = (event: string, fields: V2LogFields) => void;

export const quietLog: V2Log = () => undefined;

export type UpgradeRefusal =
  | "not-get"
  | "query-string"
  | "auth-missing"
  | "auth-invalid"
  | "removed"
  | "pairing-revoked"
  | "pairing-unavailable"
  | "busy"
  | "shutdown"
  | "upgrade-failed";

export const refuseUpgrade = (
  log: V2Log,
  reason: UpgradeRefusal,
  status: number,
  headers?: Record<string, string>,
) => {
  log("v2-upgrade-refused", { reason, status });
  return new Response(null, { status, ...(headers === undefined ? {} : { headers }) });
};

const normalCloses = new Set(["closed", "expired", "superseded", "shutdown"]);

export const closeKind = (reason: string) => (normalCloses.has(reason) ? "normal" : "failure");

// 1005 is what a peer's close() without a status arrives as, such as the phone's own disconnect.
const peerNormalCodes = new Set([1000, 1001, 1005]);

export const peerCloseReason = (code: number) =>
  peerNormalCodes.has(code) ? "closed" : code === 1006 ? "peer-lost" : "peer-error";

const safeCode = /^[a-z][a-z0-9-]{0,39}$/;

export const engineFailureCode = (error: unknown) => {
  const code =
    typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
  return typeof code === "string" && safeCode.test(code) ? code : "unclassified";
};

// One reply frame the phone hasn't acknowledged as played yet: its size, when the gateway sent
// it, and whether it was above the audible floor. Never its audio. Its sequence is its place
// after the played frames.
export type SentFrame = {
  readonly bytes: number;
  readonly sentAt: number;
  readonly aboveFloor: boolean;
};

export type OutputQueue = {
  readonly sent: number;
  readonly played: number;
  readonly unacked: readonly SentFrame[];
  readonly lastAckAt?: number;
};

// The reply's output queue at a cancel. An unacknowledged frame may already have played on the
// phone, its ACK still on the way, so the queue shows what the phone hadn't confirmed, not sound.
export const outputQueueSnapshot = (
  { sent, played, unacked, lastAckAt }: OutputQueue,
  now: number,
): V2LogFields => {
  const oldest = unacked[0];
  const aboveFloor = unacked.filter((frame) => frame.aboveFloor).length;
  return {
    queue: !oldest ? "empty" : aboveFloor > 0 ? "above-floor" : "below-floor",
    sentFrames: sent,
    ackedFrames: played,
    unackedFrames: sent - played,
    unackedAboveFloor: aboveFloor,
    ...(oldest ? { oldestUnackedMs: Math.round(now - oldest.sentAt) } : {}),
    ...(lastAckAt === undefined ? {} : { lastAckAgoMs: Math.round(now - lastAckAt) }),
  };
};
