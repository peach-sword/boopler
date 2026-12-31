import { monthOf, type LedgerEntry, type UsageLedger } from "../../shared/usage.ts";
import {
  fixtureSessionProvider,
  fixtureUsageProvider,
  foreignWorkPrefix,
  liveSessionProvider,
  liveUsageProvider,
  type SessionProvider,
} from "./usage-file.ts";

// The owner's limit for everything Official spends in a calendar month, approved tests included, and
// the amount at which the desktop warns.
export const monthLimits = { limitUsd: 200, warningUsd: 150 } as const;

const usd = (amount: number) => BigInt(Math.round(amount * 1_000_000)) * 1_000_000n;

// What one conversation can spend at most.
const conversationPico = usd(10);
// The most a single request of any kind can cost, rounded up: a web search costs up to $0.07.
const unknownRequestPico = usd(0.15);
// A lost answer of the older question route, and anything else without a price.
const unknownPico = usd(1);

// OpenAI states no longest session, and its last report can be minutes old. So until a session's
// final total is known, all it was allowed to spend stays set aside, however it ended and however
// long ago. The same holds for work OpenAI started by itself.
const costAtMost = ({ estimate, kind, responseId, conflicts }: LedgerEntry): bigint => {
  const amount = estimate.kind === "known" ? estimate : estimate.atLeast;
  const reported = amount?.currency === "USD" ? BigInt(amount.picoUnits) : 0n;
  if (estimate.kind === "known" && estimate.currency === "USD" && conflicts === 0) return reported;
  if (kind === "live" || responseId.startsWith(`backend:${foreignWorkPrefix}`))
    return reported > conversationPico ? reported : conversationPico;
  return reported + (kind === "backend" && conflicts === 0 ? unknownRequestPico : unknownPico);
};

const routes = [
  [liveSessionProvider, liveUsageProvider],
  [fixtureSessionProvider, fixtureUsageProvider],
] as const;

// What a new conversation may spend, from the month's record as it is right now. A charge whose cost
// isn't known counts with the most it can be, so the month stays below its limit either way.
export const monthAllowance = (
  ledger: UsageLedger,
  {
    provider,
    now,
    timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone,
  }: { readonly provider: SessionProvider; readonly now: Date; readonly timeZone?: string },
): { readonly pico: bigint } | { readonly hold: "month-limit" } => {
  const route: readonly string[] = routes.find(([session]) => session === provider) ?? [];
  const month = monthOf(now.toISOString(), timeZone);
  const spent = [...ledger.entries.values()]
    .filter(
      ({ kind, provider: owner, completedAt }) =>
        kind !== "turn" && route.includes(owner) && monthOf(completedAt, timeZone) === month,
    )
    .reduce((sum, entry) => sum + costAtMost(entry), 0n);
  const left = usd(monthLimits.limitUsd) - spent;
  if (left <= 0n) return { hold: "month-limit" };
  return { pico: left < conversationPico ? left : conversationPico };
};
