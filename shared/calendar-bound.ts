import {
  openPendingStore,
  type EventDetails,
  type PendingChange,
  type PendingStore,
  type PendingWrite,
} from "./calendar-pending.ts";
import {
  checkRange,
  contentOf,
  localEventTime,
  normalize,
  timeOf,
  type CalendarActionResult,
  type CalendarBinding,
  type CalendarChallenge,
  type CalendarTool,
  type CalendarTransport,
  type DiagnosticEvent,
  type LocalRange,
  type ProviderChallenge,
  type Refusal,
  type Speaker,
  type ToolResult,
} from "./calendar.ts";

// The normal Calendar tools on one calendar the person bound in setup: list,
// search and read events, add, edit, move and remove them. Every call carries
// the bound calendar ID; the model can't name another calendar or account.
// The synthetic trial in calendar.ts stays separate, with its labels and IDs.

export type BoundOptions = {
  readonly binding: Partial<CalendarBinding>;
  readonly transport: CalendarTransport;
  // Where an unsettled change is kept across restarts; in memory only without it.
  readonly pendingFile?: string;
  readonly now?: () => number;
  readonly callTimeoutMs?: number;
  readonly onDiagnostic?: (event: DiagnosticEvent) => void;
};

// How many others are invited, never who.
export type BoundEvent = EventDetails & { readonly guests: number };

// Who gets Google's email about a change: nobody, because nobody else is
// invited; every guest; or only the guests outside Google Calendar. Google has
// no way to change an event silently for those and keep their copy right, so
// Boopler never offers it.
export type Notify = "no_guests" | "guests" | "external";

export type EventChanges = {
  readonly title?: string;
  readonly start?: string;
  readonly end?: string;
};

export type BoundAction =
  | {
      readonly kind: "create";
      readonly request: { readonly title: string } & LocalRange;
    }
  | {
      readonly kind: "update";
      readonly event: BoundEvent;
      readonly changes: EventChanges;
      readonly notify: Notify;
    }
  | { readonly kind: "delete"; readonly event: BoundEvent; readonly notify: Notify };

export type TargetRequest = {
  readonly eventId?: string;
  readonly title?: string;
  readonly day?: string;
};

export type UpdateRequest = TargetRequest & {
  readonly newTitle?: string;
  readonly newDay?: string;
  readonly newTime?: string;
  readonly notify?: string;
};

export type DeleteRequest = TargetRequest & { readonly notify?: string };

type Outcome =
  | { readonly kind: "result"; readonly result: ToolResult }
  | { readonly kind: "failed" }
  | { readonly kind: "refused" }
  | { readonly kind: "unknown" }
  | { readonly kind: "blocked" }
  | ProviderChallenge;

type Call = { readonly outcome: Outcome; readonly late?: Promise<Outcome> };

type Verdict = "applied" | "absent" | "changed" | "unknown";

const maxPages = 10;
const maxChoices = 6;

const emailLike = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const day = /^\d{4}-\d{2}-\d{2}$/;
const clock = /^\d{2}:\d{2}$/;

export const checkBoundBinding = (binding: Partial<CalendarBinding>): CalendarBinding | string => {
  const { account, calendarId, device } = binding;
  if (account === undefined || !emailLike.test(account)) return "missing-account";
  if (calendarId === undefined || calendarId.trim() !== calendarId || calendarId === "")
    return "missing-calendar";
  if (calendarId.toLowerCase() === "primary") return "implicit-calendar";
  if (device === undefined || device.trim() === "") return "missing-device";
  return Object.freeze({ account, calendarId, device });
};

const asRecord = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

const cleanTitle = (title: string) =>
  title
    .replace(/[\p{Cc}]/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);

const guestsOf = (event: Record<string, unknown>) => {
  const invited = (Array.isArray(event.attendees) ? event.attendees : []).filter((attendee) => {
    const entry = asRecord(attendee);
    return entry !== undefined && entry.self !== true && entry.resource !== true;
  });
  return event.attendeesOmitted === true ? Math.max(1, invited.length) : invited.length;
};

