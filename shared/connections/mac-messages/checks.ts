import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createToolHub } from "../../tool-hub.ts";
import { openConnections } from "../connections.ts";
import type { HowCareful, ReadHowCareful } from "../how-careful.ts";
import { withConnections } from "../hub.ts";
import { handleOf, peopleNamed, waysTo, type Person } from "./people.ts";
import type { State } from "./stand-in.ts";

// Messages with made-up contacts on this computer. Nothing is ever sent.
const person = (name: string, ...ways: readonly string[]): Person => ({
  name,
  ways: ways.map((one) => {
    const [label = "", to = ""] = one.split(": ");
    return { label, to };
  }),
});
const sam = person("Sam Miller", "Mobile: 079 123 45 67", "Home: sam@example.com");
const people: readonly Person[] = [
  sam,
  person("Samuel Keller", "iPhone: +41 78 222 33 44"),
  person("Mia Huber", "Mobile: 076 111 11 11", "Mobile: 076 111 11 22", "Work: 044 555 66 77"),
  { ...person("Beatrice Frei", "Home: 044 777 88 99"), nickname: "Bea" },
  person("Mama", "iPhone: +41 79 999 00 11"),
  person("Yann Meyer", "Mobile: 0041 79 333 44 55"),
  person("Tobias Müller", "Mobile: 079 555 00 01"),
  person("Lea Roth", "Mobile: 079 400 00 01"),
  person("Lea Weiss", "Mobile: 079 400 00 02", "Mobile: 079 400 00 03"),
  person("Ada Lovelace", "Work: ADA@example.com"),
  ...Array.from({ length: 7 }, (_, index) => person(`Anna ${index}`, `Mobile: 07950000${index}0`)),
];
const send = "mcp__messages__send_message";

type Talk = {
  // One piece of work, which begins with new words from the person.
  readonly says: (args: Readonly<Record<string, unknown>>) => Promise<string>;
  readonly inWork: (work: string, args: Readonly<Record<string, unknown>>) => Promise<string>;
  readonly state: () => Promise<State>;
  readonly set: (change: Partial<State>) => Promise<unknown>;
  readonly connections: Awaited<ReturnType<typeof openConnections>>;
};
const withMessages = async (
  run: (talk: Talk) => Promise<void>,
  first: Partial<State> = {},
  howCareful?: ReadHowCareful,
) => {
  const folder = await mkdtemp(join(tmpdir(), "boopler-messages-"));
  const file = `${folder}.json`;
  const state = (): Promise<State> => Bun.file(file).json();
  const set = async (change: Partial<State>) =>
    Bun.write(file, JSON.stringify({ ...(await state().catch(() => ({}))), ...change }));
  await set({
    access: "not-asked",
    click: "full",
    clickMs: 0,
    region: "CH",
    people,
    chats: [],
    accounts: ["sms", "imessage"],
    sent: [],
    ...first,
  });
  const connections = await openConnections({
    folder,
    backTo: "http://127.0.0.1:9000/connected",
    ...(howCareful ? { howCareful } : {}),
    keyring: { read: async () => undefined, write: async () => undefined },
    calendar: false,
    messages: [process.execPath, join(import.meta.dir, "stand-in.ts"), file],
  });
  try {
    await connections.act({ do: "connect", service: "messages" });
    const hub = await createToolHub({ workspaceRoots: [], connectors: [] });
    const { call } = withConnections(hub, connections).openConversation({
      deviceId: "b-00000001",
      conversationId: crypto.randomUUID(),
      route: "official",
      account: "made-up",
      currentAccount: () => "made-up",
    });
    let work = 0;
    const inWork: Talk["inWork"] = async (piece, args) => {
      const { signal } = new AbortController();
      const { speak } = await call({ name: send, args, work: piece }, signal);
      // Neither the AI nor OpenAI needs anybody's number.
      assert.doesNotMatch(speak, /\d{5}|example\.com/, "a number or an address");
      return speak;
    };
    const says: Talk["says"] = (args) => inWork(`${(work += 1)}`, args);
    await run({ says, inWork, state, set, connections });
  } finally {
    await connections.close();
    await rm(folder, { recursive: true, force: true });
    await rm(file, { force: true });
  }
};
const found = (wanted: string) => peopleNamed(people, wanted).map(({ name }) => name);
const late = { to: "Sam", text: "I'll be late." };
const yes = { theirAnswer: "yes" };

