export type Count = number | null;

export const usageIssues = [
  "input-missing",
  "input-invalid",
  "output-missing",
  "output-invalid",
  "detail-invalid",
  "cached-missing",
  "cached-exceeds-input",
  "input-breakdown-missing",
  "input-breakdown-conflict",
  "cached-breakdown-missing",
  "cached-breakdown-conflict",
  "output-breakdown-missing",
  "output-breakdown-conflict",
  "total-conflict",
] as const;

export type UsageIssue = (typeof usageIssues)[number];

const inconsistentIssues: readonly UsageIssue[] = [
  "input-invalid",
  "output-invalid",
  "detail-invalid",
  "cached-exceeds-input",
  "input-breakdown-conflict",
  "cached-breakdown-conflict",
  "output-breakdown-conflict",
  "total-conflict",
];

export type NormalizedUsage = {
  readonly input: Count;
  readonly cachedInput: Count;
  readonly uncachedInput: Count;
  readonly inputText: Count;
  readonly inputAudio: Count;
  readonly inputImage: Count;
  readonly cachedInputText: Count;
  readonly cachedInputAudio: Count;
  readonly cachedInputImage: Count;
  readonly output: Count;
  readonly outputText: Count;
  readonly outputAudio: Count;
  readonly issues: readonly UsageIssue[];
};

export const countFields = [
  "input",
  "cachedInput",
  "uncachedInput",
  "inputText",
  "inputAudio",
  "inputImage",
  "cachedInputText",
  "cachedInputAudio",
  "cachedInputImage",
  "output",
  "outputText",
  "outputAudio",
] as const;

export type CountField = (typeof countFields)[number];

export const completionStates = [
  "completed",
  "cancelled",
  "incomplete",
  "failed",
  "unknown",
] as const;

export type CompletionState = (typeof completionStates)[number];

// kind is left out for a response. A transcription is billed on its own, by its own model, and
// its responseId names the audio item. A duration-billed one reports seconds instead of tokens.
// turn is the host's opaque turn reference. trial says whether an approved trial ran it; a
// record from before that field leaves it out. A turn record bills nothing: it marks a trial
// turn that was charged against the allowance, so the count survives a restart without a report.
// A live record is one GPT-Live session, billed by its duration. It exists before the session is
// asked for, under the host's own ID: session is the provider's ID once it named one, seconds the
// longest duration reported so far, and final says that the provider reported a total that the
// price table covers in full. A backend record is work one conversation had done elsewhere, billed
// on its own by tokens or by calls.
export type Completion = {
  readonly profile: string;
  readonly provider: string;
  readonly model: string;
  readonly responseId: string;
  readonly completedAt: string;
  readonly state: CompletionState;
  readonly usage: NormalizedUsage | null;
  readonly kind?: "transcription" | "turn" | "live" | "backend";
  readonly seconds?: number;
  readonly turn?: string;
  readonly trial?: boolean;
  readonly conversation?: string;
  readonly session?: string;
  readonly final?: boolean;
  // OpenAI reported session time at a price the table doesn't have. Once true it stays: no later
  // total settles the session, only the amount a person read on the provider's usage page.
  readonly unpriced?: true;
  readonly calls?: number;
};

export const rateCategories = [
  "inputText",
  "cachedInputText",
  "inputAudio",
  "cachedInputAudio",
  "inputImage",
  "cachedInputImage",
  "outputText",
  "outputAudio",
  "activeAudio",
  "call",
] as const;

export type RateCategory = (typeof rateCategories)[number];

export const supportedPriceUnit = "per-million-tokens";
export const durationPriceUnit = "per-minute";
export const sessionPriceUnit = "per-session-minute";
export const callPriceUnit = "per-call";

export type PriceEntry = {
  readonly provider: string;
  readonly model: string;
  readonly effectiveFrom: string;
  readonly currency: string;
  readonly unit: string;
  readonly rates: Readonly<Partial<Record<RateCategory, string>>>;
  // The shortest time a started session is charged for. It counts toward the session's duration.
  readonly minimumSeconds?: number;
};

export type PriceTable = {
  readonly version: string;
  readonly entries: readonly PriceEntry[];
};

export const unknownCostReasons = [
  "no-price-table",
  "usage-missing",
  "usage-inconsistent",
  "unknown-model",
  "unsupported-unit",
  "not-billed",
  "session-unsettled",
  "session-unpriced",
  "input-unknown",
  "input-breakdown",
  "cached-unknown",
  "cached-breakdown",
  "output-unknown",
  "output-breakdown",
  ...rateCategories.map((category) => `rate-missing:${category}` as const),
] as const;

export type UnknownCostReason = (typeof unknownCostReasons)[number];

export type Estimate =
  | {
      readonly kind: "known";
      readonly currency: string;
      readonly picoUnits: string;
      readonly pricingVersion: string;
      readonly priceEffectiveFrom: string;
    }
  | {
      readonly kind: "unknown";
      readonly reason: UnknownCostReason;
      readonly pricingVersion: string | null;
      // What an unsettled session cost at least, from the time reported so far.
      readonly atLeast?: {
        readonly currency: string;
        readonly picoUnits: string;
        readonly priceEffectiveFrom: string;
      };
    };

export type LedgerEntry = Completion & {
  readonly estimate: Estimate;
  readonly repeats: number;
  readonly conflicts: number;
  readonly reconciled: boolean;
};

export type UsageLedger = { readonly entries: ReadonlyMap<string, LedgerEntry> };

export type RecordOutcome =
  | { readonly kind: "added" }
  | { readonly kind: "duplicate" }
  | { readonly kind: "conflict" }
  | { readonly kind: "reconciled" }
  | { readonly kind: "updated" }
  | { readonly kind: "rejected"; readonly reason: string };

export type Result<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: string };

const ok = <T>(value: T): Result<T> => ({ ok: true, value });
const err = <T>(error: string): Result<T> => ({ ok: false, error });

const record = (value: unknown): Readonly<Record<string, unknown>> | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

const at = (value: unknown, ...path: readonly string[]): unknown =>
  path.reduce<unknown>((current, key) => record(current)?.[key], value);

const isCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

const isSeconds = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 86_400;

type Read = { readonly value: Count; readonly present: boolean; readonly invalid: boolean };

const read = (value: unknown): Read =>
  value === undefined || value === null
    ? { value: null, present: false, invalid: false }
    : isCount(value)
      ? { value, present: true, invalid: false }
      : { value: null, present: true, invalid: true };

type Split = {
  readonly parts: readonly Count[];
  readonly issue: "missing" | "conflict" | null;
};

