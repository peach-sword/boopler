import { remindersOnMac } from "./mac-reminders/build.ts";
import { remindersChecks } from "./mac-reminders/checks.ts";
import { openMacReminders } from "./mac-reminders/program.ts";
import { openSimulator } from "./mac-program/simulator.ts";

// Tries everything that he does with Apple's Reminders, in the simulator of the iPhone, on a Mac. It has the same
// lists as a Mac, only empty.

const { program, end } = await openSimulator(remindersOnMac, "reminders");
let failed = 0;
try {
  for (const [name, run] of Object.entries(remindersChecks(openMacReminders(program).call)))
    try {
      await run();
      console.log(`WORKS         ${name}`);
    } catch (error) {
      failed += 1;
      console.log(`DOESN'T WORK  ${name}`);
      console.log(error);
    }
} finally {
  await end();
}
process.exitCode = failed ? 1 : 0;
