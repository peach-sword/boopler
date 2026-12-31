import { calendarSkills, type AskCalendar, type CalendarAnswer } from "../calendar.ts";
import { isFree, type ReadHowCareful } from "../how-careful.ts";
import { findProgram, openProgram, type Access, type Program } from "../mac-program/run.ts";
import type { OpenService } from "../service.ts";
import { SignInError } from "../sign-in.ts";

export const calendarProgram = "Boopler Calendar";
export const calendarAt = "mac:calendar";

export type CalendarOptions = {
  readonly program: Program;
  // Nothing outside of these calendars.
  readonly only?: readonly string[];
};

/** How to start the program for the calendars. There's none on Linux. */
export const findCalendar = (): CalendarOptions | undefined => {
  const program = findProgram(calendarProgram, import.meta.dir);
  return program && { program };
};

/**
 * The calendars that this Mac already knows, such as those from iCloud, Google and Outlook. The Mac asks the
 * person once, and nobody signs in anywhere.
 */
export const openMacCalendar = (
  { program, only }: CalendarOptions,
  howCareful: ReadHowCareful = () => "careful",
) => {
  const { isThere, start } = openProgram<CalendarAnswer & { readonly access?: Access }>(program);
  // Whatever he asks for, the program only answers with the permission as long as he has none.
  const ask: AskCalendar = async (request, signal, yes) => {
    const isAllowed =
      yes !== undefined || (request.do === "change" && isFree(howCareful(), "appointments"));
    const more = { ...(only ? { only } : {}), ...(isAllowed ? { isAllowed: true } : {}) };
    const answer = await start({ ...request, ...more }, signal);
    if (answer.access !== undefined)
      throw new SignInError("signed-out", "the Mac doesn't let him into the calendars");
    return answer;
  };
  const { abilitiesNow, call } = calendarSkills(ask, "later ones", howCareful);

  return {
    /** Whether he may use the calendars. With `isAsking`, the Mac asks the person if it never did before. */
    access: async (isAsking: boolean, signal?: AbortSignal) =>
      (await start({ do: isAsking ? "ask" : "access" }, signal)).access,
    name: async () => undefined,
    abilities: async () => {
      await ask({ do: "calendars" });
      return abilitiesNow();
    },
    abilitiesNow,
    call,
    keys: () => undefined,
    use: () => undefined,
    isThere,
    close: async () => undefined,
  } satisfies OpenService & Record<string, unknown>;
};
