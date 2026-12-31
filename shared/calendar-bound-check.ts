import assert from "node:assert/strict";
import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createCalendarFixture } from "./calendar-fixture.ts";
import { createToolHub, type ToolAnswer, type ToolHub } from "./tool-hub.ts";

// The normal Calendar tools against a synthetic bound calendar. No request
// leaves this process, and no real calendar is read or changed.
const originalFetch = globalThis.fetch;
let externalAttempts = 0;
globalThis.fetch = Object.assign(
  async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    externalAttempts += 1;
    return originalFetch(input, init);
  },
  { preconnect: () => {} },
) as typeof fetch;

const account = "ada@example.com";
const calendarId = "family@group.example.com";
const deviceId = "b-00000001";
const zone = "Europe/Zurich";
const at = (day: string, time: string) => `${day}T${time}:00`;
const calendar = createCalendarFixture({
  account,
  boundCalendar: calendarId,
  policy: "bound",
  events: [
    {
      id: "dentist",
      calendarId,
      summary: "Dentist",
      start: at("2026-12-21", "09:00"),
      end: at("2026-12-21", "09:45"),
      timeZone: zone,
    },
    {
      id: "standup1",
      calendarId,
      summary: "Standup",
      start: at("2026-12-21", "10:00"),
      end: at("2026-12-21", "10:15"),
      timeZone: zone,
    },
    {
      id: "standup2",
      calendarId,
      summary: "Standup",
      start: at("2026-12-22", "10:00"),
      end: at("2026-12-22", "10:15"),
      timeZone: zone,
    },
    {
      id: "planning",
      calendarId,
      summary: "Planning",
      start: at("2026-12-23", "10:00"),
      end: at("2026-12-23", "11:00"),
      timeZone: zone,
      attendees: [account, "bob@example.com"],
    },
    {
      id: "review",
      calendarId,
      summary: "Review",
      start: at("2026-12-24", "14:00"),
      end: at("2026-12-24", "15:00"),
      timeZone: zone,
      attendees: [account, "carol@example.com"],
    },
    {
      id: "private",
      calendarId: account,
      summary: "Private",
      start: at("2026-12-21", "18:00"),
      end: at("2026-12-21", "19:00"),
      timeZone: zone,
    },
  ],
});
let clock = Date.parse("2026-12-18T11:00:00Z");
const days = (count: number) => {
  clock += count * 24 * 60 * 60_000;
};
const dir = await mkdtemp(join(tmpdir(), "butler-bound-calendar-"));
const pendingFile = join(dir, "calendar-pending.json");

let passed = 0;
let failed = 0;
const check = async (name: string, run: () => Promise<void>) => {
  try {
    await run();
    passed += 1;
    console.log(JSON.stringify({ scenario: name, pass: true }));
  } catch (error) {
    failed += 1;
    console.error(JSON.stringify({ scenario: name, pass: false, error: String(error) }));
  }
};

const done = (answer: ToolAnswer) => {
  assert.equal(answer.kind, "done", answer.speak);
  return answer;
};
const notDone = (answer: ToolAnswer) => {
  assert.equal(answer.kind, "blocked", answer.speak);
  return answer;
};
const several = (answer: ToolAnswer) => {
  assert.match(notDone(answer).speak, /several match/);
  return answer.speak;
};
const event = (id: string) => calendar.events().find((entry) => entry.id === id);
const titled = (title: string) => calendar.events().filter((entry) => entry.summary === title);
const lastWrite = () => calendar.calls.filter(({ write }) => write).at(-1);

const openHub = (mode: "trial" | "bound", file = pendingFile) =>
  createToolHub({
    workspaceRoots: [],
    connectors: [],
    calendar: {
      mode,
      trial: "offline",
      pendingFile: file,
      binding: { account, calendarId, device: deviceId },
      transport: calendar.transport,
      callTimeoutMs: 60,
    },
    now: () => clock,
    timeZone: zone,
  });

