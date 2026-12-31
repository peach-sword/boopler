import { readPrivateJson, writePrivateJson } from "../../shared/private-file.ts";
import {
  backendCompletion,
  emptyUsageLedger,
  estimateCost,
  liveUsage,
  loadUsageLedger,
  parsePriceTable,
  realtimeCompletion,
  recordUsage,
  sessionTerms,
  transcriptionCompletion,
  turnCompletion,
  usageSnapshot,
  withdrawLive,
  type BackendReport,
  type Completion,
  type CompletionState,
  type LedgerEntry,
  type PriceTable,
  type SessionTerms,
  type UsageLedger,
} from "../../shared/usage.ts";
import { usageFile, usageProfile, type SessionProvider } from "./usage-file.ts";
import { claimTrial, withUsageLock } from "./usage-lock.ts";
export * from "./usage-file.ts";
export type { BackendReport, CompletionState, LedgerEntry, SessionTerms };
import prices from "./prices.json" with { type: "json" };

// The rates of OpenAI's model and pricing pages for the models the official route uses, for
// question transcription and for a GPT-Live session's time with its shortest charge, read on the
// date the version names. Another model, or a response before effectiveFrom, gets an unknown estimate, never a guess.
const parsedPrices = parsePriceTable(prices);
if (!parsedPrices.ok) throw new Error(`the official price table is invalid: ${parsedPrices.error}`);
// A failure's system code, such as EACCES, which names no file or folder.
const errorCode = (error: unknown) => {
  const { code, name } = (error ?? {}) as { readonly code?: unknown; readonly name?: unknown };
  if (typeof code === "string" && /^[A-Z0-9_]{2,32}$/.test(code)) return code;
  return typeof name === "string" && /^[A-Za-z]{1,32}$/.test(name) ? name : "unclassified";
};

export const officialPrices: PriceTable = parsedPrices.value;

export type TranscriptionReport = {
  // The audio item's ID. Left out when the provider never named the committed item.
  readonly itemId?: string;
  readonly model: string;
  readonly state: CompletionState;
  // The event's usage object. Without one the cost is unknown.
  readonly usage?: unknown;
};

export type UsageSink = {
  // A Realtime response.done's response object. Only its ID, status and usage are kept.
  // The turn is the host's own opaque reference, never anything that was said.
  readonly response: (response: unknown, turn?: string) => void;
  // One question transcription, billed apart from the answer. A later report for
  // the same item settles an unknown one; a repeated report counts once.
  readonly transcription: (report: TranscriptionReport, turn?: string) => void;
  // A response the provider started but never reported as done, such as on a
  // dropped connection. It may still have been billed, so it's kept as unknown.
  // Without a provider ID, a request the connection lost before the provider
  // acknowledged it, the record gets a one-time local ID: no later report on
  // a closed connection can name it, so it can't be counted twice.
  readonly uncertain: (responseId?: string, turn?: string) => void;
  // A trial turn was charged: it counts toward the allowance, also if nothing reports a cost. open
  // says whether it may still ask OpenAI for something, or waits for a report.
  readonly charged: (turn: string, open?: () => boolean) => void;
};

// One GPT-Live session's record. Every report goes to the same record, whatever its order.
export type LiveRecord = {
  // The provider's own session ID. False when it belongs to another record, or isn't an ID.
  readonly bind: (session: string) => boolean;
  // A running total. An unreadable one changes nothing. An unpriced one has time at a price the
  // table doesn't have: the record keeps that for good, and no later total settles it.
  readonly progress: (usage: unknown) => "recorded" | "unpriced" | "unreadable";
  // The session is over. Without a readable, priced total its cost stays unknown.
  readonly finish: (state: CompletionState, usage?: unknown) => void;
  // It was never asked for, so there's nothing to pay.
  readonly withdraw: () => void;
  readonly entry: () => LedgerEntry | undefined;
};