const split = (total: Count, reads: readonly Read[]): Split => {
  const unknown = reads.map(() => null);
  if (total === null || reads.some((part) => part.invalid)) return { parts: unknown, issue: null };
  const reported = reads.filter((part) => part.present);
  const sum = reported.reduce((acc, part) => acc + (part.value ?? 0), 0);
  if (sum === total) return { parts: reads.map((part) => part.value ?? 0), issue: null };
  if (reported.length === 0) return { parts: unknown, issue: "missing" };
  return {
    parts: unknown,
    issue: sum < total && reported.length < reads.length ? "missing" : "conflict",
  };
};

const modalities = (value: unknown) =>
  ["text_tokens", "audio_tokens", "image_tokens"].map((key) => read(at(value, key)));

export const normalizeRealtimeUsage = (usage: unknown): NormalizedUsage | null => {
  if (record(usage) === undefined) return null;
  const issues: UsageIssue[] = [];
  const flag = (condition: boolean, issue: UsageIssue) => {
    if (condition) issues.push(issue);
  };

  const inputRead = read(at(usage, "input_tokens"));
  const outputRead = read(at(usage, "output_tokens"));
  const totalRead = read(at(usage, "total_tokens"));
  flag(!inputRead.present, "input-missing");
  flag(inputRead.invalid, "input-invalid");
  flag(!outputRead.present, "output-missing");
  flag(outputRead.invalid, "output-invalid");
  const input = inputRead.value;
  const output = outputRead.value;

  const inputDetails = modalities(at(usage, "input_token_details"));
  const cachedDetails = modalities(at(usage, "input_token_details", "cached_tokens_details"));
  const outputDetails = modalities(at(usage, "output_token_details")).slice(0, 2);
  const cachedRead = read(at(usage, "input_token_details", "cached_tokens"));
  flag(
    [...inputDetails, ...cachedDetails, ...outputDetails, cachedRead, totalRead].some(
      (part) => part.invalid,
    ),
    "detail-invalid",
  );

  const cachedFits = cachedRead.value !== null && input !== null && cachedRead.value <= input;
  flag(input !== null && !cachedRead.present, "cached-missing");
  flag(
    cachedRead.value !== null && input !== null && cachedRead.value > input,
    "cached-exceeds-input",
  );
  const cachedInput = cachedFits ? cachedRead.value : null;

  const inputSplit = split(input, inputDetails);
  flag(inputSplit.issue === "missing", "input-breakdown-missing");
  flag(inputSplit.issue === "conflict", "input-breakdown-conflict");

  const cachedSplit = split(cachedInput, cachedDetails);
  const cachedWithin = cachedSplit.parts.every(
    (part, index) =>
      part === null ||
      (inputSplit.parts[index] ?? null) === null ||
      part <= (inputSplit.parts[index] ?? 0),
  );
  flag(cachedSplit.issue === "missing", "cached-breakdown-missing");
  flag(cachedSplit.issue === "conflict" || !cachedWithin, "cached-breakdown-conflict");
  const cachedParts = cachedWithin ? cachedSplit.parts : cachedSplit.parts.map(() => null);

  const outputSplit = split(output, outputDetails);
  flag(outputSplit.issue === "missing", "output-breakdown-missing");
  flag(outputSplit.issue === "conflict", "output-breakdown-conflict");

  flag(
    totalRead.value !== null &&
      input !== null &&
      output !== null &&
      totalRead.value !== input + output,
    "total-conflict",
  );

  const [inputText = null, inputAudio = null, inputImage = null] = inputSplit.parts;
  const [cachedInputText = null, cachedInputAudio = null, cachedInputImage = null] = cachedParts;
  const [outputText = null, outputAudio = null] = outputSplit.parts;
  return {
    input,
    cachedInput,
    uncachedInput: input !== null && cachedInput !== null ? input - cachedInput : null,
    inputText,
    inputAudio,
    inputImage,
    cachedInputText,
    cachedInputAudio,
    cachedInputImage,
    output,
    outputText,
    outputAudio,
    issues,
  };
};

const realtimeState = (status: unknown): CompletionState =>
  status === "completed" || status === "cancelled" || status === "incomplete" || status === "failed"
    ? status
    : "unknown";

export const realtimeCompletion = (
  response: unknown,
  host: Pick<Completion, "profile" | "provider" | "model" | "completedAt">,
): Completion => {
  const id = at(response, "id");
  const status = at(response, "status");
  return {
    ...host,
    responseId: typeof id === "string" ? id : "",
    state: realtimeState(status),
    usage: normalizeRealtimeUsage(at(response, "usage")),
  };
};

// The usage of a conversation.item.input_audio_transcription.completed event, either token
// counts or the audio's seconds. Its output is text only, and it has no cached input. Anything
// else stays unreported, so its cost is unknown.
const transcriptionUsage = (usage: unknown): Pick<Completion, "usage" | "seconds"> => {
  const fields = record(usage);
  if (fields?.type === "duration")
    return isSeconds(fields.seconds) ? { usage: null, seconds: fields.seconds } : { usage: null };
  if (fields?.type !== "tokens") return { usage: null };
  return {
    usage: normalizeRealtimeUsage({
      ...fields,
      input_token_details: { cached_tokens: 0, ...record(fields.input_token_details) },
      output_token_details: { text_tokens: fields.output_tokens },
    }),
  };
};

export const transcriptionId = (itemId: string) => `transcription:${itemId}`;

export const turnCompletion = (
  turn: string,
  host: Pick<Completion, "profile" | "provider" | "model" | "completedAt">,
): Completion => ({
  ...host,
  kind: "turn",
  responseId: `turn:${turn}`,
  state: "completed",
  usage: null,
  turn,
});

export const transcriptionCompletion = (
  itemId: string,
  report: { readonly state: CompletionState; readonly usage?: unknown },
  host: Pick<Completion, "profile" | "provider" | "model" | "completedAt">,
): Completion => ({
  ...host,
  kind: "transcription",
  responseId: transcriptionId(itemId),
  state: report.state,
  ...transcriptionUsage(report.usage),
});

// The usage object of a session.usage.updated or session.closed event. seconds is the running
// total. Paused or video time has other prices, so a report with either can't settle a session.
export const liveUsage = (
  usage: unknown,
): { readonly seconds: number; readonly priced: boolean } | undefined => {
  const seconds = at(usage, "seconds");
  if (!isCount(seconds) || !isSeconds(seconds)) return undefined;
  const free = ["paused_seconds", "video_seconds"].every((name) => (at(usage, name) ?? 0) === 0);
  return { seconds, priced: free };
};

export type BackendReport = {
  // The usage object of a Responses API answer: text in and out.
  readonly usage?: unknown;
  // Work billed by the call, such as a web search.
  readonly calls?: number;
};

