import type { CalendarTool, CalendarTransport, TransportReply } from "./calendar.ts";
import published from "./fixtures/google-calendar-mcp-tools.json" with { type: "json" };

type Schema = {
  readonly type?: string;
  readonly enum?: readonly string[];
  readonly items?: Schema;
  readonly properties?: Readonly<Record<string, Schema>>;
  readonly required?: readonly string[];
};

type PublishedTool = { readonly name: string; readonly inputSchema: Schema };

const publishedTools = published.tools as unknown as readonly PublishedTool[];

export const publishedToolNames: readonly string[] = published.publishedTools;

export type Behavior =
  | "ok"
  | "refuse"
  | "challenge"
  | "unsupported-challenge"
  | "error-result"
  | "hang"
  | "apply-then-hang"
  | "apply-then-late"
  | "omit-id"
  | "apply-after-read"
  | "reply-without-id"
  | "unreadable-reply"
  | "late-unreadable-reply"
  | "garbled"
  | "no-events"
  | "row-without-id"
  | "paged";

export type FixtureEvent = {
  readonly id: string;
  readonly calendarId: string;
  readonly summary: string;
  readonly start: string;
  readonly end: string;
  readonly timeZone: string;
  readonly attendees?: readonly string[];
  readonly description?: string;
};

export type CallLog = {
  readonly tool: string;
  readonly args: Readonly<Record<string, unknown>>;
  readonly problems: readonly string[];
  readonly write: boolean;
};

const typeMatches = (schema: Schema, value: unknown) => {
  if (schema.type === undefined) return true;
  if (schema.type === "integer") return Number.isInteger(value);
  if (schema.type === "array") return Array.isArray(value);
  if (schema.type === "object") return typeof value === "object" && value !== null;
  return typeof value === schema.type;
};

export const schemaProblems = (tool: string, args: Readonly<Record<string, unknown>>) => {
  const schema = publishedTools.find(({ name }) => name === tool)?.inputSchema;
  if (schema === undefined) return [`${tool}: not in the pinned published schemas`];
  const problems = Object.entries(args).flatMap(([key, value]) => {
    const property = schema.properties?.[key];
    if (property === undefined) return [`${tool}.${key}: not in the published schema`];
    if (!typeMatches(property, value)) return [`${tool}.${key}: expected ${property.type}`];
    if (property.enum !== undefined && !property.enum.includes(String(value)))
      return [`${tool}.${key}: not a published value`];
    return [];
  });
  const missing = (schema.required ?? [])
    .filter((key) => args[key] === undefined)
    .map((key) => `${tool}.${key}: required`);
  return [...problems, ...missing];
};

const markerPattern = /^Boopler test: .+ \[bt-[0-9a-f]{12}\]$/;

export type FixturePolicy = "trial" | "bound";

// The bound calendar may change any event in the bound calendar, so only the
// request's own shape is checked: no guests, meeting links or recurrence on
// create, and an explicit notification level on every change.
const boundProblems = (tool: string, args: Readonly<Record<string, unknown>>) => {
  const problems: string[] = [];
  if (tool === "create_event") {
    if (typeof args.summary !== "string" || args.summary === "")
      problems.push("create_event: no title");
    if (args.attendees !== undefined || args.attendeeEmails !== undefined)
      problems.push("create_event: guests");
    if (args.notificationLevel !== "NONE") problems.push("create_event: notifications");
    if (args.addGoogleMeetUrl === true || args.googleMeetUrl !== undefined)
      problems.push("create_event: meeting link");
    if (args.recurrenceData !== undefined) problems.push("create_event: recurrence");
  }
  if ((tool === "update_event" || tool === "delete_event") && args.notificationLevel === undefined)
    problems.push(`${tool}: no notification level`);
  if ((tool === "update_event" || tool === "delete_event" || tool === "get_event") && !args.eventId)
    problems.push(`${tool}: no event ID`);
  return problems;
};

const policyProblems = (
  tool: string,
  args: Readonly<Record<string, unknown>>,
  boundCalendar: string,
  policy: FixturePolicy,
) => {
  const problems: string[] = [];
  if (args.calendarId !== boundCalendar) problems.push(`${tool}: calendarId is not the bound ID`);
  if (policy === "bound") return [...problems, ...boundProblems(tool, args)];
  if (tool === "create_event") {
    if (typeof args.summary !== "string" || !markerPattern.test(args.summary))
      problems.push("create_event: no test label and marker");
    if (args.attendees !== undefined || args.attendeeEmails !== undefined)
      problems.push("create_event: guests");
    if (args.notificationLevel !== "NONE") problems.push("create_event: notifications");
    if (args.addGoogleMeetUrl === true || args.googleMeetUrl !== undefined)
      problems.push("create_event: meeting link");
    if (args.recurrenceData !== undefined) problems.push("create_event: recurrence");
    if (args.useDefaultReminders !== false) problems.push("create_event: default reminders");
    const reminders = args.overrideReminders;
    if (reminders !== undefined && (!Array.isArray(reminders) || reminders.length > 0))
      problems.push("create_event: reminders");
  }
  if (tool === "delete_event" && args.notificationLevel !== "NONE")
    problems.push("delete_event: notifications");
  return problems;
};

