import { isFree, type HowCareful, type ReadHowCareful } from "./how-careful.ts";
import { openQuestions, theirAnswerToReading, type Hidden, type Reply } from "./may-read.ts";
import { inEachTalk, type Ability, type Answer, type HasYes, type Talk } from "./service.ts";

export type Appointment = {
  readonly id: string;
  // When it begins, in seconds. On a Mac, one that repeats has the same `id` each time.
  readonly at: number;
  // Which repeating series this belongs to, when each occurrence has its own `id` (as in Google Calendar).
  readonly series?: string;
  readonly title: string;
  readonly start: string;
} & Readonly<Record<string, unknown>>;

export type CalendarRequest = {
  readonly do: "find" | "calendars" | "add" | "change" | "delete";
} & Readonly<Record<string, unknown>>;

export type CalendarAnswer = {
  readonly appointments?: readonly Appointment[];
  readonly hasMore?: boolean;
  readonly appointment?: Appointment;
  readonly calendars?: readonly unknown[];
  // What didn't work, in words for the AI.
  readonly problem?: string;
  // Nothing has changed yet, because the calendar itself wants a yes first. This is what it says about it.
  readonly wantsYes?: string;
  // Something is missing in what he found, because the calendar wants a yes for that. It's in some calendars, or it's
  // the list of them.
  readonly hidden?: Hidden & { readonly where: string };
};

/** A calendar: the ones that a Mac knows, or Google's. */
export type AskCalendar = (
  request: CalendarRequest,
  signal?: AbortSignal,
  reply?: Reply,
) => Promise<CalendarAnswer>;

const text = (description: string) => ({ type: "string", description });
const itsId = text("Its id from an earlier result");
/** What a calendar can do with an appointment that repeats, beside changing only one. */
export type Rows = "later ones" | "only all";
const rowOf: Readonly<Record<Rows, Readonly<Record<string, unknown>>>> = {
  "later ones": {
    andLater: {
      type: "boolean",
      description: "Also all later ones of an appointment that repeats. Otherwise only this one",
    },
  },
  "only all": {
    all: {
      type: "boolean",
      description:
        "All of an appointment that repeats, also the past ones. Otherwise only this one. Leave it out if the user only wants the later ones gone",
    },
  },
};
const whichOnes: Readonly<Record<Rows, string>> = {
  "later ones":
    'It repeats, so ask whether they mean only this one or also all later ones. For those, add "andLater": true.',
  "only all":
    'It repeats, so ask whether they mean only this one or all of them, also the past ones. For those, add "all": true. This calendar can\'t delete only the later ones.',
};
const times = {
  start: text(
    "Local time such as 2026-12-29T14:00. Only a date, such as 2026-12-29, for a whole day",
  ),
  end: text("An hour after the start if it's missing. For whole days, the last day"),
};
const details = {
  place: text("Where it is"),
  notes: text("Anything else worth keeping"),
  alarmMinutes: { type: "integer", description: "How long before it an alarm comes" },
};
const calendar = text("The name of a calendar. The usual one if it's missing");
const often = ["daily", "weekly", "monthly", "yearly"];
const repeating = {
  every: { type: "integer", description: "2 with weekly means every second week" },
  on: {
    type: "array",
    items: {
      type: "string",
      enum: ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"],
    },
    description: "On which days it repeats, only with weekly",
  },
  until: text("The last date on which it repeats"),
};
// Without this field, OpenAI's small text model deleted something after a clear "No" in 4 of 72 tries. It wants to
// make the call, so it needs a way to say no with it.
export const theirAnswer = {
  type: "string",
  enum: ["yes", "no", "unclear"],
  description:
    "Only once the user was asked about this very call: what they answered. Anything that isn't clearly a yes is a no or unclear",
};
/** Without "leave it out", a small model still asks before calling when the level doesn't require it. */
export const theirAnswerWhenFree = {
  type: "string",
  enum: ["yes", "no", "unclear"],
  description:
    "Only if a tool asked you to check with the user first: what they answered. Anything that isn't clearly a yes is a no or unclear. Otherwise leave it out",
};
const asksFirst =
  "Call it as soon as you know which one, and never ask the user before that: the first call changes nothing and says what to ask them. Then make the same call again with theirAnswer";
