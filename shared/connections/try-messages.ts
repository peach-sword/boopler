import { existsSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { messagesOnMac } from "./mac-messages/build.ts";
import { findMessages, messagesProgram, openMacMessages } from "./mac-messages/program.ts";
import { insideApp } from "./mac-program/run.ts";
import { openSimulator, simctl } from "./mac-program/simulator.ts";

// Tries Apple's Messages on this Mac:
//
//   bun run message-try
//     Sends "I'll be late." to the number that you type in, and nothing else. Take your own. The Mac asks for the
//     permission first, for the contacts and for Messages.
//   bun run message-try --made-up <file>
//     The same with a made-up Messages, which sends nothing (see `mac-messages/stand-in.ts`).
//   bun run message-try --simulator
//     Looks for made-up people in the contacts of the iPhone's simulator. It can't send anything there.

const { values } = parseArgs({
  options: { simulator: { type: "boolean", default: false }, "made-up": { type: "string" } },
});
const { signal } = new AbortController();
const textOf = ({ content }: Awaited<ReturnType<ReturnType<typeof openMacMessages>["call"]>>) =>
  content[0]?.type === "text" ? content[0].text : "";

const card = (first: string, last: string, ...more: readonly string[]) =>
  ["BEGIN:VCARD", "VERSION:3.0", `N:${last};${first};;;`, ...more, "END:VCARD"].join("\r\n");

const inSimulator = async () => {
  const { program, phone, end } = await openSimulator(messagesOnMac, "contacts");
  const cards = join(tmpdir(), "boopler-check.vcf");
  try {
    await Bun.write(
      cards,
      [
        card("Sam", "Miller", "TEL;TYPE=CELL:079 123 45 67", "EMAIL;TYPE=HOME:sam@example.com"),
        card("Lea", "Roth", "NICKNAME:Leeli", "TEL;TYPE=IPHONE:+41 79 400 00 01"),
        card("Lea", "Weiß", "TEL;TYPE=WORK:044 400 00 02"),
      ].join("\r\n"),
    );
    simctl("addmedia", phone, cards);
    const { call } = openMacMessages(program);
    const says = async (to: string) =>
      textOf(await call("send_message", { to, text: "Hi!" }, signal));
    let isFine = true;
    for (const [to, expected] of [
      ["Sam", /It goes to Sam Miller and says: "Hi!"/],
      ["Leeli", /It goes to Lea Roth/],
      ["Lea", /Several fit: .*Lea Roth.*Lea Weiß|Several fit: .*Lea Weiß.*Lea Roth/],
      ["Zoe", /Nobody in the contacts is called Zoe/],
    ] as const) {
      const words = await says(to);
      const works = expected.test(words);
      isFine &&= works;
      console.log(`${works ? "WORKS        " : "DOESN'T WORK "} ${to}${works ? "" : `: ${words}`}`);
    }
    return isFine;
  } finally {
    await rm(cards, { force: true });
    await end();
  }
};

const findProgram = () => {
  if (values["made-up"])
    return [
      process.execPath,
      join(import.meta.dir, "mac-messages", "stand-in.ts"),
      values["made-up"],
    ];
  // The Mac knows the program of the installed software already.
  const place = "/Applications/Boopler.app/Contents/Resources";
  const installed = join(place, insideApp(messagesProgram));
  return existsSync(installed) ? [installed] : findMessages();
};
const isYes = (question: string) => /^(?:y|yes|j|ja)$/i.test(prompt(question)?.trim() ?? "");

const onThisMac = async () => {
  const program = findProgram();
  if (!program)
    throw new Error(
      "Please make the program first: bun software/shared/connections/mac-messages/build.ts",
    );
  const messages = openMacMessages(program);
  if ((await messages.access(false)) !== "full")
    console.log(
      'Your Mac asks you twice now, for the contacts and for Messages. Please click "Allow" both times.',
    );
  if ((await messages.access(true)) !== "full")
    throw new Error(
      "Your Mac doesn't let him. You can change that under Privacy & Security in its settings.",
    );
  console.log("Your Mac lets him.\n");
  const number = prompt("What's your own number? Such as +41 79 123 45 67:")?.trim() ?? "";
  if (!/^\+[\d ]{9,20}$/.test(number))
    throw new Error("That's no number with a country in front. Nothing was sent.");
  const args = { to: number, text: "I'll be late." };
  if (!isYes(`\nHe'd write "${args.text}" to ${number}. Shall he send it? (yes/no)`))
    throw new Error("Nothing was sent.");
  const answer = await messages.call(
    "send_message",
    { ...args, theirAnswer: "yes" },
    signal,
    () => true,
  );
  const [said] = answer.content;
  const words = said?.type === "text" ? said.text : "";
  if (answer.isError) throw new Error(words);
  console.log(
    words.includes("only arrives if")
      ? "\nSent as an iMessage, because this Mac can't send SMS. Look at your iPhone."
      : "\nSent. Look at your iPhone.",
  );
  return true;
};

try {
  process.exitCode = (await (values.simulator ? inSimulator() : onThisMac())) ? 0 : 1;
} catch (error) {
  process.exitCode = 1;
  if (values.simulator) throw error;
  console.log(`\n${error instanceof Error ? error.message : String(error)}`);
}
