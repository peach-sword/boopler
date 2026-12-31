import {
  calendarTools,
  openCalendarTrial,
  type CalendarBinding,
  type CalendarTrial,
  type DiagnosticEvent,
  type CreateRequest,
  type DeleteRequest,
  type CalendarActionResult,
  type CalendarChallenge,
} from "./calendar.ts";
import {
  createCalendarFixture,
  publishedToolNames,
  type CalendarFixture,
  type FixtureEvent,
} from "./calendar-fixture.ts";

const account = "ada@example.com";
const calendarId = "ada@example.com";
const otherCalendar = "family0123@group.calendar.google.com";
const device = "puck-a";
const zone = "Europe/Zurich";
const privateTitle = "Private check-up with Dr. Example";

const seeded: readonly FixtureEvent[] = [
  {
    id: "seedprivate",
    calendarId,
    summary: privateTitle,
    start: "2026-12-17T09:00:00",
    end: "2026-12-17T09:30:00",
    timeZone: zone,
    attendees: ["doctor@example.org"],
  },
  {
    id: "seedlookalike",
    calendarId,
    summary: "Boopler test: Coffee [bt-0000000abcde]",
    start: "2026-12-17T10:00:00",
    end: "2026-12-17T10:30:00",
    timeZone: zone,
  },
  ...["Buttler", "Butler"].map((name, index) => ({
    id: `seed${name.toLowerCase()}`,
    calendarId,
    summary: `${name} test: Coffee [bt-0000000abcd${index}]`,
    start: `2026-12-18T1${index}:00:00`,
    end: `2026-12-18T1${index}:30:00`,
    timeZone: zone,
  })),
  {
    id: "seedfamily",
    calendarId: otherCalendar,
    summary: "Family dinner",
    start: "2026-12-17T19:00:00",
    end: "2026-12-17T21:00:00",
    timeZone: zone,
  },
];

const coffee = {
  title: "Coffee",
  start: "2026-12-17T10:00",
  end: "2026-12-17T10:30",
  timeZone: zone,
};
const tea = { ...coffee, title: "Tea", start: "2026-12-17T15:00", end: "2026-12-17T15:15" };
const day = { start: "2026-12-17T00:00", end: "2026-12-18T00:00", timeZone: zone };

type Env = {
  readonly fixture: CalendarFixture;
  readonly open: (
    trial: string,
    binding?: Partial<CalendarBinding>,
  ) =>
    | { readonly ok: true; readonly trial: CalendarTrial }
    | { readonly ok: false; readonly code: string };
  readonly trial: CalendarTrial;
  readonly diagnostics: DiagnosticEvent[];
};

let seed = 0;

const createEnv = (callTimeoutMs = 60): Env => {
  const fixture = createCalendarFixture({ account, boundCalendar: calendarId, events: seeded });
  const diagnostics: DiagnosticEvent[] = [];
  const open = (
    trial: string,
    binding: Partial<CalendarBinding> = { account, calendarId, device },
  ) =>
    openCalendarTrial({
      trial,
      binding,
      transport: fixture.transport,
      newId: () => {
        seed += 1;
        return `${seed.toString(16).padStart(12, "0")}-0000-4000-8000-000000000000`;
      },
      callTimeoutMs,
      onDiagnostic: (event) => diagnostics.push(event),
    });
  const opened = open("trial-1");
  if (!opened.ok) throw new Error(`fixture trial did not open: ${opened.code}`);
  return { fixture, open, trial: opened.trial, diagnostics };
};

const speaker = (turn: number) => ({ device, account, turn });

const finish = (result: CalendarActionResult): Exclude<CalendarActionResult, CalendarChallenge> => {
  if (result.ok && result.outcome === "challenge") throw new Error("Unexpected provider challenge");
  return result;
};
const signal = () => new AbortController().signal;
const create = async (
  trial: CalendarTrial,
  turn: number,
  request: CreateRequest,
): Promise<Exclude<CalendarActionResult, CalendarChallenge>> => {
  const prepared = trial.prepareCreate(speaker(turn), request);
  return prepared.ok
    ? finish(await trial.dispatch(speaker(turn), prepared.action, signal()))
    : prepared;
};
const remove = async (
  trial: CalendarTrial,
  turn: number,
  request: DeleteRequest,
): Promise<Exclude<CalendarActionResult, CalendarChallenge>> => {
  const prepared = trial.prepareDelete(speaker(turn), request);
  if (!prepared.ok) return prepared;
  if (prepared.actions.length !== 1) return { ok: false, code: "ambiguous" };
  return finish(await trial.dispatch(speaker(turn), prepared.actions[0]!, signal()));
};