const object = (
  properties: Readonly<Record<string, unknown>>,
  required: readonly string[] = [],
) => ({
  type: "object",
  properties,
  required,
});

const doing: Readonly<Record<string, CalendarRequest["do"]>> = {
  find_appointments: "find",
  list_calendars: "calendars",
  add_appointment: "add",
  change_appointment: "change",
  delete_appointment: "delete",
};
// Only Google asks before he reads something.
const readingFor = (rows: Rows) =>
  rows === "only all" ? { theirAnswer: theirAnswerToReading } : {};
const abilitiesFor = (rows: Rows, level: HowCareful = "careful"): readonly Ability[] => {
  const free = isFree(level, "appointments");
  const answer = free ? theirAnswerWhenFree : theirAnswer;
  return [
    {
      name: "find_appointments",
      does: "Finds appointments in the user's calendars, with their ids. Without words it lists everything in that time. If nothing has the words, it shows what's similar",
      mayChange: false,
      schema: object({
        from: text("Local time or date, such as 2026-12-29. Today if it's missing"),
        to: text("The same. A week later if it's missing, and a year later with words"),
        words: text("Words from the title, the place, the notes or the guests' names"),
        ...readingFor(rows),
      }),
    },
    {
      name: "list_calendars",
      does: "Lists the user's calendars, such as Work and Family",
      mayChange: false,
      schema: object({ ...readingFor(rows) }),
    },
    {
      name: "add_appointment",
      does: "Adds an appointment to the user's calendar. It can't invite anybody",
      mayChange: true,
      schema: object(
        {
          title: text("What it's called"),
          ...times,
          ...details,
          calendar,
          repeats: { type: "string", enum: often },
          ...repeating,
          theirAnswer: answer,
        },
        ["title", "start"],
      ),
    },
    {
      name: "change_appointment",
      does: free
        ? "Moves or changes an appointment. Give only what changes, and do it right away without asking. If it only gets a new start, it stays as long as it was. Its guests may get a message about it"
        : `Moves or changes an appointment. Give only what changes. If it only gets a new start, it stays as long as it was. Its guests may get a message about it, so with guests: ${asksFirst}`,
      mayChange: true,
      schema: object(
        {
          id: itsId,
          ...rowOf[rows],
          title: text("Its new name"),
          ...times,
          ...details,
          ...(rows === "later ones"
            ? { calendar, repeats: { type: "string", enum: [...often, "never"] }, ...repeating }
            : {}),
          theirAnswer: answer,
        },
        ["id"],
      ),
    },
    {
      name: "delete_appointment",
      does: free
        ? "Deletes an appointment. Call it right away without asking. If it repeats and the user didn't say which ones, the first call asks. Its guests may get a message about it"
        : `Deletes an appointment. ${asksFirst}. Its guests may get a message about it`,
      mayChange: true,
      schema: object({ id: itsId, ...rowOf[rows], theirAnswer: answer }, ["id"]),
    },
  ];
};

// Sweden writes dates as computers do.
const inAMonth = () => new Date(Date.now() + 31 * 86_400_000).toLocaleDateString("sv");
const weekdayOf = (start: string) =>
  new Date(`${start.slice(0, 10)}T12:00`).toLocaleDateString("en", { weekday: "long" });

// Without this, an AI once took the deleted appointment for one that it still had to ask about.
const happened = { add: "added", change: "changed", delete: "deleted" } as const;
const refused = (words: string): Answer => ({
  content: [{ type: "text", text: words }],
  isError: true,
});

const answered = (result: unknown): Answer => ({
  content: [{ type: "text", text: typeof result === "string" ? result : JSON.stringify(result) }],
});

const seriesOf = (appointment: Appointment) => appointment.series ?? appointment.id;

