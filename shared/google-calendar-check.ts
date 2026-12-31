import assert from "node:assert/strict";
import { chmod, mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  openCalendarTrial,
  type CalendarActionResult,
  type CalendarChallenge,
  type DiagnosticEvent,
} from "./calendar.ts";
import { createCalendarFixture } from "./calendar-fixture.ts";
import {
  authorizeGoogle,
  openGoogleSession,
  readGoogleLink,
  removeGoogleLink,
  saveGoogleLink,
  type GoogleLink,
} from "./google-account.ts";
import { checkOwnCalendar, createGoogleCalendarTransport } from "./google-calendar.ts";
import { startGoogleFixture } from "./google-calendar-fixture.ts";

const email = "ada@example.com";
const calendarId = "butler0123@group.calendar.google.com";
const privateTitle = "Private check-up with Dr. Example";
const speaker = { device: "puck-a", account: email, turn: 1 };
const request = {
  title: "Coffee",
  start: "2026-12-17T10:00",
  end: "2026-12-17T10:30",
  timeZone: "Europe/Zurich",
};
const day = { start: "2026-12-17T00:00", end: "2026-12-18T00:00", timeZone: "Europe/Zurich" };

const open = (url: string) => void fetch(url);

let passed = 0;
let failed = 0;

const setUp = async (folder: string) => {
  const calendar = createCalendarFixture({
    account: email,
    boundCalendar: calendarId,
    events: [
      {
        id: "seedprivate",
        calendarId,
        summary: privateTitle,
        start: "2026-12-17T09:00:00",
        end: "2026-12-17T09:30:00",
        timeZone: "Europe/Zurich",
      },
    ],
  });
  const google = startGoogleFixture(calendar, { email, calendarId });
  const path = join(folder, `link-${crypto.randomUUID()}.json`);
  const link: GoogleLink = {
    version: 1,
    ...google.client,
    email,
    calendarId,
    conversationAccount: "conversation",
    refreshToken: google.refreshToken,
    savedAt: "2026-12-17T08:00:00.000Z",
  };
  await saveGoogleLink(path, link);
  const session = await openGoogleSession(path, { endpoints: google.endpoints });
  assert.ok(session);
  const diagnostics: DiagnosticEvent[] = [];
  const opened = openCalendarTrial({
    trial: "google-check",
    binding: { account: email, calendarId, device: speaker.device },
    transport: createGoogleCalendarTransport(session, google.endpoints),
    callTimeoutMs: 400,
    onDiagnostic: (event) => diagnostics.push(event),
  });
  assert.ok(opened.ok);
  const { trial } = opened;
  const signal = new AbortController().signal;
  const create = async (using = signal) => {
    const prepared = trial.prepareCreate(speaker, request);
    return prepared.ok ? trial.dispatch(speaker, prepared.action, using) : prepared;
  };
  const remove = async () => {
    const prepared = trial.prepareDelete(speaker, {});
    return prepared.ok ? trial.dispatch(speaker, prepared.actions[0]!, signal) : prepared;
  };
  return { calendar, google, path, session, trial, diagnostics, signal, create, remove };
};

type Setting = Awaited<ReturnType<typeof setUp>>;

const outcome = (result: CalendarActionResult) => (result.ok ? result.outcome : result.code);

const challenged = (result: CalendarActionResult): CalendarChallenge => {
  assert.ok(result.ok && result.outcome === "challenge", `expected a question: ${outcome(result)}`);
  return result;
};

