import { calendarSkills, type Appointment, type AskCalendar } from "../calendar.ts";
import type { ReadHowCareful } from "../how-careful.ts";
import { GoogleError, WantsYes, type Ask, type Skills } from "./google.ts";

// https://developers.google.com/workspace/calendar/api/v3/reference/mcp
type Time = { readonly date?: string; readonly dateTime?: string };
type Guest = {
  readonly self?: boolean;
  readonly displayName?: string;
  readonly email?: string;
  readonly responseStatus?: string;
};
type Event = {
  readonly id: string;
  readonly status?: string;
  readonly summary?: string;
  readonly location?: string;
  readonly description?: string;
  readonly start: Time;
  readonly end: Time;
  readonly attendees?: readonly Guest[];
  readonly recurringEventId?: string;
  readonly recurrence?: readonly string[];
  // For one that somebody adds, the calendar that it went into.
  readonly organizer?: { readonly self?: boolean; readonly email?: string };
};
type Calendar = { readonly id: string; readonly summary?: string };
type Given = Readonly<Record<string, unknown>>;

const hourMs = 3_600_000;
const dayMs = 24 * hourMs;
const mostFound = 40;
// By default, Google leaves out the birthdays.
const kinds = ["DEFAULT", "OUT_OF_OFFICE", "FOCUS_TIME", "FROM_GMAIL", "BIRTHDAY"];
// People rarely add a calendar, and every request counts for all of our customers together.
const calendarsStayMs = 10 * 60_000;
const zone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

const isDay = (text: string) => text.length === 10;
const dayAfter = (day: string, days: number) => {
  const date = new Date(`${day}T12:00`);
  date.setDate(date.getDate() + days);
  return date.toLocaleDateString("sv");
};
/** `2026-12-29T14:00`, as people here say it. */
const local = (time: number | string) =>
  new Date(time).toLocaleString("sv").replace(" ", "T").slice(0, 16);
/** A time in the way that the AI gives it. */
const momentOf = (text: string) => {
  const time = Date.parse(isDay(text) ? `${text}T00:00` : text);
  if (!Number.isFinite(time))
    throw new GoogleError(
      `${text} is no date such as 2026-12-29, and no time such as 2026-12-29T14:00.`,
    );
  return time;
};
/** As Google wants it: the time here, without saying where that is. */
const written = (text: string) => `${isDay(text) ? `${text}T00:00` : text}:00`;

const startOf = ({ start }: Event) =>
  start.date ? momentOf(start.date) : Date.parse(start.dateTime!);
const shownStart = ({ start }: Event) => start.date ?? local(start.dateTime!);
const nameOf = ({ id, summary }: Calendar) => summary ?? id;
const plain = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

const answers: Readonly<Record<string, string>> = {
  declined: "no",
  tentative: "maybe",
  needsAction: "nothing yet",
};

const shown = (event: Event, calendar: Calendar): Appointment => {
  const { attendees = [], description, end, location, recurringEventId, recurrence } = event;
  const guests = attendees.flatMap(({ self, displayName, email }) =>
    self ? [] : [displayName ?? email ?? "somebody"],
  );
  const mine = answers[attendees.find(({ self }) => self)?.responseStatus ?? ""];
  const notes = description
    ?.replace(/<[^>]+>/g, " ")
    .trim()
    .slice(0, 500);
  const repeats = Boolean(recurringEventId || recurrence?.length);
  return {
    id: JSON.stringify([calendar.id, event.id]),
    at: startOf(event) / 1_000,
    ...(repeats ? { series: JSON.stringify([calendar.id, recurringEventId ?? event.id]) } : {}),
    title: event.summary ?? "",
    start: shownStart(event),
    // Google's whole days end on the day after.
    end: end.date ? dayAfter(end.date, -1) : local(end.dateTime!),
    calendar: nameOf(calendar),
    ...(location ? { place: location } : {}),
    ...(notes ? { notes } : {}),
    ...(guests.length ? { guests } : {}),
    ...(mine ? { youAnswered: mine } : {}),
    ...(repeats ? { repeats: true } : {}),
  };
};

