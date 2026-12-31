import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import {
  emptyUsageLedger,
  estimateCost,
  loadUsageLedger,
  monthlySummary,
  monthOf,
  normalizeRealtimeUsage,
  parsePriceTable,
  realtimeCompletion,
  reconcileByHand,
  recordUsage,
  transcriptionCompletion,
  turnCompletion,
  usageSnapshot,
  type Completion,
  type MonthlySummary,
  type PriceTable,
  type SummaryRequest,
  type Threshold,
  type UsageLedger,
} from "./usage.ts";

const provider = "openai-realtime";
const profile = "profile-a1";
const zone = "Europe/Zurich";
const model = "synthetic-voice-1";
const transcriptSentinel = "Synthetic transcript: water the plants";
const audioSentinel = "U3ludGhldGljQXVkaW9EZWx0YQ==";

const rawPrices = {
  version: "synthetic-2026-12-a",
  entries: [
    {
      provider,
      model,
      effectiveFrom: "2026-01-01T00:00:00Z",
      currency: "USD",
      unit: "per-million-tokens",
      rates: {
        inputText: "2",
        cachedInputText: "0.5",
        inputAudio: "10",
        cachedInputAudio: "1",
        outputText: "8",
        outputAudio: "20",
      },
    },
    {
      provider,
      model,
      effectiveFrom: "2026-12-15T00:00:00+00:00",
      currency: "USD",
      unit: "per-million-tokens",
      rates: {
        inputText: "3",
        cachedInputText: "0.75",
        inputAudio: "12",
        cachedInputAudio: "1.5",
        outputText: "9",
        outputAudio: "24",
      },
    },
    {
      provider,
      model: "synthetic-text-only",
      effectiveFrom: "2026-01-01T00:00:00Z",
      currency: "USD",
      unit: "per-million-tokens",
      rates: { inputText: "1", cachedInputText: "0.25", outputText: "4" },
    },
    {
      provider,
      model: "synthetic-per-minute",
      effectiveFrom: "2026-01-01T00:00:00Z",
      currency: "USD",
      unit: "per-minute",
      rates: { inputAudio: "0.06" },
    },
    {
      provider,
      model: "synthetic-transcribe",
      effectiveFrom: "2026-01-01T00:00:00Z",
      currency: "USD",
      unit: "per-million-tokens",
      rates: { inputText: "1", inputAudio: "3", outputText: "5" },
    },
  ],
};

const parsedPrices = parsePriceTable(rawPrices);
if (!parsedPrices.ok) throw new Error(`synthetic price table: ${parsedPrices.error}`);
const prices: PriceTable = parsedPrices.value;

type Modalities = { text?: number; audio?: number; image?: number };

const realtimeUsage = (
  input: number,
  inputParts: Modalities,
  cached: number | undefined,
  cachedParts: Modalities | undefined,
  output: number,
  outputParts: Modalities,
) => ({
  total_tokens: input + output,
  input_tokens: input,
  output_tokens: output,
  input_token_details: {
    text_tokens: inputParts.text,
    audio_tokens: inputParts.audio,
    image_tokens: inputParts.image,
    ...(cached === undefined ? {} : { cached_tokens: cached }),
    ...(cachedParts === undefined
      ? {}
      : {
          cached_tokens_details: {
            text_tokens: cachedParts.text,
            audio_tokens: cachedParts.audio,
            image_tokens: cachedParts.image,
          },
        }),
  },
  output_token_details: { text_tokens: outputParts.text, audio_tokens: outputParts.audio },
});

const mixedUsage = realtimeUsage(
  1000,
  { text: 400, audio: 600, image: 0 },
  300,
  { text: 100, audio: 200, image: 0 },
  500,
  { text: 100, audio: 400 },
);

const audioTokens = (input: number, output: number) => ({
  type: "tokens",
  input_tokens: input,
  output_tokens: output,
  total_tokens: input + output,
  input_token_details: { audio_tokens: input - 2, text_tokens: 2 },
});

const responseDone = (id: string, status: string, usage?: unknown) => ({
  id,
  object: "realtime.response",
  status,
  output: [
    {
      type: "message",
      content: [{ type: "output_audio", transcript: transcriptSentinel, audio: audioSentinel }],
    },
  ],
  ...(usage === undefined ? {} : { usage }),
});

const completion = (
  id: string,
  status: string,
  usage: unknown,
  completedAt: string,
  overrides: Partial<Pick<Completion, "profile" | "provider" | "model">> = {},
): Completion =>
  realtimeCompletion(responseDone(id, status, usage), {
    profile,
    provider,
    model,
    completedAt,
    ...overrides,
  });

const feed = (ledger: UsageLedger, ...completions: readonly Completion[]) =>
  completions.reduce(
    (state, next) => {
      const result = recordUsage(state.ledger, next, prices);
      return { ledger: result.ledger, outcomes: [...state.outcomes, result.outcome.kind] };
    },
    { ledger, outcomes: [] as string[] },
  );

const summarize = (ledger: UsageLedger, request: Partial<SummaryRequest> = {}): MonthlySummary => {
  const result = monthlySummary(ledger, {
    profile,
    provider,
    month: "2026-12",
    timeZone: zone,
    ...request,
  });
  if (!result.ok) throw new Error(`summary refused: ${result.error}`);
  return result.value;
};