export const backendCompletion = (
  id: string,
  report: BackendReport & { readonly state: CompletionState },
  host: Pick<Completion, "profile" | "provider" | "model" | "completedAt" | "conversation">,
): Completion => {
  const cached = at(report.usage, "input_tokens_details", "cached_tokens");
  const input = at(report.usage, "input_tokens");
  const output = at(report.usage, "output_tokens");
  return {
    ...host,
    kind: "backend",
    responseId: `backend:${id}`,
    state: report.state,
    usage:
      record(report.usage) === undefined
        ? null
        : normalizeRealtimeUsage({
            input_tokens: input,
            output_tokens: output,
            total_tokens: at(report.usage, "total_tokens"),
            input_token_details: {
              text_tokens: input,
              cached_tokens: cached,
              cached_tokens_details: { text_tokens: cached },
            },
            output_token_details: { text_tokens: output },
          }),
    ...(report.calls === undefined ? {} : { calls: report.calls }),
  };
};

const profilePattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const providerPattern = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const opaquePattern = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/;
const instantPattern =
  /^(\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])T([01]\d|2[0-3]):[0-5]\d:[0-5]\d(\.\d{1,9})?(Z|[+-]([01]\d|2[0-3]):[0-5]\d)$/;
const ratePattern = /^(0|[1-9]\d{0,8})(\.\d{1,6})?$/;
const currencyPattern = /^[A-Z]{3}$/;
const picoPattern = /^(0|[1-9]\d{0,30})$/;
const monthPattern = /^\d{4}-(0[1-9]|1[0-2])$/;

const instantMs = (value: unknown): number | undefined => {
  const match = typeof value === "string" ? instantPattern.exec(value) : null;
  if (match === null) return undefined;
  const [, year, month, day] = match.map(Number);
  const daysInMonth = new Date(Date.UTC(year ?? 0, month ?? 0, 0)).getUTCDate();
  if ((day ?? 0) > daysInMonth) return undefined;
  const ms = Date.parse(value as string);
  return Number.isFinite(ms) ? ms : undefined;
};

const canonicalInstant = (value: string) => new Date(instantMs(value) ?? Number.NaN).toISOString();

const matches = (pattern: RegExp, value: unknown) =>
  typeof value === "string" && pattern.test(value);

const validIdentity = (
  completion: Pick<Completion, "profile" | "provider" | "model" | "responseId">,
) =>
  !matches(profilePattern, completion.profile)
    ? "profile"
    : !matches(providerPattern, completion.provider)
      ? "provider"
      : !matches(opaquePattern, completion.model)
        ? "model"
        : !matches(opaquePattern, completion.responseId)
          ? "response-id"
          : undefined;

const addAll = (values: readonly number[]) => values.reduce((total, value) => total + value, 0);

const allKnown = (values: readonly Count[]): values is readonly number[] =>
  values.every((value) => value !== null);

const breakdownError = (total: Count, parts: readonly Count[]): boolean =>
  parts.every((part) => part === null)
    ? false
    : !allKnown(parts) || total === null || addAll(parts) !== total;

const countsError = (usage: NormalizedUsage): string | undefined => {
  const { input, cachedInput, uncachedInput, output } = usage;
  if (input === null ? cachedInput !== null : cachedInput !== null && cachedInput > input)
    return "usage-cached";
  if (uncachedInput !== (input !== null && cachedInput !== null ? input - cachedInput : null))
    return "usage-uncached";
  const inputParts = [usage.inputText, usage.inputAudio, usage.inputImage];
  const cachedParts = [usage.cachedInputText, usage.cachedInputAudio, usage.cachedInputImage];
  if (breakdownError(input, inputParts)) return "usage-input-breakdown";
  if (breakdownError(cachedInput, cachedParts)) return "usage-cached-breakdown";
  if (
    allKnown(cachedParts) &&
    allKnown(inputParts) &&
    cachedParts.some((part, index) => (part ?? 0) > (inputParts[index] ?? 0))
  )
    return "usage-cached-breakdown";
  if (breakdownError(output, [usage.outputText, usage.outputAudio]))
    return "usage-output-breakdown";
  return undefined;
};

const projectUsage = (usage: unknown): Result<NormalizedUsage | null> => {
  if (usage === null) return ok(null);
  const fields = record(usage);
  if (fields === undefined) return err("usage");
  if (countFields.some((name) => fields[name] !== null && !isCount(fields[name])))
    return err("usage-count");
  const issues = fields.issues;
  if (
    !Array.isArray(issues) ||
    !issues.every((issue) => (usageIssues as readonly unknown[]).includes(issue)) ||
    new Set(issues).size !== issues.length
  )
    return err("usage-issues");
  const projected = {
    ...(Object.fromEntries(countFields.map((name) => [name, fields[name]])) as Record<
      CountField,
      Count
    >),
    issues: [...(issues as UsageIssue[])],
  };
  const problem = countsError(projected);
  return problem === undefined ? ok(projected) : err(problem);
};

const completionKinds = [undefined, "transcription", "turn", "live", "backend"] as const;

const conversationError = (completion: Completion): string | undefined => {
  const { kind, usage, seconds, conversation, session, final, unpriced, calls } = completion;
  const talks = kind === "live" || kind === "backend";
  if (talks ? !matches(opaquePattern, conversation) : conversation !== undefined)
    return "conversation";
  if (session !== undefined && (kind !== "live" || !matches(opaquePattern, session)))
    return "session";
  if (kind === "live" && usage !== null) return "usage";
  if (
    final !== undefined &&
    (kind !== "live" || typeof final !== "boolean" || (final && seconds === undefined))
  )
    return "final";
  if (unpriced !== undefined && (kind !== "live" || unpriced !== true || final === true))
    return "unpriced";
  if (calls !== undefined && (kind !== "backend" || usage !== null || !isCount(calls)))
    return "calls";
  return undefined;
};

const detailsError = (completion: Completion): string | undefined => {
  const { kind, seconds, turn, trial, usage } = completion;
  if (!completionKinds.includes(kind)) return "kind";
  if (kind === "turn" && (turn === undefined || usage !== null)) return "turn";
  const timed = kind === "transcription" || kind === "live";
  if (seconds !== undefined && (!timed || usage !== null || !isSeconds(seconds))) return "seconds";
  if (turn !== undefined && !matches(opaquePattern, turn)) return "turn";
  if (trial !== undefined && typeof trial !== "boolean") return "trial";
  return conversationError(completion);
};