export type LiveUsage = {
  // What a session costs from now on, or undefined when the price table can't say.
  readonly terms: (provider: SessionProvider, model: string) => SessionTerms | undefined;
  // What this much separately billed work costs from now on, or undefined when the table can't say.
  readonly price: (
    provider: SessionProvider,
    model: string,
    work: BackendReport,
  ) => bigint | undefined;
  // On the disk before anything is sent. One conversation has one session: undefined if it had
  // one, if admit says no, or if it can't be saved. admit runs once the ledger has everything that
  // any process saved for this profile, and nobody else can save until this record is.
  readonly begin: (
    start: {
      readonly provider: SessionProvider;
      readonly model: string;
      readonly conversation: string;
    },
    admit?: () => boolean,
  ) => Promise<LiveRecord | undefined>;
  // Work billed apart from the session, under one opaque ID: first without a report, which keeps
  // its cost unknown, then with it. A repeated report counts once.
  readonly backend: (
    work: BackendReport & {
      readonly provider: SessionProvider;
      readonly id: string;
      readonly model: string;
      readonly conversation: string;
      readonly state?: CompletionState;
    },
  ) => LedgerEntry | undefined;
  // A final total that came later, also after a restart, for the session's own ID or for its
  // conversation when the provider's answer to the start got lost. It keeps the session's time.
  readonly settle: (late: {
    readonly provider: SessionProvider;
    readonly conversation?: string;
    readonly session?: string;
    readonly usage: unknown;
  }) => boolean;
};

type Log = (event: string, fields: Record<string, string | number | boolean>) => void;

export type UsageStore = UsageSink & {
  readonly live: LiveUsage;
  readonly ledger: () => UsageLedger;
  // Whether this is an approved, capped trial, which has the profile's shared credit to itself.
  readonly trial: boolean;
  // Whether a charged trial turn is still open, so what it costs isn't on record yet.
  readonly pending: () => boolean;
  readonly flushed: () => Promise<void>;
  // False while the file can't be read or written, or once a report couldn't be kept: the totals
  // across starts are then unknown.
  readonly durable: () => boolean;
  // Saves what's open and gives the profile's trial back. Nothing new may start afterwards.
  readonly close: () => Promise<void>;
};

// Thirteen months and a margin: this month and the twelve before it.
export const retentionDays = 400;

const safeId = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/;

const reportOf = ({ seconds, priced }: { readonly seconds: number; readonly priced: boolean }) => ({
  seconds,
  ...(priced ? {} : { unpriced: true as const }),
});

type Change = (ledger: UsageLedger) => UsageLedger;

const readLedger = async (path: string) => {
  const snapshot = await readPrivateJson(path);
  return snapshot === undefined ? undefined : loadUsageLedger(snapshot);
};

