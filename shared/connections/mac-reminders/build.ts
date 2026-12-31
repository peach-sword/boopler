import { join } from "node:path";

import { buildForMac, type MacProgram } from "../mac-program/build.ts";
import { remindersProgram } from "./program.ts";

// `bun software/shared/connections/mac-reminders/build.ts` makes the program for the lists for this checkout.

export const remindersOnMac: MacProgram = {
  name: remindersProgram,
  id: "app.boopler.reminders",
  source: join(import.meta.dir, "reminders.swift"),
  reasons: {
    NSRemindersFullAccessUsageDescription:
      "When you ask him, he puts things on your lists, reads them out, and ticks them off.",
  },
};

if (import.meta.main)
  console.log(await buildForMac(remindersOnMac, join(import.meta.dir, "build")));