const projectCompletion = (completion: Completion): Result<Completion> => {
  const identity = validIdentity(completion);
  if (identity !== undefined) return err(`invalid-${identity}`);
  if (instantMs(completion.completedAt) === undefined) return err("invalid-completed-at");
  if (!(completionStates as readonly string[]).includes(completion.state))
    return err("invalid-state");
  const usage = projectUsage(completion.usage);
  if (!usage.ok) return err(`invalid-${usage.error}`);
  const details = detailsError(completion);
  if (details !== undefined) return err(`invalid-${details}`);
  const { kind, seconds, turn, trial, conversation, session, final, unpriced, calls } = completion;
  return ok({
    profile: completion.profile,
    provider: completion.provider,
    model: completion.model,
    responseId: completion.responseId,
    completedAt: canonicalInstant(completion.completedAt),
    state: completion.state,
    usage: usage.value,
    ...(kind === undefined ? {} : { kind }),
    ...(seconds === undefined ? {} : { seconds }),
    ...(turn === undefined ? {} : { turn }),
    ...(trial === undefined ? {} : { trial }),
    ...(conversation === undefined ? {} : { conversation }),
    ...(session === undefined ? {} : { session }),
    ...(final === undefined ? {} : { final }),
    ...(unpriced === undefined ? {} : { unpriced }),
    ...(calls === undefined ? {} : { calls }),
  });
};

const decimalToMicros = (rate: string): bigint => {
  const [whole = "0", fraction = ""] = rate.split(".");
  return BigInt(whole) * 1_000_000n + BigInt(fraction.padEnd(6, "0"));
};

const amountToPico = (amount: string) => decimalToMicros(amount) * 1_000_000n;

export const parsePriceTable = (input: unknown): Result<PriceTable> => {
  const table = record(input);
  const version = table?.version;
  const entries = table?.entries;
  if (typeof version !== "string" || version.length === 0 || version.length > 64)
    return err("price table needs a version");
  if (!Array.isArray(entries)) return err("price table needs entries");
  const parsed: PriceEntry[] = [];
  for (const [index, raw] of entries.entries()) {
    const entry = record(raw);
    const rates = record(entry?.rates);
    const where = `price entry ${index}`;
    if (entry === undefined || rates === undefined)
      return err(`${where} is not an object with rates`);
    const { provider, model, effectiveFrom, currency, unit, minimumSeconds } = entry;
    if (typeof provider !== "string" || !providerPattern.test(provider))
      return err(`${where} provider`);
    if (typeof model !== "string" || !opaquePattern.test(model)) return err(`${where} model`);
    if (instantMs(effectiveFrom) === undefined) return err(`${where} effectiveFrom`);
    if (typeof currency !== "string" || !currencyPattern.test(currency))
      return err(`${where} currency`);
    if (typeof unit !== "string" || unit.length === 0) return err(`${where} unit`);
    if (minimumSeconds !== undefined && (!isCount(minimumSeconds) || !isSeconds(minimumSeconds)))
      return err(`${where} minimumSeconds`);
    const unknownRate = Object.keys(rates).find(
      (name) => !(rateCategories as readonly string[]).includes(name),
    );
    if (unknownRate !== undefined) return err(`${where} has an unknown rate category`);
    if (Object.values(rates).some((rate) => typeof rate !== "string" || !ratePattern.test(rate)))
      return err(`${where} rate must be a decimal string with up to 6 places`);
    parsed.push({
      provider,
      model,
      effectiveFrom: effectiveFrom as string,
      currency,
      unit,
      rates: rates as Partial<Record<RateCategory, string>>,
      ...(minimumSeconds === undefined ? {} : { minimumSeconds }),
    });
  }
  const keys = parsed.map(
    (entry) => `${entry.provider} ${entry.model} ${instantMs(entry.effectiveFrom)}`,
  );
  if (new Set(keys).size !== keys.length)
    return err("two price entries share provider, model and effectiveFrom");
  return ok({ version, entries: parsed });
};

export const selectPrice = (
  table: PriceTable,
  completion: Pick<Completion, "provider" | "model" | "completedAt">,
): PriceEntry | undefined => {
  const when = instantMs(completion.completedAt) ?? Number.NaN;
  return table.entries
    .filter(
      (entry) =>
        entry.provider === completion.provider &&
        entry.model === completion.model &&
        (instantMs(entry.effectiveFrom) ?? Number.POSITIVE_INFINITY) <= when,
    )
    .reduce<PriceEntry | undefined>(
      (latest, entry) =>
        latest === undefined ||
        (instantMs(entry.effectiveFrom) ?? 0) > (instantMs(latest.effectiveFrom) ?? 0)
          ? entry
          : latest,
      undefined,
    );
};

type Charge = { readonly category: RateCategory; readonly tokens: number };
type Charges = { readonly charges: readonly Charge[] } | { readonly reason: UnknownCostReason };

const inputCharges = (usage: NormalizedUsage): Charges => {
  if (usage.input === null) return { reason: "input-unknown" };
  if (usage.input === 0) return { charges: [] };
  const parts = [usage.inputText, usage.inputAudio, usage.inputImage];
  if (parts.some((part) => part === null)) return { reason: "input-breakdown" };
  if (usage.cachedInput === null) return { reason: "cached-unknown" };
  const cached = [usage.cachedInputText, usage.cachedInputAudio, usage.cachedInputImage];
  if (cached.some((part) => part === null)) return { reason: "cached-breakdown" };
  const names = [
    ["inputText", "cachedInputText"],
    ["inputAudio", "cachedInputAudio"],
    ["inputImage", "cachedInputImage"],
  ] as const;
  return {
    charges: names.flatMap(([uncachedName, cachedName], index) => [
      { category: uncachedName, tokens: (parts[index] ?? 0) - (cached[index] ?? 0) },
      { category: cachedName, tokens: cached[index] ?? 0 },
    ]),
  };
};

const outputCharges = (usage: NormalizedUsage): Charges => {
  if (usage.output === null) return { reason: "output-unknown" };
  if (usage.output === 0) return { charges: [] };
  if (usage.outputText === null || usage.outputAudio === null)
    return { reason: "output-breakdown" };
  return {
    charges: [
      { category: "outputText", tokens: usage.outputText },
      { category: "outputAudio", tokens: usage.outputAudio },
    ],
  };
};

const timedPico = (seconds: number, rate: string) =>
  (BigInt(Math.round(seconds * 1_000_000)) * decimalToMicros(rate) + 59n) / 60n;

// What a started session is charged for so far.
const sessionPico = (seconds: number, rate: string, { minimumSeconds = 0 }: PriceEntry) =>
  timedPico(Math.max(minimumSeconds, seconds), rate);

export type SessionTerms = {
  readonly currency: string;
  readonly picoPerSecond: bigint;
  readonly minimumSeconds: number;
};

// What a session of this model costs from now on, or undefined when the table can't say.
export const sessionTerms = (
  table: PriceTable,
  session: Pick<Completion, "provider" | "model" | "completedAt">,
): SessionTerms | undefined => {
  const price = selectPrice(table, session);
  const rate = price?.rates.activeAudio;
  return price?.unit !== sessionPriceUnit || rate === undefined || decimalToMicros(rate) === 0n
    ? undefined
    : {
        currency: price.currency,
        picoPerSecond: timedPico(1, rate),
        minimumSeconds: price.minimumSeconds ?? 0,
      };
};