/** The times for Google. Moved to another time, an appointment stays as long as it was. */
const timesFor = ({ start, end }: Given, before?: Event) => {
  if (start === undefined && end === undefined) return {};
  const from = start === undefined ? shownStart(before!) : String(start);
  const whole = isDay(from);
  const at = momentOf(from);
  const isSame = before && whole === (before.start.date !== undefined);
  const length = isSame
    ? whole
      ? Math.round((momentOf(before.end.date!) - momentOf(before.start.date!)) / dayMs) - 1
      : Date.parse(before.end.dateTime!) - Date.parse(before.start.dateTime!)
    : whole
      ? 0
      : hourMs;
  const over =
    end === undefined
      ? whole
        ? dayAfter(from, length)
        : local(at + length)
      : whole
        ? String(end).slice(0, 10)
        : local(momentOf(String(end)));
  if (momentOf(over) < at) throw new GoogleError("The end is before the beginning.");
  return {
    startTime: written(from),
    endTime: written(whole ? dayAfter(over, 1) : over),
    allDay: whole,
    timeZone: zone(),
  };
};

const weekdays: Readonly<Record<string, string>> = {
  monday: "MO",
  tuesday: "TU",
  wednesday: "WE",
  thursday: "TH",
  friday: "FR",
  saturday: "SA",
  sunday: "SU",
};
const often: Readonly<Record<string, string>> = {
  daily: "DAILY",
  weekly: "WEEKLY",
  monthly: "MONTHLY",
  yearly: "YEARLY",
};
/** The end of a rule. For whole days it's a date, and for others a time in UTC. */
const untilOf = (time: number, whole: boolean) =>
  whole
    ? local(time).slice(0, 10).replaceAll("-", "")
    : new Date(time).toISOString().replace(/[-:]|\.\d+/g, "");
const recurrenceFor = ({ repeats, every, on, until }: Given, whole: boolean) => {
  if (every !== undefined && !Number.isInteger(every))
    throw new GoogleError("every has a wrong value.");
  if (repeats === undefined) return {};
  const frequency = often[String(repeats)];
  if (!frequency) throw new GoogleError(`It can't repeat ${String(repeats)}.`);
  const days = (Array.isArray(on) ? on : []).map((day: unknown) => {
    const short = weekdays[String(day).toLowerCase()];
    if (!short) throw new GoogleError(`${String(day)} is no day of the week.`);
    return short;
  });
  const last = until === undefined ? undefined : momentOf(String(until).slice(0, 10)) + dayMs;
  return {
    recurrenceData: [
      [
        `RRULE:FREQ=${frequency}`,
        ...(every === undefined ? [] : [`INTERVAL=${String(every)}`]),
        ...(days.length ? [`BYDAY=${days.join(",")}`] : []),
        ...(last === undefined ? [] : [`UNTIL=${untilOf(last - 1_000, whole)}`]),
      ].join(";"),
    ],
  };
};

const detailsFor = ({ title, place, notes, alarmMinutes }: Given) => ({
  ...(title === undefined ? {} : { summary: String(title) }),
  ...(place === undefined ? {} : { location: String(place) }),
  ...(notes === undefined ? {} : { description: String(notes) }),
  ...(alarmMinutes === undefined
    ? {}
    : { overrideReminders: [{ method: "popup", minutes: Number(alarmMinutes) }] }),
});

/** The times for all of a row. Google can move them within their day, and not to another one. */
const rowTimes = ({ start, end }: Given, event: Event, row: Event) => {
  const [day, first] = [shownStart(event), shownStart(row)].map((one) => one.slice(0, 10));
  const inRow = (time: unknown) => {
    if (time === undefined) return undefined;
    const text = String(time);
    if (text.slice(0, 10) !== day)
      throw new GoogleError(
        "In Google Calendar, he can't move all of them to another day. He can add a new one that repeats on that day, and delete this one.",
      );
    return `${first}${text.slice(10)}`;
  };
  return timesFor({ start: inRow(start), end: inRow(end) }, row);
};

type Options = NonNullable<Parameters<Ask>[2]>;

