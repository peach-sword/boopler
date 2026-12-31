import { hostClock, type MonotonicClock } from "./clock.ts";
import { quietLog, type V2Log } from "./v2-diagnostics.ts";
import { streamLimits, type ContextTurn, type ConversationContext } from "./v2-protocol.ts";

// Who a conversation belongs to: the authenticated pairing and its credential
// generation, as the server checked them. Nothing the puck sends counts here.
export type ConversationOwner = { readonly deviceId: string; readonly credential: string };

export type FreshReason =
  | "none"
  | "unknown"
  | "expired"
  | "empty"
  | "identity"
  | "provider-unverified";

export type ConversationHandle = {
  readonly conversationId: string;
  readonly context?: ConversationContext;
  readonly resumed: boolean;
  readonly freshReason?: FreshReason;
  readonly commit: (turns: readonly ContextTurn[]) => void;
  readonly discard: () => void;
  readonly detach: () => void;
};

type Entry = {
  readonly id: string;
  readonly owner: ConversationOwner;
  provider: string | undefined;
  readonly order: number;
  turns: readonly ContextTurn[];
  deadline?: number;
  holder?: symbol;
  invalid: boolean;
  cancelExpiry?: () => void;
};

export type ConversationStoreOptions = {
  readonly provider?: () => string | undefined;
  readonly clock?: MonotonicClock;
  readonly idleMs?: number;
  readonly capacity?: number;
  readonly log?: V2Log;
};

const clip = (text: string) => text.trim().slice(0, streamLimits.contextChars);

export const boundTurns = (turns: readonly ContextTurn[]): readonly ContextTurn[] =>
  turns
    .map(({ user, assistant }) => ({ user: clip(user), assistant: clip(assistant) }))
    .filter(({ user, assistant }) => user && assistant)
    .slice(-streamLimits.contextTurns);

// Keeps each paired device's completed dialogue in memory, for at most idleMs
// after its most recent completed reply. One entry per pairing, attached to at
// most one session. Nothing is written to disk or logged beyond counts.
export const createConversationStore = ({
  provider = () => undefined,
  clock = hostClock,
  idleMs = streamLimits.idleMs,
  capacity = streamLimits.maxSessions,
  log = quietLog,
}: ConversationStoreOptions = {}) => {
  const entries = new Map<string, Entry>();
  let order = 0;
  let seenProvider = provider();

  const remove = (entry: Entry, reason: string) => {
    if (entries.get(entry.owner.deviceId) !== entry) return;
    entry.cancelExpiry?.();
    entries.delete(entry.owner.deviceId);
    entry.turns = [];
    log("v2-conversation-dropped", { reason });
  };

  const expired = (entry: Entry) => entry.deadline === undefined || clock.now() >= entry.deadline;

  const invalidate = (entry: Entry, reason: string) => {
    if (entry.holder === undefined) return remove(entry, reason);
    entry.invalid = true;
    entry.turns = [];
    entry.deadline = undefined;
  };

  // A provider, account or configuration change ends every conversation the
  // old one held, also when it later changes back. An entry opened before its
  // provider was verified holds nothing yet, so it waits for its first commit.
  const observeProvider = () => {
    const current = provider();
    if (current === seenProvider) return current;
    seenProvider = current;
    for (const entry of entries.values())
      if (entry.provider !== undefined && entry.provider !== current)
        invalidate(entry, "provider-changed");
    return current;
  };

  const evict = () => {
    const detached = [...entries.values()]
      .filter((entry) => entry.holder === undefined)
      .toSorted(
        (a, b) => (a.deadline ?? -Infinity) - (b.deadline ?? -Infinity) || a.order - b.order,
      );
    const oldest = detached[0];
    if (!oldest) return false;
    remove(oldest, "evicted");
    return true;
  };

  const freshReason = (
    entry: Entry | undefined,
    owner: ConversationOwner,
    reference: string | undefined,
    current: string | undefined,
  ): FreshReason | undefined => {
    if (reference === undefined) return "none";
    if (!entry || entry.id !== reference) return "unknown";
    if (entry.owner.credential !== owner.credential || entry.invalid) return "identity";
    if (current === undefined) return "provider-unverified";
    if (entry.provider !== current) return "identity";
    if (expired(entry)) return "expired";
    if (!entry.turns.length) return "empty";
    return undefined;
  };

  // Called once per accepted hello. A matching, unexpired reference continues its
  // conversation; anything else replaces the pairing's entry with a fresh one.
  const open = (owner: ConversationOwner, reference?: string): ConversationHandle | undefined => {
    const current = observeProvider();
    const previous = entries.get(owner.deviceId);
    const reason = freshReason(previous, owner, reference, current);
    const holder = Symbol("session");
    let entry: Entry;
    if (reason === undefined && previous) {
      previous.cancelExpiry?.();
      previous.cancelExpiry = undefined;
      previous.holder = holder;
      entry = previous;
      log("v2-conversation-resumed", { turns: entry.turns.length });
    } else {
      if (previous) remove(previous, "replaced");
      if (entries.size >= capacity && !evict()) return undefined;
      entry = {
        id: crypto.randomUUID(),
        owner,
        provider: current,
        order: ++order,
        turns: [],
        holder,
        invalid: false,
      };
      entries.set(owner.deviceId, entry);
      log("v2-conversation-fresh", { reason: reason ?? "none" });
    }
    const held = () => entries.get(owner.deviceId) === entry && entry.holder === holder;
    const resumed = reason === undefined;
    return {
      conversationId: entry.id,
      resumed,
      ...(reason === undefined ? {} : { freshReason: reason }),
      ...(resumed && current !== undefined
        ? { context: { provider: current, turns: entry.turns } }
        : {}),
      commit: (turns) => {
        const completed = boundTurns(turns);
        if (!held() || entry.invalid || !completed.length) return;
        const verified = provider();
        if (entry.provider === undefined && !entry.turns.length) entry.provider = verified;
        if (verified === undefined || verified !== entry.provider) {
          invalidate(entry, "provider-changed");
          return;
        }
        entry.turns = boundTurns([...entry.turns, ...completed]);
        entry.deadline = clock.now() + idleMs;
      },
      // The provider refused the restored record: forget it, and keep the
      // conversation for what follows.
      discard: () => {
        if (!held() || entry.invalid || !entry.turns.length) return;
        entry.turns = [];
        entry.deadline = undefined;
        log("v2-conversation-dropped", { reason: "restore-refused" });
      },
      detach: () => {
        if (!held()) return;
        entry.holder = undefined;
        if (entry.invalid || !entry.turns.length || expired(entry)) {
          remove(entry, entry.invalid ? "invalidated" : entry.turns.length ? "expired" : "empty");
          return;
        }
        entry.cancelExpiry = clock.schedule(entry.deadline! - clock.now(), () =>
          remove(entry, "expired"),
        );
      },
    };
  };

  // Ends the conversations of pairings that were removed or rotated. Without a
  // readable device list, every conversation ends.
  const keepPairings = (still: (owner: ConversationOwner) => boolean) => {
    for (const entry of entries.values())
      if (!still(entry.owner)) invalidate(entry, "pairing-changed");
  };

  const clear = (reason = "stopped") => {
    for (const entry of entries.values()) {
      entry.invalid = true;
      remove(entry, reason);
    }
  };

  return {
    open,
    observeProvider,
    keepPairings,
    clear,
    size: () => entries.size,
    detached: () => [...entries.values()].filter((entry) => entry.holder === undefined).length,
  };
};

export type ConversationStore = ReturnType<typeof createConversationStore>;