export const estimateCost = (completion: Completion, table: PriceTable | undefined): Estimate => {
  const unknown = (reason: UnknownCostReason): Estimate => ({
    kind: "unknown",
    reason,
    pricingVersion: table?.version ?? null,
  });
  if (completion.kind === "turn") return unknown("not-billed");
  if (table === undefined) return unknown("no-price-table");
  const known = (price: PriceEntry, picoUnits: bigint): Estimate => ({
    kind: "known",
    currency: price.currency,
    picoUnits: picoUnits.toString(),
    pricingVersion: table.version,
    priceEffectiveFrom: price.effectiveFrom,
  });
  if (completion.kind === "live") {
    const price = selectPrice(table, completion);
    if (price === undefined) return unknown("unknown-model");
    if (price.unit !== sessionPriceUnit) return unknown("unsupported-unit");
    const rate = price.rates.activeAudio;
    if (rate === undefined) return unknown("rate-missing:activeAudio");
    const picoUnits = sessionPico(completion.seconds ?? 0, rate, price);
    if (completion.final === true) return known(price, picoUnits);
    const started = completion.session !== undefined || completion.seconds !== undefined;
    return {
      kind: "unknown",
      reason: completion.unpriced === true ? "session-unpriced" : "session-unsettled",
      pricingVersion: table.version,
      ...(started
        ? {
            atLeast: {
              currency: price.currency,
              picoUnits: picoUnits.toString(),
              priceEffectiveFrom: price.effectiveFrom,
            },
          }
        : {}),
    };
  }
  if (completion.calls !== undefined) {
    const price = selectPrice(table, completion);
    if (price === undefined) return unknown("unknown-model");
    if (price.unit !== callPriceUnit) return unknown("unsupported-unit");
    if (price.rates.call === undefined) return unknown("rate-missing:call");
    return known(price, BigInt(completion.calls) * amountToPico(price.rates.call));
  }
  if (completion.seconds !== undefined) {
    const price = selectPrice(table, completion);
    if (price === undefined) return unknown("unknown-model");
    if (price.unit !== durationPriceUnit) return unknown("unsupported-unit");
    const rate = price.rates.inputAudio;
    if (rate === undefined) return unknown("rate-missing:inputAudio");
    return known(price, timedPico(completion.seconds, rate));
  }
  if (completion.usage === null) return unknown("usage-missing");
  if (completion.usage.issues.some((issue) => inconsistentIssues.includes(issue)))
    return unknown("usage-inconsistent");
  const price = selectPrice(table, completion);
  if (price === undefined) return unknown("unknown-model");
  if (price.unit !== supportedPriceUnit) return unknown("unsupported-unit");
  const input = inputCharges(completion.usage);
  if ("reason" in input) return unknown(input.reason);
  const output = outputCharges(completion.usage);
  if ("reason" in output) return unknown(output.reason);
  let picoUnits = 0n;
  for (const { category, tokens } of [...input.charges, ...output.charges]) {
    if (tokens === 0) continue;
    const rate = price.rates[category];
    if (rate === undefined) return unknown(`rate-missing:${category}`);
    picoUnits += BigInt(tokens) * decimalToMicros(rate);
  }
  return known(price, picoUnits);
};

const identityKey = (entry: Pick<Completion, "profile" | "provider" | "responseId">) =>
  JSON.stringify([entry.profile, entry.provider, entry.responseId]);

export const emptyUsageLedger = (): UsageLedger => ({ entries: new Map() });

const sameUsage = (left: NormalizedUsage, right: NormalizedUsage) =>
  countFields.every((name) => left[name] === right[name]);

const reported = (completion: Completion) =>
  completion.usage !== null || completion.seconds !== undefined || completion.calls !== undefined;

const sameReport = (left: Completion, right: Completion) =>
  left.seconds === right.seconds &&
  left.calls === right.calls &&
  (left.usage === null || right.usage === null
    ? left.usage === right.usage
    : sameUsage(left.usage, right.usage));

const withEntry = (ledger: UsageLedger, entry: LedgerEntry): UsageLedger => {
  const entries = new Map(ledger.entries);
  entries.set(identityKey(entry), entry);
  return { entries };
};

const picoOf = (estimate: Estimate): bigint | undefined => {
  const units = estimate.kind === "known" ? estimate.picoUnits : estimate.atLeast?.picoUnits;
  return units === undefined ? undefined : BigInt(units);
};

type Recorded = { readonly ledger: UsageLedger; readonly outcome: RecordOutcome };

// A session's reports are running totals: only a longer one counts, and the final one settles it.
// Whatever comes after that, or contradicts what's known, changes no charge and is only counted.
const recordLive = (
  ledger: UsageLedger,
  existing: LedgerEntry | undefined,
  incoming: Completion,
  prices: PriceTable | undefined,
): Recorded => {
  const reject = (reason: string): Recorded => ({ ledger, outcome: { kind: "rejected", reason } });
  const taken = [...ledger.entries.values()].some(
    (other) =>
      other !== existing &&
      other.kind === "live" &&
      other.profile === incoming.profile &&
      other.provider === incoming.provider &&
      (other.conversation === incoming.conversation ||
        (incoming.session !== undefined && other.session === incoming.session)),
  );
  if (taken) return reject("session-in-use");
  const estimate = estimateCost(incoming, prices);
  if (existing === undefined)
    return {
      ledger: withEntry(ledger, {
        ...incoming,
        estimate,
        repeats: 0,
        conflicts: 0,
        reconciled: false,
      }),
      outcome: { kind: "added" },
    };
  if (
    existing.kind !== "live" ||
    existing.conversation !== incoming.conversation ||
    existing.model !== incoming.model
  )
    return reject("record-mismatch");
  if (
    existing.session !== undefined &&
    incoming.session !== undefined &&
    existing.session !== incoming.session
  )
    return reject("session-mismatch");
  const before = existing.seconds ?? 0;
  const seconds = incoming.seconds ?? 0;
  const ignore = (conflict: boolean): Recorded => ({
    ledger: withEntry(ledger, {
      ...existing,
      repeats: existing.repeats + 1,
      conflicts: existing.conflicts + (conflict ? 1 : 0),
    }),
    outcome: { kind: conflict ? "conflict" : "duplicate" },
  });
  if (existing.final === true)
    return ignore(
      incoming.unpriced === true ||
        (incoming.final === true ? seconds !== before : seconds > before),
    );
  // A person read the amount. With unpriced time in it, a total in seconds can't contradict it.
  if (existing.estimate.kind === "known")
    return ignore(
      existing.unpriced !== true &&
        incoming.final === true &&
        picoOf(estimate) !== picoOf(existing.estimate),
    );
  if (incoming.final === true && seconds < before) {
    const [least, total] = [picoOf(existing.estimate), picoOf(estimate)];
    if (least === undefined || total === undefined || total < least) return ignore(true);
  }
  const { session = existing.session } = incoming;
  const unpriced = existing.unpriced === true || incoming.unpriced === true;
  const final = incoming.final === true && !unpriced;
  const state = incoming.state === "unknown" ? existing.state : incoming.state;
  if (
    !final &&
    seconds <= before &&
    session === existing.session &&
    state === existing.state &&
    unpriced === (existing.unpriced === true)
  )
    return ignore(false);
  const known = final ? incoming.seconds : Math.max(before, seconds);
  const merged: Completion = {
    ...existing,
    state,
    completedAt:
      incoming.completedAt > existing.completedAt ? incoming.completedAt : existing.completedAt,
    ...(session === undefined ? {} : { session }),
    ...(existing.seconds === undefined && incoming.seconds === undefined ? {} : { seconds: known }),
    final,
    ...(unpriced ? { unpriced } : {}),
  };
  return {
    ledger: withEntry(ledger, {
      ...merged,
      estimate: estimateCost(merged, prices),
      repeats: existing.repeats,
      conflicts: existing.conflicts,
      // It had ended without its total, and that came later.
      reconciled: final && existing.state !== "unknown",
    }),
    outcome: { kind: final && existing.state !== "unknown" ? "reconciled" : "updated" },
  };
};