const main = async () => {
  const folder = await mkdtemp(join(tmpdir(), "butler-google-check-"));
  const check = async (scenario: string, run: (setting: Setting) => Promise<void>) => {
    const setting = await setUp(folder);
    try {
      await run(setting);
      assert.deepEqual(setting.google.problems, []);
      assert.deepEqual(
        setting.calendar.calls.flatMap(({ problems }) => problems),
        [],
      );
      const diagnostics = JSON.stringify(setting.diagnostics);
      for (const secret of [email, calendarId, privateTitle, "Coffee", "fixture-"])
        assert.ok(!diagnostics.includes(secret), `diagnostics contain ${secret}`);
      passed += 1;
      console.log(JSON.stringify({ scenario, pass: true, writes: setting.calendar.writes() }));
    } catch (error) {
      failed += 1;
      console.error(JSON.stringify({ scenario, pass: false, error: String(error) }));
    } finally {
      await setting.google.close();
    }
  };

  try {
    await check("sign-in uses PKCE, checks the owner and saves nothing it shouldn't", async (s) => {
      const grant = await authorizeGoogle({
        client: s.google.client,
        endpoints: s.google.endpoints,
        open,
      });
      assert.equal(grant.email, email);
      await checkOwnCalendar(grant.accessToken, calendarId, s.google.endpoints);
      await assert.rejects(
        () => checkOwnCalendar(grant.accessToken, "other@example.com", s.google.endpoints),
        /doesn't own/,
      );
      await assert.rejects(() => checkOwnCalendar(grant.accessToken, "primary"), /not primary/);
      assert.equal((await stat(s.path)).mode & 0o777, 0o600);
      assert.ok(!(await readFile(s.path, "utf8")).includes("fixture-access-token"));
      await chmod(s.path, 0o644);
      await assert.rejects(() => readGoogleLink(s.path), /readable by other users/);
      await chmod(s.path, 0o600);
      s.google.grantScope("openid email");
      await assert.rejects(
        () => authorizeGoogle({ client: s.google.client, endpoints: s.google.endpoints, open }),
        /not granted/,
      );
      s.calendar.calls.length = 0;
    });

    await check("list, create, delete and verify over JSON and SSE", async (s) => {
      s.google.next("sse", "ok", "sse", "ok");
      const listed = await s.trial.list(speaker, day, s.signal);
      assert.ok(listed.ok && listed.events[0]?.title === privateTitle);
      assert.equal(outcome(await s.create()), "created");
      const deleted = await s.remove();
      assert.ok(deleted.ok && deleted.outcome === "deleted" && deleted.verified);
      assert.equal(s.calendar.writes(), 2);
      assert.deepEqual(
        s.calendar.events().map(({ id }) => id),
        ["seedprivate"],
      );
      assert.equal(s.trial.status().passed, true);
    });

    await check("an expired token renews once and the write runs once", async (s) => {
      await s.trial.list(speaker, day, s.signal);
      const before = s.google.refreshes();
      s.google.next("expired-token");
      assert.equal(outcome(await s.create()), "created");
      assert.equal(s.google.refreshes(), before + 1);
      assert.equal(s.calendar.writes(), 1);
    });

    await check("revoked access sends nothing and ends the session", async (s) => {
      s.google.setRevoked(true);
      assert.equal(outcome(await s.create()), "refused");
      assert.equal(s.session.account(), undefined);
      assert.equal(outcome(await s.create()), "account-changed");
      assert.equal(s.calendar.writes(), 0);
      assert.equal(s.trial.status().unresolved, undefined);
    });

    await check("provider refusals are definite and block no later write", async (s) => {
      s.google.next("forbidden", "policy-block", "unknown-form");
      assert.equal(outcome(await s.create()), "refused");
      assert.equal(outcome(await s.create()), "refused");
      assert.equal(outcome(await s.create()), "refused");
      s.calendar.next("create_event", "unsupported-challenge");
      assert.equal(outcome(await s.create()), "refused");
      assert.equal(s.trial.status().writesBlocked, undefined);
      assert.equal(s.calendar.events().length, 1);
      assert.equal(outcome(await s.create()), "created");
    });

    await check("Google's own question runs the exact call once", async (s) => {
      s.calendar.next("create_event", "challenge");
      const question = challenged(await s.create());
      assert.match(question.speak, /Fixture event No calendar conflicts/);
      assert.equal(s.calendar.events().length, 1);
      assert.equal(outcome(await question.respond("yes", s.signal)), "created");
      assert.equal(s.calendar.providerAnswers(), 1);
      assert.equal(outcome(await question.respond("yes", s.signal)), "stale-provider-challenge");
      assert.equal(s.calendar.events().length, 2);
      s.calendar.next("delete_event", "challenge");
      const removal = challenged(await s.remove());
      assert.equal(outcome(await removal.respond("no", s.signal)), "declined");
      assert.equal(s.calendar.events().length, 2);
      s.calendar.next("delete_event", "challenge");
      const cancelled = challenged(await s.remove());
      cancelled.cancel();
      assert.equal(outcome(await cancelled.respond("yes", s.signal)), "stale-provider-challenge");
      assert.equal(s.calendar.events().length, 2);
      assert.equal(s.calendar.providerAnswers(), 1);
    });

    await check("an unclear write never repeats and blocks later writes", async (s) => {
      s.google.next("apply-then-server-error");
      assert.equal(outcome(await s.create()), "unknown");
      const { writes } = s.calendar;
      assert.equal(writes(), 1);
      assert.equal(outcome(await s.create()), "create-outcome-unknown");
      const checked = await s.trial.reconcile();
      assert.ok(checked.ok && checked.result === "found-unconfirmed");
      assert.equal(writes(), 1);
    });

    await check(
      "cancelling during a write leaves it unresolved, before it sends nothing",
      async (s) => {
        const early = AbortSignal.abort();
        assert.equal(outcome(await s.create(early)), "cancelled");
        assert.equal(s.google.requests(), 0);
        s.calendar.next("create_event", "hang");
        const during = new AbortController();
        setTimeout(() => during.abort(), 50);
        assert.equal(outcome(await s.create(during.signal)), "unknown");
        assert.equal(s.calendar.writes(), 1);
      },
    );

    await check("a call that never left this computer counts as not made", async (s) => {
      assert.equal(outcome(await s.create()), "created");
      await s.google.close();
      const removed = await s.remove();
      assert.equal(outcome(removed), "refused");
      assert.equal(s.calendar.writes(), 1);
      assert.equal(s.trial.status().unresolved, undefined);
    });

    await check("sign-out ends a running session and revokes the grant", async (s) => {
      assert.equal(outcome(await s.create()), "created");
      assert.equal(await removeGoogleLink(s.path, s.google.endpoints), "revoked");
      assert.equal(s.session.account(), undefined);
      assert.equal(outcome(await s.remove()), "account-changed");
      assert.equal(s.calendar.writes(), 1);
      assert.equal(s.google.revocations(), 1);
      assert.equal(await removeGoogleLink(s.path, s.google.endpoints), "not-linked");
    });
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
  console.log(
    JSON.stringify({ summary: true, passed, failed, credentials: "synthetic", externalCalls: 0 }),
  );
  if (failed > 0) process.exitCode = 1;
};

void main();