export const messagesChecks: Readonly<Record<string, () => Promise<void>>> = {
  "he sends somebody a message, but only after a yes to exactly this one": () =>
    withMessages(async ({ says, state, connections }) => {
      const [its] = connections.connections();
      assert.deepEqual([its?.name, its?.service, its?.address], ["Messages", "messages", ""]);
      assert.match(
        await says({ ...late, ...yes }),
        /Nothing has been sent yet\. It goes to Sam Miller and says: "I'll be late\."\..*Shall I send it\?/,
      );
      const other = { ...late, text: "I hate you." };
      assert.match(await says({ ...other, ...yes }), /Nothing has been sent yet/, "another text");
      const mom = { ...late, to: "Mom" };
      assert.match(await says({ ...mom, ...yes }), /It goes to Mama/, "somebody else");
      assert.match(await says({ ...late, theirAnswer: "unclear" }), /Ask them again/);
      assert.deepEqual((await state()).sent, []);
      assert.match(await says({ ...late, ...yes }), /"sent":.*Nobody knows whether it has arrived/);
      assert.deepEqual((await state()).sent, [
        { to: "+41791234567", text: "I'll be late.", as: "sms" },
      ]);
      assert.match(
        await says({ ...late, ...yes }),
        /Nothing has been sent yet/,
        "a yes counts once",
      );
      assert.match(
        await says({ ...late, theirAnswer: "no" }),
        /Nothing has been sent\. They said no/,
      );
      assert.match(await says({ ...late, ...yes }), /Nothing has been sent yet/, "a no is a no");
      assert.equal((await state()).sent.length, 1);
    }),
  "whoever they choose is the yes, and the number that they already write to is meant": () =>
    withMessages(async ({ says, state }) => {
      const several = await says({ to: "Lea", text: "Hi!" });
      assert.match(
        several,
        /"id":"p1","name":"Lea Roth".*"id":"p2","name":"Lea Weiss","label":"mobile"}\]/,
      );
      assert.doesNotMatch(several, /Shall I/);
      assert.match(await says({ to: "p2", text: "Hi!", ...yes }), /"sent":{"to":"Lea Weiss"/);
      assert.match(await says({ to: "p1", text: "Hi!", ...yes }), /Nothing has been sent yet/);

      const numbers = await says({ to: "Mia", text: "Hi!" });
      assert.match(numbers, /"name":"Mia Huber","label":"mobile","endsWith":"11".*"endsWith":"22"/);
      assert.doesNotMatch(numbers, /work/, "a mobile takes messages, and the office may not");
      const [, second = ""] = [...numbers.matchAll(/"id":"(p\d+)"/g)].map(([, id]) => id!);
      assert.match(await says({ to: second, text: "Hi!", ...yes }), /"sent"/);
      assert.deepEqual(
        (await state()).sent.map(({ to }) => to),
        ["+41794000002", "+41761111122"],
      );
      // From now on, there's a chat with this one.
      assert.match(await says({ to: "Mia", text: "Are you there?" }), /It goes to Mia Huber and/);

      assert.match(await says({ to: "Anna", text: "Hi!" }), /7 people fit/);
      assert.match(await says({ to: "Zoe", text: "Hi!" }), /Nobody in the contacts is called Zoe/);
      assert.match(await says({ to: "Sam" }), /both needed/);
    }),
  "he says what he knows about a message, and no more": () =>
    withMessages(
      async ({ says, state, set, connections }) => {
        await says(late);
        assert.match(await says({ ...late, ...yes }), /only arrives if they have an iPhone/);
        await says({ to: "Ada", text: "Hi!" });
        assert.match(await says({ to: "Ada", text: "Hi!", ...yes }), /"sent"/, "to an address");
        await says(late);
        assert.match(await says({ ...late, ...yes }), /Nobody knows whether/, "now there's a chat");
        assert.deepEqual(
          (await state()).sent.map(({ to, as }) => [to, as]),
          [
            ["+41791234567", "imessage"],
            ["ada@example.com", "imessage"],
            ["+41791234567", "chat"],
          ],
        );
        await set({ accounts: [], chats: [] });
        await says(late);
        assert.match(await says({ ...late, ...yes }), /Nobody is signed in to Messages/);
        await set({ access: "refused" });
        assert.match(await says(late), /doesn't let Boopler send messages any more/);
        assert.equal(connections.connections()[0]?.status, "signed-out");
        await set({ access: "full" });
        await connections.act({ do: "connect", service: "messages" });
        assert.equal(connections.connections()[0]?.status, "ready");
        assert.equal((await state()).sent.length, 3);
      },
      { accounts: ["imessage"] },
    ),
  "somebody can say no to the Mac, and Linux has no Messages": async () => {
    await withMessages(
      async ({ connections }) => {
        const step = connections.connecting();
        assert.equal(step?.step === "failed" && step.why, "refused");
        assert.deepEqual(connections.connections(), []);
        assert.ok(connections.available().includes("messages"));
      },
      { click: "refused" },
    );
    const folder = await mkdtemp(join(tmpdir(), "boopler-messages-"));
    const elsewhere = await openConnections({
      folder,
      backTo: "http://127.0.0.1:9000/connected",
      keyring: { read: async () => undefined, write: async () => undefined },
      calendar: false,
      messages: false,
    });
    assert.ok(!elsewhere.available().includes("messages"));
    await elsewhere.close();
    await rm(folder, { recursive: true, force: true });
  },
  "he finds people by what he hears, and writes their numbers as Messages does": async () => {
    assert.deepEqual(found("Sam"), ["Sam Miller"], "and not Samuel");
    assert.deepEqual(found("Samu"), ["Samuel Keller"]);
    assert.deepEqual([found("M-Sam"), found("Leah")], [["Sam Miller"], ["Lea Roth", "Lea Weiss"]]);
    assert.deepEqual(found("sam  MILLER"), ["Sam Miller"]);
    assert.deepEqual(found("Bea"), ["Beatrice Frei"]);
    for (const heard of ["Jan Maier", "Yan Meier", "Jann"])
      assert.deepEqual(found(heard), ["Yann Meyer"]);
    assert.deepEqual(found("Léa Weiß"), ["Lea Weiss"]);
    assert.deepEqual([found("Mueller"), found("Tobi")], [["Tobias Müller"], ["Tobias Müller"]]);
    for (const she of ["Mom", "my mother", "meiner Mutter"]) assert.deepEqual(found(she), ["Mama"]);
    assert.deepEqual([found(""), found("Sam Huber"), found("Mi"), found("Dad")], [[], [], [], []]);

    for (const [written, region, handle] of [
      ["079 123 45 67", "CH", "+41791234567"],
      ["+41 (0)79 123 45 67", "US", "+41791234567"],
      ["0041791234567", "", "+41791234567"],
      ["41791234567", "CH", "+41791234567"],
      ["0171/1234567", "DE", "+491711234567"],
      ["(415) 555-0123", "US", "+14155550123"],
      ["1 415 555 0123", "US", "+14155550123"],
      ["06 1234 5678", "IT", "+390612345678"],
      ["612 34 56 78", "ES", "+34612345678"],
      ["117", "CH", "117"],
      ["0791234567", "XX", "0791234567"],
      [" Sam@Example.com ", "CH", "sam@example.com"],
    ] as const)
      assert.equal(handleOf(written, region), handle, written);
    const all = person(
      "X",
      "HomeFAX: 044 1234567",
      "Work: 044 1234567",
      "iPhone: 079 1",
      "y: x@y.ch",
    );
    assert.deepEqual(waysTo(all, "CH"), [{ label: "iPhone", to: "0791" }]);
    const office = person("X", "WorkFAX: +41441234568", "Work: +41441234567");
    assert.deepEqual(waysTo(office), [{ label: "Work", to: "+41441234567" }]);
    assert.deepEqual(waysTo(person("X", "Work: 044 123 45 67", "Home: +41441234567")), [
      { label: "Work", to: "0441234567" },
      { label: "Home", to: "+41441234567" },
    ]);
  },
  "how careful he is with messages: relaxed still asks, without asking sends at once unless several fit":
    async () => {
      let level: HowCareful = "careful";
      await withMessages(
        async ({ says, inWork, state, connections }) => {
          const tool = () => connections.tools().find(({ name }) => name === send)!;
          const answerLine = () =>
            String(
              (tool().parameters.properties as Record<string, { description?: string }>).theirAnswer
                ?.description ?? "",
            );

          // Careful and relaxed both ask before sending.
          for (const next of ["careful", "relaxed"] as const) {
            level = next;
            assert.match(tool().description, /first call: it sends nothing/, next);
            assert.doesNotMatch(answerLine(), /leave it out/, next);
            assert.match(await says(late), /Nothing has been sent yet.*Shall I send it\?/, next);
            assert.deepEqual((await state()).sent, [], next);
          }

          // Switching mid-conversation to "without-asking" updates tool words and sends at once.
          level = "without-asking";
          assert.match(tool().description, /right away without asking/);
          assert.doesNotMatch(tool().description, /first call: it sends nothing/);
          assert.match(answerLine(), /leave it out/);
          assert.match(await says({ to: "Sam", text: "On my way." }), /"sent":{"to":"Sam Miller"/);
          assert.deepEqual((await state()).sent, [
            { to: "+41791234567", text: "On my way.", as: "sms" },
          ]);

          // Ambiguous contacts still ask which one, and cannot bypass in the same turn or without a real reply.
          const several = await inWork("amb1", { to: "Lea", text: "Hi!" });
          assert.match(several, /Several fit:.*"Lea Roth".*"Lea Weiss"/);
          const leaRoth = /"id":"(p\d+)","name":"Lea Roth"/.exec(several)![1]!;
          const leaWeiss = /"id":"(p\d+)","name":"Lea Weiss"/.exec(several)![1]!;
          assert.equal((await state()).sent.length, 1);
          assert.match(
            await inWork("amb1", { to: leaWeiss, text: "Hi!" }),
            /Nothing has been sent yet/,
            "same-turn resolved id must wait for a user reply",
          );
          assert.match(
            await inWork("amb1", { to: leaWeiss, text: "Hi!", ...yes }),
            /Nothing has been sent yet/,
            "same-turn yes must wait for a user reply",
          );
          assert.match(
            await inWork("amb1", { to: leaRoth, text: "Hi there!" }),
            /Nothing has been sent yet/,
            "same-turn edited text must not bypass pending choice",
          );
          assert.match(
            await inWork("amb1", { to: leaRoth, text: "Hi!", theirAnswer: "no" }),
            /Nothing has been sent\. They said no/,
          );
          assert.match(
            await inWork("amb1", { to: leaWeiss, text: "Hi!" }),
            /Nothing has been sent yet/,
            "same-turn no must not clear pending choice",
          );
          assert.equal((await state()).sent.length, 1);
          // Even in the next turn, omitting theirAnswer stays blocked until the user's choice is reported.
          assert.match(
            await inWork("amb2", { to: leaWeiss, text: "Hi!" }),
            /Nothing has been sent yet/,
            "next turn without theirAnswer stays blocked",
          );
          assert.equal((await state()).sent.length, 1);
          assert.match(
            await inWork("amb2", { to: leaWeiss, text: "Hi!", ...yes }),
            /"sent":{"to":"Lea Weiss"/,
          );
          assert.equal((await state()).sent.length, 2);
          // Once resolved, an unambiguous first call to the other Lea sends at once again.
          assert.match(
            await inWork("amb3", { to: "Lea Roth", text: "Hey!" }),
            /"sent":{"to":"Lea Roth"/,
          );
          assert.equal((await state()).sent.length, 3);

          // Two mobile numbers with no prior chat also block same-turn bypasses, and a real "no" clears pending.
          const mia = await inWork("mia1", { to: "Mia", text: "Ping" });
          assert.match(mia, /Several fit:.*"endsWith":"11"/);
          const [miaFirst = "", miaSecond = ""] = [...mia.matchAll(/"id":"(p\d+)"/g)].map(
            ([, id]) => id!,
          );
          assert.match(
            await inWork("mia1", { to: miaSecond, text: "Ping" }),
            /Nothing has been sent yet/,
          );
          assert.match(
            await inWork("mia1", { to: miaSecond, text: "Ping", ...yes }),
            /Nothing has been sent yet/,
          );
          assert.match(
            await inWork("mia2", { to: miaFirst, text: "Ping", theirAnswer: "no" }),
            /Nothing has been sent\. They said no/,
          );
          assert.equal((await state()).sent.length, 3);

          // Switching back to "careful" or "relaxed" mid-conversation asks again, and yes still works.
          level = "careful";
          assert.match(tool().description, /first call: it sends nothing/);
          assert.match(
            await says({ to: "Sam", text: "Still careful?" }),
            /Nothing has been sent yet.*Shall I send it\?/,
          );
          assert.equal((await state()).sent.length, 3);
          assert.match(
            await says({ to: "Sam", text: "Still careful?", ...yes }),
            /"sent":{"to":"Sam Miller"/,
          );
          assert.equal((await state()).sent.length, 4);

          level = "relaxed";
          assert.match(
            await says({ to: "Sam", text: "Relaxed too?" }),
            /Nothing has been sent yet.*Shall I send it\?/,
          );
          assert.equal((await state()).sent.length, 4);
        },
        {},
        () => level,
      );
    },
};
