// The synthetic trial's tools. The bound-calendar mode in calendar-bound.ts
// also reads single events and edits them.
export const calendarTools = ["list_events", "create_event", "delete_event"] as const;
export const boundCalendarTools = [
  "list_events",
  "get_event",
  "create_event",
  "update_event",
  "delete_event",
] as const;
export type CalendarTool = (typeof boundCalendarTools)[number];

export const testTitlePrefix = "Boopler test";

export type ToolResult = {
  readonly isError?: boolean;
  readonly structuredContent?: unknown;
  readonly content?: readonly { readonly type: string; readonly text?: string }[];
};

export type TransportReply =
  | { readonly kind: "result"; readonly result: ToolResult }
  | { readonly kind: "refused"; readonly reason: string }
  | { readonly kind: "blocked" }
  | ProviderChallenge;

export type ProviderChallenge = {
  readonly kind: "challenge";
  readonly prompt: string;
  readonly respond: (answer: "yes" | "no", signal: AbortSignal) => Promise<TransportReply>;
  readonly cancel: () => void;
};

export type CalendarTransport = {
  readonly account: () => string | undefined;
  readonly call: (
    tool: CalendarTool,
    args: Readonly<Record<string, unknown>>,
    signal: AbortSignal,
  ) => Promise<TransportReply>;
};

export type CalendarBinding = {
  readonly account: string;
  readonly calendarId: string;
  readonly device: string;
};

export type Speaker = { readonly device: string; readonly account: string; readonly turn: number };

export type LocalRange = {
  readonly start: string;
  readonly end: string;
  readonly timeZone: string;
};

export type CreateRequest = LocalRange & { readonly title: string; readonly calendarId?: string };

export type DeleteRequest = { readonly eventId?: string; readonly title?: string };

export type CalendarEvent = {
  readonly id: string;
  readonly title: string;
  readonly start: string;
  readonly end: string;
  readonly timeZone?: string;
  readonly trialEvent: boolean;
};

export type EventChoice = { readonly eventId: string; readonly title: string } & LocalRange;

export type Refusal = { readonly ok: false; readonly code: string };

export type PreparedCalendarAction =
  | { readonly kind: "create"; readonly request: CreateRequest }
  | { readonly kind: "delete"; readonly event: EventChoice };

export type CalendarActionResult =
  | Refusal
  | CalendarChallenge
  | {
      readonly ok: true;
      readonly outcome:
        | "declined"
        | "cancelled"
        | "unclear"
        | "created"
        | "deleted"
        | "refused"
        | "unknown";
      readonly verified?: boolean;
      readonly eventId?: string;
      readonly speak: string;
    };

export type CalendarChallenge = {
  readonly ok: true;
  readonly outcome: "challenge";
  readonly speak: string;
  readonly respond: (answer: "yes" | "no", signal: AbortSignal) => Promise<CalendarActionResult>;
  readonly cancel: () => void;
};

export type RecordState = "created" | "deleting" | "deleted-unverified" | "gone";

export type TrialRecord = EventChoice & {
  readonly marker: string;
  readonly summary: string;
  readonly account: string;
  readonly calendarId: string;
  readonly trial: string;
  readonly state: RecordState;
};

export type DiagnosticEvent = {
  readonly event: string;
  readonly tool?: CalendarTool;
  readonly code?: string;
  readonly outcome?: string;
};

export type TrialOptions = {
  readonly trial: string;
  readonly binding: Partial<CalendarBinding>;
  readonly transport: CalendarTransport;
  readonly newId?: () => string;
  readonly callTimeoutMs?: number;
  readonly onDiagnostic?: (event: DiagnosticEvent) => void;
};

const emailLike = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const localTime = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/;

export const checkBinding = (
  trial: string,
  binding: Partial<CalendarBinding>,
): CalendarBinding | string => {
  const { account, calendarId, device } = binding;
  if (trial.trim() === "") return "missing-trial";
  if (account === undefined || !emailLike.test(account)) return "missing-account";
  if (calendarId === undefined || calendarId.trim() !== calendarId || calendarId === "")
    return "missing-calendar";
  if (calendarId.toLowerCase() === "primary") return "implicit-calendar";
  if (device === undefined || device.trim() === "") return "missing-device";
  return Object.freeze({ account, calendarId, device });
};