// Records every reported response into the per-user usage file. Reading or
// writing it never stops a turn: a file it can't read stays untouched and
// usage is then kept in memory for this start only. Several stores may use one
// profile, also in other processes: each save adds its own changes to what the
// file has by then, so none loses another's charges. Trials share one credit, so
// only one may be open on a profile: a second one is refused, whatever its route.
export const openUsageStore = async ({
  profileDir,
  provider,
  model,
  log,
  now = () => new Date(),
  table = officialPrices,
  trial = false,
}: {
  readonly profileDir: string;
  readonly provider: string;
  readonly model: string;
  readonly log: Log;
  readonly now?: () => Date;
  readonly table?: PriceTable;
  // Whether this start is an approved, capped trial. Each record says so.
  readonly trial?: boolean;
}): Promise<UsageStore> => {
  // Before the file is read, so what this trial knows about the credit stays true.
  const claim = trial ? claimTrial(profileDir) : undefined;
  const path = usageFile(profileDir);
  const loaded = await readLedger(path).then(
    (found) => found ?? { ok: true as const, value: emptyUsageLedger() },
    (error: unknown) => ({
      ok: false as const,
      code: errorCode(error),
      error: error instanceof Error ? error.message : String(error),
    }),
  );
  const persistent = loaded.ok;
  // What the file had when it was last read or written, the changes it doesn't have yet, and both.
  let saved = loaded.ok ? loaded.value : emptyUsageLedger();
  let unsaved: readonly Change[] = [];
  let ledger = saved;
  if (!loaded.ok)
    log("usage-store-unreadable", {
      ...("code" in loaded ? { code: loaded.code } : { code: "invalid-snapshot" }),
      reason: loaded.error.slice(0, 200),
      kept: "memory",
    });
  let writing: Promise<unknown> = Promise.resolve();
  let written = true;
  let refused = false;
  let closed = false;
  let openTurns: readonly (() => boolean)[] = [];

  // Saves the open changes, in its turn. decide sees everything saved so far and may add changes,
  // which are saved in the same step. Gives undefined if the file can't be read or written: the
  // changes then wait for the next save.
  const save = <T>(decide?: () => T): Promise<T | undefined> => {
    const step = async () => {
      if (decide === undefined && unsaved.length === 0) return undefined;
      return withUsageLock(profileDir, async () => {
        const found = await readLedger(path);
        if (found?.ok === false) throw new Error(found.error);
        // A file somebody removed is written again with everything this store knows.
        saved = found?.value ?? saved;
        ledger = unsaved.reduce((from, change) => change(from), saved);
        const decided = decide?.();
        const [next, count] = [ledger, unsaved.length];
        if (count > 0) {
          await writePrivateJson(path, usageSnapshot(next));
          saved = next;
          unsaved = unsaved.slice(count);
          log("usage-saved", { entries: next.entries.size });
        }
        written = true;
        return decided;
      });
    };
    const saving = writing.then(async () => {
      if (!persistent) return undefined;
      return step().catch((error: unknown) => {
        written = false;
        log("usage-store-write-failed", {
          code: errorCode(error),
          reason: (error instanceof Error ? error.message : String(error)).slice(0, 200),
        });
        return undefined;
      });
    });
    writing = saving;
    return saving;
  };
  const change = (made: Change) => {
    ledger = made(ledger);
    if (persistent) unsaved = [...unsaved, made];
    void save();
  };

  const host = () => ({
    profile: usageProfile,
    provider,
    model,
    completedAt: now().toISOString(),
  });

  const entryOf = (id: Pick<Completion, "profile" | "provider" | "responseId">) =>
    [...ledger.entries.values()].find(
      (recorded) =>
        recorded.profile === id.profile &&
        recorded.provider === id.provider &&
        recorded.responseId === id.responseId,
    );

  const add = (reported: Completion, turn?: string) => {
    const completion = { ...reported, trial, ...(turn === undefined ? {} : { turn }) };
    const result = recordUsage(ledger, completion, table);
    if (result.outcome.kind === "rejected") refused = true;
    else
      change((from) => {
        const kept = recordUsage(from, completion, table);
        if (kept.outcome.kind === "rejected") refused = true;
        return kept.ledger;
      });
    const entry = entryOf(completion);
    log("usage-recorded", {
      outcome: result.outcome.kind,
      ...(result.outcome.kind === "rejected" ? { reason: result.outcome.reason } : {}),
      ...(completion.kind === undefined ? {} : { kind: completion.kind }),
      ...(turn === undefined ? {} : { turnRef: turn }),
      state: completion.state,
      usage:
        completion.usage === null &&
        completion.seconds === undefined &&
        completion.calls === undefined
          ? "missing"
          : "reported",
      estimate: entry?.estimate.kind ?? "none",
    });
    return entry;
  };

  const liveEntries = () => [...ledger.entries.values()].filter(({ kind }) => kind === "live");

  // Reports a session under its record's own identity. The time is the session's, not the report's.
  const session = (
    { profile, provider: owner, model: name, responseId, conversation }: LedgerEntry | Completion,
    report: Partial<Pick<Completion, "session" | "seconds" | "final" | "unpriced" | "state">>,
    completedAt = now().toISOString(),
  ) =>
    add({
      profile,
      provider: owner,
      model: name,
      responseId,
      completedAt,
      kind: "live",
      usage: null,
      state: "unknown",
      final: false,
      ...(conversation === undefined ? {} : { conversation }),
      ...report,
    });

  const live: LiveUsage = {
    terms: (owner, name) =>
      sessionTerms(table, { provider: owner, model: name, completedAt: now().toISOString() }),
    price: (owner, name, work) => {
      const estimate = estimateCost(
        backendCompletion(
          "price",
          { ...work, state: "completed" },
          { ...host(), provider: owner, model: name, conversation: "price" },
        ),
        table,
      );
      return estimate.kind === "known" && estimate.currency === "USD"
        ? BigInt(estimate.picoUnits)
        : undefined;
    },
    begin: async ({ provider: owner, model: name, conversation }, admit = () => true) => {
      if (!safeId.test(conversation) || !persistent || refused || closed) return undefined;
      const id = {
        profile: usageProfile,
        provider: owner,
        responseId: `live:${crypto.randomUUID()}`,
      };
      const withdraw = () => change((from) => withdrawLive(from, id));
      const opened = await save(() =>
        liveEntries().some((entry) => entry.conversation === conversation) || !admit()
          ? undefined
          : session({ ...host(), ...id, model: name, conversation } as Completion, {}),
      );
      if (opened === undefined) {
        // It was made but couldn't be saved, so nothing will be asked for.
        if (entryOf(id) !== undefined) withdraw();
        return undefined;
      }
      return {
        bind: (named) => {
          const taken = liveEntries().some(
            (entry) => entry.session === named && entry.responseId !== id.responseId,
          );
          const bound = entryOf(id)?.session;
          if (!safeId.test(named) || taken || (bound !== undefined && bound !== named))
            return false;
          session(opened, { session: named });
          return entryOf(id)?.session === named;
        },
        progress: (usage) => {
          const read = liveUsage(usage);
          if (read === undefined) return "unreadable";
          session(opened, reportOf(read));
          return read.priced ? "recorded" : "unpriced";
        },
        finish: (state, usage) => {
          const read = liveUsage(usage);
          session(opened, {
            state,
            ...(read && { ...reportOf(read), final: read.priced }),
          });
        },
        withdraw,
        entry: () => entryOf(id),
      };
    },
    backend: ({ provider: owner, id, model: name, conversation, state = "unknown", ...report }) =>
      add(
        backendCompletion(
          id,
          { ...report, state },
          { ...host(), provider: owner, model: name, conversation },
        ),
      ),
    settle: ({ provider: owner, conversation, session: named, usage }) => {
      const read = liveUsage(usage);
      const entry = liveEntries().find(
        (found) =>
          found.provider === owner &&
          (named !== undefined && found.session !== undefined
            ? found.session === named
            : conversation !== undefined && found.conversation === conversation),
      );
      if (read === undefined || entry === undefined) return false;
      if (named !== undefined && !safeId.test(named)) return false;
      const identified = named === undefined ? {} : { session: named };
      // Nobody saw it end, such as after a crash. It gets that state before its total.
      if (entry.state === "unknown")
        session(entry, { state: "incomplete", ...identified }, entry.completedAt);
      const settled = session(
        entry,
        { state: "incomplete", ...reportOf(read), final: read.priced, ...identified },
        entry.completedAt,
      );
      return settled?.final === true && settled.seconds === read.seconds;
    },
  };

  const cutoff = now().getTime() - retentionDays * 86_400_000;
  const recent: Change = ({ entries }) => ({
    entries: new Map([...entries].filter(([, entry]) => Date.parse(entry.completedAt) >= cutoff)),
  });
  const pruned = ledger.entries.size - recent(ledger).entries.size;
  if (pruned > 0) {
    log("usage-store-pruned", { entries: pruned, retentionDays });
    change(recent);
  }

  return {
    response: (response, turn) => void add(realtimeCompletion(response, host()), turn),
    transcription: (
      { itemId = `unacknowledged:${crypto.randomUUID()}`, model: transcriber, ...report },
      turn,
    ) => void add(transcriptionCompletion(itemId, report, { ...host(), model: transcriber }), turn),
    uncertain: (responseId = `unacknowledged:${crypto.randomUUID()}`, turn) => {
      if (!safeId.test(responseId)) {
        refused = true;
        return;
      }
      add({ ...host(), responseId, state: "unknown", usage: null }, turn);
    },
    charged: (turn, open) => {
      add(turnCompletion(turn, host()), turn);
      if (open !== undefined) openTurns = [...openTurns, open];
    },
    live,
    ledger: () => ledger,
    trial,
    pending: () => {
      openTurns = openTurns.filter((open) => open());
      return openTurns.length > 0;
    },
    flushed: async () => void (await writing),
    durable: () => persistent && written && !refused && !closed,
    close: async () => {
      closed = true;
      await writing;
      claim?.release();
    },
  };
};