const eventOf = (value: unknown, zone: string): BoundEvent | undefined => {
  const event = asRecord(value);
  if (event === undefined || typeof event.id !== "string" || event.id === "") return undefined;
  if (event.status === "cancelled") return undefined;
  const start = timeOf(event.start);
  const end = timeOf(event.end);
  const timeZone = start.timeZone ?? zone;
  const startAt = localEventTime(start.at, timeZone);
  const endAt = localEventTime(end.at, timeZone);
  if (!startAt || !endAt) return undefined;
  return {
    id: event.id,
    title: typeof event.summary === "string" ? event.summary : "",
    start: startAt,
    end: endAt,
    timeZone,
    guests: guestsOf(event),
  };
};

const shiftDays = (time: string, days: number) =>
  new Date(Date.parse(`${time}Z`) + days * 86_400_000).toISOString().slice(0, 19);

const localNow = (now: number, timeZone: string) =>
  localEventTime(new Date(now).toISOString(), timeZone) ?? new Date(now).toISOString().slice(0, 19);

const sameDetails = (a: EventDetails, b: EventDetails) =>
  a.id === b.id && a.title === b.title && a.start === b.start && a.end === b.end;

const detailsOf = ({ id, title, start, end, timeZone }: BoundEvent): EventDetails => ({
  id,
  title,
  start,
  end,
  timeZone,
});

const notificationLevel = (notify: Notify) =>
  notify === "guests" ? "ALL" : notify === "external" ? "EXTERNAL_ONLY" : "NONE";

const notifyChoices = (event: BoundEvent, said: string | undefined): readonly Notify[] => {
  if (event.guests === 0) return ["no_guests"];
  if (said === "guests") return ["guests"];
  if (said === "external") return ["external"];
  return ["guests", "external"];
};

export type BoundCalendar = ReturnType<typeof createBound>;

const moved = (event: BoundEvent, request: UpdateRequest): EventChanges | string => {
  const changes: { title?: string; start?: string; end?: string } = {};
  if (request.newTitle !== undefined) {
    const title = cleanTitle(request.newTitle);
    if (!title) return "missing-title";
    changes.title = title;
  }
  if (request.newDay !== undefined || request.newTime !== undefined) {
    if (request.newDay !== undefined && !day.test(request.newDay)) return "bad-time";
    if (request.newTime !== undefined && !clock.test(request.newTime)) return "bad-time";
    const start = `${request.newDay ?? event.start.slice(0, 10)}T${request.newTime ?? event.start.slice(11, 16)}:00`;
    const length = Date.parse(`${event.end}Z`) - Date.parse(`${event.start}Z`);
    const end = new Date(Date.parse(`${start}Z`) + length).toISOString().slice(0, 19);
    if (typeof checkRange({ start, end, timeZone: event.timeZone }) === "string") return "bad-time";
    changes.start = start;
    changes.end = end;
  }
  if (!Object.keys(changes).length) return "missing-change";
  return changes;
};

const afterOf = (event: BoundEvent, changes: EventChanges): BoundEvent => ({
  ...event,
  ...(changes.title === undefined ? {} : { title: changes.title }),
  ...(changes.start === undefined ? {} : { start: changes.start }),
  ...(changes.end === undefined ? {} : { end: changes.end }),
});

const argsOf = (action: BoundAction, change: PendingChange) => {
  if (action.kind === "create")
    return {
      summary: action.request.title,
      ...(change.kind === "create" ? { description: `Added by Boopler (${change.marker})` } : {}),
      startTime: action.request.start,
      endTime: action.request.end,
      timeZone: action.request.timeZone,
      notificationLevel: "NONE",
      addGoogleMeetUrl: false,
    };
  if (action.kind === "delete")
    return { eventId: action.event.id, notificationLevel: notificationLevel(action.notify) };
  return {
    eventId: action.event.id,
    notificationLevel: notificationLevel(action.notify),
    ...(action.changes.title === undefined ? {} : { summary: action.changes.title }),
    ...(action.changes.start === undefined
      ? {}
      : {
          startTime: action.changes.start,
          endTime: action.changes.end,
          timeZone: action.event.timeZone,
        }),
  };
};