export const normalize = (text: string) =>
  text
    .toLowerCase()
    .replace(/[.,!?;:"'„“”«»()]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

export const withSeconds = (time: string) => (time.length === 16 ? `${time}:00` : time);

const validZone = (timeZone: string) => {
  try {
    const resolved = new Intl.DateTimeFormat("en", { timeZone }).resolvedOptions().timeZone;
    return resolved.includes("/") || resolved === "UTC";
  } catch {
    return false;
  }
};

const validDate = (value: string) => {
  const time = Date.parse(value + "Z");
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 19) === value;
};

export const checkRange = (range: LocalRange): LocalRange | string => {
  if (!localTime.test(range.start) || !localTime.test(range.end)) return "bad-time";
  const start = withSeconds(range.start);
  const end = withSeconds(range.end);
  if (end <= start || !validDate(start) || !validDate(end)) return "bad-time";
  if (!validZone(range.timeZone)) return "bad-time-zone";
  return { start, end, timeZone: range.timeZone };
};

const cleanTitle = (title: string) => {
  const words = title
    .replace(/[\p{Cc}[\]]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  // Events from before the product was called Boopler carry "Buttler test" or "Butler test".
  const bare = words.replace(/^(?:boopler|butt?ler) test[\s:–-]*/i, "");
  return bare.slice(0, 60).trim();
};

const choiceOf = (record: TrialRecord): EventChoice => ({
  eventId: record.eventId,
  title: record.title,
  start: record.start,
  end: record.end,
  timeZone: record.timeZone,
});

const asRecord = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

export const contentOf = (result: ToolResult): Record<string, unknown> | undefined => {
  const structured = asRecord(result.structuredContent);
  if (structured !== undefined) return structured;
  const text = result.content?.find((part) => part.type === "text")?.text;
  if (text === undefined) return undefined;
  try {
    return asRecord(JSON.parse(text));
  } catch {
    return undefined;
  }
};

export const timeOf = (value: unknown) => {
  const time = asRecord(value);
  const at = time?.dateTime ?? time?.date;
  return {
    at: typeof at === "string" ? at : "",
    timeZone: typeof time?.timeZone === "string" ? time.timeZone : undefined,
  };
};

type ListedEvent = {
  readonly id: string;
  readonly summary: string;
  readonly start: string;
  readonly end: string;
  readonly timeZone?: string;
  readonly cancelled: boolean;
};

const parseEvent = (value: unknown): ListedEvent | undefined => {
  const event = asRecord(value);
  if (event === undefined || typeof event.id !== "string" || event.id === "") return undefined;
  const start = timeOf(event.start);
  return {
    id: event.id,
    summary: typeof event.summary === "string" ? event.summary : "",
    start: start.at,
    end: timeOf(event.end).at,
    timeZone: start.timeZone,
    cancelled: event.status === "cancelled",
  };
};

const listedEvents = (
  result: ToolResult,
  wholeAnswer: boolean,
): readonly ListedEvent[] | undefined => {
  const content = contentOf(result);
  if (content === undefined) return undefined;
  if (wholeAnswer && content.nextPageToken !== undefined) return undefined;
  const events = content.events;
  if (!Array.isArray(events)) return undefined;
  const parsed = events.map(parseEvent);
  return parsed.every((event) => event !== undefined)
    ? (parsed as readonly ListedEvent[])
    : undefined;
};

const shiftDays = (time: string, days: number) =>
  new Date(Date.parse(`${time}Z`) + days * 86_400_000).toISOString().slice(0, 19);

export const verificationWindowDays = 366;

export const localEventTime = (dateTime: string, timeZone: string) => {
  if (localTime.test(dateTime)) return withSeconds(dateTime);
  const date = new Date(dateTime);
  if (!Number.isFinite(date.getTime())) return undefined;
  const parts = new Intl.DateTimeFormat("sv-SE", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hourCycle: "h23",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  return `${values.year}-${values.month}-${values.day}T${values.hour}:${values.minute}:${values.second}`;
};

const markerWindow = (event: LocalRange): LocalRange => ({
  start: shiftDays(event.start, -verificationWindowDays),
  end: shiftDays(event.end, verificationWindowDays),
  timeZone: event.timeZone,
});

type CallOutcome =
  | { readonly kind: "result"; readonly result: ToolResult }
  | { readonly kind: "refused" }
  | { readonly kind: "unknown" }
  | { readonly kind: "blocked" }
  | ProviderChallenge;

type Call = { readonly outcome: CallOutcome; readonly late?: Promise<CallOutcome> };

type CreateAction = {
  readonly kind: "create";
  readonly title: string;
  readonly summary: string;
  readonly marker: string;
} & LocalRange;

type DeleteAction = { readonly kind: "delete"; readonly eventId: string };

type Unresolved = CreateAction | DeleteAction;

const deleteReceipt = (outcome: CallOutcome, action: DeleteAction) => {
  if (outcome.kind !== "result") return false;
  return contentOf(outcome.result)?.id === action.eventId;
};

const confirmedId = (outcome: CallOutcome, action: CreateAction) => {
  if (outcome.kind !== "result") return undefined;
  const created = contentOf(outcome.result);
  const eventId = created?.id;
  const summary = created?.summary;
  if (typeof eventId !== "string" || eventId === "") return undefined;
  if (typeof summary !== "string" || !summary.includes(action.marker)) return undefined;
  return eventId;
};

const createArgs = (action: CreateAction) => ({
  summary: action.summary,
  description: `Synthetic event of Boopler trial marker ${action.marker}. Safe to delete.`,
  startTime: action.start,
  endTime: action.end,
  timeZone: action.timeZone,
  notificationLevel: "NONE",
  useDefaultReminders: false,
  addGoogleMeetUrl: false,
  visibility: "private",
});

const deleteArgs = (action: DeleteAction) => ({
  eventId: action.eventId,
  notificationLevel: "NONE",
});

export const openCalendarTrial = (
  options: TrialOptions,
):
  | { readonly ok: true; readonly trial: CalendarTrial }
  | { readonly ok: false; readonly code: string } => {
  const binding = checkBinding(options.trial, options.binding);
  if (typeof binding === "string") return { ok: false, code: binding };
  return { ok: true, trial: createTrial(options, binding) };
};

export type CalendarTrial = ReturnType<typeof createTrial>;

const createTrial = (options: TrialOptions, binding: CalendarBinding) => {
  const {
    trial,
    transport,
    newId = () => crypto.randomUUID(),
    callTimeoutMs = 15_000,
    onDiagnostic = () => {},
  } = options;
  const records: TrialRecord[] = [];
  let unresolved: Unresolved | undefined;
  let inFlight = false;
  let providerPending: ProviderChallenge | undefined;

  const refuse = (code: string): Refusal => {
    onDiagnostic({ event: "refused", code });
    return { ok: false, code };
  };

  const accountProblem = () =>
    transport.account() === binding.account ? undefined : "account-changed";

  const speakerProblem = (speaker: Speaker) => {
    const account = accountProblem();
    if (account !== undefined) return account;
    if (speaker.device !== binding.device) return "device-mismatch";
    if (speaker.account !== binding.account) return "account-mismatch";
    return undefined;
  };

  const operatorReason = () => {
    if (unresolved !== undefined) return `${unresolved.kind}-outcome-unknown`;
    if (records.some(({ state }) => state === "deleted-unverified")) return "cleanup-not-verified";
    return undefined;
  };

  const writeBlock = () => (inFlight || providerPending ? "write-in-flight" : operatorReason());

  const callTool = async (
    tool: CalendarTool,
    args: Readonly<Record<string, unknown>>,
    signal?: AbortSignal,
    continuation?: ProviderChallenge,
    answer: "yes" | "no" = "yes",
  ): Promise<Call> => {
    if (accountProblem() !== undefined) return { outcome: { kind: "refused" } };
    if (signal?.aborted) return { outcome: { kind: "refused" } };
    const controller = new AbortController();
    const stop = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let timedOut = false;
    const timeout = new Promise<CallOutcome>((resolve) => {
      timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
        resolve({ kind: "unknown" });
      }, callTimeoutMs);
    });
    const dropped = new Promise<CallOutcome>((resolve) => {
      if (tool !== "list_events" || !signal) return;
      signal.addEventListener("abort", () => resolve({ kind: "refused" }), { once: true });
    });
    const settled = Promise.resolve()
      .then(() => {
        if (stop.aborted || accountProblem() !== undefined)
          return { kind: "refused", reason: "account-or-capture-changed" } as const;
        return continuation
          ? continuation.respond(answer, stop)
          : transport.call(tool, Object.freeze({ ...args, calendarId: binding.calendarId }), stop);
      })
      .then(
        (reply): CallOutcome =>
          reply.kind === "refused"
            ? { kind: "refused" }
            : reply.kind === "challenge" || reply.kind === "blocked"
              ? reply
              : reply.result.isError === true
                ? { kind: "unknown" }
                : { kind: "result", result: reply.result },
        (): CallOutcome => ({ kind: "unknown" }),
      );
    try {
      const outcome = await Promise.race([settled, timeout, dropped]);
      onDiagnostic({ event: "call", tool, outcome: outcome.kind });
      if (outcome.kind === "challenge" && stop.aborted) {
        outcome.cancel();
        return { outcome: { kind: "refused" } };
      }
      return timedOut ? { outcome, late: settled } : { outcome };
    } finally {
      clearTimeout(timer);
    }
  };

  const readRange = async (range: LocalRange, fullText?: string, signal?: AbortSignal) => {
    const { outcome } = await callTool(
      "list_events",
      {
        startTime: range.start,
        endTime: range.end,
        timeZone: range.timeZone,
        pageSize: 50,
        ...(fullText === undefined ? {} : { fullText }),
      },
      signal,
    );
    if (outcome.kind === "challenge") outcome.cancel();
    if (outcome.kind !== "result") return undefined;
    return listedEvents(outcome.result, fullText !== undefined);
  };

  const readMarker = (event: LocalRange & { readonly marker: string }) =>
    readRange(markerWindow(event), event.marker);

  const verifyGone = async (record: TrialRecord) => {
    const events = await readMarker(record);
    if (events === undefined) return "unknown" as const;
    const present = events.some(({ id, cancelled }) => id === record.eventId && !cancelled);
    return present ? ("present" as const) : ("gone" as const);
  };

  const setState = (eventId: string, state: RecordState) => {
    const index = records.findIndex((record) => record.eventId === eventId);
    const record = records[index];
    if (record === undefined) return undefined;
    const next = { ...record, state };
    records[index] = next;
    return next;
  };

  const recordCreated = (action: CreateAction, eventId: string) => {
    records.push({
      eventId,
      title: action.title,
      start: action.start,
      end: action.end,
      timeZone: action.timeZone,
      marker: action.marker,
      summary: action.summary,
      account: binding.account,
      calendarId: binding.calendarId,
      trial,
      state: "created",
    });
    onDiagnostic({ event: "recorded", outcome: "created" });
  };

  const list = async (
    speaker: Speaker,
    range: LocalRange,
    signal?: AbortSignal,
  ): Promise<Refusal | { readonly ok: true; readonly events: readonly CalendarEvent[] }> => {
    const problem = speakerProblem(speaker);
    if (problem !== undefined) return refuse(problem);
    const checked = checkRange(range);
    if (typeof checked === "string") return refuse(checked);
    const events = await readRange(checked, undefined, signal);
    if (events === undefined) return refuse("read-failed");
    const ours = new Set(records.map(({ eventId }) => eventId));
    return {
      ok: true,
      events: events
        .filter(({ cancelled }) => !cancelled)
        .map(({ id, summary, start, end, timeZone }) => ({
          id,
          title: summary,
          start,
          end,
          ...(timeZone === undefined ? {} : { timeZone }),
          trialEvent: ours.has(id),
        })),
    };
  };

  const prepareCreate = (
    speaker: Speaker,
    request: CreateRequest,
  ): Refusal | { ok: true; action: PreparedCalendarAction } => {
    const problem = speakerProblem(speaker) ?? writeBlock();
    if (problem !== undefined) return refuse(problem);
    if (request.calendarId !== undefined && request.calendarId !== binding.calendarId)
      return refuse("calendar-not-bound");
    const range = checkRange(request);
    if (typeof range === "string") return refuse(range);
    const title = cleanTitle(request.title);
    if (title === "") return refuse("missing-title");
    return { ok: true, action: { kind: "create", request: { title, ...range } } };
  };

  const eligible = () => records.filter(({ state }) => state === "created");

  const prepareDelete = (
    speaker: Speaker,
    request: DeleteRequest,
  ): Refusal | { ok: true; actions: readonly PreparedCalendarAction[] } => {
    const problem = speakerProblem(speaker) ?? writeBlock();
    if (problem !== undefined) return refuse(problem);
    const wanted = request.title === undefined ? undefined : normalize(cleanTitle(request.title));
    const matches = eligible().filter(({ eventId, title }) =>
      request.eventId !== undefined
        ? eventId === request.eventId
        : wanted === undefined || normalize(title).includes(wanted),
    );
    if (matches.length === 0) return refuse("not-eligible");
    return {
      ok: true,
      actions: matches.map((record) => ({ kind: "delete", event: choiceOf(record) })),
    };
  };

  const settleLateCreate = (action: CreateAction, late: CallOutcome) => {
    if (unresolved !== action) return;
    const eventId = confirmedId(late, action);
    if (late.kind === "refused" || late.kind === "blocked" || late.kind === "challenge")
      unresolved = undefined;
    if (late.kind === "challenge") late.cancel();
    if (eventId !== undefined) {
      recordCreated(action, eventId);
      unresolved = undefined;
    }
    onDiagnostic({ event: "late-reply", tool: "create_event", outcome: late.kind });
  };

  const settleLateDelete = (action: DeleteAction, late: CallOutcome) => {
    if (unresolved !== action) return;
    const receipt = deleteReceipt(late, action);
    if (late.kind === "challenge") late.cancel();
    const refused = late.kind === "refused" || late.kind === "blocked" || late.kind === "challenge";
    if (refused) setState(action.eventId, "created");
    if (receipt) setState(action.eventId, "deleted-unverified");
    if (refused || receipt) unresolved = undefined;
    onDiagnostic({ event: "late-reply", tool: "delete_event", outcome: late.kind });
  };

  const settleCreate = async (
    action: CreateAction,
    { outcome, late }: Call,
  ): Promise<CalendarActionResult> => {
    if (outcome.kind === "challenge") return challenge(action, outcome);
    if (outcome.kind === "blocked")
      return {
        ok: true,
        outcome: "refused",
        speak: "Google Calendar requires an authorization step I cannot complete by voice.",
      };
    if (outcome.kind === "refused")
      return {
        ok: true,
        outcome: "refused",
        speak: "Google Calendar refused the test event. Nothing was added.",
      };
    const eventId = confirmedId(outcome, action);
    if (eventId === undefined) {
      unresolved = action;
      void late?.then((reply) => settleLateCreate(action, reply));
      onDiagnostic({ event: "unresolved", outcome: "create" });
      return {
        ok: true,
        outcome: "unknown",
        speak:
          "I couldn't confirm whether the test event was added. I'll make no other change until that's settled.",
      };
    }
    recordCreated(action, eventId);
    return {
      ok: true,
      outcome: "created",
      eventId,
      speak: `Added the test event "${action.title}".`,
    };
  };

  const settleDelete = async (
    action: DeleteAction,
    { outcome, late }: Call,
  ): Promise<CalendarActionResult> => {
    const target = records.find(({ eventId }) => eventId === action.eventId);
    if (target === undefined) return refuse("not-eligible");
    if (outcome.kind === "challenge") return challenge(action, outcome);
    if (outcome.kind === "blocked") {
      setState(action.eventId, "created");
      return {
        ok: true,
        outcome: "refused",
        speak: "Google Calendar requires an authorization step I cannot complete by voice.",
      };
    }
    if (outcome.kind === "refused") {
      setState(action.eventId, "created");
      return {
        ok: true,
        outcome: "refused",
        speak: "Google Calendar refused to remove the test event. It is still there.",
      };
    }
    if (!deleteReceipt(outcome, action)) {
      unresolved = action;
      void late?.then((reply) => settleLateDelete(action, reply));
      onDiagnostic({ event: "unresolved", outcome: "delete" });
      return {
        ok: true,
        outcome: "unknown",
        speak:
          "I couldn't confirm whether the test event was removed. I'll check before any other change.",
      };
    }
    const deleted = setState(action.eventId, "deleted-unverified") ?? target;
    const verified = (await verifyGone(deleted)) === "gone";
    if (verified) setState(action.eventId, "gone");
    return {
      ok: true,
      outcome: "deleted",
      verified,
      eventId: action.eventId,
      speak: verified
        ? `Removed the test event "${target.title}".`
        : `Google Calendar accepted the removal, but I couldn't confirm the event is gone.`,
    };
  };

  const settle = (action: Unresolved, call: Call) =>
    action.kind === "create" ? settleCreate(action, call) : settleDelete(action, call);

  const challenge = (action: Unresolved, provider: ProviderChallenge): CalendarActionResult => {
    providerPending = provider;
    const cancel = () => {
      if (providerPending !== provider) return;
      providerPending = undefined;
      provider.cancel();
      if (action.kind === "delete") setState(action.eventId, "created");
    };
    return {
      ok: true,
      outcome: "challenge",
      speak: provider.prompt,
      cancel,
      respond: async (answer, signal) => {
        if (providerPending !== provider) return refuse("stale-provider-challenge");
        if (accountProblem() || signal.aborted) {
          cancel();
          return refuse("provider-authorization-blocked");
        }
        if (answer === "no") {
          cancel();
          return { ok: true, outcome: "declined", speak: "Okay, nothing changed." };
        }
        providerPending = undefined;
        inFlight = true;
        try {
          const call =
            action.kind === "create"
              ? await callTool("create_event", createArgs(action), signal, provider, answer)
              : await callTool("delete_event", deleteArgs(action), signal, provider, answer);
          return await settle(action, call);
        } finally {
          inFlight = false;
        }
      },
    };
  };

  const dispatch = async (
    speaker: Speaker,
    prepared: PreparedCalendarAction,
    signal: AbortSignal,
  ): Promise<CalendarActionResult> => {
    const problem = speakerProblem(speaker) ?? writeBlock();
    if (problem !== undefined) return refuse(problem);
    if (signal.aborted) return refuse("cancelled");
    inFlight = true;
    try {
      if (prepared.kind === "create") {
        const range = checkRange(prepared.request);
        const title = cleanTitle(prepared.request.title);
        if (
          typeof range === "string" ||
          !title ||
          (prepared.request.calendarId !== undefined &&
            prepared.request.calendarId !== binding.calendarId)
        )
          return refuse("invalid-event");
        const marker = `bt-${newId().replaceAll("-", "").slice(0, 12)}`;
        const action: CreateAction = {
          kind: "create",
          title,
          marker,
          summary: `${testTitlePrefix}: ${title} [${marker}]`,
          ...range,
        };
        return await settleCreate(
          action,
          await callTool("create_event", createArgs(action), signal),
        );
      }
      const target = eligible().find(({ eventId }) => eventId === prepared.event.eventId);
      if (!target || JSON.stringify(choiceOf(target)) !== JSON.stringify(prepared.event))
        return refuse("target-changed");
      const action: DeleteAction = { kind: "delete", eventId: target.eventId };
      setState(action.eventId, "deleting");
      return await settleDelete(action, await callTool("delete_event", deleteArgs(action), signal));
    } finally {
      inFlight = false;
    }
  };

  const inspectCreate = async (action: CreateAction) => {
    const events = await readMarker(action);
    if (events === undefined) return "read-inconclusive" as const;
    const found = events.some(
      ({ summary, cancelled }) => !cancelled && summary.includes(action.marker),
    );
    return found ? ("found-unconfirmed" as const) : ("not-found-yet" as const);
  };

  const inspectDelete = async (action: DeleteAction) => {
    const target = records.find(({ eventId }) => eventId === action.eventId);
    if (target === undefined) return "read-inconclusive" as const;
    const found = await verifyGone(target);
    if (found === "unknown") return "read-inconclusive" as const;
    return found === "present" ? ("still-present" as const) : ("not-seen" as const);
  };

  const reconcile = async () => {
    if (inFlight || providerPending) return refuse("write-in-flight");
    const account = accountProblem();
    if (account !== undefined) return refuse(account);
    const open = unresolved;
    const result =
      open === undefined
        ? "nothing-to-reconcile"
        : open.kind === "create"
          ? await inspectCreate(open)
          : await inspectDelete(open);
    for (const unverified of records.filter(({ state }) => state === "deleted-unverified")) {
      if ((await verifyGone(unverified)) === "gone") setState(unverified.eventId, "gone");
    }
    onDiagnostic({ event: "reconciled", outcome: result });
    return { ok: true as const, result, operator: operatorReason() };
  };

  const status = () => {
    const passed =
      records.length > 0 &&
      records.every(({ state }) => state === "gone") &&
      unresolved === undefined &&
      !inFlight &&
      providerPending === undefined;
    return {
      trial,
      passed,
      writesBlocked: writeBlock(),
      operator: operatorReason(),
      unresolved: unresolved?.kind,
      events: records.map(({ eventId, marker, state }) => ({ eventId, marker, state })),
    };
  };

  return { list, prepareCreate, prepareDelete, dispatch, reconcile, status };
};
