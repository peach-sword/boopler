import { join } from "node:path";

import { buildForMac, type MacProgram } from "../mac-program/build.ts";
import { calendarProgram } from "./program.ts";

// `bun software/shared/connections/mac-calendar/build.ts` makes the program for the calendars for this checkout.

export const calendarOnMac: MacProgram = {
  name: calendarProgram,
  id: "app.boopler.calendar",
  source: join(import.meta.dir, "calendar.swift"),
  reasons: {
    NSCalendarsFullAccessUsageDescription:
      "When you ask him, he looks up your appointments, adds new ones and changes them.",
  },
};

if (import.meta.main) console.log(await buildForMac(calendarOnMac, join(import.meta.dir, "build")));