type Expect = (label: string, condition: boolean) => void;

type Scenario = {
  readonly name: string;
  readonly covers: string;
  readonly timeoutMs?: number;
  readonly run: (env: Env, expect: Expect) => Promise<void>;
};

const scenarios: readonly Scenario[] = [
  {
    name: "only three operations, no update",
    covers: "AC1, AC2",
    run: async ({ trial }, expect) => {
      expect("allowed tools", calendarTools.join() === "list_events,create_event,delete_event");
      expect("Google publishes update_event", publishedToolNames.includes("update_event"));
      expect(
        "trial offers no update",
        !Object.keys(trial).some((key) => key.toLowerCase().includes("update")),
      );
    },
  },
  {
    name: "missing or implicit binding fails closed",
    covers: "AC1",
    run: async ({ open, fixture }, expect) => {
      const bindings: readonly [string, Partial<CalendarBinding>][] = [
        ["missing-account", { calendarId, device }],
        ["missing-calendar", { account, device }],
        ["implicit-calendar", { account, calendarId: "primary", device }],
        ["missing-device", { account, calendarId }],
      ];
      for (const [code, binding] of bindings) {
        const opened = open("trial-x", binding);
        expect(code, !opened.ok && opened.code === code);
      }
      expect("no calls", fixture.calls.length === 0);
    },
  },
  {
    name: "full trial: list, add, remove, verify",
    covers: "AC1, AC2, AC3",
    run: async ({ trial, fixture }, expect) => {
      const listed = await trial.list(speaker(1), day);
      expect(
        "list sees only the bound calendar",
        listed.ok &&
          listed.events.length === 2 &&
          listed.events.every((event) => !event.trialEvent),
      );
      const created = await create(trial, 2, coffee);
      expect(
        "one immediate create",
        created.ok && created.outcome === "created" && fixture.writes() === 1,
      );
      const removed = await remove(trial, 3, { title: "coffee" });
      expect(
        "one immediate delete and verification",
        removed.ok &&
          removed.outcome === "deleted" &&
          removed.verified === true &&
          fixture.writes() === 2 &&
          trial.status().passed,
      );
      expect(
        "existing events untouched",
        seeded.every(({ id }) => fixture.events().some((event) => event.id === id)),
      );
    },
  },
  {
    name: "existing and other-trial events are read-only",
    covers: "AC2",
    run: async ({ trial, fixture, open }, expect) => {
      const byId = await remove(trial, 1, { eventId: "seedlookalike" });
      const byTitle = await remove(trial, 2, { title: "Coffee" });
      expect("lookalike not eligible", !byId.ok && !byTitle.ok && fixture.writes() === 0);
      const created = await create(trial, 3, coffee);
      const other = open("trial-2");
      if (!created.ok || created.outcome !== "created" || !other.ok) return expect("setup", false);
      const refused = await remove(other.trial, 4, { eventId: created.eventId });
      expect("other trial cannot delete", !refused.ok && fixture.writes() === 1);
      await remove(trial, 5, { eventId: created.eventId });
      expect("own trial cleans up", trial.status().passed && fixture.writes() === 2);
    },
  },
  {
    name: "a title with the new or an old trial prefix means the same event, and only the trial's own",
    covers: "AC2",
    run: async ({ trial, fixture }, expect) => {
      const prefixes = ["Boopler test", "Buttler test", "Butler test"];
      for (const [index, prefix] of prefixes.entries()) {
        const before = await remove(trial, index * 3 + 1, { title: `${prefix}: Coffee` });
        expect(`${prefix}: an event from elsewhere stays`, !before.ok);
        const created = await create(trial, index * 3 + 2, {
          ...coffee,
          title: `${prefix}: Coffee`,
        });
        const summary = fixture.calls.findLast(({ tool }) => tool === "create_event")?.args.summary;
        expect(
          `${prefix}: written once, with the new name`,
          created.ok && /^Boopler test: Coffee \[bt-[0-9a-f]{12}\]$/.test(String(summary)),
        );
        const removed = await remove(trial, index * 3 + 3, { title: `${prefix}: Coffee` });
        expect(`${prefix}: removed`, removed.ok && trial.status().passed);
      }
      expect("nothing else was written", fixture.writes() === prefixes.length * 2);
      const left = await trial.list(speaker(20), {
        ...day,
        start: "2026-12-18T00:00",
        end: "2026-12-19T00:00",
      });
      expect(
        "events with old titles are still there",
        left.ok && JSON.stringify(left).split("test: Coffee").length === 3,
      );
    },
  },
  {
    name: "wrong calendar, account and device are refused",
    covers: "AC1",
    run: async ({ trial, fixture }, expect) => {
      const invalid = trial.prepareCreate(speaker(1), { ...coffee, calendarId: otherCalendar });
      const deviceMismatch = trial.prepareCreate({ ...speaker(2), device: "other" }, coffee);
      fixture.setAccount("eve@example.com");
      const accountMismatch = trial.prepareCreate(speaker(3), coffee);
      const listed = await trial.list(speaker(4), day);
      expect(
        "no calls",
        !invalid.ok &&
          !deviceMismatch.ok &&
          !accountMismatch.ok &&
          !listed.ok &&
          fixture.calls.length === 0,
      );
    },
  },
  {
    name: "provider denies the create",
    covers: "AC4",
    run: async ({ trial, fixture }, expect) => {
      fixture.next("create_event", "refuse");
      const heard = await create(trial, 1, coffee);
      expect("denied", heard.ok && heard.outcome === "refused");
      expect(
        "nothing recorded, writes open",
        trial.status().events.length === 0 && trial.status().writesBlocked === undefined,
      );
      expect("not passed, no retry", !trial.status().passed && fixture.writes() === 1);
    },
  },
  {
    name: "create error result stays with the operator",
    covers: "AC4",
    run: async ({ trial, fixture }, expect) => {
      fixture.next("create_event", "error-result");
      const heard = await create(trial, 1, coffee);
      expect("outcome unknown", heard.ok && heard.outcome === "unknown");
      const reconciled = await trial.reconcile();
      expect("empty read settles nothing", reconciled.ok && reconciled.result === "not-found-yet");
      expect("operator hold", trial.status().operator === "create-outcome-unknown");
      const blocked = trial.prepareCreate(speaker(3), tea);
      expect("writes stopped", !blocked.ok && blocked.code === "create-outcome-unknown");
      expect("no retry", fixture.writes() === 1 && !trial.status().passed);
    },
  },
  {
    name: "provider denies the delete",
    covers: "AC4",
    run: async ({ trial, fixture }, expect) => {
      await create(trial, 1, coffee);
      fixture.next("delete_event", "refuse");
      const denied = await remove(trial, 3, {});
      expect("denied", denied.ok && denied.outcome === "refused" && !trial.status().passed);
      expect("no retry without a new instruction", fixture.writes() === 2);
      const removed = await remove(trial, 5, {});
      expect(
        "new spoken instruction cleans up",
        removed.ok && trial.status().passed && fixture.writes() === 3,
      );
    },
  },
  {
    name: "created event without a receipt is never deletable",
    covers: "AC2, AC4",
    run: async ({ trial, fixture }, expect) => {
      fixture.next("create_event", "apply-then-hang");
      const heard = await create(trial, 1, coffee);
      expect("outcome unknown", heard.ok && heard.outcome === "unknown");
      const reconciled = await trial.reconcile();
      expect(
        "read sees one marker match",
        reconciled.ok && reconciled.result === "found-unconfirmed",
      );
      const status = trial.status();
      expect(
        "title match is not recorded",
        status.events.length === 0 && status.operator === "create-outcome-unknown",
      );
      const removal = trial.prepareDelete(speaker(3), { title: "coffee" });
      expect("not deletable", !removal.ok);
      expect("no further writes", fixture.writes() === 1 && !trial.status().passed);
    },
  },
  {
    name: "create answer without an event ID",
    covers: "AC4",
    run: async ({ trial, fixture }, expect) => {
      fixture.next("create_event", "omit-id");
      const heard = await create(trial, 1, coffee);
      expect("outcome unknown", heard.ok && heard.outcome === "unknown");
      const reconciled = await trial.reconcile();
      expect("found but unconfirmed", reconciled.ok && reconciled.result === "found-unconfirmed");
      expect(
        "hold stays",
        trial.status().writesBlocked === "create-outcome-unknown" && fixture.writes() === 1,
      );
    },
  },
  {
    name: "provider finishes the create after the read",
    covers: "AC4",
    run: async ({ trial, fixture }, expect) => {
      fixture.next("create_event", "apply-after-read");
      await create(trial, 1, coffee);
      const first = await trial.reconcile();
      expect("first read finds nothing", first.ok && first.result === "not-found-yet");
      expect("hold stays after an empty read", trial.status().writesBlocked !== undefined);
      await Bun.sleep(150);
      const second = await trial.reconcile();
      expect("event appears later", second.ok && second.result === "found-unconfirmed");
      const blocked = trial.prepareCreate(speaker(3), tea);
      expect("no second write", !blocked.ok && fixture.writes() === 1);
    },
  },
  {
    name: "provider receipt after the timeout",
    covers: "AC3, AC4",
    run: async ({ trial, fixture }, expect) => {
      fixture.next("create_event", "apply-then-late");
      const heard = await create(trial, 1, coffee);
      expect("outcome unknown at the timeout", heard.ok && heard.outcome === "unknown");
      expect("writes stopped meanwhile", trial.status().writesBlocked === "create-outcome-unknown");
      await Bun.sleep(150);
      expect("late receipt arrived", fixture.lateResponses() === 1);
      expect(
        "receipt records the confirmed ID",
        trial.status().events.length === 1 && trial.status().unresolved === undefined,
      );
      await remove(trial, 3, {});
      expect("cleaned up", trial.status().passed && fixture.writes() === 2);
    },
  },
  {
    name: "delete times out after Google applied it",
    covers: "AC4",
    run: async ({ trial, fixture }, expect) => {
      await create(trial, 1, coffee);
      fixture.next("delete_event", "apply-then-hang");
      const heard = await remove(trial, 3, {});
      expect("outcome unknown", heard.ok && heard.outcome === "unknown");
      const reconciled = await trial.reconcile();
      expect("read misses it", reconciled.ok && reconciled.result === "not-seen");
      expect(
        "a miss alone proves nothing",
        trial.status().operator === "delete-outcome-unknown" && !trial.status().passed,
      );
      expect("no retry", fixture.writes() === 2);
    },
  },
  {
    name: "delete receipt after the timeout",
    covers: "AC2, AC4",
    run: async ({ trial, fixture }, expect) => {
      await create(trial, 1, coffee);
      fixture.next("delete_event", "apply-then-late");
      const heard = await remove(trial, 3, {});
      expect("outcome unknown at the timeout", heard.ok && heard.outcome === "unknown");
      await Bun.sleep(150);
      expect("late receipt arrived", fixture.lateResponses() === 1);
      expect("receipt waits for a read", trial.status().operator === "cleanup-not-verified");
      const reconciled = await trial.reconcile();
      expect("receipt plus read verifies", reconciled.ok && trial.status().passed);
      expect("no retry", fixture.writes() === 2);
    },
  },
  {
    name: "invalid reads verify nothing",
    covers: "AC2, AC4",
    run: async ({ trial, fixture }, expect) => {
      let turn = 1;
      for (const invalid of ["garbled", "no-events", "row-without-id", "paged"] as const) {
        await create(trial, turn, coffee);
        fixture.next("list_events", invalid);
        const removed = await remove(trial, turn + 2, {});
        expect(
          `${invalid}: not verified`,
          removed.ok && removed.verified === false && !trial.status().passed,
        );
        const blocked = trial.prepareCreate(speaker(turn + 4), tea);
        expect(
          `${invalid}: writes stopped`,
          !blocked.ok && blocked.code === "cleanup-not-verified",
        );
        fixture.next("list_events", invalid);
        const still = await trial.reconcile();
        expect(`${invalid}: reconcile stays unverified`, still.ok && still.operator !== undefined);
        const reconciled = await trial.reconcile();
        expect(`${invalid}: valid read verifies`, reconciled.ok && trial.status().passed);
        turn += 5;
      }
      expect("one delete per event", fixture.writes() === 8);
    },
  },
  {
    name: "event moved far away: only the receipt proves cleanup",
    covers: "AC2, AC4",
    run: async ({ trial, fixture }, expect) => {
      const created = await create(trial, 1, coffee);
      if (!created.ok || created.eventId === undefined) return expect("setup", false);
      fixture.move(created.eventId, "2029-03-01T10:00:00", "2029-03-01T10:30:00");
      fixture.next("delete_event", "hang");
      await remove(trial, 3, {});
      const reconciled = await trial.reconcile();
      expect("read misses the moved event", reconciled.ok && reconciled.result === "not-seen");
      expect(
        "not reported as cleaned up",
        !trial.status().passed && trial.status().operator === "delete-outcome-unknown",
      );
      expect(
        "the event still exists",
        fixture.events().some(({ id }) => id === created.eventId),
      );
      expect("no retry", fixture.writes() === 2);
    },
  },
  {
    name: "delete reply without the recorded ID is no receipt",
    covers: "AC2, AC4",
    run: async ({ open, fixture }, expect) => {
      let n = 0;
      for (const behavior of [
        "reply-without-id",
        "unreadable-reply",
        "late-unreadable-reply",
      ] as const) {
        n += 1;
        const opened = open(`trial-receipt-${n}`);
        if (!opened.ok) return expect("setup", false);
        const { trial } = opened;
        const created = await create(trial, 1, coffee);
        if (!created.ok || created.eventId === undefined) return expect("setup", false);
        fixture.move(created.eventId, "2029-03-01T10:00:00", "2029-03-01T10:30:00");
        fixture.next("delete_event", behavior);
        const heard = await remove(trial, 3, {});
        expect(`${behavior}: outcome unknown`, heard.ok && heard.outcome === "unknown");
        await Bun.sleep(150);
        const reconciled = await trial.reconcile();
        expect(`${behavior}: read misses it`, reconciled.ok && reconciled.result === "not-seen");
        const status = trial.status();
        expect(
          `${behavior}: not cleaned up, hold stays`,
          !status.passed && status.operator === "delete-outcome-unknown",
        );
        const blocked = trial.prepareCreate(speaker(5), tea);
        expect(`${behavior}: writes stopped`, !blocked.ok);
        expect(
          `${behavior}: event still exists`,
          fixture.events().some(({ id }) => id === created.eventId),
        );
      }
      expect("late reply arrived", fixture.lateResponses() === 1);
      expect("one create and one delete per trial", fixture.writes() === 6);
    },
  },
  {
    name: "event moved within a year is still found",
    covers: "AC2",
    run: async ({ trial, fixture }, expect) => {
      const created = await create(trial, 1, coffee);
      if (!created.ok || created.eventId === undefined) return expect("setup", false);
      fixture.move(created.eventId, "2027-03-01T10:00:00", "2027-03-01T10:30:00");
      fixture.next("delete_event", "hang");
      await remove(trial, 3, {});
      const reconciled = await trial.reconcile();
      expect("moved event still found", reconciled.ok && reconciled.result === "still-present");
      expect("hold stays", trial.status().operator === "delete-outcome-unknown");
    },
  },
  {
    name: "delete times out and never happened",
    covers: "AC4",
    run: async ({ trial, fixture }, expect) => {
      await create(trial, 1, coffee);
      fixture.next("delete_event", "hang");
      await remove(trial, 3, {});
      const reconciled = await trial.reconcile();
      expect("read shows it present", reconciled.ok && reconciled.result === "still-present");
      const again = trial.prepareDelete(speaker(5), {});
      expect("no new delete while unsettled", !again.ok && again.code === "delete-outcome-unknown");
      expect("no retry", fixture.writes() === 2 && !trial.status().passed);
    },
  },
  {
    name: "provider finishes the delete after the read",
    covers: "AC4",
    run: async ({ trial, fixture }, expect) => {
      await create(trial, 1, coffee);
      fixture.next("delete_event", "apply-after-read");
      await remove(trial, 3, {});
      const first = await trial.reconcile();
      expect("first read sees it", first.ok && first.result === "still-present");
      const blocked = trial.prepareCreate(speaker(5), tea);
      expect("no new write meanwhile", !blocked.ok && blocked.code === "delete-outcome-unknown");
      await Bun.sleep(150);
      const second = await trial.reconcile();
      expect("later read misses it", second.ok && second.result === "not-seen");
      expect(
        "still unsettled without a receipt",
        trial.status().operator === "delete-outcome-unknown" && !trial.status().passed,
      );
      expect("one delete call", fixture.writes() === 2);
    },
  },
  {
    name: "delete error result and failing reads stay with the operator",
    covers: "AC4",
    run: async ({ trial, fixture }, expect) => {
      await create(trial, 1, coffee);
      fixture.next("delete_event", "error-result");
      fixture.next("list_events", "refuse", "hang");
      const heard = await remove(trial, 3, {});
      expect("error result is unknown", heard.ok && heard.outcome === "unknown");
      for (const attempt of [1, 2]) {
        const reconciled = await trial.reconcile();
        expect(
          `attempt ${attempt} inconclusive`,
          reconciled.ok &&
            reconciled.result === "read-inconclusive" &&
            reconciled.operator === "delete-outcome-unknown",
        );
      }
      const reconciled = await trial.reconcile();
      expect(
        "a working read reports but settles nothing",
        reconciled.ok &&
          reconciled.result === "still-present" &&
          reconciled.operator === "delete-outcome-unknown",
      );
      const blocked = trial.prepareCreate(speaker(5), tea);
      expect("writes stopped", !blocked.ok && fixture.writes() === 2);
    },
  },
];