// Takes back a session that was never asked for. Anything the provider may know of stays.
export const withdrawLive = (
  ledger: UsageLedger,
  id: Pick<Completion, "profile" | "provider" | "responseId">,
): UsageLedger => {
  const entry = ledger.entries.get(identityKey(id));
  if (entry?.kind !== "live" || entry.session !== undefined || entry.seconds !== undefined)
    return ledger;
  const entries = new Map(ledger.entries);
  entries.delete(identityKey(id));
  return { entries };
};

export const recordUsage = (
  ledger: UsageLedger,
  completion: Completion,
  prices: PriceTable | undefined,
): Recorded => {
  const projected = projectCompletion(completion);
  if (!projected.ok) return { ledger, outcome: { kind: "rejected", reason: projected.error } };
  const incoming = projected.value;
  const existing = ledger.entries.get(identityKey(incoming));
  if (incoming.kind === "live" || existing?.kind === "live")
    return recordLive(ledger, existing, incoming, prices);
  if (existing === undefined)
    return {
      ledger: withEntry(ledger, {
        ...incoming,
        estimate: estimateCost(incoming, prices),
        repeats: 0,
        conflicts: 0,
        reconciled: false,
      }),
      outcome: { kind: "added" },
    };
  if (!reported(existing) && reported(incoming))
    return {
      ledger: withEntry(ledger, {
        ...(existing.turn === undefined ? {} : { turn: existing.turn }),
        ...incoming,
        estimate: estimateCost(incoming, prices),
        repeats: existing.repeats,
        conflicts: existing.conflicts,
        reconciled: true,
      }),
      outcome: { kind: "reconciled" },
    };
  const conflict =
    existing.model !== incoming.model ||
    (reported(existing) && reported(incoming) && !sameReport(existing, incoming));
  return {
    ledger: withEntry(ledger, {
      ...existing,
      repeats: existing.repeats + 1,
      conflicts: existing.conflicts + (conflict ? 1 : 0),
    }),
    outcome: { kind: conflict ? "conflict" : "duplicate" },
  };
};

export const manualPricing = "reconciled-by-hand";

// A record whose cost the provider never reported, or reported twice with other counts, gets the
// amount a person read on the provider's own usage page. A record with a known cost stays as it is.
export const reconcileByHand = (
  ledger: UsageLedger,
  responseId: string,
  amount: Threshold,
  confirmedAt: string,
): Result<UsageLedger> => {
  const entry = [...ledger.entries.values()].find((found) => found.responseId === responseId);
  if (entry === undefined) return err("no record has that ID");
  if (entry.kind === "turn") return err("that record marks a turn and has no cost");
  if (entry.estimate.kind === "known" && entry.conflicts === 0)
    return err("that record's cost is already known");
  if (!matches(ratePattern, amount.amount) || !matches(currencyPattern, amount.currency))
    return err("the amount needs a decimal with up to 6 places and a currency code");
  if (instantMs(confirmedAt) === undefined) return err("the confirmation needs a time");
  return ok(
    withEntry(ledger, {
      ...entry,
      estimate: {
        kind: "known",
        currency: amount.currency,
        picoUnits: amountToPico(amount.amount).toString(),
        pricingVersion: manualPricing,
        priceEffectiveFrom: canonicalInstant(confirmedAt),
      },
      conflicts: 0,
      reconciled: true,
    }),
  );
};

const monthFormatter = (timeZone: string) =>
  new Intl.DateTimeFormat("en-US-u-ca-gregory-nu-latn", {
    timeZone,
    year: "numeric",
    month: "2-digit",
  });

const zoneNamePattern = /^[A-Za-z][A-Za-z0-9_+-]*(\/[A-Za-z0-9_+-]+)*$/;

export const validTimeZone = (timeZone: string): boolean => {
  if (!matches(zoneNamePattern, timeZone)) return false;
  try {
    return monthFormatter(timeZone).resolvedOptions().timeZone.length > 0;
  } catch {
    return false;
  }
};

export const monthOf = (instant: string, timeZone: string): string => {
  const parts = monthFormatter(timeZone).formatToParts(new Date(instantMs(instant) ?? Number.NaN));
  const part = (type: string) => parts.find((item) => item.type === type)?.value ?? "";
  return `${part("year").padStart(4, "0")}-${part("month")}`;
};

export const formatAmount = (picoUnits: bigint, places = 6): string => {
  const step = 10n ** BigInt(12 - places);
  const rounded = (picoUnits + step / 2n) / step;
  const unit = 10n ** BigInt(places);
  const whole = rounded / unit;
  const fraction = (rounded % unit).toString().padStart(places, "0");
  return places === 0 ? whole.toString() : `${whole}.${fraction}`;
};

export type Threshold = { readonly amount: string; readonly currency: string };

export type WarningState =
  | { readonly state: "disabled" }
  | { readonly state: "below"; readonly threshold: Threshold }
  | { readonly state: "crossed"; readonly threshold: Threshold }
  | { readonly state: "incomplete"; readonly threshold: Threshold };

export type CountTotal = { readonly known: number; readonly unknownResponses: number };

