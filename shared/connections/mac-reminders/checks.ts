import assert from "node:assert/strict";

import type { OpenService } from "../service.ts";
import { listsCalled, type Reminder } from "./program.ts";

/** Somebody who hears each question, and says something after it. */
const withPerson = (call: OpenService["call"]) => {
  let asked: readonly string[] | undefined;
  return async (tool: string, args: Readonly<Record<string, unknown>>) => {
    const end = () => void (asked = undefined);
    const lastAsked = () => asked && { questions: asked, state: "answered" as const, end };
    const answer = await call(
      tool,
      args,
      new AbortController().signal,
      () => false,
      undefined,
      lastAsked,
    );
    asked = answer.questions ?? asked;
    return answer;
  };
};
const yes = { theirAnswer: "yes" };

// What he does with the lists in Apple's Reminders. The same steps run with made-up lists in the check, and with
// Apple's own in the simulator of the iPhone. They begin without any list called like a shopping list.
export const remindersChecks = (
  call: OpenService["call"],
): Readonly<Record<string, () => Promise<void>>> => {
  const say = withPerson(call);
  const use = async (tool: string, args: Readonly<Record<string, unknown>> = {}) => {
    const { content, isError, questions } = await say(tool, args);
    const [part] = content;
    assert.ok(part?.type === "text");
    // Only then, the AI still knows what this was about once they've answered.
    return { words: part.text, isError, isAsking: questions !== undefined };
  };
  const get = async (tool: string, args: Readonly<Record<string, unknown>> = {}) => {
    const { words, isError } = await use(tool, args);
    assert.ok(!isError, words);
    return JSON.parse(words) as Readonly<
      Record<"added" | "open" | "tickedOff", readonly Reminder[]>
    > & {
      readonly list?: string;
      readonly newList?: string;
      readonly lists?: readonly string[];
    };
  };
  const open = async (list: string) =>
    (await get("find_reminders", { list })).open.map(({ title }) => title).toSorted();

  return {
    "without a shopping list, he asks before he makes one": async () => {
      const coffee = { titles: ["Coffee"], list: "shopping list" };
      const { words, isError, isAsking } = await use("add_reminders", coffee);
      assert.ok(isError && isAsking);
      assert.match(words, /there's no list called shopping list\. There are: .*Ask the user/);
      const groceries = { ...coffee, ...yes, list: "Groceries", isNew: true };
      const { added } = await get("add_reminders", groceries);
      assert.deepEqual([added[0]?.title, added[0]?.list], ["Coffee", "Groceries"]);
    },
    "he finds it by what people call it, and doesn't make a second one": async () => {
      await get("add_reminders", { titles: ["Bread", "Milk"], list: "Einkaufsliste", isNew: true });
      assert.deepEqual(await open("my shopping list"), ["Bread", "Coffee", "Milk"]);
      const { words } = await use("find_reminders", { list: "Holidays" });
      assert.match(words, /There are: .*Groceries/);
      assert.doesNotMatch(words, /Groceries.*Groceries/);
    },
    "with two that fit, he asks which one": async () => {
      for (const list of ["Trip Rome", "Trip Oslo"])
        await get("add_reminders", { titles: ["Passport"], list, isNew: true });
      const sunscreen = { titles: ["Sunscreen"], list: "trip" };
      const { words, isError, isAsking } = await use("add_reminders", sunscreen);
      assert.ok(isError && isAsking);
      assert.match(words, /several lists fit: .*"name":"Trip Rome".*Ask the user which one/);
      const [, oslo] = /"id":"(r\d+)","name":"Trip Oslo"/.exec(words) ?? [];
      const { added } = await get("add_reminders", { ...sunscreen, ...yes, list: oslo });
      assert.equal(added[0]?.list, "Trip Oslo");
      assert.deepEqual(await open("trip rome"), ["Passport"]);
      // Whoever wants a new one gets it, and with exactly this name, it's clear again.
      const [map] = (await get("add_reminders", { titles: ["Map"], list: "Trip", isNew: true }))
        .added;
      assert.deepEqual(await open("trip"), ["Map"]);
      await get("complete_reminder", { id: map?.id });
      const { lists } = await get("find_reminders");
      assert.ok(lists?.includes("Trip"), "also an empty one, if he looks at all of them");
      const { list, open: nothing } = await get("find_reminders", { list: "my trip list" });
      assert.deepEqual([list, nothing], ["Trip", []], "it's there, and nothing is on it");
      const later = await get("add_reminders", { titles: [], list: "Holidays", isNew: true });
      assert.deepEqual([later.newList, later.added], ["Holidays", []]);
      assert.deepEqual(await open("holidays"), []);
    },
    "he ticks something off": async () => {
      const milk = (await get("find_reminders", { list: "groceries" })).open.find(
        ({ title }) => title === "Milk",
      );
      assert.match(milk?.id ?? "", /^r\d+$/, "a short id for the AI");
      assert.equal((await get("complete_reminder", { id: milk!.id })).tickedOff[0]?.title, "Milk");
      assert.deepEqual(await open("groceries"), ["Bread", "Coffee"]);
      assert.match(
        (await use("complete_reminder", { id: "r999" })).words,
        /Look at the list first/,
      );
    },
    "he reminds somebody at a time, or on a day": async () => {
      const [call_] = (await get("add_reminders", { titles: ["Call"], when: "2030-03-01T17:00" }))
        .added;
      const [pay] = (
        await get("add_reminders", { titles: ["Pay"], when: "2030-03-02", notes: "Rent" })
      ).added;
      assert.deepEqual(
        [call_?.when, pay?.when, pay?.notes],
        ["2030-03-01T17:00", "2030-03-02", "Rent"],
      );
      const { words, isError } = await use("add_reminders", { titles: ["Call"], when: "tomorrow" });
      assert.ok(isError);
      assert.match(words, /tomorrow is no date such as/);
      assert.match((await use("add_reminders", { titles: [" "] })).words, /is missing/);
    },
  };
};

/** Lists that only few people have, so only with made-up ones: two with the same name, and none that's the usual one. */
export const checkRareLists = async (
  call: OpenService["call"],
  onList: (list: string) => Promise<readonly string[]>,
) => {
  const say = withPerson(call);
  const add = async (args: Readonly<Record<string, unknown>>) => {
    const { content, isError } = await say("add_reminders", args);
    const [part] = content;
    return `${isError ? "no" : "yes"}: ${part?.type === "text" ? part.text : ""}`;
  };
  const milk = { titles: ["Milk"], list: "shopping list" };
  const asked = await add(milk);
  assert.match(asked, /^no: .*"account":"iCloud".*"account":"Work"/);
  const [, second] = /.*"id":"(r\d+)","name":"Shopping","account":"Work"/.exec(asked) ?? [];
  assert.match(await add({ ...milk, ...yes, list: second }), /^yes: /);
  assert.deepEqual([await onList("list-0"), await onList("list-1")], [[], ["Milk"]]);
  // Everybody on a shared list would see it.
  const secret = await add({ titles: ["Buy a ring"], when: "2030-03-01T17:00" });
  assert.match(secret, /^no: .*no usual list\. Ask the user on which one.*Shopping, Shopping/);
  assert.deepEqual([await onList("list-0"), await onList("list-1")], [[], ["Milk"]]);
};

const called = (wanted: string, names: readonly string[], isNew = false) =>
  listsCalled(
    names.map((name) => ({ id: name, name, account: "iCloud" })),
    wanted,
    isNew,
  ).map(({ name }) => name);
/** Which lists somebody can mean, without any Mac. */
export const checkNames = () => {
  const lists = ["Shopping", "Einkaufsliste", "🛒 Groceries", "Einkäufe", "Lebensmittel"];
  for (const wanted of [
    "shopping list",
    "Shopping",
    "my shopping list",
    "groceries",
    "die Einkaufsliste",
  ])
    for (const name of lists)
      assert.deepEqual(called(wanted, ["Reminders", "Work", name]), [name], `${wanted}: ${name}`);
  for (const [wanted, names, found] of [
    // The closest name counts, and only if there's just one of it.
    ["shopping list", ["Shopping ideas", "Shopping"], ["Shopping"]],
    ["Einkaufsliste", ["Groceries", "Shopping"], ["Groceries", "Shopping"]],
    ["Health", ["Health 🩺", "Health"], ["Health"]],
    ["my health list", ["Health 🩺", "Health"], ["Health 🩺", "Health"]],
    ["work", ["Shopping", "Work list"], ["Work list"]],
    ["Ferien", ["Erinnerungen", "Packliste Ferien"], ["Packliste Ferien"]],
    ["Ferien", ["Ferienliste 2027"], ["Ferienliste 2027"]],
    ["🛒", ["🛒", "🎁"], ["🛒"]],
    ["the Rome trip list", ["Trip Rome", "Trip Oslo"], ["Trip Rome"]],
    ["trip", ["Trip Rome", "Trip Oslo", "Stripes"], ["Trip Rome", "Trip Oslo"]],
    ["to do", ["Tomorrow: doctor", "To do"], ["To do"]],
    ["to do at home", ["Tomorrow: doctor, home"], []],
    ["shopping list", ["Reminders", "Work"], []],
    // Too little to guess.
    ["the list", ["Theater", "List", "🎁"], []],
    ["to", ["Tomorrow"], []],
    ["car", ["Scarves"], []],
    ["!", ["🎁"], []],
  ] as const)
    assert.deepEqual(called(wanted, names), found, `${wanted} in ${names.join(", ")}`);
  assert.deepEqual(called("Ferien", ["Packliste Ferien"], true), [], "a new one");
};