const toolOf = (action: BoundAction): CalendarTool =>
  action.kind === "create"
    ? "create_event"
    : action.kind === "update"
      ? "update_event"
      : "delete_event";

const describe = (action: BoundAction) =>
  action.kind === "create"
    ? `Added "${action.request.title}" on ${action.request.start.slice(0, 10)} at ${action.request.start.slice(11, 16)}.`
    : action.kind === "delete"
      ? `Removed "${action.event.title}".`
      : `Updated "${action.event.title}"${action.changes.start ? ` to ${action.changes.start.slice(0, 10)} at ${action.changes.start.slice(11, 16)}` : ""}${action.changes.title ? `, now called "${action.changes.title}"` : ""}.`;

const changeOf = (action: BoundAction): PendingChange =>
  action.kind === "create"
    ? {
        kind: "create",
        marker: `butler-${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`,
        request: action.request,
      }
    : action.kind === "update"
      ? {
          kind: "update",
          before: detailsOf(action.event),
          after: detailsOf(afterOf(action.event, action.changes)),
        }
      : { kind: "delete", event: detailsOf(action.event) };

const rangeOf = ({ start, end, timeZone }: LocalRange): LocalRange => ({ start, end, timeZone });

// A reply that names no new event leaves open whether one was added.
const answers = (change: PendingChange, outcome: Outcome) =>
  outcome.kind === "failed" ||
  (outcome.kind === "result" &&
    (change.kind !== "create" || typeof contentOf(outcome.result)?.id === "string"));

// A read that shows the change settles it. One that doesn't settles it only
// when Google replied to the call: without a reply the change may still
// arrive, however long ago it was sent, so it stays open.
const settles = (entry: PendingWrite, verdict: Verdict) =>
  verdict === "applied" || (verdict !== "unknown" && entry.answered);

export const openBoundCalendar = async (
  options: BoundOptions,
): Promise<
  | { readonly ok: true; readonly calendar: BoundCalendar }
  | { readonly ok: false; readonly code: string }
> => {
  const binding = checkBoundBinding(options.binding);
  if (typeof binding === "string") return { ok: false, code: binding };
  const store = await openPendingStore(options.pendingFile, binding);
  return { ok: true, calendar: createBound(options, binding, store) };
};

