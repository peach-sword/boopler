import type { LedgerEntry, UsageLedger } from "../../shared/usage.ts";
import {
  fixtureSessionProvider,
  fixtureUsageProvider,
  liveSessionProvider,
  liveUsageProvider,
  type UsageStore,
} from "./usage-store.ts";

// The owner's allowance for every Official trial round together: the credit, the short turns,
// and the questions the recorder may have OpenAI transcribe.
export const trialLimits = { creditUsd: "2.00", turns: 80, transcriptions: 7 } as const;

const creditPico = 2_000_000_000_000n;

// The most the next turn can add: everything the largest answer so far took in, one capped
// answer and one full question again, all at the uncached audio rate, plus a full-length answer,
// and for a recorded turn that question's transcription. In pico-dollars.
const questionTokens = 125n;
const answerTokens = 500n;
const inputAudioPico = 10_000_000n;
const outputAudioPico = 20_000_000n;
const transcriptionPico = 625_000_000n;

export type TrialStanding = {
  readonly spentPico: bigint;
  readonly unresolved: readonly LedgerEntry[];
  readonly transcriptions: number;
  readonly turns: number;
  readonly largestInput: number;
};

// A turn record bills nothing, so it never needs a cost.
export const needsReconciling = (entry: LedgerEntry) =>
  entry.kind !== "turn" &&
  (entry.estimate.kind === "unknown" || entry.estimate.currency !== "USD" || entry.conflicts > 0);

// The credit covers both of Official's routes together, Realtime answers and GPT-Live sessions.
const routes = [
  [liveUsageProvider, liveSessionProvider],
  [fixtureUsageProvider, fixtureSessionProvider],
] as const;

// A record without the trial field is from before it existed. It counts, since it may be a
// trial's; a turn outside a trial says so and doesn't.
export const trialEntries = (ledger: UsageLedger, provider: string) => {
  const providers: readonly string[] = routes.find((route) =>
    (route as readonly string[]).includes(provider),
  ) ?? [provider];
  return [...ledger.entries.values()].filter(
    (entry) => providers.includes(entry.provider) && entry.trial !== false,
  );
};

export const trialStanding = (entries: readonly LedgerEntry[]): TrialStanding => ({
  spentPico: entries.reduce(
    (sum, { estimate }) =>
      estimate.kind === "known" && estimate.currency === "USD"
        ? sum + BigInt(estimate.picoUnits)
        : sum,
    0n,
  ),
  unresolved: entries.filter(needsReconciling),
  transcriptions: entries.filter((entry) => entry.kind === "transcription").length,
  turns: new Set(entries.flatMap(({ turn }) => (turn === undefined ? [] : [turn]))).size,
  largestInput: entries.reduce(
    (most, { kind, usage }) => (kind === undefined ? Math.max(most, usage?.input ?? 0) : most),
    0,
  ),
});

// With early answers a turn may ask twice: a thrown away answer and the real one, and its question
// may be committed in two parts.
const askedAtMost = (early: boolean) => (early ? 2 : 1);

export const nextTurnPico = (standing: TrialStanding, recorded: boolean, early = false) =>
  BigInt(askedAtMost(early)) *
  ((BigInt(standing.largestInput) + questionTokens + answerTokens) * inputAudioPico +
    answerTokens * outputAudioPico +
    (recorded ? transcriptionPico : 0n));

export const leftPico = (standing: TrialStanding) => creditPico - standing.spentPico;

export type TrialHold =
  | "usage-unreconciled"
  | "transcription-limit"
  | "turn-total"
  | "credit-limit";

export const trialHold = (
  standing: TrialStanding,
  recorded: boolean,
  early = false,
): TrialHold | undefined => {
  if (standing.unresolved.length > 0) return "usage-unreconciled";
  if (recorded && standing.transcriptions + askedAtMost(early) > trialLimits.transcriptions)
    return "transcription-limit";
  if (standing.turns >= trialLimits.turns) return "turn-total";
  return nextTurnPico(standing, recorded, early) > leftPico(standing) ? "credit-limit" : undefined;
};

// What one more GPT-Live session of a trial may spend: its own cap, within what's left of the
// credit. While any earlier charge or a Realtime turn is open it may spend nothing, since what's
// left isn't known. The store has to be a trial's: only then does nobody else spend the credit.
export const liveAllowance = (
  store: Pick<UsageStore, "ledger" | "pending" | "trial">,
  provider: string,
  capPico: bigint,
): { readonly pico: bigint } | { readonly hold: TrialHold | "usage-pending" | "trial-only" } => {
  if (!store.trial) return { hold: "trial-only" };
  if (store.pending()) return { hold: "usage-pending" };
  const standing = trialStanding(trialEntries(store.ledger(), provider));
  if (standing.unresolved.length > 0) return { hold: "usage-unreconciled" };
  const left = leftPico(standing);
  const pico = capPico < left ? capPico : left;
  return pico > 0n ? { pico } : { hold: "credit-limit" };
};