const knownAmount = (summary: MonthlySummary, currency = "USD") =>
  summary.cost.known.find((item) => item.currency === currency)?.amount;

const costReason = (c: Completion, table: PriceTable | null = prices) => {
  const estimate = estimateCost(c, table ?? undefined);
  return estimate.kind === "unknown" ? estimate.reason : `known ${estimate.picoUnits}`;
};

const rejection = (c: Completion) => {
  const result = recordUsage(emptyUsageLedger(), c, prices);
  return result.outcome.kind === "rejected" ? result.outcome.reason : "accepted";
};

const warningState = (ledger: UsageLedger, threshold?: Threshold) =>
  summarize(ledger, threshold === undefined ? {} : { threshold }).warning.state;

type Expect = (label: string, condition: boolean) => void;
type Scenario = {
  readonly name: string;
  readonly covers: string;
  readonly run: (expect: Expect) => void;
};

const same = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right);

const scenarios: readonly Scenario[] = [
  {
    name: "cached-and-uncached-modalities",
    covers: "cached and uncached input, text/audio breakdown, output, hand-calculated estimate",
    run: (expect) => {
      const usage = normalizeRealtimeUsage(mixedUsage);
      expect(
        "normalized counts",
        same(usage, {
          input: 1000,
          cachedInput: 300,
          uncachedInput: 700,
          inputText: 400,
          inputAudio: 600,
          inputImage: 0,
          cachedInputText: 100,
          cachedInputAudio: 200,
          cachedInputImage: 0,
          output: 500,
          outputText: 100,
          outputAudio: 400,
          issues: [],
        }),
      );
      const { ledger, outcomes } = feed(
        emptyUsageLedger(),
        completion("resp_mixed", "completed", mixedUsage, "2026-12-10T10:00:00Z"),
      );
      expect("added", same(outcomes, ["added"]));
      const summary = summarize(ledger);
      expect(
        "300 uncached text x 2 + 100 cached text x 0.5 + 400 uncached audio x 10 + 200 cached audio x 1 + 100 text out x 8 + 400 audio out x 20 = 13650 per million",
        knownAmount(summary) === "0.013650",
      );
      expect(
        "cached input counted inside input, not on top",
        summary.tokens.input.known === 1000 &&
          summary.tokens.cachedInput.known === 300 &&
          summary.tokens.uncachedInput.known === 700,
      );
      expect(
        "pricing version retained",
        same(summary.cost.pricingVersions, ["synthetic-2026-12-a"]),
      );
      expect("no unknown cost", summary.cost.unknownResponses === 0);
    },
  },
  {
    name: "cancelled-and-incomplete-with-usage",
    covers: "a cancelled or incomplete response with a final usage report still counts",
    run: (expect) => {
      const small = realtimeUsage(
        200,
        { text: 200, audio: 0, image: 0 },
        0,
        { text: 0, audio: 0, image: 0 },
        30,
        { text: 0, audio: 30 },
      );
      const { ledger } = feed(
        emptyUsageLedger(),
        completion("resp_cancel", "cancelled", small, "2026-12-11T08:00:00Z"),
        completion("resp_incomplete", "incomplete", small, "2026-12-11T08:01:00Z"),
      );
      const summary = summarize(ledger);
      expect(
        "states kept apart",
        summary.states.cancelled === 1 && summary.states.incomplete === 1,
      );
      expect(
        "both counted",
        summary.tokens.input.known === 400 && summary.tokens.output.known === 60,
      );
      expect(
        "2 x (200 text x 2 + 30 audio out x 20) = 2000 per million",
        knownAmount(summary) === "0.002000",
      );
    },
  },
  {
    name: "missing-report",
    covers: "a response without usage stays unknown, never zero",
    run: (expect) => {
      const missing = completion("resp_missing", "completed", undefined, "2026-12-12T09:00:00Z");
      expect("usage is null", missing.usage === null);
      const { ledger } = feed(emptyUsageLedger(), missing);
      const summary = summarize(ledger, { threshold: { amount: "1", currency: "USD" } });
      expect("missing counted", summary.missingUsage === 1 && summary.responses === 1);
      expect(
        "tokens unknown, not zero",
        summary.tokens.input.unknownResponses === 1 && summary.tokens.output.unknownResponses === 1,
      );
      expect(
        "no known cost",
        summary.cost.known.length === 0 && summary.cost.unknownReasons["usage-missing"] === 1,
      );
      expect("warning incomplete", summary.warning.state === "incomplete");
      const partial = normalizeRealtimeUsage({ output_tokens: 5 });
      expect(
        "partial report flags missing input",
        partial?.input === null && partial.issues.includes("input-missing"),
      );
    },
  },
  {
    name: "conflicting-breakdowns",
    covers: "inconsistent counts stay explicit and make the estimate unknown",
    run: (expect) => {
      const modalityConflict = normalizeRealtimeUsage(
        realtimeUsage(100, { text: 80, audio: 40, image: 0 }, 0, undefined, 10, {
          text: 10,
          audio: 0,
        }),
      );
      expect(
        "modality conflict flagged",
        modalityConflict?.issues.includes("input-breakdown-conflict") === true,
      );
      expect(
        "conflicting modalities not used",
        modalityConflict?.inputText === null && modalityConflict.input === 100,
      );
      const cachedOver = normalizeRealtimeUsage(
        realtimeUsage(100, { text: 100, audio: 0, image: 0 }, 150, undefined, 0, {}),
      );
      expect(
        "cached above input flagged",
        cachedOver?.issues.includes("cached-exceeds-input") === true &&
          cachedOver.cachedInput === null,
      );
      const cachedUnattributed = normalizeRealtimeUsage(
        realtimeUsage(100, { text: 100, audio: 0, image: 0 }, 50, undefined, 0, {}),
      );
      expect(
        "cached without modality split flagged",
        cachedUnattributed?.issues.includes("cached-breakdown-missing") === true &&
          cachedUnattributed.cachedInputText === null,
      );
      const totalOff = normalizeRealtimeUsage({ ...mixedUsage, total_tokens: 1 });
      expect("total mismatch flagged", totalOff?.issues.includes("total-conflict") === true);
      const negative = normalizeRealtimeUsage({ ...mixedUsage, input_tokens: -3 });
      expect(
        "negative count invalid, not zero",
        negative?.input === null && negative.issues.includes("input-invalid"),
      );
      const { ledger } = feed(
        emptyUsageLedger(),
        realtimeCompletion(
          responseDone(
            "resp_conflict",
            "completed",
            realtimeUsage(100, { text: 80, audio: 40, image: 0 }, 0, undefined, 10, {
              text: 10,
              audio: 0,
            }),
          ),
          { profile, provider, model, completedAt: "2026-12-13T09:00:00Z" },
        ),
        realtimeCompletion(
          responseDone(
            "resp_cached_over",
            "completed",
            realtimeUsage(100, { text: 100, audio: 0, image: 0 }, 150, undefined, 0, {}),
          ),
          { profile, provider, model, completedAt: "2026-12-13T09:01:00Z" },
        ),
        realtimeCompletion(
          responseDone(
            "resp_cached_split",
            "completed",
            realtimeUsage(100, { text: 100, audio: 0, image: 0 }, 50, undefined, 0, {}),
          ),
          { profile, provider, model, completedAt: "2026-12-13T09:02:00Z" },
        ),
      );
      const summary = summarize(ledger);
      expect(
        "unknown reasons",
        same(summary.cost.unknownReasons, {
          "usage-inconsistent": 2,
          "cached-breakdown": 1,
        }),
      );
      expect(
        "known input total kept",
        summary.tokens.input.known === 300 && summary.tokens.inputText.unknownResponses === 1,
      );
      expect("issues counted", summary.withIssues === 3);
      const zeroConflict = realtimeUsage(0, { text: 10, audio: 0, image: 0 }, 2, undefined, 0, {
        text: 10,
        audio: 0,
      });
      const zeroLedger = feed(
        emptyUsageLedger(),
        completion("resp_zero_conflict", "completed", zeroConflict, "2026-12-13T09:03:00Z"),
      ).ledger;
      const zeroSummary = summarize(zeroLedger, { threshold: { amount: "1", currency: "USD" } });
      expect(
        "zero totals with positive parts are unknown, not a known zero",
        zeroSummary.cost.known.length === 0 &&
          zeroSummary.cost.unknownReasons["usage-inconsistent"] === 1 &&
          zeroSummary.warning.state === "incomplete",
      );
    },
  },
  {
    name: "zero-usage-reported",
    covers: "explicit zero usage is a known zero, not unknown",
    run: (expect) => {
      const zero = realtimeUsage(
        0,
        { text: 0, audio: 0, image: 0 },
        0,
        { text: 0, audio: 0, image: 0 },
        0,
        { text: 0, audio: 0 },
      );
      const { ledger } = feed(
        emptyUsageLedger(),
        completion("resp_zero", "cancelled", zero, "2026-12-14T07:00:00Z"),
      );
      const summary = summarize(ledger);
      expect(
        "known zero cost",
        knownAmount(summary) === "0.000000" && summary.cost.unknownResponses === 0,
      );
      expect(
        "known zero tokens",
        summary.tokens.input.known === 0 && summary.tokens.input.unknownResponses === 0,
      );
    },
  },
  {
    name: "repeated-completions",
    covers: "repeated completion records count once; a differing repeat is a recorded conflict",
    run: (expect) => {
      const first = completion("resp_repeat", "completed", mixedUsage, "2026-12-10T10:00:00Z");
      const changed = completion(
        "resp_repeat",
        "completed",
        { ...mixedUsage, output_tokens: 900 },
        "2026-12-10T10:00:05Z",
      );
      const blank = completion("resp_repeat", "unknown", undefined, "2026-12-10T10:00:09Z");
      const { ledger, outcomes } = feed(emptyUsageLedger(), first, first, changed, blank);
      expect("outcomes", same(outcomes, ["added", "duplicate", "conflict", "duplicate"]));
      const summary = summarize(ledger);
      expect("counted once", summary.responses === 1 && summary.tokens.input.known === 1000);
      expect("first report kept", knownAmount(summary) === "0.013650");
      expect("repeats recorded", summary.repeatsIgnored === 3 && summary.conflictsIgnored === 1);
    },
  },
  {
    name: "late-reconciliation",
    covers:
      "an uncertain record is replaced once by a later terminal report, without double counting",
    run: (expect) => {
      const uncertain: Completion = {
        profile,
        provider,
        model,
        responseId: "resp_late",
        completedAt: "2026-12-16T12:00:30+01:00",
        state: "unknown",
        usage: null,
      };
      const late = completion("resp_late", "cancelled", mixedUsage, "2026-12-16T11:00:40Z");
      const { ledger, outcomes } = feed(emptyUsageLedger(), uncertain, late, late);
      expect("outcomes", same(outcomes, ["added", "reconciled", "duplicate"]));
      const summary = summarize(ledger);
      expect(
        "one response, now known",
        summary.responses === 1 && summary.missingUsage === 0 && summary.reconciled === 1,
      );
      expect("terminal state kept", summary.states.cancelled === 1 && summary.states.unknown === 0);
      expect(
        "second price version after 15 Dec: 300x3 + 100x0.75 + 400x12 + 200x1.5 + 100x9 + 400x24 = 16575 per million",
        knownAmount(summary) === "0.016575",
      );
      expect("tokens once", summary.tokens.output.known === 500);
    },
  },
  {
    name: "unknown-cost-categories",
    covers:
      "unpriced model, missing rate category, unsupported unit and no table give unknown cost",
    run: (expect) => {
      const at = "2026-12-10T10:00:00Z";
      const textOnly = realtimeUsage(10, { text: 10, audio: 0, image: 0 }, 0, undefined, 4, {
        text: 4,
        audio: 0,
      });
      expect(
        "unlisted model",
        costReason(
          completion("r1", "completed", mixedUsage, at, { model: "synthetic-unlisted" }),
        ) === "unknown-model",
      );
      expect(
        "model match is exact",
        costReason(
          completion("r2", "completed", mixedUsage, at, { model: "Synthetic-Voice-1" }),
        ) === "unknown-model",
      );
      expect(
        "audio on a text-only price",
        costReason(
          completion("r3", "completed", mixedUsage, at, { model: "synthetic-text-only" }),
        ) === "rate-missing:inputAudio",
      );
      expect(
        "text on the text-only price: 10x1 + 4x4 = 26 per million",
        costReason(
          completion("r4", "completed", textOnly, at, { model: "synthetic-text-only" }),
        ) === "known 26000000",
      );
      expect(
        "unsupported unit",
        costReason(
          completion("r5", "completed", mixedUsage, at, { model: "synthetic-per-minute" }),
        ) === "unsupported-unit",
      );
      expect(
        "no price table",
        costReason(completion("r6", "completed", mixedUsage, at), null) === "no-price-table",
      );
      const image = realtimeUsage(10, { text: 0, audio: 0, image: 10 }, 0, undefined, 0, {});
      expect(
        "image input has no rate",
        costReason(completion("r7", "completed", image, at)) === "rate-missing:inputImage",
      );
      const { ledger } = feed(
        emptyUsageLedger(),
        completion("r8", "completed", mixedUsage, at),
        completion("r9", "completed", mixedUsage, at, { model: "synthetic-unlisted" }),
      );
      const summary = summarize(ledger);
      expect(
        "known subtotal separate from unknown",
        knownAmount(summary) === "0.013650" && summary.cost.unknownResponses === 1,
      );
    },
  },
  {
    name: "price-effective-dates",
    covers: "exact provider/model price chosen by effective date",
    run: (expect) => {
      const picos = (completedAt: string) => {
        const estimate = estimateCost(
          completion("r", "completed", mixedUsage, completedAt),
          prices,
        );
        return estimate.kind === "known"
          ? `${estimate.picoUnits} from ${estimate.priceEffectiveFrom}`
          : estimate.reason;
      };
      expect(
        "last instant of the first rates",
        picos("2026-12-14T23:59:59.999Z") === "13650000000 from 2026-01-01T00:00:00Z",
      );
      expect(
        "first instant of the second rates",
        picos("2026-12-15T01:00:00+01:00") === "16575000000 from 2026-12-15T00:00:00+00:00",
      );
      expect("before any rate", picos("2025-12-31T23:59:59Z") === "unknown-model");
      expect(
        "other provider never matches",
        estimateCost(
          completion("r", "completed", mixedUsage, "2026-12-20T00:00:00Z", {
            provider: "synthetic-other",
          }),
          prices,
        ).kind === "unknown",
      );
    },
  },
  {
    name: "profile-provider-isolation",
    covers: "separate totals and deduplication per profile and provider",
    run: (expect) => {
      const at = "2026-12-10T10:00:00Z";
      const { ledger, outcomes } = feed(
        emptyUsageLedger(),
        completion("resp_shared", "completed", mixedUsage, at),
        completion("resp_shared", "completed", mixedUsage, at, { profile: "profile-b2" }),
        completion("resp_shared", "completed", mixedUsage, at, { provider: "synthetic-other" }),
      );
      expect(
        "same response ID in other buckets is new",
        same(outcomes, ["added", "added", "added"]),
      );
      const a = summarize(ledger);
      const b = summarize(ledger, { profile: "profile-b2" });
      const other = summarize(ledger, { provider: "synthetic-other" });
      expect(
        "each bucket counts its own",
        a.responses === 1 && b.responses === 1 && other.responses === 1,
      );
      expect(
        "other provider priced separately",
        other.cost.unknownReasons["unknown-model"] === 1 && knownAmount(a) === "0.013650",
      );
      const empty = summarize(ledger, { profile: "profile-c3" });
      expect("unused profile empty", empty.responses === 0 && empty.cost.known.length === 0);
    },
  },
  {
    name: "snapshot-reload",
    covers: "serialized snapshot reload keeps totals and deduplication history",
    run: (expect) => {
      const uncertain: Completion = {
        profile,
        provider,
        model,
        responseId: "resp_pending",
        completedAt: "2026-12-12T10:00:00Z",
        state: "unknown",
        usage: null,
      };
      const before = feed(
        emptyUsageLedger(),
        completion("resp_one", "completed", mixedUsage, "2026-12-10T10:00:00Z"),
        completion("resp_one", "completed", mixedUsage, "2026-12-10T10:00:00Z"),
        uncertain,
      ).ledger;
      const text = JSON.stringify(usageSnapshot(before));
      const loaded = loadUsageLedger(JSON.parse(text));
      expect("loads", loaded.ok);
      if (!loaded.ok) return;
      expect("same summary", same(summarize(before), summarize(loaded.value)));
      expect("snapshot round trip is stable", JSON.stringify(usageSnapshot(loaded.value)) === text);
      const after = feed(
        loaded.value,
        completion("resp_one", "completed", mixedUsage, "2026-12-10T10:00:00Z"),
        completion("resp_pending", "completed", mixedUsage, "2026-12-12T10:00:02Z"),
      );
      expect(
        "duplicate after reload, then reconciled",
        same(after.outcomes, ["duplicate", "reconciled"]),
      );
      const summary = summarize(after.ledger);
      expect(
        "totals after reload",
        summary.responses === 2 &&
          summary.tokens.input.known === 2000 &&
          summary.repeatsIgnored === 2,
      );
      const padded = {
        ...completion("resp_padded", "completed", mixedUsage, "2026-12-10T10:00:00Z"),
        transcript: transcriptSentinel,
      } as Completion;
      const withExtra = {
        ...padded,
        usage: { ...padded.usage!, transcript: transcriptSentinel } as Completion["usage"],
      };
      const paddedText = JSON.stringify(usageSnapshot(feed(emptyUsageLedger(), withExtra).ledger));
      expect("extra record fields are not stored", !paddedText.includes(transcriptSentinel));
      const injected = JSON.parse(text) as { entries: Record<string, unknown>[] };
      const smuggled = loadUsageLedger({
        ...injected,
        entries: injected.entries.map((entry) => ({
          ...entry,
          note: transcriptSentinel,
          usage:
            entry.usage === null ? null : { ...(entry.usage as object), note: transcriptSentinel },
          estimate: { ...(entry.estimate as object), note: transcriptSentinel },
        })),
      });
      expect(
        "extra snapshot fields are dropped on load",
        smuggled.ok && !JSON.stringify(usageSnapshot(smuggled.value)).includes(transcriptSentinel),
      );
      expect(
        "snapshot holds no transcript or audio",
        !text.includes(transcriptSentinel) &&
          !text.includes(audioSentinel) &&
          !text.includes("transcript"),
      );
    },
  },
  {
    name: "month-rollover",
    covers: "calendar month in the selected IANA time zone, each side of the boundary",
    run: (expect) => {
      expect(
        "Zurich last instant of December",
        monthOf("2026-12-31T22:59:59.999Z", zone) === "2026-12",
      );
      expect(
        "Zurich first instant of January",
        monthOf("2026-12-31T23:00:00Z", zone) === "2027-01",
      );
      expect("same instant in UTC", monthOf("2026-12-31T23:00:00Z", "UTC") === "2026-12");
      expect(
        "summer offset in Zurich",
        monthOf("2026-06-30T21:59:59Z", zone) === "2026-06" &&
          monthOf("2026-06-30T22:00:00Z", zone) === "2026-07",
      );
      const { ledger } = feed(
        emptyUsageLedger(),
        completion("resp_dec", "completed", mixedUsage, "2026-12-31T22:59:59Z"),
        completion("resp_jan", "completed", mixedUsage, "2026-12-31T23:00:00Z"),
      );
      const december = summarize(ledger);
      const january = summarize(ledger, { month: "2027-01" });
      const utcDecember = summarize(ledger, { timeZone: "UTC" });
      expect("one each side", december.responses === 1 && january.responses === 1);
      expect("time zone moves the boundary", utcDecember.responses === 2);
    },
  },
  {
    name: "invalid-input",
    covers: "invalid identity, time, zone, month, threshold, price table and snapshot are refused",
    run: (expect) => {
      const at = "2026-12-10T10:00:00Z";
      expect(
        "account name as profile",
        rejection(completion("r", "completed", mixedUsage, at, { profile: "ada@example.com" })) ===
          "invalid-profile",
      );
      expect(
        "missing response ID",
        rejection(
          realtimeCompletion(
            { status: "completed", usage: mixedUsage },
            { profile, provider, model, completedAt: at },
          ),
        ) === "invalid-response-id",
      );
      expect(
        "date without time",
        rejection(completion("r", "completed", mixedUsage, "2026-12-10")) ===
          "invalid-completed-at",
      );
      expect(
        "impossible instant",
        rejection(completion("r", "completed", mixedUsage, "2026-13-40T10:00:00Z")) ===
          "invalid-completed-at",
      );
      expect(
        "day past the month's end",
        rejection(completion("r", "completed", mixedUsage, "2026-02-29T10:00:00Z")) ===
          "invalid-completed-at",
      );
      expect(
        "in-progress or unknown status is not terminal",
        completion("r", "in_progress", mixedUsage, at).state === "unknown" &&
          completion("r", "constructor", mixedUsage, at).state === "unknown",
      );
      expect(
        "bad state",
        rejection({ ...completion("r", "completed", mixedUsage, at), state: "done" as never }) ===
          "invalid-state",
      );
      const refused = (request: Partial<SummaryRequest>) =>
        !monthlySummary(emptyUsageLedger(), {
          profile,
          provider,
          month: "2026-12",
          timeZone: zone,
          ...request,
        }).ok;
      expect("unknown zone", refused({ timeZone: "Mars/Olympus_Mons" }));
      expect(
        "fixed UTC offsets are not IANA zones",
        refused({ timeZone: "+01:00" }) && refused({ timeZone: "-0500" }),
      );
      expect("bad month", refused({ month: "2026-13" }));
      expect(
        "bad threshold",
        refused({ threshold: { amount: "-1", currency: "USD" } }) &&
          refused({ threshold: { amount: "5", currency: "usd" } }),
      );
      expect(
        "rate as float refused",
        !parsePriceTable({
          version: "x",
          entries: [{ ...rawPrices.entries[0], rates: { inputText: 0.5 } }],
        }).ok,
      );
      expect(
        "unknown rate category refused",
        !parsePriceTable({
          version: "x",
          entries: [{ ...rawPrices.entries[0], rates: { transcription: "1" } }],
        }).ok,
      );
      expect(
        "too many decimals refused",
        !parsePriceTable({
          version: "x",
          entries: [{ ...rawPrices.entries[0], rates: { inputText: "0.0000001" } }],
        }).ok,
      );
      expect(
        "ambiguous entries refused",
        !parsePriceTable({ version: "x", entries: [rawPrices.entries[0], rawPrices.entries[0]] })
          .ok,
      );
      expect("missing version refused", !parsePriceTable({ entries: [] }).ok);
      const good = usageSnapshot(
        feed(emptyUsageLedger(), completion("r", "completed", mixedUsage, at)).ledger,
      );
      const tamper = (change: (entry: Record<string, unknown>) => Record<string, unknown>) =>
        !loadUsageLedger({ ...good, entries: good.entries.map((entry) => change({ ...entry })) })
          .ok;
      expect("snapshot version", !loadUsageLedger({ ...good, version: 2 }).ok);
      expect("snapshot format", !loadUsageLedger({ ...good, format: "other" }).ok);
      expect(
        "snapshot negative count",
        tamper((entry) => ({ ...entry, usage: { ...(entry.usage as object), input: -1 } })),
      );
      expect(
        "snapshot bad amount",
        tamper((entry) => ({
          ...entry,
          estimate: { ...(entry.estimate as object), picoUnits: "1.5" },
        })),
      );
      expect(
        "snapshot missing model",
        tamper(({ model: _model, ...entry }) => entry),
      );
      expect(
        "snapshot repeated identity",
        !loadUsageLedger({ ...good, entries: [...good.entries, ...good.entries] }).ok,
      );
      expect(
        "snapshot cached part above its modality",
        tamper((entry) => ({
          ...entry,
          usage: { ...(entry.usage as object), cachedInputText: 500, cachedInputAudio: -200 },
        })) &&
          tamper((entry) => ({
            ...entry,
            usage: {
              ...(entry.usage as object),
              inputText: 100,
              inputAudio: 900,
              cachedInputText: 300,
              cachedInputAudio: 0,
            },
          })),
      );
      expect(
        "snapshot unknown issue code",
        tamper((entry) => ({
          ...entry,
          usage: { ...(entry.usage as object), issues: ["made-up"] },
        })),
      );
      expect(
        "snapshot unknown cost reason",
        tamper((entry) => ({
          ...entry,
          estimate: { kind: "unknown", reason: "made-up", pricingVersion: null },
        })),
      );
      const inconsistentTyped: Completion = {
        profile,
        provider,
        model,
        responseId: "resp_typed",
        completedAt: at,
        state: "completed",
        usage: {
          input: 10,
          cachedInput: 0,
          uncachedInput: 10,
          inputText: 10,
          inputAudio: 0,
          inputImage: 0,
          cachedInputText: 30,
          cachedInputAudio: 0,
          cachedInputImage: 0,
          output: 0,
          outputText: 0,
          outputAudio: 0,
          issues: [],
        },
      };
      expect(
        "typed record with cached above its total is refused, no negative estimate",
        rejection(inconsistentTyped) === "invalid-usage-cached-breakdown",
      );
      expect(
        "typed record with a wrong uncached count is refused",
        rejection({
          ...inconsistentTyped,
          usage: { ...inconsistentTyped.usage!, cachedInputText: 0, uncachedInput: 7 },
        }) === "invalid-usage-uncached",
      );
    },
  },
  {
    name: "soft-warning",
    covers: "disabled, below, crossed and incomplete-cost warning states",
    run: (expect) => {
      const at = "2026-12-10T10:00:00Z";
      const known = feed(
        emptyUsageLedger(),
        completion("resp_w1", "completed", mixedUsage, at),
      ).ledger;
      const withUnknown = feed(known, completion("resp_w2", "completed", undefined, at)).ledger;
      expect("disabled without threshold", warningState(known) === "disabled");
      expect("below", warningState(known, { amount: "0.02", currency: "USD" }) === "below");
      expect(
        "crossed at exactly the threshold",
        warningState(known, { amount: "0.01365", currency: "USD" }) === "crossed",
      );
      expect(
        "crossed above",
        warningState(known, { amount: "0.01", currency: "USD" }) === "crossed",
      );
      expect(
        "incomplete when unknown cost could cross",
        warningState(withUnknown, { amount: "0.02", currency: "USD" }) === "incomplete",
      );
      expect(
        "crossed although some cost is unknown",
        warningState(withUnknown, { amount: "0.01", currency: "USD" }) === "crossed",
      );
      expect(
        "other currency is incomplete",
        warningState(known, { amount: "1", currency: "CHF" }) === "incomplete",
      );
    },
  },
  {
    name: "input-transcription",
    covers:
      "transcription billed by token or by duration, once per item, apart from the responses; unknown, late and repeated reports; the reload of an older file",
    run: (expect) => {
      const at = "2026-12-20T10:00:00Z";
      const heard = (id: string, usage: unknown, transcriber = "synthetic-transcribe") => ({
        ...transcriptionCompletion(
          id,
          { state: "completed", usage },
          { profile, provider, model: transcriber, completedAt: at },
        ),
        turn: "connection-1/4",
        trial: true,
      });
      expect(
        "2 text x 1 + 40 audio x 3 + 10 text out x 5 = 172 per million",
        costReason(heard("item_1", audioTokens(42, 10))) === `known ${172n * 1_000_000n}`,
      );
      expect(
        "3.5 s at 0.06 a minute = 0.0035",
        costReason(heard("item_2", { type: "duration", seconds: 3.5 }, "synthetic-per-minute")) ===
          "known 3500000000",
      );
      expect(
        "a duration needs a per-minute price, and tokens a per-token one",
        costReason(heard("item_3", { type: "duration", seconds: 3.5 })) === "unsupported-unit" &&
          costReason(heard("item_4", audioTokens(42, 10), "synthetic-per-minute")) ===
            "unsupported-unit",
      );
      expect(
        "no report, an unknown type and an unpriced model stay unknown",
        costReason(heard("item_5", undefined)) === "usage-missing" &&
          costReason(heard("item_6", { type: "credits", credits: 1 })) === "usage-missing" &&
          costReason(heard("item_7", audioTokens(42, 10), "synthetic-other")) === "unknown-model",
      );
      const { ledger, outcomes } = feed(
        emptyUsageLedger(),
        completion("resp_t1", "cancelled", mixedUsage, at),
        heard("item_1", undefined),
        heard("item_1", audioTokens(42, 10)),
        heard("item_1", audioTokens(42, 10)),
        heard("item_1", audioTokens(43, 10)),
        heard("item_8", undefined),
      );
      expect(
        "a late report settles the open record, a repeat adds nothing, a different one is flagged",
        same(outcomes, ["added", "added", "reconciled", "duplicate", "conflict", "added"]),
      );
      const summary = summarize(ledger);
      expect(
        "the month keeps transcriptions apart from the responses",
        summary.responses === 1 &&
          knownAmount(summary) === "0.016575" &&
          same(summary.transcriptions, {
            count: 2,
            known: [{ currency: "USD", amount: "0.000172" }],
            unknown: 1,
          }),
      );
      const reloaded = loadUsageLedger(JSON.parse(JSON.stringify(usageSnapshot(ledger))));
      expect(
        "a reload keeps kind, turn and trial",
        reloaded.ok && Bun.deepEquals([...reloaded.value.entries], [...ledger.entries]),
      );
      const older = JSON.parse(
        JSON.stringify(
          usageSnapshot(
            feed(emptyUsageLedger(), completion("resp_old", "completed", mixedUsage, at)).ledger,
          ),
        ),
      ) as { entries: Record<string, unknown>[] };
      expect(
        "an older file has none of the new fields and still loads and totals",
        older.entries.every(
          (entry) => !["kind", "seconds", "turn", "trial"].some((name) => name in entry),
        ) &&
          (() => {
            const loaded = loadUsageLedger(older);
            return loaded.ok && knownAmount(summarize(loaded.value)) === "0.016575";
          })(),
      );
      const amount = { amount: "0.0002", currency: "USD" };
      const byHand = reconcileByHand(ledger, "transcription:item_8", amount, at);
      expect(
        "an amount from the dashboard settles an unknown cost",
        byHand.ok &&
          same(summarize(byHand.value).transcriptions, {
            count: 2,
            known: [{ currency: "USD", amount: "0.000372" }],
            unknown: 0,
          }),
      );
      const marked = feed(
        ledger,
        turnCompletion("connection-1/5", { profile, provider, model, completedAt: at }),
      );
      const marker = [...marked.ledger.entries.values()].find(({ kind }) => kind === "turn");
      expect(
        "a turn record bills nothing, stays out of the month and can't be given a cost",
        same(marked.outcomes, ["added"]) &&
          marker?.estimate.kind === "unknown" &&
          marker.estimate.reason === "not-billed" &&
          same(summarize(marked.ledger), summarize(ledger)) &&
          !reconcileByHand(marked.ledger, "turn:connection-1/5", amount, at).ok,
      );
      expect(
        "but never replaces a known one, an unknown record or a bad amount",
        !reconcileByHand(ledger, "resp_t1", amount, at).ok &&
          !reconcileByHand(ledger, "transcription:item_9", amount, at).ok &&
          !reconcileByHand(ledger, "transcription:item_8", { ...amount, amount: "-1" }, at).ok,
      );
    },
  },
];