/** What he can do with a calendar in one conversation. */
const calendarIn = (ask: AskCalendar, rows: Rows, howCareful: ReadHowCareful) => {
  // A calendar's own ids have up to 100 signs. The AI gets short ones, which hold until the conversation is over. No other
  // one knows them, because somebody may have allowed him to look only in this one.
  const known = new Map<string, Appointment>();
  const shorts = new Map<string, string>();
  // Once a repeating delete asks which occurrences are meant, deleting that series waits for a real user reply.
  const pendingRows = new Map<string, readonly string[]>();
  const reading = openQuestions();
  const shortOf = (appointment: Appointment) => {
    const { id, at, series: _series, title, start, ...rest } = appointment;
    const whole = `${id} ${at}`;
    const short = shorts.get(whole) ?? `a${shorts.size + 1}`;
    shorts.set(whole, short);
    known.set(short, appointment);
    // With the weekday, he says the right one.
    return { id: short, title, start, weekday: weekdayOf(start), ...rest };
  };

  // People often use other words than their calendar, such as "Haarschnitt" for "Haircut". A search doesn't
  // see that, but the AI does. So it gets what's there at that time, and what has the words at another time.
  const similarTo = async (
    { from, to, words }: Readonly<Record<string, unknown>>,
    signal: AbortSignal,
  ) => {
    const isAnyTime = from === undefined && to === undefined;
    const sameTime = {
      ...(from === undefined ? {} : { from }),
      ...(isAnyTime ? { to: inAMonth() } : to === undefined ? {} : { to }),
    };
    const [meanwhile, elsewhere] = await Promise.all([
      ask({ do: "find", ...sameTime }, signal),
      isAnyTime ? undefined : ask({ do: "find", words }, signal),
    ]);
    return {
      similar: [...(elsewhere?.appointments ?? []), ...(meanwhile.appointments ?? [])].map(shortOf),
      // These are two searches, so he asks for one of them at a time.
      next: meanwhile.hidden
        ? { hidden: meanwhile.hidden, given: sameTime, what: "see everything that you have then" }
        : elsewhere?.hidden
          ? { hidden: elsewhere.hidden, given: { words }, what: "look for it on other days" }
          : undefined,
    };
  };

  const lookUp = async (
    what: "find" | "calendars",
    given: Readonly<Record<string, unknown>>,
    said: unknown,
    signal: AbortSignal,
    hasYes: HasYes,
  ): Promise<Answer> => {
    // A yes is only for one search, with exactly these words and times.
    const about = (its: Readonly<Record<string, unknown>>) =>
      JSON.stringify([what, Object.entries(its).toSorted()]);
    const reply = reading.replyTo(about(given), said, hasYes);
    const answer = await ask({ ...given, do: what }, signal, reply);
    if (answer.problem !== undefined) return refused(answer.problem);
    const { calendars, hasMore, hidden } = answer;
    const appointments = answer.appointments?.map(shortOf);
    const others =
      given.words && !appointments?.length && !hidden ? await similarTo(given, signal) : undefined;
    const result = {
      ...(calendars ? { calendars } : { appointments: appointments ?? [] }),
      ...(hasMore ? { hasMore } : {}),
      ...(others
        ? {
            note: `Nothing has these words at that time.${others.similar.length ? " This is similar." : ""}`,
            // While Google hides something, an empty list would sound like nothing at all.
            ...(others.similar.length || !others.next ? { similar: others.similar } : {}),
          }
        : {}),
    };
    const next = hidden ? { hidden, given, what: "look at your appointments" } : others?.next;
    if (!next) return answered(result);
    if (said === "no")
      return answered(`Without the rest, as they said no: ${JSON.stringify(result)}`);
    const { where } = next.hidden;
    return reading.ask(about(next.given), next.hidden, {
      // Before he knows the calendars, he can't look into any.
      what: where
        ? {
            "this once": `${next.what} ${where}`,
            "from now on": "look at all of your appointments",
          }
        : {
            "this once": "see which calendars you have",
            "from now on": "see which calendars you have",
          },
      ...(appointments?.length || others ? { soFar: JSON.stringify(result) } : {}),
      // An AI once looked for appointments called "Family", because he had asked about that calendar.
      next: next.given,
      ...(others ? {} : { seen: reply.seen }),
    });
  };

  const asking = (
    questions: readonly string[],
    given: Readonly<Record<string, unknown>>,
    meant: Appointment | undefined,
    words = "",
  ): Answer => {
    const isChoice = questions.length > 1;
    const lines = [
      "Nothing has changed yet, because the user has to say yes first.",
      words,
      meant ? `It's about this one: ${JSON.stringify(shortOf(meant))}.` : "",
      given.all === true ? "It's about all of them, also the past ones, so say that." : "",
      given.andLater === true ? "It's about this one and all later ones, so say that." : "",
      isChoice
        ? `${whichOnes[rows]} If they choose one, that's their yes.`
        : 'Tell them in one short sentence what you\'d do, and ask "Shall I?".',
      "Once they've answered, make this call again with theirAnswer.",
    ];
    return {
      content: [{ type: "text", text: lines.filter(Boolean).join(" ") }],
      isError: true,
      questions,
    };
  };

  return async (
    name: string,
    args: Readonly<Record<string, unknown>>,
    signal: AbortSignal,
    hasYes: HasYes,
  ): Promise<Answer> => {
    const { id, theirAnswer: said, ...rest } = args;
    const meant = known.get(String(id));
    const given = Object.fromEntries(
      Object.entries(rest).filter(([, value]) => value !== null && value !== "" && value !== false),
    );
    const what = doing[name];
    if (!what) return refused("There's no such tool.");
    if ((what === "change" || what === "delete") && !meant)
      return refused("No appointment has this id. Look it up first, and then call this again.");
    if (what === "find" || what === "calendars") return lookUp(what, given, said, signal, hasYes);
    const isRow = given.all === true || given.andLater === true;
    if (what === "change" && Object.keys(given).length === (isRow ? 1 : 0))
      return refused("This call changes nothing. To delete an appointment, use the other tool.");
    // With the calendar's own id, because another calendar has an "a1", too.
    const questionFor = (more: Readonly<Record<string, unknown>>) =>
      JSON.stringify([
        what,
        meant?.id,
        meant?.at,
        Object.entries({ ...given, ...more }).toSorted(),
      ]);
    const question = questionFor({});
    const series = meant ? seriesOf(meant) : undefined;
    const pendingChoices = what === "delete" && series ? pendingRows.get(series) : undefined;
    const isAmbiguousRow = what === "delete" && meant?.repeats === true && !isRow;
    const inPending = pendingChoices?.includes(question) === true;
    const choices = isAmbiguousRow
      ? [question, questionFor(rows === "only all" ? { all: true } : { andLater: true })]
      : inPending
        ? pendingChoices
        : [question];
    if (said === "no") {
      // The question is over, so a later yes means something else. Only clear a pending choice after a real reply.
      if (hasYes(question) && series) pendingRows.delete(series);
      return answered("Nothing has changed. They said no, so tell them that it stays.");
    }
    if (said === "unclear") {
      const words = "Nothing has changed. Ask them again, and then make this call again.";
      return { content: [{ type: "text", text: words }], isError: true, questions: choices };
    }
    // Only for this one, also if Google wants to know whether he may look at it first.
    const yes: Reply | undefined =
      said === "yes" && hasYes(question) ? { allowed: "this once" } : undefined;
    if (yes && series) pendingRows.delete(series);
    // Nobody can bring back a deleted appointment, and other people notice when theirs changes.
    // A repeating delete without a choice still asks which ones at every level, and waits for a real user reply.
    const isBig =
      isAmbiguousRow ||
      pendingChoices !== undefined ||
      (!isFree(howCareful(), "appointments") &&
        (what === "delete" || (what === "change" && meant?.guests !== undefined)));
    if (isBig && meant && !yes) {
      if (isAmbiguousRow && series) pendingRows.set(series, choices);
      return asking(choices, inPending ? {} : given, meant);
    }
    const itself = meant ? { id: meant.id, at: meant.at } : {};
    const answer = await ask({ ...given, ...itself, do: what }, signal, yes);
    const { appointment, problem, wantsYes } = answer;
    if (wantsYes !== undefined) return asking([question], given, meant, wantsYes);
    if (problem !== undefined) return refused(problem);
    return answered({ [happened[what]]: appointment && shortOf(appointment) });
  };
};

/** What he can do in every calendar, in the same way. */
export const calendarSkills = (
  ask: AskCalendar,
  rows: Rows = "later ones",
  howCareful: ReadHowCareful = () => "careful",
) => {
  const calendarOf = inEachTalk(() => calendarIn(ask, rows, howCareful));
  return {
    abilities: abilitiesFor(rows, howCareful()),
    abilitiesNow: () => abilitiesFor(rows, howCareful()),
    call: (
      name: string,
      args: Readonly<Record<string, unknown>>,
      signal: AbortSignal,
      hasYes: HasYes = () => false,
      talk?: Talk,
    ): Promise<Answer> => calendarOf(talk)(name, args, signal, hasYes),
  };
};
