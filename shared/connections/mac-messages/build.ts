import { join } from "node:path";

import { buildForMac, type MacProgram } from "../mac-program/build.ts";
import { messagesProgram } from "./program.ts";

// `bun software/shared/connections/mac-messages/build.ts` makes the program for Messages for this checkout.

export const messagesOnMac: MacProgram = {
  name: messagesProgram,
  id: "app.boopler.messages",
  source: join(import.meta.dir, "messages.swift"),
  reasons: {
    NSContactsUsageDescription:
      "When you want to send somebody a message, he looks up who that is.",
    NSAppleEventsUsageDescription: "He sends a message when you ask him to. He can't read any.",
  },
};

if (import.meta.main) console.log(await buildForMac(messagesOnMac, join(import.meta.dir, "build")));