const guardNetwork = () => {
  const original = globalThis.fetch;
  let attempts = 0;
  const blocked = Object.assign(
    async () => {
      attempts += 1;
      throw new Error("calendar-check makes no network calls");
    },
    { preconnect: () => {} },
  );
  globalThis.fetch = blocked as unknown as typeof fetch;
  return { attempts: () => attempts, restore: () => (globalThis.fetch = original) };
};

const runScenario = async (scenario: Scenario) => {
  const env = createEnv();
  const failed: string[] = [];
  const expect: Expect = (label, condition) => {
    if (!condition) failed.push(label);
  };
  try {
    await scenario.run(env, expect);
  } catch (error) {
    failed.push(`threw: ${error instanceof Error ? error.name : "error"}`);
  }
  const diagnostics = JSON.stringify([env.diagnostics, env.trial.status()]);
  if (diagnostics.includes(privateTitle) || diagnostics.includes(account))
    failed.push("diagnostics carry private details");
  const problems = env.fixture.calls.flatMap(({ problems: found }) => found);
  if (problems.length > 0) failed.push(...problems);
  return { env, failed };
};

const main = async () => {
  const network = guardNetwork();
  const tools = new Map<string, number>();
  let failures = 0;
  let writeCalls = 0;
  try {
    for (const scenario of scenarios) {
      const { env, failed } = await runScenario(scenario);
      for (const { tool } of env.fixture.calls) tools.set(tool, (tools.get(tool) ?? 0) + 1);
      writeCalls += env.fixture.writes();
      if (failed.length > 0) failures += 1;
      console.log(
        JSON.stringify({
          scenario: scenario.name,
          covers: scenario.covers,
          pass: failed.length === 0,
          writeCalls: env.fixture.writes(),
          readCalls: env.fixture.reads(),
          ...(failed.length > 0 ? { failed } : {}),
        }),
      );
    }
  } finally {
    network.restore();
  }
  const onlyAllowed = [...tools.keys()].every((tool) =>
    (calendarTools as readonly string[]).includes(tool),
  );
  console.log(
    JSON.stringify({
      summary: true,
      scenarios: scenarios.length,
      passed: scenarios.length - failures,
      failed: failures,
      toolCalls: Object.fromEntries(tools),
      writeCalls,
      onlyAllowedTools: onlyAllowed,
      networkCalls: network.attempts(),
      credentials: "none",
    }),
  );
  if (failures > 0 || !onlyAllowed || network.attempts() > 0) process.exitCode = 1;
};

await main();