/** Google Calendar, with nearly the same words as the calendar of a Mac. */
export const googleCalendar = (
  ask: Ask,
  // Nothing outside of these calendars, for trying it out.
  {
    only,
    howCareful = () => "careful",
  }: { readonly only?: readonly string[]; readonly howCareful?: ReadHowCareful } = {},
): Skills => {
  let known: { readonly all: readonly Calendar[]; readonly at: number } | undefined;
  const calendars = async (options?: Options, isFresh = false) => {
    if (!isFresh && known && Date.now() - known.at < calendarsStayMs) return known.all;
    const { calendars: listed = [] } = await ask("list_calendars", { pageSize: 250 }, options);
    const all = (listed as readonly Calendar[]).filter(
      // Google's numbers of the weeks are no appointments.
      (one) => !one.id.startsWith("#weeknum") && (!only || only.includes(nameOf(one))),
    );
    // If somebody has allowed it only once, it doesn't stay for the next one who asks.
    if (!options?.allowed && !options?.seen) known = { all, at: Date.now() };
    return all;
  };
  const calendarNamed = async (name: unknown, options: Options) => {
    // Google takes the person's own one if none is named.
    if (name === undefined) return only ? (await calendars(options))[0] : undefined;
    const wanted = plain(String(name));
    for (const isFresh of [false, true]) {
      const all = await calendars(options, isFresh);
      const found =
        all.find((one) => plain(nameOf(one)) === wanted) ??
        all.find((one) => plain(nameOf(one)).includes(wanted));
      if (found) return found;
    }
    const names = (await calendars(options)).map(nameOf).join(", ");
    throw new GoogleError(`There's no calendar called ${String(name)}. There are: ${names}.`);
  };
  const calendarAt = async (id: string, options: Options) =>
    (await calendars(options)).find((one) => one.id === id) ?? { id };

  /** The one that's meant, as it is right now, and all of them if that's what somebody wants. */
  const meant = async ({ id, at: when, all }: Given, options: Options) => {
    const [calendarId, eventId] = JSON.parse(String(id)) as [string, string];
    const calendar = await calendarAt(calendarId, options);
    const get = async (one: string) =>
      (await ask("get_event", { calendarId, eventId: one }, options)) as Event;
    const event = await get(eventId).catch((error: unknown) => {
      if (error instanceof GoogleError && /not found/i.test(error.message)) return undefined;
      throw error;
    });
    if (!event || event.status === "cancelled" || startOf(event) / 1_000 !== when)
      throw new GoogleError("This appointment isn't there any more. Look it up again.");
    const row = all === true && event.recurringEventId ? await get(event.recurringEventId) : event;
    return { calendar, event, row };
  };

  const doIt: AskCalendar = async ({ do: what, ...given }, signal, reply) => {
    const options = { signal, ...reply };
    if (what === "calendars")
      return {
        calendars: (await calendars(options, true)).map((one) => ({ name: nameOf(one) })),
      };
    if (what === "find") {
      const { words, from, to } = given;
      const start = from === undefined ? new Date().setHours(0, 0, 0, 0) : momentOf(String(from));
      const end =
        to === undefined
          ? start + (words ? 366 : 7) * dayMs
          : momentOf(String(to)) + (isDay(String(to)) ? dayMs : 0);
      if (end < start) throw new GoogleError("The end is before the beginning.");
      // One calendar that Google asks about doesn't hide what's in the others.
      const asked = new Map<Calendar, WantsYes>();
      const everywhere = await calendars(options);
      const found = await Promise.all(
        everywhere.map(async (calendar) => {
          const { events = [] } = await ask(
            "list_events",
            {
              calendarId: calendar.id,
              startTime: written(local(start)),
              endTime: written(local(end)),
              timeZone: zone(),
              eventType: kinds,
              orderBy: "startTime",
              pageSize: mostFound + 1,
              ...(words === undefined ? {} : { fullText: String(words) }),
            },
            options,
          ).catch((error: unknown): { readonly events?: unknown } => {
            if (!(error instanceof WantsYes)) throw error;
            asked.set(calendar, error);
            return {};
          });
          return (events as readonly Event[]).map((event) => shown(event, calendar));
        }),
      );
      const all = found.flat().toSorted((a, b) => a.at - b.at);
      const hidden = everywhere.filter((one) => asked.has(one));
      const canStay = hidden.every((one) => asked.get(one)!.canStay);
      // Google asks about each calendar. "From now on" is for all of them, so one question is enough. But if an
      // administrator wants a new yes each time, it's one calendar after the other.
      const now = canStay ? hidden : hidden.slice(0, 1);
      const wants = now.map((one) => asked.get(one)!);
      return {
        appointments: all.slice(0, mostFound),
        hasMore: all.length > mostFound,
        ...(now.length
          ? {
              hidden: {
                message: [...new Set(wants.map(({ message }) => message))].join(" "),
                canStay,
                held: wants.flatMap(({ held }) => held),
                where: `in the calendar ${now.map(nameOf).join(", ")}`,
              },
            }
          : {}),
      };
    }
    if (what === "add") {
      const { title, start, calendar: name } = given;
      if (title === undefined || start === undefined)
        throw new GoogleError("A title and a start are needed.");
      const event = {
        ...detailsFor(given),
        ...timesFor(given),
        ...recurrenceFor(given, isDay(String(start))),
      };
      const calendar = await calendarNamed(name, options);
      const added = (await ask(
        "create_event",
        { ...(calendar ? { calendarId: calendar.id } : {}), ...event },
        options,
      )) as Event;
      // It's entered now. Google could want a yes for another look at the list, and then he'd enter it once more.
      const { email: id = "primary" } = added.organizer ?? {};
      const itsCalendar = calendar ?? known?.all.find((one) => one.id === id) ?? { id };
      return { appointment: shown(added, itsCalendar) };
    }
    const { calendar, event, row } = await meant(given, options);
    const itself = { calendarId: calendar.id, eventId: row.id };
    if (what === "delete") {
      await ask("delete_event", itself, options);
      return { appointment: shown(event, calendar) };
    }
    const times = row === event ? timesFor(given, event) : rowTimes(given, event, row);
    const changed = await ask(
      "update_event",
      { ...itself, ...detailsFor(given), ...times },
      options,
    );
    return { appointment: shown(changed as Event, calendar) };
  };

  // What Google or this file refuses is for the AI. Everything else is about the connection.
  const { abilities, abilitiesNow, call } = calendarSkills(
    (request, signal, reply) =>
      doIt(request, signal, reply).catch((error: unknown) => {
        if (error instanceof GoogleError) return { problem: error.message };
        if (error instanceof WantsYes) {
          const { canStay, held, message } = error;
          return ["find", "calendars"].includes(request.do)
            ? { hidden: { canStay, held, message, where: "" } }
            : { wantsYes: message };
        }
        throw error;
      }),
    "only all",
    howCareful,
  );
  // What Google says about a calendar itself. A minute long ago has no appointments.
  const saysOf = async (which: { readonly calendarId?: string }) => {
    const minute = { startTime: "2000-01-01T00:00:00", endTime: "2000-01-01T00:01:00" };
    const { events: _none, ...rest } = await ask("list_events", { ...which, ...minute });
    return rest;
  };
  /**
   * The address of somebody's own calendar, which is the one of their account. If none is named, Google takes that one,
   * but doesn't say which it is. So he compares it with each one that has a person's address, also when it was changed the
   * last time. If that isn't clear, nobody knows it.
   *
   * Google's normal way would simply tell him. But an AI's program may only use Google's servers for AIs, number 1 of
   * https://workspace.google.com/terms/ai-tools/. An appointment would tell him, too, but he only reads those if somebody
   * asks for them.
   */
  const account = async () => {
    // Calendars that somebody has made or added have an address from Google.
    const people = (await calendars()).filter(
      ({ id }) => id.includes("@") && !id.endsWith(".calendar.google.com"),
    );
    const [own, ...all] = await Promise.all([
      saysOf({}),
      // Google may well keep a colleague's closed. Then he only knows its name.
      ...people.map(({ id, summary }) =>
        saysOf({ calendarId: id }).catch(() => ({ isClosed: true, summary })),
      ),
    ]);
    // One that's called like theirs can be theirs.
    if (all.some((one) => one.isClosed && one.summary === own.summary)) return undefined;
    const [found, ...others] = people.filter((_one, index) => Bun.deepEquals(all[index], own));
    return others.length ? undefined : found?.id;
  };

  return { abilities, abilitiesNow, call, account, look: () => calendars(undefined, true) };
};