const createBound = (options: BoundOptions, binding: CalendarBinding, store: PendingStore) => {
  const { transport, now = Date.now, callTimeoutMs = 15_000, onDiagnostic = () => {} } = options;
  let pending: PendingWrite | undefined = store.initial;
  let inFlight = false;
  let providerPending: ProviderChallenge | undefined;

  const refuse = (code: string): Refusal => {
    onDiagnostic({ event: "refused", code });
    return { ok: false, code };
  };

  const accountProblem = () =>
    transport.account() === binding.account ? undefined : "account-changed";

  const speakerProblem = (speaker: Speaker) =>
    accountProblem() ??
    (speaker.device !== binding.device
      ? "device-mismatch"
      : speaker.account !== binding.account
        ? "account-mismatch"
        : undefined);

  const operatorReason = () =>
    store.unreadable
      ? "pending-record-unreadable"
      : pending
        ? `${pending.change.kind}-outcome-unknown`
        : undefined;
  const writeBlock = () => (inFlight || providerPending ? "write-in-flight" : operatorReason());

  const callTool = async (
    tool: CalendarTool,
    args: Readonly<Record<string, unknown>>,
    signal?: AbortSignal,
    continuation?: ProviderChallenge,
  ): Promise<Call> => {
    if (accountProblem() !== undefined || signal?.aborted) return { outcome: { kind: "refused" } };
    const controller = new AbortController();
    const stop = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let timedOut = false;
    const read = tool === "list_events" || tool === "get_event";
    const timeout = new Promise<Outcome>((resolve) => {
      timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
        resolve({ kind: "unknown" });
      }, callTimeoutMs);
    });
    const dropped = new Promise<Outcome>((resolve) => {
      if (!read || !signal) return;
      signal.addEventListener("abort", () => resolve({ kind: "refused" }), { once: true });
    });
    const settled = Promise.resolve()
      .then(() => {
        if (stop.aborted || accountProblem() !== undefined)
          return { kind: "refused", reason: "account-or-capture-changed" } as const;
        return continuation
          ? continuation.respond("yes", stop)
          : transport.call(tool, Object.freeze({ ...args, calendarId: binding.calendarId }), stop);
      })
      .then(
        (reply): Outcome =>
          reply.kind === "refused"
            ? { kind: "refused" }
            : reply.kind === "challenge" || reply.kind === "blocked"
              ? reply
              : reply.result.isError === true
                ? { kind: "failed" }
                : { kind: "result", result: reply.result },
        (): Outcome => ({ kind: "unknown" }),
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

  // Follows Google's pages up to a limit. more says that events may be missing:
  // pages past the limit, or a row that can't be read.
  const readList = async (
    range: LocalRange,
    { fullText, signal, pages }: { fullText?: string; signal?: AbortSignal; pages: number },
  ) => {
    const events: BoundEvent[] = [];
    const marked: string[] = [];
    let more = false;
    let pageToken: string | undefined;
    for (let page = 0; page < pages; page += 1) {
      const { outcome } = await callTool(
        "list_events",
        {
          startTime: range.start,
          endTime: range.end,
          timeZone: range.timeZone,
          pageSize: 50,
          orderBy: "startTime",
          ...(fullText === undefined ? {} : { fullText }),
          ...(pageToken === undefined ? {} : { pageToken }),
        },
        signal,
      );
      if (outcome.kind === "challenge") outcome.cancel();
      if (outcome.kind !== "result") return undefined;
      const content = contentOf(outcome.result);
      if (!content || !Array.isArray(content.events)) return undefined;
      const zone = typeof content.timeZone === "string" ? content.timeZone : range.timeZone;
      for (const row of content.events) {
        const event = eventOf(row, zone);
        if (event) {
          events.push(event);
          const { description } = asRecord(row)!;
          if (typeof description === "string") marked.push(description);
        } else if (asRecord(row)?.status !== "cancelled") more = true;
      }
      if (content.nextPageToken === undefined || content.nextPageToken === "")
        return { events, marked, more };
      if (typeof content.nextPageToken !== "string") return { events, marked, more: true };
      pageToken = content.nextPageToken;
    }
    return { events, marked, more: true };
  };
  const readAll = (range: LocalRange, fullText?: string, signal?: AbortSignal) =>
    readList(range, {
      pages: maxPages,
      ...(fullText === undefined ? {} : { fullText }),
      ...(signal ? { signal } : {}),
    });

  // Gone only when Google's read names the event as cancelled. "error" is a
  // reply without the event; undefined means that no usable reply came.
  const readOne = async (eventId: string, timeZone: string, signal?: AbortSignal) => {
    const { outcome } = await callTool("get_event", { eventId }, signal);
    if (outcome.kind === "challenge") outcome.cancel();
    if (outcome.kind === "failed") return "error" as const;
    if (outcome.kind !== "result") return undefined;
    const content = contentOf(outcome.result);
    if (content?.status === "cancelled" && content.id === eventId) return "gone" as const;
    const event = eventOf(content, timeZone);
    return event?.id === eventId ? event : undefined;
  };

  const window = (zone: string, request: { readonly day?: string }): LocalRange | undefined => {
    if (request.day !== undefined) {
      if (!day.test(request.day)) return undefined;
      return {
        start: `${request.day}T00:00:00`,
        end: shiftDays(`${request.day}T00:00:00`, 1),
        timeZone: zone,
      };
    }
    const today = localNow(now(), zone).slice(0, 10);
    return {
      start: shiftDays(`${today}T00:00:00`, -1),
      end: shiftDays(`${today}T00:00:00`, 60),
      timeZone: zone,
    };
  };

  const readView = async (range: LocalRange, fullText?: string, signal?: AbortSignal) => {
    const listed = await readList(range, {
      pages: 1,
      ...(fullText === undefined ? {} : { fullText }),
      ...(signal ? { signal } : {}),
    });
    if (!listed) return refuse("read-failed");
    return { ok: true as const, events: listed.events, more: listed.more };
  };

  const list = async (speaker: Speaker, range: LocalRange, signal?: AbortSignal) => {
    const problem = speakerProblem(speaker);
    if (problem !== undefined) return refuse(problem);
    const checked = checkRange(range);
    if (typeof checked === "string") return refuse(checked);
    return readView(checked, undefined, signal);
  };

  const search = async (speaker: Speaker, query: string, zone: string, signal?: AbortSignal) => {
    const problem = speakerProblem(speaker);
    if (problem !== undefined) return refuse(problem);
    const words = cleanTitle(query);
    if (!words) return refuse("missing-query");
    const range = window(zone, {})!;
    return readView(range, words, signal);
  };

  // The events a spoken target names: its ID, or its title within a day or the
  // next weeks. Several matches lead to a question; none to a refusal. One
  // match counts as the only one just when the search saw every event.
  const find = async (
    speaker: Speaker,
    request: TargetRequest,
    zone: string,
    signal?: AbortSignal,
  ): Promise<Refusal | { readonly ok: true; readonly events: readonly BoundEvent[] }> => {
    const problem = speakerProblem(speaker);
    if (problem !== undefined) return refuse(problem);
    if (request.eventId !== undefined) {
      const event = await readOne(request.eventId, zone, signal);
      if (event === undefined || typeof event === "string") return refuse("not-found");
      return { ok: true, events: [event] };
    }
    const title = request.title === undefined ? "" : cleanTitle(request.title);
    if (!title) return refuse("missing-target");
    const range = window(zone, request);
    if (!range) return refuse("bad-time");
    const listed = await readAll(range, title, signal);
    if (!listed) return refuse("read-failed");
    const wanted = normalize(title);
    const exact = listed.events.filter((event) => normalize(event.title) === wanted);
    const matches = exact.length
      ? exact
      : listed.events.filter((event) => normalize(event.title).includes(wanted));
    if (listed.more || matches.length > maxChoices) return refuse("too-many-matches");
    if (!matches.length) return refuse("not-found");
    return { ok: true, events: matches };
  };

  const get = async (
    speaker: Speaker,
    request: TargetRequest,
    zone: string,
    signal?: AbortSignal,
  ) => find(speaker, request, zone, signal);

  // A change after an unsettled one first reads whether that one is settled now.
  const writeProblem = async (speaker: Speaker) => {
    const problem = speakerProblem(speaker);
    if (problem !== undefined) return problem;
    if (pending && !inFlight && !providerPending) await reconcile();
    return writeBlock();
  };

  const prepareCreate = async (
    speaker: Speaker,
    request: { readonly title: string; readonly calendarId?: string } & LocalRange,
  ): Promise<Refusal | { readonly ok: true; readonly action: BoundAction }> => {
    const problem = await writeProblem(speaker);
    if (problem !== undefined) return refuse(problem);
    if (request.calendarId !== undefined && request.calendarId !== binding.calendarId)
      return refuse("calendar-not-bound");
    const range = checkRange(request);
    if (typeof range === "string") return refuse(range);
    const title = cleanTitle(request.title);
    if (!title) return refuse("missing-title");
    return { ok: true, action: { kind: "create", request: { title, ...range } } };
  };

  const prepareUpdate = async (
    speaker: Speaker,
    request: UpdateRequest,
    zone: string,
    signal?: AbortSignal,
  ): Promise<Refusal | { readonly ok: true; readonly actions: readonly BoundAction[] }> => {
    const problem = await writeProblem(speaker);
    if (problem !== undefined) return refuse(problem);
    const found = await find(speaker, request, zone, signal);
    if (!found.ok) return found;
    const actions: BoundAction[] = [];
    for (const event of found.events) {
      const changes = moved(event, request);
      if (typeof changes === "string") return refuse(changes);
      for (const notify of notifyChoices(event, request.notify))
        actions.push({ kind: "update", event, changes, notify });
    }
    return { ok: true, actions };
  };

  const prepareDelete = async (
    speaker: Speaker,
    request: DeleteRequest,
    zone: string,
    signal?: AbortSignal,
  ): Promise<Refusal | { readonly ok: true; readonly actions: readonly BoundAction[] }> => {
    const problem = await writeProblem(speaker);
    if (problem !== undefined) return refuse(problem);
    const found = await find(speaker, request, zone, signal);
    if (!found.ok) return found;
    return {
      ok: true,
      actions: found.events.flatMap((event) =>
        notifyChoices(event, request.notify).map((notify): BoundAction => ({
          kind: "delete",
          event,
          notify,
        })),
      ),
    };
  };

  // The event as Google shows it now. When it can't be read by ID, a complete
  // list of the times it may have tells whether it's still there.
  const locate = async (id: string, ranges: readonly LocalRange[], signal?: AbortSignal) => {
    const read = await readOne(id, ranges[0]!.timeZone, signal);
    if (read !== "error") return read;
    for (const range of ranges) {
      const listed = await readAll(rangeOf(range), undefined, signal);
      if (!listed) return undefined;
      const found = listed.events.find((event) => event.id === id);
      if (found) return found;
      if (listed.more) return undefined;
    }
    return "gone" as const;
  };

  // What a read shows of one change. A new event is found by the ID Google
  // gave it or by this operation's own marker, never by its title and time:
  // another event may have the same ones.
  const verify = async (
    change: PendingChange,
    eventId?: string,
    signal?: AbortSignal,
  ): Promise<Verdict> => {
    if (change.kind === "create") {
      const { request, marker } = change;
      if (eventId) {
        const read = await readOne(eventId, request.timeZone, signal);
        if (read === "gone") return "absent";
        if (read === undefined || read === "error") return "unknown";
        return sameDetails(read, { ...request, id: eventId }) ? "applied" : "unknown";
      }
      const listed = await readAll(rangeOf(request), undefined, signal);
      if (!listed) return "unknown";
      if (listed.marked.some((description) => description.includes(marker))) return "applied";
      return listed.more ? "unknown" : "absent";
    }
    if (change.kind === "delete") {
      const read = await locate(change.event.id, [change.event], signal);
      if (read === undefined) return "unknown";
      if (read === "gone") return "applied";
      return sameDetails(read, change.event) ? "absent" : "changed";
    }
    const read = await locate(change.after.id, [change.before, change.after], signal);
    if (read === undefined) return "unknown";
    if (read === "gone") return "changed";
    if (sameDetails(read, change.after)) return "applied";
    return sameDetails(read, change.before) ? "absent" : "changed";
  };

  const keep = async (entry: PendingWrite | undefined) => {
    pending = entry;
    await store.save(entry).catch(() => onDiagnostic({ event: "pending-not-saved" }));
  };

  const settleLate = (entry: PendingWrite, late: Promise<Outcome>) => {
    const open = () => pending?.change === entry.change;
    void late.then(async (reply) => {
      if (!open()) return;
      if (reply.kind === "challenge") reply.cancel();
      if (reply.kind === "refused" || reply.kind === "blocked" || reply.kind === "challenge") {
        await keep(undefined);
      } else if (reply.kind !== "unknown") {
        const answered = { ...entry, answered: answers(entry.change, reply) };
        const id = reply.kind === "result" ? contentOf(reply.result)?.id : undefined;
        const verdict = await verify(entry.change, typeof id === "string" ? id : undefined);
        if (open()) await keep(settles(answered, verdict) ? undefined : answered);
      }
      onDiagnostic({ event: "late-reply", outcome: reply.kind });
    });
  };

  const settle = async (
    action: BoundAction,
    sent: PendingWrite,
    { outcome, late }: Call,
    signal: AbortSignal,
  ): Promise<CalendarActionResult> => {
    if (outcome.kind === "challenge") {
      await keep(undefined);
      return challenge(action, sent.change, outcome);
    }
    if (outcome.kind === "blocked" || outcome.kind === "refused") {
      await keep(undefined);
      return {
        ok: true,
        outcome: "refused",
        speak:
          outcome.kind === "blocked"
            ? "Google Calendar requires an authorization step I cannot complete by voice."
            : "Google Calendar didn't take that. Nothing changed.",
      };
    }
    const entry = { ...sent, answered: answers(sent.change, outcome) };
    const id = outcome.kind === "result" ? contentOf(outcome.result)?.id : undefined;
    const verdict =
      outcome.kind === "unknown"
        ? "unknown"
        : await verify(sent.change, typeof id === "string" ? id : undefined, signal);
    if (settles(entry, verdict)) {
      await keep(undefined);
      if (verdict === "applied")
        return {
          ok: true,
          outcome: action.kind === "delete" ? "deleted" : "created",
          verified: true,
          ...(typeof id === "string" ? { eventId: id } : {}),
          speak: describe(action),
        };
      return verdict === "absent"
        ? {
            ok: true,
            outcome: "refused",
            speak:
              "Google Calendar answered, but the calendar doesn't show the change. Nothing changed.",
          }
        : {
            ok: true,
            outcome: "unknown",
            speak:
              "The event isn't as you asked: it changed in another way meanwhile. Please check it in Google Calendar.",
          };
    }
    await keep(entry);
    if (late) settleLate(entry, late);
    onDiagnostic({ event: "unresolved", outcome: action.kind });
    return {
      ok: true,
      outcome: "unknown",
      speak:
        "I couldn't confirm whether that change went through. I'll make no other calendar change until I can check it.",
    };
  };

  // The record is on disk before the change leaves, so no restart loses it.
  const perform = async (
    action: BoundAction,
    change: PendingChange,
    signal: AbortSignal,
    provider?: ProviderChallenge,
  ): Promise<CalendarActionResult> => {
    const sent: PendingWrite = { change, answered: false };
    inFlight = true;
    try {
      try {
        await store.save(sent);
      } catch {
        provider?.cancel();
        return refuse("pending-not-saved");
      }
      const call = await callTool(toolOf(action), argsOf(action, change), signal, provider);
      return await settle(action, sent, call, signal);
    } finally {
      inFlight = false;
    }
  };

  const challenge = (
    action: BoundAction,
    change: PendingChange,
    provider: ProviderChallenge,
  ): CalendarChallenge => {
    providerPending = provider;
    const cancel = () => {
      if (providerPending !== provider) return;
      providerPending = undefined;
      provider.cancel();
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
        return perform(action, change, signal, provider);
      },
    };
  };

  const dispatch = async (
    speaker: Speaker,
    action: BoundAction,
    signal: AbortSignal,
  ): Promise<CalendarActionResult> => {
    const problem = speakerProblem(speaker) ?? writeBlock();
    if (problem !== undefined) return refuse(problem);
    if (signal.aborted) return refuse("cancelled");
    return perform(action, changeOf(action), signal);
  };

  const reconcile = async () => {
    if (inFlight || providerPending) return refuse("write-in-flight");
    const account = accountProblem();
    if (account !== undefined) return refuse(account);
    const entry = pending;
    if (!entry)
      return {
        ok: true as const,
        result: store.unreadable ? "record-unreadable" : "nothing-to-reconcile",
        operator: operatorReason(),
      };
    const verdict = await verify(entry.change);
    const settled = settles(entry, verdict);
    if (settled && pending === entry) await keep(undefined);
    const result = !settled
      ? "read-inconclusive"
      : verdict === "applied"
        ? "found-applied"
        : verdict === "absent"
          ? "found-unchanged"
          : "found-changed";
    onDiagnostic({ event: "reconciled", outcome: result });
    return { ok: true as const, result, operator: operatorReason() };
  };

  const status = () => ({
    mode: "bound" as const,
    writesBlocked: writeBlock(),
    operator: operatorReason(),
    unresolved: pending?.change.kind,
  });

  return {
    list,
    search,
    get,
    prepareCreate,
    prepareUpdate,
    prepareDelete,
    dispatch,
    reconcile,
    status,
  };
};