const here = import.meta.dir;
const usagePath = join(here, "usage.ts");
const usageSource = readFileSync(usagePath, "utf8");
const softwareRoot = join(here, "..");

const filesUnder = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    if (name === "node_modules") return [];
    const path = join(dir, name);
    return statSync(path).isDirectory() ? filesUnder(path) : [path];
  });

const guardSideEffects = () => {
  const originalFetch = globalThis.fetch;
  const originalSocket = globalThis.WebSocket;
  const originalSpawn = Bun.spawn;
  const originalSpawnSync = Bun.spawnSync;
  const originalWrite = Bun.write;
  let attempts = 0;
  const refuse = () => {
    attempts += 1;
    throw new Error("usage-check makes no calls, launches nothing and writes nothing");
  };
  globalThis.fetch = Object.assign(refuse, { preconnect: () => {} }) as unknown as typeof fetch;
  globalThis.WebSocket = refuse as unknown as typeof WebSocket;
  Bun.spawn = refuse as unknown as typeof Bun.spawn;
  Bun.spawnSync = refuse as unknown as typeof Bun.spawnSync;
  Bun.write = refuse as unknown as typeof Bun.write;
  return {
    attempts: () => attempts,
    restore: () => {
      globalThis.fetch = originalFetch;
      globalThis.WebSocket = originalSocket;
      Bun.spawn = originalSpawn;
      Bun.spawnSync = originalSpawnSync;
      Bun.write = originalWrite;
    },
  };
};