export type MonthlySummary = {
  readonly profile: string;
  readonly provider: string;
  readonly month: string;
  readonly timeZone: string;
  readonly responses: number;
  readonly states: Readonly<Record<CompletionState, number>>;
  readonly missingUsage: number;
  readonly withIssues: number;
  readonly repeatsIgnored: number;
  readonly conflictsIgnored: number;
  readonly reconciled: number;
  readonly tokens: Readonly<Record<CountField, CountTotal>>;
  readonly cost: {
    readonly known: readonly { readonly currency: string; readonly amount: string }[];
    readonly unknownResponses: number;
    readonly unknownReasons: Readonly<Record<string, number>>;
    readonly pricingVersions: readonly string[];
  };
  // Billed apart from the responses, so none of the numbers above include them.
  readonly transcriptions: {
    readonly count: number;
    readonly known: readonly { readonly currency: string; readonly amount: string }[];
    readonly unknown: number;
  };
  readonly warning: WarningState;
};

export type SummaryRequest = {
  readonly profile: string;
  readonly provider: string;
  readonly month: string;
  readonly timeZone: string;
  readonly threshold?: Threshold;
};

const warningFor = (
  threshold: Threshold | undefined,
  known: ReadonlyMap<string, bigint>,
  unknownResponses: number,
): WarningState => {
  if (threshold === undefined) return { state: "disabled" };
  if ((known.get(threshold.currency) ?? 0n) >= amountToPico(threshold.amount))
    return { state: "crossed", threshold };
  const otherCurrency = [...known.keys()].some((currency) => currency !== threshold.currency);
  return unknownResponses > 0 || otherCurrency
    ? { state: "incomplete", threshold }
    : { state: "below", threshold };
};

const knownCosts = (entries: readonly LedgerEntry[]): ReadonlyMap<string, bigint> => {
  const known = new Map<string, bigint>();
  for (const { estimate } of entries)
    if (estimate.kind === "known")
      known.set(
        estimate.currency,
        (known.get(estimate.currency) ?? 0n) + BigInt(estimate.picoUnits),
      );
  return known;
};

const amounts = (known: ReadonlyMap<string, bigint>) =>
  [...known.entries()]
    .toSorted(([left], [right]) => left.localeCompare(right))
    .map(([currency, pico]) => ({ currency, amount: formatAmount(pico) }));

const requestError = (request: SummaryRequest): string | undefined => {
  if (!matches(profilePattern, request.profile)) return "invalid profile";
  if (!matches(providerPattern, request.provider)) return "invalid provider";
  if (!matches(monthPattern, request.month)) return "month must be YYYY-MM";
  if (typeof request.timeZone !== "string" || !validTimeZone(request.timeZone))
    return "unknown IANA time zone";
  const { threshold } = request;
  if (
    threshold !== undefined &&
    (!matches(ratePattern, threshold.amount) || !matches(currencyPattern, threshold.currency))
  )
    return "threshold needs a decimal amount and a currency code";
  return undefined;
};

export const monthlySummary = (
  ledger: UsageLedger,
  request: SummaryRequest,
): Result<MonthlySummary> => {
  const problem = requestError(request);
  if (problem !== undefined) return err(problem);
  const billed = [...ledger.entries.values()].filter(
    (entry) =>
      entry.profile === request.profile &&
      entry.provider === request.provider &&
      monthOf(entry.completedAt, request.timeZone) === request.month,
  );
  const entries = billed.filter((entry) => entry.kind === undefined);
  const transcriptions = billed.filter((entry) => entry.kind === "transcription");
  const states = Object.fromEntries(completionStates.map((state) => [state, 0])) as Record<
    CompletionState,
    number
  >;
  const tokens = Object.fromEntries(
    countFields.map((name) => [name, { known: 0, unknownResponses: 0 }]),
  ) as Record<CountField, { known: number; unknownResponses: number }>;
  const known = knownCosts(entries);
  const unknownReasons: Record<string, number> = {};
  const versions = new Set<string>();
  let unknownResponses = 0;
  for (const entry of entries) {
    states[entry.state] += 1;
    for (const name of countFields) {
      const value = entry.usage?.[name] ?? null;
      if (value === null) tokens[name].unknownResponses += 1;
      else tokens[name].known += value;
    }
    if (entry.estimate.pricingVersion !== null) versions.add(entry.estimate.pricingVersion);
    if (entry.estimate.kind === "unknown") {
      unknownResponses += 1;
      unknownReasons[entry.estimate.reason] = (unknownReasons[entry.estimate.reason] ?? 0) + 1;
    }
  }
  return ok({
    profile: request.profile,
    provider: request.provider,
    month: request.month,
    timeZone: request.timeZone,
    responses: entries.length,
    states,
    missingUsage: entries.filter((entry) => entry.usage === null).length,
    withIssues: entries.filter((entry) => (entry.usage?.issues.length ?? 0) > 0).length,
    repeatsIgnored: entries.reduce((sum, entry) => sum + entry.repeats, 0),
    conflictsIgnored: entries.reduce((sum, entry) => sum + entry.conflicts, 0),
    reconciled: entries.filter((entry) => entry.reconciled).length,
    tokens,
    cost: {
      known: amounts(known),
      unknownResponses,
      unknownReasons,
      pricingVersions: [...versions].toSorted(),
    },
    transcriptions: {
      count: transcriptions.length,
      known: amounts(knownCosts(transcriptions)),
      unknown: transcriptions.filter((entry) => entry.estimate.kind === "unknown").length,
    },
    warning: warningFor(request.threshold, known, unknownResponses),
  });
};

export type ConversationCost = {
  readonly conversation: string;
  readonly completedAt: string;
  // The duration the provider reported, or null without a report. It can grow until settled.
  readonly seconds: number | null;
  // The session and all its separately charged work that is known, at least.
  readonly cost: string;
  readonly settled: boolean;
  // The cost divided by the reported minutes, or null while either isn't known.
  readonly perMinute: string | null;
  // Whether an approved test ran it, and not the person's own use.
  readonly evaluation: boolean;
};

export type OfficialSummary = {
  readonly currency: string;
  readonly month: string;
  readonly timeZone: string;
  readonly latest?: ConversationCost;
  // The month's conversations, the newest first.
  readonly conversations: readonly ConversationCost[];
  readonly spend: {
    // All of the month's known Official spend: everything below, and answers and transcriptions.
    readonly known: string;
    readonly live: string;
    readonly backend: string;
    // The part of known that approved tests spent.
    readonly evaluation: string;
    // Charges whose cost isn't known in full, so known is a lower bound while there are any.
    readonly incomplete: number;
    readonly liveIncomplete: number;
  };
};

export type OfficialRequest = Omit<SummaryRequest, "provider" | "threshold"> & {
  readonly liveProvider: string;
  readonly realtimeProvider: string;
  readonly currency: string;
};