const eventOutput = (event: FixtureEvent, status = "confirmed") => ({
  id: event.id,
  summary: event.summary,
  start: { dateTime: event.start, timeZone: event.timeZone },
  end: { dateTime: event.end, timeZone: event.timeZone },
  status,
  ...(event.attendees === undefined
    ? {}
    : { attendees: event.attendees.map((email) => ({ email })) }),
  ...(event.description === undefined ? {} : { description: event.description }),
});

const result = (structuredContent: unknown): TransportReply => ({
  kind: "result",
  result: {
    structuredContent,
    content: [{ type: "text", text: JSON.stringify(structuredContent) }],
  },
});

const withSeconds = (time: string) => (time.length === 16 ? `${time}:00` : time);

export const createCalendarFixture = ({
  account,
  boundCalendar,
  events,
  lateMs = 120,
  policy = "trial",
}: {
  readonly account: string;
  readonly boundCalendar: string;
  readonly events: readonly FixtureEvent[];
  readonly lateMs?: number;
  readonly policy?: FixturePolicy;
}) => {
  let currentAccount: string | undefined = account;
  let calendar = [...events];
  let created = 0;
  let pageLimit = Number.POSITIVE_INFINITY;
  const removed = new Map<string, FixtureEvent>();
  let lateResponses = 0;
  let providerAnswers = 0;
  let providerCancels = 0;
  const calls: CallLog[] = [];
  const queued: Partial<Record<CalendarTool, Behavior[]>> = {};

  const nextBehavior = (tool: CalendarTool): Behavior => queued[tool]?.shift() ?? "ok";

  const list = (args: Readonly<Record<string, unknown>>) => {
    const calendarId = typeof args.calendarId === "string" ? args.calendarId : "primary";
    const target = calendarId === "primary" ? account : calendarId;
    const text = typeof args.fullText === "string" ? args.fullText.toLowerCase() : undefined;
    const from = typeof args.startTime === "string" ? withSeconds(args.startTime) : undefined;
    const to = typeof args.endTime === "string" ? withSeconds(args.endTime) : undefined;
    const found = calendar.filter(
      (event) =>
        event.calendarId === target &&
        (text === undefined || event.summary.toLowerCase().includes(text)) &&
        (from === undefined || withSeconds(event.end) > from) &&
        (to === undefined || withSeconds(event.start) < to),
    );
    const offset = Number(args.pageToken ?? 0);
    const until = offset + Math.min(pageLimit, Number(args.pageSize ?? pageLimit));
    return result({
      timeZone: "Europe/Zurich",
      events: found.slice(offset, until).map((event) => eventOutput(event)),
      ...(until < found.length ? { nextPageToken: String(until) } : {}),
    });
  };

  const apply = (tool: CalendarTool, args: Readonly<Record<string, unknown>>) => {
    const calendarId = typeof args.calendarId === "string" ? args.calendarId : account;
    if (tool === "create_event") {
      created += 1;
      const event: FixtureEvent = {
        id: `fixture${String(created).padStart(4, "0")}`,
        calendarId,
        summary: String(args.summary),
        start: withSeconds(String(args.startTime)),
        end: withSeconds(String(args.endTime)),
        timeZone: String(args.timeZone),
        ...(typeof args.description === "string" ? { description: args.description } : {}),
      };
      calendar.push(event);
      return event;
    }
    const event = calendar.find(
      ({ id, calendarId: on }) => id === args.eventId && on === calendarId,
    );
    if (tool === "update_event") {
      if (event === undefined) return undefined;
      const updated: FixtureEvent = {
        ...event,
        ...(typeof args.summary === "string" ? { summary: args.summary } : {}),
        ...(typeof args.startTime === "string" ? { start: withSeconds(args.startTime) } : {}),
        ...(typeof args.endTime === "string" ? { end: withSeconds(args.endTime) } : {}),
      };
      calendar = calendar.map((candidate) => (candidate === event ? updated : candidate));
      return updated;
    }
    calendar = calendar.filter((candidate) => candidate !== event);
    if (event) removed.set(event.id, event);
    return event;
  };

  const getEvent = (args: Readonly<Record<string, unknown>>): TransportReply => {
    const calendarId = typeof args.calendarId === "string" ? args.calendarId : account;
    const event = calendar.find(
      ({ id, calendarId: on }) => id === args.eventId && on === calendarId,
    );
    if (event) return result(eventOutput(event));
    const gone = removed.get(String(args.eventId));
    if (gone && gone.calendarId === calendarId) return result(eventOutput(gone, "cancelled"));
    return {
      kind: "result",
      result: { isError: true, content: [{ type: "text", text: "Not found." }] },
    };
  };

  const transport: CalendarTransport = {
    account: () => currentAccount,
    call: async (tool, args) => {
      const write = tool !== "list_events" && tool !== "get_event";
      calls.push({
        tool,
        args,
        write,
        problems: [
          ...schemaProblems(tool, args),
          ...policyProblems(tool, args, boundCalendar, policy),
        ],
      });
      if (tool === "get_event") {
        const behavior = nextBehavior(tool);
        if (behavior === "refuse") return { kind: "refused", reason: "403" };
        if (behavior === "hang") return new Promise<TransportReply>(() => {});
        return getEvent(args);
      }
      if (tool === "list_events") {
        const behavior = nextBehavior(tool);
        if (behavior === "refuse") return { kind: "refused", reason: "403" };
        if (behavior === "hang") return new Promise<TransportReply>(() => {});
        if (behavior === "garbled")
          return { kind: "result", result: { content: [{ type: "text", text: "<html>" }] } };
        if (behavior === "no-events") return result({ timeZone: "Europe/Zurich" });
        if (behavior === "row-without-id")
          return result({ timeZone: "Europe/Zurich", events: [{ summary: "Boopler test" }] });
        if (behavior === "paged")
          return result({ timeZone: "Europe/Zurich", events: [], nextPageToken: "page2" });
        return list(args);
      }
      const behavior = nextBehavior(tool);
      if (behavior === "refuse") return { kind: "refused", reason: "403" };
      if (behavior === "unsupported-challenge") return { kind: "blocked" };
      if (behavior === "challenge") {
        let pending = true;
        return {
          kind: "challenge",
          prompt: "Google Calendar asks: May this exact request go ahead?",
          cancel: () => {
            if (pending) {
              pending = false;
              providerCancels += 1;
            }
          },
          respond: async (answer, signal) => {
            if (!pending || signal.aborted || currentAccount !== account || answer !== "yes")
              return { kind: "refused", reason: "provider-challenge-refused" };
            pending = false;
            providerAnswers += 1;
            const event = apply(tool, args);
            return event
              ? result(eventOutput(event, tool === "delete_event" ? "cancelled" : "confirmed"))
              : { kind: "refused", reason: "not-found" };
          },
        };
      }
      if (behavior === "error-result")
        return {
          kind: "result",
          result: { isError: true, content: [{ type: "text", text: "The user declined." }] },
        };
      if (behavior === "hang") return new Promise<TransportReply>(() => {});
      if (behavior === "reply-without-id") return result({ status: "cancelled" });
      if (behavior === "unreadable-reply")
        return { kind: "result", result: { content: [{ type: "text", text: "<html>" }] } };
      if (behavior === "late-unreadable-reply") {
        await Bun.sleep(lateMs);
        lateResponses += 1;
        return { kind: "result", result: { content: [{ type: "text", text: "<html>" }] } };
      }
      if (behavior === "apply-after-read") {
        setTimeout(() => apply(tool, args), lateMs);
        return new Promise<TransportReply>(() => {});
      }
      const event = apply(tool, args);
      if (event === undefined)
        return {
          kind: "result",
          result: { isError: true, content: [{ type: "text", text: "Not found." }] },
        };
      const output = eventOutput(event, tool === "delete_event" ? "cancelled" : "confirmed");
      if (behavior === "apply-then-hang") return new Promise<TransportReply>(() => {});
      if (behavior === "apply-then-late") {
        await Bun.sleep(lateMs);
        lateResponses += 1;
        return result(output);
      }
      if (behavior === "omit-id") {
        const { id: _omitted, ...withoutId } = output;
        return result(withoutId);
      }
      return result(output);
    },
  };

  return {
    transport,
    calls,
    writes: () => calls.filter(({ write }) => write).length,
    reads: () => calls.filter(({ write }) => !write).length,
    events: () => calendar,
    lateResponses: () => lateResponses,
    providerAnswers: () => providerAnswers,
    providerCancels: () => providerCancels,
    next: (tool: CalendarTool, ...behaviors: Behavior[]) => {
      queued[tool] = [...(queued[tool] ?? []), ...behaviors];
    },
    rename: (id: string, summary: string) => {
      calendar = calendar.map((event) => (event.id === id ? { ...event, summary } : event));
    },
    move: (id: string, start: string, end: string) => {
      calendar = calendar.map((event) => (event.id === id ? { ...event, start, end } : event));
    },
    add: (event: FixtureEvent) => {
      calendar = [...calendar, event];
    },
    invite: (id: string, attendees: readonly string[]) => {
      calendar = calendar.map((event) => (event.id === id ? { ...event, attendees } : event));
    },
    setPageLimit: (limit: number) => {
      pageLimit = limit;
    },
    setAccount: (next: string | undefined) => {
      currentAccount = next;
    },
  };
};

export type CalendarFixture = ReturnType<typeof createCalendarFixture>;
