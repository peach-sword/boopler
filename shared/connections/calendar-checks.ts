import assert from "node:assert/strict";

import type { calendarSkills, Rows } from "./calendar.ts";

type Checks = Readonly<Record<string, () => Promise<void>>>;
type Shown = {
  readonly id: string;
  readonly title: string;
  readonly start: string;
  readonly end: string;
  readonly place?: string;
  readonly notes?: string;
  readonly repeats?: boolean;
};

const times = ({ start, end: over }: Shown) => [start, over];
const starts = (all: readonly Shown[]) => all.map(({ start }) => start);

const inOctober = (days: readonly string[], time: string) =>
  days.map((day) => `2027-10-${day}T${time}`);
const mondays = (time: string) => inOctober(["04", "11", "18", "25"], time);
const monthEnds = (time: string) =>
  ["08-31", "09-30", "10-31", "11-30"].map((day) => `2027-${day}T${time}`);

/** What has to work in every calendar: the Mac's, and Google's. */
export const calendarChecks = (
  call: ReturnType<typeof calendarSkills>["call"],
  {
    rows = "later ones",
    patienceMs = 0,
  }: {
    readonly rows?: Rows;
    // How long a search may take to know about a change.
    readonly patienceMs?: number;
  } = {},
) => {
  const use = async (name: string, args: Readonly<Record<string, unknown>> = {}) => {
    // Somebody says yes to everything.
    const said = /^(?:add|change|delete)_/.test(name) ? { ...args, theirAnswer: "yes" } : args;
    const { content, isError } = await call(name, said, new AbortController().signal, () => true);
    const [part] = content;
    assert.ok(part?.type === "text");
    return { text: part.text, isError };
  };
  const get = async <T>(name: string, args: Readonly<Record<string, unknown>> = {}): Promise<T> => {
    const { text, isError } = await use(name, args);
    assert.ok(!isError, text);
    return JSON.parse(text) as T;
  };
  // Every title has this word, so the check finds and removes only what it made.
  const mark = `check${Date.now().toString(36)}`;
  const add = async (args: { readonly title: string } & Readonly<Record<string, unknown>>) => {
    const title = `${args.title} ${mark}`;
    return (await get<{ added: Shown }>("add_appointment", { ...args, title })).added;
  };
  const change = async (args: Readonly<Record<string, unknown>>) =>
    (await get<{ changed: Shown }>("change_appointment", args)).changed;
  const find = async (words = "", from = "2027-01-01", to = "2027-12-31") =>
    (
      await get<{ appointments: readonly Shown[] }>("find_appointments", {
        words: `${words} ${mark}`,
        from,
        to,
      })
    ).appointments;
  /** Searches until it finds appointments that begin at these times, and nothing else. */
  const finds = async (words: string, expected: readonly string[], from?: string, to?: string) => {
    const end = performance.now() + patienceMs;
    for (;;) {
      const seen = await find(words, from, to);
      const isRight = starts(seen).join() === expected.join();
      if (isRight || performance.now() >= end) {
        assert.deepEqual(starts(seen), expected);
        return seen;
      }
      await Bun.sleep(500);
    }
  };
  const refusal = async (name: string, args: Readonly<Record<string, unknown>>) => {
    const { text, isError } = await use(name, args);
    assert.ok(isError, `it should refuse, but said ${text}`);
    return text;
  };

  const yoga = {
    title: "Yoga",
    start: "2027-05-03T19:00",
    repeats: "weekly",
    on: ["monday", "wednesday"],
    until: "2027-05-19",
  };
  const itsDays = ["03", "05", "10", "12", "17", "19"].map((day) => `2027-05-${day}T19:00`);
  const choir = {
    title: "Choir",
    start: "2027-10-04T18:00",
    repeats: "weekly",
    on: ["monday"],
    until: "2027-10-31",
  };
  const rent = {
    title: "Rent",
    start: "2027-08-31T18:00",
    repeats: "monthly",
    until: "2027-12-01",
  };
  const bins = {
    title: "Bins",
    start: "2027-06-01",
    repeats: "weekly",
    every: 2,
    until: "2027-07-01",
  };
  const itsWeeks = ["2027-06-01", "2027-06-15", "2027-06-29"];
  /** What somebody can do with one that repeats. Google can't end a row in the middle. */
  const withRows: Readonly<Record<Rows, Checks>> = {
    "later ones": {
      "one that repeats: on some days, until a date, and one or all later ones change":
        async () => {
          assert.equal((await add(yoga)).repeats, true);
          const all = await finds("yoga", itsDays);
          // Only the second one.
          const moved = await change({ id: all[1]!.id, start: "2027-05-06T08:00" });
          assert.equal(moved.start, "2027-05-06T08:00");
          await finds("yoga", [itsDays[0]!, "2027-05-06T08:00", ...itsDays.slice(2)]);
          await get("delete_appointment", { id: all[2]!.id });
          await get("delete_appointment", { id: all[4]!.id, andLater: true });
          await finds("yoga", [itsDays[0]!, "2027-05-06T08:00", itsDays[3]!]);
        },
      "one that repeats moves to another day of the week, with all later ones": async () => {
        await add(choir);
        const [, second] = await finds("choir", mondays("18:00"));
        await change({ id: second!.id, start: "2027-10-14T18:30", andLater: true });
        await finds("choir", [
          "2027-10-04T18:00",
          "2027-10-14T18:30",
          "2027-10-21T18:30",
          "2027-10-28T18:30",
        ]);
        // To an earlier day, too.
        await add({ ...choir, title: "Band", start: "2027-10-07T18:00", on: ["thursday"] });
        const [, its] = await finds("band", inOctober(["07", "14", "21", "28"], "18:00"));
        await change({ id: its!.id, start: "2027-10-12T18:00", andLater: true });
        await finds("band", inOctober(["07", "12", "19", "26"], "18:00"));
      },
      "one at the end of each month keeps its days at another time, and can move to another one":
        async () => {
          await add(rent);
          const all = await finds("rent", monthEnds("18:00"));
          await change({ id: all[1]!.id, start: "2027-09-30T19:00", andLater: true });
          const now = [all[0]!.start, ...monthEnds("19:00").slice(1)];
          const [, , third] = await finds("rent", now);
          await change({ id: third!.id, start: "2027-10-15T19:00", andLater: true });
          await finds("rent", [...now.slice(0, 2), "2027-10-15T19:00", "2027-11-15T19:00"]);
        },
      "every second week, and never again": async () => {
        await add(bins);
        const [first] = await finds("bins", itsWeeks);
        await change({ id: first!.id, repeats: "never", andLater: true });
        await finds("bins", ["2027-06-01"]);
      },
    },
    "only all": {
      "one that repeats: on some days, until a date, and only one changes": async () => {
        assert.equal((await add(yoga)).repeats, true);
        const all = await finds("yoga", itsDays);
        const moved = await change({ id: all[1]!.id, start: "2027-05-06T08:00" });
        assert.equal(moved.start, "2027-05-06T08:00");
        await get("delete_appointment", { id: all[2]!.id });
        await finds("yoga", [itsDays[0]!, "2027-05-06T08:00", ...itsDays.slice(3)]);
      },
      "all of a row move within their day, and not to another one": async () => {
        await add(choir);
        const [, second] = await finds("choir", mondays("18:00"));
        const { id } = second!;
        const thursday = { id, start: "2027-10-14T18:30", all: true };
        assert.match(await refusal("change_appointment", thursday), /to another day/);
        await change({ id, start: "2027-10-11T19:30", all: true });
        const [, , third] = await finds("choir", mondays("19:30"));
        await get("delete_appointment", { id: third!.id, all: true });
        await finds("choir", []);
      },
      "every second week": async () => {
        await add(bins);
        await finds("bins", itsWeeks);
      },
    },
  };

  const checks: Checks = {
    "an appointment lasts an hour, and he finds it by its words": async () => {
      const added = await add({
        title: "Zahnarzt Zürich",
        start: "2027-03-10T14:00",
        place: "Bahnhofstrasse 1",
        notes: "Bring the card",
        alarmMinutes: 30,
      });
      assert.deepEqual(times(added), ["2027-03-10T14:00", "2027-03-10T15:00"]);
      const [found] = await finds("zahnarzt", ["2027-03-10T14:00"]);
      assert.deepEqual(
        [found?.id, found?.place, found?.notes, found?.repeats],
        [added.id, "Bahnhofstrasse 1", "Bring the card", undefined],
      );
      await finds("zahnarzt basel", []);
      await finds("zahnarzt", [], "2027-03-11", "2027-03-12");
    },
    "he finds it without the accents, too": async () => {
      await add({ title: "Café in Zürich", start: "2027-03-15T10:00" });
      await finds("zurich cafe", ["2027-03-15T10:00"]);
    },
    "moved, it stays as long as it was": async () => {
      const { id } = await add({
        title: "Tea",
        start: "2027-03-11T09:00",
        end: "2027-03-11T09:20",
      });
      const later = await change({ id, start: "2027-03-12T16:00" });
      assert.deepEqual(times(later), ["2027-03-12T16:00", "2027-03-12T16:20"]);
      assert.match(await refusal("change_appointment", { id, title: "Coffee" }), /any more/);
      const longer = await change({
        id: later.id,
        end: "2027-03-12T18:00",
        title: `Coffee ${mark}`,
      });
      assert.deepEqual(times(longer), ["2027-03-12T16:00", "2027-03-12T18:00"]);
      await finds("coffee", ["2027-03-12T16:00"]);
      await finds("tea", []);
    },
    "whole days begin and end as somebody says it": async () => {
      const trip = await add({ title: "Trip", start: "2027-04-09", end: "2027-04-11" });
      assert.deepEqual(times(trip), ["2027-04-09", "2027-04-11"]);
      await finds("trip", ["2027-04-09"], "2027-04-11", "2027-04-11");
      await finds("trip", [], "2027-04-12", "2027-04-12");
      const one = await add({ title: "Birthday", start: "2027-04-20" });
      assert.deepEqual(times(one), ["2027-04-20", "2027-04-20"]);
      const party = await change({ id: one.id, start: "2027-04-20T19:00" });
      assert.deepEqual(times(party), ["2027-04-20T19:00", "2027-04-20T20:00"]);
      const day = await change({ id: party.id, start: "2027-04-21" });
      assert.deepEqual(times(day), ["2027-04-21", "2027-04-21"]);
    },
    ...withRows[rows],
    "what can't be done is said in plain words": async () => {
      const one = { title: "Nothing", start: "2027-08-01T10:00" };
      assert.match(
        await refusal("add_appointment", { ...one, calendar: "Moon" }),
        /calendar called Moon\. (?:He can change|There are): \S+/,
      );
      assert.match(
        await refusal("add_appointment", { ...one, end: "2027-08-01T09:00" }),
        /end is before the beginning/,
      );
      assert.match(
        await refusal("add_appointment", { ...one, start: "tomorrow" }),
        /tomorrow is no date/,
      );
      assert.match(
        await refusal("add_appointment", { ...one, repeats: "weekly", on: ["someday"] }),
        /no day of the week/,
      );
      assert.match(
        await refusal("add_appointment", { ...one, every: "two" }),
        /every has a wrong value/,
      );
      await finds("nothing", []);
    },
  };

  // Without words, because a search may not know the newest ones yet.
  const left = async () =>
    (
      await get<{ appointments: readonly Shown[] }>("find_appointments", {
        from: "2027-01-01",
        to: "2027-12-31",
      })
    ).appointments.filter(({ title }) => title.includes(mark));
  /** Takes out again whatever the checks put in, and says whether that worked. */
  const tidy = async () => {
    for (let round = 0; round < 3; round += 1)
      for (const { id } of await left())
        await use("delete_appointment", {
          id,
          ...(rows === "only all" ? { all: true } : { andLater: true }),
        }).catch(() => undefined);
    return (await left()).length === 0;
  };
  const hasCalendar = async (name: string) =>
    (
      await get<{ calendars: readonly { readonly name: string }[] }>("list_calendars")
    ).calendars.some((one) => one.name === name);
  return { checks, hasCalendar, tidy };
};