const conversation = (hub: ToolHub, device = deviceId) => {
  const opened = hub.openConversation({
    deviceId: device,
    conversationId: crypto.randomUUID(),
    route: "official",
    account,
    currentAccount: () => account,
  });
  const call = (name: string, args: Record<string, string> = {}) =>
    opened.call({ name, args }, new AbortController().signal);
  return { call };
};

let hub: ToolHub | undefined;
try {
  hub = await openHub("bound");
  const { call } = conversation(hub);

  await check("bound mode offers the normal Calendar tools", async () => {
    const names = hub!.definitions().map((tool) => tool.name);
    for (const name of [
      "calendar_list",
      "calendar_search",
      "calendar_get",
      "calendar_create",
      "calendar_update",
      "calendar_delete",
    ])
      assert.ok(names.includes(name), name);
    assert.ok(hub!.connectors().some((entry) => entry.name === "Bound Calendar"));
  });

  await check("list, find and read without any write", async () => {
    const listed = done(
      await call("calendar_list", {
        start: "2026-12-21T00:00",
        end: "2026-12-22T00:00",
        timeZone: "Europe/Zurich",
      }),
    );
    assert.match(listed.speak + JSON.stringify(listed.results), /Dentist/);
    assert.doesNotMatch(JSON.stringify(listed.results), /Private/);
    const found = done(await call("calendar_search", { query: "planning" }));
    assert.match(JSON.stringify(found.results), /Planning/);
    const read = done(await call("calendar_get", { title: "Dentist" }));
    assert.match(JSON.stringify(read.results), /Dentist/);
    done(
      await call("calendar_list", {
        start: "2026-12-21T00:00",
        end: "2026-12-22T00:00",
        timeZone: "Europe/Zurich",
      }),
    );
    assert.equal(calendar.writes(), 0);
  });

  await check("clear add, rename, move and delete run at once and are verified", async () => {
    done(
      await call("calendar_create", {
        title: "Lunch",
        start: "2026-12-22T12:00",
        end: "2026-12-22T13:00",
        timeZone: "Europe/Zurich",
      }),
    );
    const lunch = titled("Lunch")[0];
    assert.ok(lunch);
    assert.equal(lastWrite()?.args.notificationLevel, "NONE");
    done(await call("calendar_update", { title: "Lunch", newTitle: "Team lunch" }));
    assert.equal(event(lunch.id)?.summary, "Team lunch");
    done(
      await call("calendar_update", {
        title: "Team lunch",
        newDay: "2026-12-23",
        newTime: "12:30",
      }),
    );
    assert.equal(event(lunch.id)?.start, at("2026-12-23", "12:30"));
    assert.equal(event(lunch.id)?.end, at("2026-12-23", "13:30"));
    done(await call("calendar_delete", { title: "Team lunch" }));
    assert.equal(event(lunch.id), undefined);
    assert.equal(lastWrite()?.args.notificationLevel, "NONE");
    assert.equal(calendar.writes(), 4);
  });

  await check("an ambiguous target changes nothing and names each event", async () => {
    const writes = calendar.writes();
    const words = several(await call("calendar_delete", { title: "Standup" }));
    assert.match(words, /2026-12-21.*eventId standup1.*2026-12-22.*eventId standup2/);
    assert.equal(calendar.writes(), writes);
    assert.equal(titled("Standup").length, 2);
    done(await call("calendar_delete", { title: "Standup", day: "2026-12-22" }));
    assert.ok(event("standup1"));
    assert.equal(event("standup2"), undefined);
  });

  await check("a change guests would hear of waits until the call says who does", async () => {
    const writes = calendar.writes();
    const move = { title: "Planning", newDay: "2026-12-23", newTime: "15:00" };
    const words = several(await call("calendar_update", move));
    assert.match(words, /notify guests, which emails .*notify external, which emails only guests/);
    // There's no way to change it silently, so any other wish gets the same two choices.
    several(await call("calendar_update", { ...move, notify: "nobody" }));
    assert.equal(calendar.writes(), writes);
    done(await call("calendar_update", { ...move, notify: "guests" }));
    assert.equal(lastWrite()?.args.notificationLevel, "ALL");
    assert.equal(event("planning")?.start, at("2026-12-23", "15:00"));
    done(
      await call("calendar_update", {
        title: "Planning",
        newTitle: "Roadmap",
        notify: "external",
      }),
    );
    assert.equal(lastWrite()?.args.notificationLevel, "EXTERNAL_ONLY");
    assert.equal(event("planning")?.summary, "Roadmap");
    several(await call("calendar_delete", { title: "Review" }));
    assert.ok(event("review"));
    const toGuests = calendar.calls.filter(
      ({ write, args }) => write && ["planning", "review"].includes(String(args.eventId)),
    );
    assert.ok(toGuests.length > 0);
    assert.ok(toGuests.every(({ args }) => args.notificationLevel !== "NONE"));
    const read = done(await call("calendar_get", { title: "Review" }));
    assert.doesNotMatch(JSON.stringify(read), /@/, "who is invited stays out");
  });

  await check("Google's own question: the same call again is the yes", async () => {
    calendar.next("delete_event", "challenge");
    const words = notDone(await call("calendar_delete", { title: "Dentist" })).speak;
    assert.match(words, /Nothing changed yet.*call this again/);
    assert.ok(event("dentist"));
    done(await call("calendar_delete", { title: "Dentist" }));
    assert.equal(calendar.providerAnswers(), 1);
    assert.equal(event("dentist"), undefined);
  });

  await check(
    "matches on a later page still count; an unfinished search asks for more",
    async () => {
      calendar.setPageLimit(1);
      const add = (id: string, day: string, summary = "Retro") =>
        calendar.add({
          id,
          calendarId,
          summary,
          start: at(day, "10:00"),
          end: at(day, "10:30"),
          timeZone: zone,
        });
      add("retro1", "2026-12-21");
      add("other", "2026-12-22", "Retro notes");
      add("retro2", "2026-12-23");
      const writes = calendar.writes();
      several(await call("calendar_delete", { title: "Retro" }));
      assert.equal(calendar.writes(), writes);
      for (let i = 0; i < 12; i += 1) add(`filler${i}`, `2026-12-2${i % 9}`, "Retro notes");
      const unfinished = notDone(await call("calendar_delete", { title: "Retro" }));
      assert.match(unfinished.speak, /Not every matching event could be checked/);
      calendar.setPageLimit(Number.POSITIVE_INFINITY);
      calendar.next("list_events", "row-without-id");
      notDone(await call("calendar_delete", { title: "Retro" }));
      assert.equal(calendar.writes(), writes);
      done(await call("calendar_delete", { title: "Retro", day: "2026-12-23" }));
      assert.equal(event("retro2"), undefined);
      assert.ok(event("retro1"));
    },
  );

  const blockedBy = () => hub!.boundCalendarStatus()?.writesBlocked;
  const reconciled = async () => {
    const result = await hub!.reconcileCalendar();
    return result?.ok ? result.result : result?.code;
  };

  await check("an uncertain write blocks further writes until a read settles it", async () => {
    calendar.next("create_event", "apply-then-hang");
    notDone(
      await call("calendar_create", {
        title: "Gym",
        start: "2026-12-28T07:00",
        end: "2026-12-28T08:00",
        timeZone: "Europe/Zurich",
      }),
    );
    assert.equal(blockedBy(), "create-outcome-unknown");
    assert.equal((await stat(pendingFile)).mode & 0o777, 0o600);
    const writes = calendar.writes();
    calendar.next("list_events", "hang");
    const refused = notDone(
      await call("calendar_create", {
        title: "Swim",
        start: "2026-12-29T07:00",
        end: "2026-12-29T08:00",
        timeZone: "Europe/Zurich",
      }),
    );
    assert.match(refused.speak, /isn't known whether the last calendar change went through/);
    assert.equal(calendar.writes(), writes);
    calendar.next("list_events", "row-without-id");
    assert.equal(await reconciled(), "read-inconclusive");
    // The next requested change looks once more, and then runs.
    done(
      await call("calendar_create", {
        title: "Swim",
        start: "2026-12-29T07:00",
        end: "2026-12-29T08:00",
        timeZone: "Europe/Zurich",
      }),
    );
    assert.equal(blockedBy(), undefined);
    assert.equal(titled("Gym").length, 1);
    done(await call("calendar_delete", { title: "Gym" }));
    done(await call("calendar_delete", { title: "Swim" }));
  });

  await check("an equal event from elsewhere never settles an uncertain add", async () => {
    calendar.add({
      id: "othergym",
      calendarId,
      summary: "Gym",
      start: at("2026-12-28", "07:00"),
      end: at("2026-12-28", "08:00"),
      timeZone: zone,
    });
    calendar.next("create_event", "hang");
    notDone(
      await call("calendar_create", {
        title: "Gym",
        start: "2026-12-28T07:00",
        end: "2026-12-28T08:00",
        timeZone: "Europe/Zurich",
      }),
    );
    assert.equal(await reconciled(), "read-inconclusive");
    done(
      await call("calendar_list", {
        start: "2026-12-28T00:00",
        end: "2026-12-29T00:00",
        timeZone: "Europe/Zurich",
      }),
    );
    assert.equal(blockedBy(), "create-outcome-unknown");
    // No time makes up for the missing reply: the change could still arrive.
    days(2);
    assert.equal(await reconciled(), "read-inconclusive");
    const writes = calendar.writes();
    notDone(
      await call("calendar_create", {
        title: "Swim",
        start: "2026-12-29T07:00",
        end: "2026-12-29T08:00",
        timeZone: "Europe/Zurich",
      }),
    );
    assert.equal(calendar.writes(), writes);
    const sent = lastWrite()!.args;
    calendar.add({
      id: "lategym",
      calendarId,
      summary: "Gym",
      start: String(sent.startTime),
      end: String(sent.endTime),
      timeZone: zone,
      description: String(sent.description),
    });
    assert.equal(await reconciled(), "found-applied");
    assert.equal(blockedBy(), undefined);
    days(-2);
  });

  await check("a reply without the change settles it at once", async () => {
    calendar.next("update_event", "error-result");
    const refused = notDone(
      await call("calendar_update", { title: "Retro", newDay: "2026-12-24", newTime: "10:00" }),
    );
    assert.match(refused.speak, /Nothing changed/);
    assert.equal(blockedBy(), undefined);
    assert.equal(event("retro1")?.start, at("2026-12-21", "10:00"));
  });

  await check("a restart keeps an uncertain change blocked until a read shows it", async () => {
    const restart = async () => {
      await hub!.close();
      hub = await openHub("bound");
    };
    calendar.next("update_event", "apply-then-hang");
    notDone(
      await call("calendar_update", { title: "Retro", newDay: "2026-12-22", newTime: "10:00" }),
    );
    await restart();
    assert.equal(blockedBy(), "update-outcome-unknown", "the restart lost the change");
    assert.equal(await reconciled(), "found-applied");
    await restart();
    assert.equal(blockedBy(), undefined, "the settled change came back");

    calendar.next("update_event", "hang");
    notDone(
      await conversation(hub!).call("calendar_update", {
        title: "Retro",
        newDay: "2026-12-24",
        newTime: "10:00",
      }),
    );
    const writes = calendar.writes();
    // Neither time, nor restarts, nor another edit is evidence of its outcome.
    for (let i = 0; i < 2; i += 1) {
      await restart();
      days(1);
      assert.equal(await reconciled(), "read-inconclusive");
      notDone(
        await conversation(hub!).call("calendar_create", {
          title: "Swim",
          start: "2026-12-29T07:00",
          end: "2026-12-29T08:00",
          timeZone: "Europe/Zurich",
        }),
      );
      assert.equal(blockedBy(), "update-outcome-unknown");
      calendar.move("retro1", at("2026-12-22", "15:00"), at("2026-12-22", "15:30"));
    }
    assert.equal(calendar.writes(), writes, "a write ran while the change was open");
    calendar.move("retro1", at("2026-12-24", "10:00"), at("2026-12-24", "10:30"));
    assert.equal(await reconciled(), "found-applied");
    assert.equal(blockedBy(), undefined);
    days(-2);
  });

  await check("the person can close a change that nothing settles", async () => {
    calendar.next("update_event", "hang");
    notDone(
      await conversation(hub!).call("calendar_update", {
        title: "Retro",
        newDay: "2026-12-22",
        newTime: "10:00",
      }),
    );
    await hub!.close();
    await rm(pendingFile);
    hub = await openHub("bound");
    assert.equal(blockedBy(), undefined);
    done(
      await conversation(hub).call("calendar_update", {
        title: "Retro",
        newDay: "2026-12-21",
        newTime: "10:00",
      }),
    );
  });

  await check("without a readable record of open changes nothing is written", async () => {
    const damaged = join(dir, "damaged.json");
    await writeFile(damaged, '{"pending":[{"kind":"?"}]}', { mode: 0o600 });
    const missing = join(dir, "missing", "\0");
    for (const file of [damaged, missing]) {
      const other = await openHub("bound", file);
      try {
        const writes = calendar.writes();
        notDone(
          await conversation(other).call("calendar_create", {
            title: "Swim",
            start: "2026-12-29T07:00",
            end: "2026-12-29T08:00",
            timeZone: "Europe/Zurich",
          }),
        );
        assert.equal(calendar.writes(), writes);
      } finally {
        await other.close();
      }
    }
  });

  await check("another button can't use the bound calendar", async () => {
    const other = conversation(hub!, "b-99999999");
    notDone(
      await other.call("calendar_list", {
        start: "2026-12-21T00:00",
        end: "2026-12-22T00:00",
        timeZone: "Europe/Zurich",
      }),
    );
    const writes = calendar.writes();
    notDone(await other.call("calendar_delete", { title: "Standup", day: "2026-12-21" }));
    assert.equal(calendar.writes(), writes);
  });

  await check("the trial keeps its own limits and labels", async () => {
    const trial = await openHub("trial");
    try {
      const names = trial.definitions().map((tool) => tool.name);
      assert.ok(!names.includes("calendar_update"));
      assert.ok(!names.includes("calendar_get"));
      assert.ok(
        trial.connectors().some((entry) => entry.name === "Bound Calendar (synthetic trial)"),
      );
      const writes = calendar.writes();
      notDone(await conversation(trial).call("calendar_delete", { title: "Roadmap" }));
      assert.equal(calendar.writes(), writes);
      assert.ok(event("planning"));
    } finally {
      await trial.close();
    }
  });

  await check("every request named the bound calendar and fit the published schema", async () => {
    const problems = calendar.calls.flatMap(({ problems: found }) => found);
    assert.deepEqual(problems, []);
    assert.ok(calendar.calls.every(({ args }) => args.calendarId === calendarId));
    assert.equal(externalAttempts, 0);
  });
} finally {
  await hub?.close();
  await rm(dir, { recursive: true, force: true });
}

console.log(
  JSON.stringify({
    passed,
    failed,
    calendarWrites: calendar.writes(),
    calendarReads: calendar.reads(),
    externalCalls: externalAttempts,
  }),
);
if (failed > 0) process.exitCode = 1;