// The calculator is connected in exactly these places: the official
// companion's store, which records each response and question transcription,
// the live trial's allowance, which reads that record before each turn, and
// any optional desktop host reader present in the checkout. Any other runtime importer fails the check.
// Offline rehearsals under `bench/` never ship, so they may exercise it when present.
const allowedImporters = [
  "boopler/program/program.ts",
  "companion/official/live-fixture.ts",
  "companion/official/month-allowance.ts",
  "companion/official/responses.ts",
  "companion/official/trial-usage.ts",
  "companion/official/usage-store.ts",
  "desktop/host/usage.ts",
];
const offlineCheckFolder = "bench/";

const importers = () =>
  filesUnder(softwareRoot)
    .filter((path) => path.endsWith(".ts") && !path.endsWith("usage-check.ts"))
    .filter((path) =>
      [...readFileSync(path, "utf8").matchAll(/from\s+["']([^"']+)["']/g)].some(
        ([, specifier]) =>
          specifier?.startsWith(".") && resolve(dirname(path), specifier) === usagePath,
      ),
    )
    .map((path) => relative(softwareRoot, path).split("\\").join("/"))
    .toSorted();

const main = () => {
  const filesBefore = filesUnder(softwareRoot).toSorted();
  const guard = guardSideEffects();
  let failedScenarios = 0;
  let assertions = 0;
  let failedAssertions = 0;
  try {
    for (const scenario of scenarios) {
      const failed: string[] = [];
      let checked = 0;
      try {
        scenario.run((label, condition) => {
          checked += 1;
          if (!condition) failed.push(label);
        });
      } catch (error) {
        failed.push(`threw: ${error instanceof Error ? error.message : "error"}`);
      }
      assertions += checked;
      failedAssertions += failed.length;
      if (failed.length > 0) failedScenarios += 1;
      console.log(
        JSON.stringify({
          scenario: scenario.name,
          covers: scenario.covers,
          pass: failed.length === 0,
          assertions: checked,
          ...(failed.length > 0 ? { failed } : {}),
        }),
      );
    }
  } finally {
    guard.restore();
  }
  const filesAfter = filesUnder(softwareRoot).toSorted();
  const moduleImports = /^\s*import\s/m.test(usageSource);
  const moduleEffects =
    /\b(fetch|WebSocket|Bun|process|require|globalThis|setTimeout|setInterval)\b/.test(usageSource);
  const allImporters = importers();
  const runtimeImporters = allImporters.filter((path) => !path.startsWith(offlineCheckFolder));
  const checkImporters = allImporters.filter((path) => path.startsWith(offlineCheckFolder));
  const expectedImporters = allowedImporters.filter((path) => existsSync(join(softwareRoot, path)));
  const clean =
    guard.attempts() === 0 &&
    same(filesBefore, filesAfter) &&
    !moduleImports &&
    !moduleEffects &&
    same(runtimeImporters, expectedImporters);
  console.log(
    JSON.stringify({
      summary: true,
      scenarios: scenarios.length,
      passed: scenarios.length - failedScenarios,
      failed: failedScenarios,
      assertions,
      failedAssertions,
      blockedSideEffects: guard.attempts(),
      newFiles: filesAfter.length - filesBefore.length,
      moduleImports,
      moduleSideEffectApis: moduleEffects,
      runtimeImporters,
      checkImporters,
      credentials: "none",
    }),
  );
  if (failedScenarios > 0 || !clean) process.exitCode = 1;
};

main();
