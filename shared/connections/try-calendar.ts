import { existsSync } from "node:fs";
import { realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { readPrivateJson } from "../private-file.ts";
import { calendarChecks } from "./calendar-checks.ts";
import { googleCalendar } from "./google/calendar.ts";
import { googleAt, openGoogle } from "./google/google.ts";
import { openKeyring } from "./keyring.ts";
import { calendarProgram, findCalendar, openMacCalendar } from "./mac-calendar/program.ts";
import { insideApp } from "./mac-program/run.ts";
import { calendarOnMac } from "./mac-calendar/build.ts";
import { openSimulator } from "./mac-program/simulator.ts";
import { SignInError, type Keys } from "./sign-in.ts";

// Tries everything that he can do in a calendar, in a real one:
//
//   bun run calendar-try
//     In the calendar "Boopler test" of whoever starts it. They have to connect the Boopler to their calendar
//     first, and make that calendar. It touches no other one, and takes out again whatever it puts in. It
//     never prints anything from somebody's account, so everybody can paste its output anywhere.
//   bun run calendar-try --simulator
//     In the simulator of the iPhone, on a Mac. It has the same calendar system, with an empty calendar.

const { values } = parseArgs({
  options: {
    calendar: { type: "string", default: "Boopler test" },
    profile: { type: "string" },
    simulator: { type: "boolean", default: false },
  },
});
const isMac = process.platform === "darwin";

/** What somebody has to do first. Every other error can hold something from their account. */
class NotYet extends Error {}
// What Google refused since the last step, such as "update_event 200 INVALID_ARGUMENT invalid: Bad Request".
const refusals: string[] = [];
const noting = async (to: string | URL, init?: RequestInit) => {
  const answer = await fetch(to, init);
  const said = await answer.clone().text();
  if (answer.ok && !/"isError":\s*true/.test(said)) return answer;
  const word = (name: string) => new RegExp(`"${name}":\\s*"(\\w+)"`).exec(said)?.[1] ?? "";
  const tool = new Headers(init?.headers).get("mcp-name") ?? "the sign-in";
  const codes = [tool, answer.status, word("status"), word("reason"), word("error")]
    .filter(Boolean)
    .join(" ");
  // Google's own words, without names and addresses that could be from the account.
  const words = /"(?:text|message)":\s*"((?:[^"\\]|\\.)*)"/.exec(said)?.[1] ?? "";
  const safe = words.replace(/\\"[^"]*"|'[^']*'|`[^`]*`|\S*[@\d]\S*/g, "…").slice(0, 120);
  refusals.push(safe ? `${codes}: ${safe}` : codes);
  return answer;
};
/** Where in the checks it went wrong, and the kind of error. Neither can hold anything from an account. */
const placeOf = (error: unknown) => {
  const { constructor, stack = "" } = error instanceof Error ? error : new Error("unknown");
  const lines = [...stack.matchAll(/calendar-checks\.ts:(\d+)/g)].map(([, line]) => line);
  return [
    constructor.name,
    lines.length ? `calendar-checks.ts:${[...new Set(lines)].join(" < ")}` : "somewhere else",
    ...(refusals.length ? [`Google said ${refusals.join(", ")}`] : []),
  ].join("; ");
};

// Where the Boopler's software keeps its files.
const folder =
  values.profile ??
  (isMac
    ? join(homedir(), "Library", "Application Support", "Boopler")
    : join(process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), "boopler"));
const only = [values.calendar];

const atGoogle = async () => {
  // The entry in the keyring is named after the real folder, without a slash at the end.
  const profile = await realpath(folder).catch(() => {
    const shown = folder.replace(homedir(), "~");
    throw new NotYet(`The Boopler's software hasn't kept anything in ${shown} yet.`);
  });
  const file = await readPrivateJson(join(profile, "connections.json"));
  const connections = (file?.connections ?? []) as readonly { id: string; service?: string }[];
  const id = connections.find(({ service }) => service === "google-calendar")?.id;
  if (id === undefined) throw new NotYet("Connect Google Calendar on the Boopler's page first.");
  const all = JSON.parse((await openKeyring(profile).read()) ?? "{}") as Record<string, Keys>;
  if (!all[id]) throw new NotYet("Sign in to Google Calendar on the Boopler's page again.");
  return {
    call: openGoogle({
      at: googleAt.calendar,
      keys: all[id],
      // Google's refresh token stays the same, so the software's own keys still work.
      keep: async () => undefined,
      fetch: noting,
      skills: (ask) => googleCalendar(ask, { only }),
    }).call,
    end: async () => undefined,
  };
};

const onThisMac = async () => {
  // The Mac knows the program of the installed software already.
  const installed = join(
    "/Applications/Boopler.app/Contents/Resources",
    insideApp(calendarProgram),
  );
  const options = existsSync(installed) ? { program: [installed] } : findCalendar();
  const calendar = options && openMacCalendar({ ...options, only });
  if ((await calendar?.access(false)) !== "full")
    throw new NotYet('Click "Calendar" on the Boopler\'s page first, and then "Allow".');
  return { call: calendar!.call, end: async () => undefined };
};

const inSimulator = async () => {
  const { program, end } = await openSimulator(calendarOnMac, "calendar");
  return { call: openMacCalendar({ program }).call, end };
};

const tryAll = async () => {
  const { call, end } = await (values.simulator ? inSimulator() : isMac ? onThisMac() : atGoogle());
  // Nobody knows how soon Google's search finds a new appointment.
  const { checks, hasCalendar, tidy } = calendarChecks(call, {
    patienceMs: 10_000,
    rows: isMac || values.simulator ? "later ones" : "only all",
  });
  try {
    if (!values.simulator && !(await hasCalendar(values.calendar)))
      throw new NotYet(`There's no calendar "${values.calendar}" yet. Please make one first.`);
    let failed = 0;
    for (const [name, run] of Object.entries(checks))
      try {
        refusals.length = 0;
        await run();
        console.log(`WORKS         ${name}`);
      } catch (error) {
        failed += 1;
        console.log(`DOESN'T WORK  ${name} (${placeOf(error)})`);
        if (values.simulator) console.log(error);
      }
    const isTidy = await tidy().catch(() => false);
    console.log(isTidy ? "Everything is taken out again." : "Something is still in there.");
    const all = Object.keys(checks).length;
    console.log(`${all - failed} of ${all} work.`);
    return failed === 0;
  } finally {
    await end();
  }
};

try {
  process.exitCode = (await tryAll()) ? 0 : 1;
} catch (error) {
  process.exitCode = 1;
  if (values.simulator) throw error;
  if (error instanceof NotYet) console.log(error.message);
  else if (error instanceof SignInError)
    console.log("Sign in to Google Calendar on the Boopler's page again.");
  else console.log(`It didn't start (${placeOf(error)}).`);
}