export const officialSummary = (
  ledger: UsageLedger,
  request: OfficialRequest,
): Result<OfficialSummary> => {
  const { currency, liveProvider, realtimeProvider, month, timeZone, profile } = request;
  const problem = [liveProvider, realtimeProvider]
    .map((provider) =>
      requestError({ profile, provider, month, timeZone, threshold: { amount: "0", currency } }),
    )
    .find((found) => found !== undefined);
  if (problem !== undefined) return err(problem);
  const all = [...ledger.entries.values()].filter(
    ({ kind, profile: owner, provider }) =>
      owner === profile &&
      kind !== "turn" &&
      (provider === liveProvider || provider === realtimeProvider),
  );
  const complete = ({ estimate, conflicts }: LedgerEntry) =>
    estimate.kind === "known" && estimate.currency === currency && conflicts === 0;
  const spent = (entries: readonly LedgerEntry[]) =>
    entries.reduce((sum, { estimate }) => {
      const unit = estimate.kind === "known" ? estimate.currency : estimate.atLeast?.currency;
      return unit === currency ? sum + (picoOf(estimate) ?? 0n) : sum;
    }, 0n);
  const costOf = (session: LedgerEntry): ConversationCost => {
    const parts = all.filter(({ conversation }) => conversation === session.conversation);
    const settled = parts.every(complete);
    const pico = spent(parts);
    const { seconds = null } = session;
    return {
      conversation: session.conversation ?? "",
      completedAt: session.completedAt,
      seconds,
      cost: formatAmount(pico),
      settled,
      perMinute:
        settled && session.final === true && seconds !== null && seconds > 0
          ? formatAmount((pico * 60_000_000n) / BigInt(Math.round(seconds * 1_000_000)))
          : null,
      evaluation: session.trial === true,
    };
  };
  const sessions = all
    .filter(({ kind }) => kind === "live")
    .toSorted((left, right) => (left.completedAt < right.completedAt ? 1 : -1));
  const inMonth = (entry: LedgerEntry) => monthOf(entry.completedAt, timeZone) === month;
  const billed = all.filter(inMonth);
  const live = billed.filter(({ kind }) => kind === "live");
  const [latest] = sessions;
  return ok({
    currency,
    month,
    timeZone,
    ...(latest === undefined ? {} : { latest: costOf(latest) }),
    conversations: sessions.filter(inMonth).map(costOf),
    spend: {
      known: formatAmount(spent(billed)),
      live: formatAmount(spent(live)),
      backend: formatAmount(spent(billed.filter(({ kind }) => kind === "backend"))),
      evaluation: formatAmount(spent(billed.filter(({ trial }) => trial === true))),
      incomplete: billed.filter((entry) => !complete(entry)).length,
      liveIncomplete: live.filter((entry) => !complete(entry)).length,
    },
  });
};

export const snapshotFormat = "butler-provider-usage";
export const snapshotVersion = 1;

export type UsageSnapshot = {
  readonly format: typeof snapshotFormat;
  readonly version: typeof snapshotVersion;
  readonly entries: readonly LedgerEntry[];
};

export const usageSnapshot = (ledger: UsageLedger): UsageSnapshot => ({
  format: snapshotFormat,
  version: snapshotVersion,
  entries: [...ledger.entries.entries()]
    .toSorted(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(([, entry]) => entry),
});

const projectAtLeast = (value: unknown) => {
  const fields = record(value);
  return matches(currencyPattern, fields?.currency) &&
    matches(picoPattern, fields?.picoUnits) &&
    instantMs(fields?.priceEffectiveFrom) !== undefined
    ? {
        currency: fields?.currency as string,
        picoUnits: fields?.picoUnits as string,
        priceEffectiveFrom: fields?.priceEffectiveFrom as string,
      }
    : undefined;
};

const projectEstimate = (estimate: unknown): Result<Estimate> => {
  const fields = record(estimate);
  if (fields?.kind === "known")
    return matches(currencyPattern, fields.currency) &&
      matches(picoPattern, fields.picoUnits) &&
      typeof fields.pricingVersion === "string" &&
      instantMs(fields.priceEffectiveFrom) !== undefined
      ? ok({
          kind: "known",
          currency: fields.currency as string,
          picoUnits: fields.picoUnits as string,
          pricingVersion: fields.pricingVersion,
          priceEffectiveFrom: fields.priceEffectiveFrom as string,
        })
      : err("known-estimate");
  const atLeast = projectAtLeast(fields?.atLeast);
  if (fields?.atLeast !== undefined && atLeast === undefined) return err("unknown-estimate");
  return fields?.kind === "unknown" &&
    (unknownCostReasons as readonly unknown[]).includes(fields.reason) &&
    (fields.pricingVersion === null || typeof fields.pricingVersion === "string")
    ? ok({
        kind: "unknown",
        reason: fields.reason as UnknownCostReason,
        pricingVersion: fields.pricingVersion,
        ...(atLeast === undefined ? {} : { atLeast }),
      })
    : err("unknown-estimate");
};

const pick = <K extends string>(value: Readonly<Record<string, unknown>>, keys: readonly K[]) =>
  Object.fromEntries(keys.map((key) => [key, value[key]])) as Record<K, unknown>;

export const loadUsageLedger = (snapshot: unknown): Result<UsageLedger> => {
  const fields = record(snapshot);
  if (fields?.format !== snapshotFormat) return err("not a Boopler usage snapshot");
  if (fields.version !== snapshotVersion) return err("unsupported usage snapshot version");
  if (!Array.isArray(fields.entries)) return err("usage snapshot needs entries");
  const entries = new Map<string, LedgerEntry>();
  for (const [index, raw] of fields.entries.entries()) {
    const entry = record(raw);
    if (entry === undefined) return err(`entry ${index} is not an object`);
    const completion = projectCompletion(
      pick(entry, [
        "profile",
        "provider",
        "model",
        "responseId",
        "completedAt",
        "state",
        "usage",
        "kind",
        "seconds",
        "turn",
        "trial",
        "conversation",
        "session",
        "final",
        "unpriced",
        "calls",
      ]) as Completion,
    );
    if (!completion.ok) return err(`entry ${index}: ${completion.error}`);
    const estimate = projectEstimate(entry.estimate);
    if (!estimate.ok) return err(`entry ${index}: invalid ${estimate.error}`);
    if (
      !isCount(entry.repeats) ||
      !isCount(entry.conflicts) ||
      typeof entry.reconciled !== "boolean"
    )
      return err(`entry ${index}: invalid counters`);
    const key = identityKey(completion.value);
    if (entries.has(key)) return err(`entry ${index}: repeated identity`);
    entries.set(key, {
      ...completion.value,
      estimate: estimate.value,
      repeats: entry.repeats,
      conflicts: entry.conflicts,
      reconciled: entry.reconciled,
    });
  }
  return ok({ entries });
};

export const formatPico = (picoUnits: string, places = 6) =>
  formatAmount(BigInt(picoUnits), places);
