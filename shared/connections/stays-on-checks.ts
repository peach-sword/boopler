import assert from "node:assert/strict";

import type { Ability, LastAsked } from "./service.ts";
import { inParts, sendParts } from "./stays-on.ts";

type Args = Readonly<Record<string, unknown>>;
type Its = {
  readonly names: string;
  readonly domain: string;
  readonly areas?: string;
  readonly kind?: string;
  state: string;
};
const plug = (names: string, areas?: string): Its => ({
  names,
  domain: "switch",
  kind: "outlet",
  state: "on",
  ...(areas ? { areas } : {}),
});
const usual = (): Its[] => [
  { names: "Kitchen lamp", domain: "light", areas: "Kitchen", state: "on" },
  { names: "Ceiling lamp", domain: "light", areas: "Living Room", state: "on" },
  { names: "TV", domain: "media_player", areas: "Living Room", state: "playing" },
  { names: "Air conditioner", domain: "climate", areas: "Living Room", state: "cool" },
  plug("Coffee machine", "Kitchen"),
  plug("Freezer", "Kitchen"),
  plug("Router", "Office"),
  plug("Keller", "Cellar"),
  { names: "Radiator", domain: "climate", areas: "Living Room", state: "heat" },
  { names: "Boiler", domain: "water_heater", areas: "Cellar", state: "eco" },
  { names: "Blind", domain: "cover", kind: "blind", areas: "Kitchen", state: "open" },
  { names: "Garage door", domain: "cover", kind: "garage", areas: "Garage", state: "open" },
  { names: "Front door", domain: "lock", areas: "Hallway", state: "locked" },
  { names: "Vacuum", domain: "vacuum", state: "cleaning" },
];

const schema = { type: "object", properties: { domain: { type: "array" } } };
const tool = (name: string, mayChange = true): Ability => ({ name, does: "", mayChange, schema });
const [turnOn, turnOff] = [tool("intent__HassTurnOn"), tool("intent__HassTurnOff")];
const abilities = [turnOn, turnOff, tool("homeassistant__GetLiveContext", false)];
const listOf = (value: unknown) => [value ?? []].flat().map((one) => String(one).toLowerCase());
/** Turns things off as the real one does. If the order can go out as it is, `isWhole` is true. */
const off = async (
  args: Args,
  words = "",
  before?: ReturnType<LastAsked>,
  home = usual(),
  ability = turnOff,
) => {
  const send = async (its: Args) => {
    const [domains, kinds] = [listOf(its.domain), listOf(its.device_class)];
    const [[name], [area]] = [listOf(its.name), listOf(its.area)];
    const found = home.filter(
      (one) =>
        (!domains.length || domains.includes(one.domain)) &&
        (!kinds.length || kinds.includes(one.kind ?? "")) &&
        (!area || (one.areas ?? "").toLowerCase().split(", ").includes(area)) &&
        (!name || name === "all" || one.names.toLowerCase().split(", ").includes(name)),
    );
    for (const one of found) one.state = "off";
    return { isError: !found.length };
  };
  const was = new Map(home.map((one) => [one, one.state]));
  const text = `Live Context:\n${home
    .map(
      (one) =>
        `- names: ${one.names}\n  domain: ${one.domain}\n  state: '${one.state}'${one.areas ? `\n  areas: ${one.areas}` : ""}${one.kind ? `\n  attributes:\n    device_class: ${one.kind}` : ""}`,
    )
    .join("\n")}`;
  const parts = await inParts(ability, args, {
    abilities,
    ask: async () => ({ content: [{ type: "text", text: JSON.stringify({ result: text }) }] }),
    said: async () => words,
    lastAsked: () => before,
  });
  const result = parts && (await sendParts(parts, send));
  if (!parts) await send(args);
  const moved = home.filter((one) => was.get(one) !== one.state).map(({ names }) => names);
  return { moved, isWhole: !parts, ...result };
};
const hue = (names: string): Its[] => [{ names, domain: "light", state: "on" }];
/** Word for word what OpenAI's small model once wrote for "Mach alles aus." */
const everything = {
  domain: ["light", "switch", "fan", "climate", "water_heater", "media_player", "cover", "lock"],
};
const asked = (questions: readonly string[] | undefined, heard: string) => ({
  questions: questions ?? [],
  state: "answered" as const,
  heard,
  end: () => undefined,
});

/** "Turn everything off" in Home Assistant. */
export const staysOnChecks: Readonly<Record<string, () => Promise<void>>> = {
  "everything off at home leaves the freezer on, and he says what's left": async () => {
    const all = ["Kitchen lamp", "Ceiling lamp", "TV", "Air conditioner", "Coffee machine"];
    for (const args of [everything, { floor: "Ground floor" }]) {
      const { isDone, moved, questions, text = "" } = await off(args, "Turn everything off.");
      assert.deepEqual([moved, isDone, questions?.length], [all, true, 3]);
      const { done, problems } = JSON.parse(text) as {
        done: string[];
        problems: { name: string; problem: string }[];
      };
      assert.deepEqual(done.join(", ").split(", ").toSorted(), all.toSorted());
      const names = problems.map(({ name }) => name).join(" | ");
      assert.equal(
        names,
        "Freezer | Router | Keller | Radiator, Boiler, Blind, Garage door, Front door",
      );
      assert.match(text, /"Freezer","problem":"it's still on, because it has to run all the time/);
      assert.match(text, /"Keller","problem":"it's still on, because its name doesn't say/);
      assert.match(
        text,
        /Front door","problem":"did the user name one of these .* a call of its own/,
      );
    }
    // In one room, he only talks about that one. It tells each name of a room.
    const kitchen = usual().map((one) =>
      one.areas === "Kitchen" ? { ...one, areas: "Kitchen, Küche" } : one,
    );
    const { moved, text } = await off(
      { area: "Küche" },
      "Mach in der Küche alles aus.",
      undefined,
      kitchen,
    );
    assert.deepEqual(moved, ["Kitchen lamp", "Coffee machine"]);
    assert.deepEqual([/Freezer/.test(text!), /Keller|Router/.test(text!)], [true, false]);
    // What's off already doesn't come up.
    const evening = usual().map((one) => (one.names === "Router" ? { ...one, state: "off" } : one));
    const later = await off(everything, "Turn everything off.", undefined, evening);
    assert.doesNotMatch(later.text!, /Router/);
    // Some plugs never say how they are. This one is still the freezer.
    const silent = usual().map((one) =>
      one.names === "Freezer" ? { ...one, state: "unknown" } : one,
    );
    const quiet = await off({ area: "Kitchen" }, "Turn everything off.", undefined, silent);
    assert.deepEqual(quiet.moved, ["Kitchen lamp", "Coffee machine"]);
    for (const args of [{ domain: ["switch"] }, { name: "all", domain: ["switch"] }])
      assert.deepEqual((await off(args, "Turn off all the plugs.")).moved, ["Coffee machine"]);

    // It also takes its own inner names, and nobody here knows what those are.
    for (const args of [
      { name: "switch.freezer" },
      { area: "living_room" },
      { name: "TV", area: "Stube" },
    ]) {
      const { isDone, moved: none, text: why } = await off(args, "Turn off the freezer.");
      assert.deepEqual([none, isDone], [[], false], JSON.stringify(args));
      assert.match(why!, /nothing here is called like that/);
    }
    // The lamps in there are off already, or there are none. That's no reason to shut the blinds, or to ask about the heating.
    const dark = [
      { names: "Lamp", domain: "light", state: "off" },
      { names: "Radiator", domain: "climate", state: "heat" },
      { names: "Blind", domain: "cover", kind: "blind", state: "open" },
    ].map((one) => ({ ...one, areas: "Kitchen" }));
    for (const [rooms, left] of [
      [dark, /"Radiator, Blind","problem":"did the user name one of these/],
      [dark.slice(2), /"Blind","problem":"did the user name one of these/],
    ] as const) {
      const here = rooms.map((one) => ({ ...one }));
      const its = await off(
        { area: "Kitchen" },
        "Turn everything off in the kitchen.",
        undefined,
        here,
      );
      assert.deepEqual([its.moved, its.isDone, its.questions], [[], true, undefined]);
      assert.match(its.text!, left);
      assert.match(its.text!, /everything else there is off already/);
    }
    // An order for them alone is one that somebody has given.
    for (const args of [{ domain: ["cover"] }, { device_class: ["blind"] }, { name: "Blind" }]) {
      const here = dark.map((one) => ({ ...one }));
      const its = await off({ area: "Kitchen", ...args }, "Close the blinds.", undefined, here);
      assert.deepEqual([its.isWhole, its.moved], [true, ["Blind"]], JSON.stringify(args));
    }
    // Nothing has to stay, or it's another order. And without anything in it, Home Assistant refuses it, so that stays a mistake.
    for (const args of [
      { domain: ["light"] },
      { domain: ["cover"] },
      // There's no fan in the kitchen, and Home Assistant says so itself.
      { area: "Kitchen", domain: ["fan"] },
      {},
      { name: "all" },
    ])
      assert.equal((await off(args)).isWhole, true, JSON.stringify(args));
    assert.ok((await off(everything, "", undefined, usual(), turnOn)).isWhole);
    // If Home Assistant couldn't do it, he doesn't say that it's done.
    for (const args of [{}, { floor: "Kitchen" }]) {
      const one = { args, names: "TV" };
      const parts = { parts: [one, { args, names: "Lamp" }], left: [], questions: [] };
      const failed = await sendParts(parts, async () => ({ isError: true }));
      assert.deepEqual([failed.isDone, /"TV, Lamp","problem"/.test(failed.text)], [false, true]);
      // On another floor, there's a lamp, too, and nobody has asked for that one.
      let isError = true;
      const some = await sendParts(parts, async () => ({ isError: (isError = !isError) }));
      assert.deepEqual([some.isDone, /"Lamp","problem"/.test(some.text)], [true, !args.floor]);
    }
  },

  "by its name, a freezer at home goes off once somebody has named it, or after a yes":
    async () => {
      const freezer = { name: "Freezer", domain: ["switch"] };
      for (const words of [
        "Turn off the freezer, I want to defrost it.",
        "Turn off the freezer in the kitchen.",
      ]) {
        const clear = await off(freezer, words);
        assert.deepEqual([clear.isWhole, clear.moved], [true, ["Freezer"]], words);
      }
      // The room is a part of what somebody can say.
      const cellar = await off({ name: "Keller" }, "Turn off the plug in the cellar.");
      assert.deepEqual(cellar.moved, ["Keller"]);
      const two = [...usual(), plug("Keller 2", "Cellar")];
      const which = await off(
        { name: "Keller" },
        "Turn off the plug in the cellar.",
        undefined,
        two,
      );
      assert.deepEqual(which.moved, [], "it could be the other one, too");
      // His AI can also go through a home one by one, or get "don't" wrong.
      for (const words of [
        "Turn everything off.",
        "Turn off the kitchen.",
        "Don't turn off the freezer.",
        "Schalt den Freezer nicht aus.",
        "Turn everything off except the freezer.",
        "",
      ])
        for (const name of ["Freezer", "Keller", "Router", "Radiator"]) {
          const { isDone, moved, questions } = await off({ name }, words);
          assert.deepEqual([moved, isDone, questions?.length], [[], false, 1], `${words} ${name}`);
        }
      // A Hue plug is a lamp in Home Assistant.
      for (const [name, moved] of [
        ["Gefriertruhe", []],
        ["Hue smart plug 1", []],
        ["Aquarium light", ["Aquarium light"]],
        ["Lichtschalter Flur", ["Lichtschalter Flur"]],
      ] as const)
        assert.deepEqual((await off({ name }, "", undefined, hue(name))).moved, moved);

      const { questions } = await off(everything, "Turn everything off.");
      const asks = "The freezer, the router and Keller are still on. Should I turn those off, too?";
      const yes = await off(freezer, "Yes, please.", asked(questions, asks));
      assert.deepEqual(yes.moved, ["Freezer"]);
      const other = await off({ name: "Router" }, "Turn everything off.");
      const mixed = asked(other.questions, "The freezer is still on. Should I turn it off, too?");
      assert.deepEqual((await off(freezer, "Yes, please.", mixed)).moved, [], "about another one");
      // Nobody has heard it yet, or it's from before.
      for (const state of ["just asked", "not answered"] as const) {
        const early = { ...asked(questions, asks), state };
        assert.deepEqual((await off(freezer, "Yes, please.", early)).moved, [], state);
      }
      for (const [words, heard, why] of [
        ["Yes, thanks!", "The lights are off. ", /Should I turn Freezer off\?/],
        ["No, leave it on.", asks, /haven't said yes/],
        ["What time is it?", asks, /haven't said yes/],
      ] as const) {
        const { moved, text } = await off(freezer, words, asked(questions, heard));
        assert.deepEqual(moved, [], words);
        assert.match(text!, why);
      }
      // It can have several names, and one of them is enough.
      for (const one of ["internet", "modem"]) {
        const its = await off({ name: "Modem" }, `Turn off the ${one}.`, undefined, [
          ...usual(),
          plug("Internet, Modem", "Office"),
        ]);
        assert.deepEqual(its.moved, ["Internet, Modem"], one);
      }
    },

  "the heating at home only goes off if somebody means it": async () => {
    for (const args of [{ domain: ["climate", "water_heater"] }, { name: "Radiator" }]) {
      const { moved } = await off(args, "Turn everything off.");
      assert.ok(!/Radiator|Boiler/.test(moved.join()), JSON.stringify(args));
      for (const words of ["Turn off the heating, please.", "Schalt die Heizung aus."])
        assert.ok((await off(args, words)).moved.includes("Radiator"), words);
      for (const words of ["Don't turn off the heating.", "Lass die Heizung an."])
        assert.ok(!(await off(args, words)).moved.includes("Radiator"), words);
    }
    // In any words, and with other things in the same sentence, if the order of his AI says the heating as well.
    for (const args of [everything, { domain: ["climate"] }, { name: "Radiator" }]) {
      for (const words of [
        "Turn off the lights and the heating.",
        "Turn everything off, including the heating.",
        "Mach alles inklusive Heizung aus.",
        "Can you turn off the lights and the heating?",
        "Mach alles aus, auch die Heizung.",
        "Dreh die Heizung ab.",
      ]) {
        const { moved } = await off(args, words);
        const those = moved.filter((one) => /Radiator|Boiler|Freezer/.test(one));
        assert.deepEqual(those, ["Radiator"], words);
      }
      for (const words of [
        "Turn everything off except the heating.",
        "Turn everything off, but leave the heating on.",
        "Mach alles aus ausser der Heizung.",
        "Mach alles aus, aber nicht die Heizung.",
        "Nicht die Heizung ausschalten. Mach alles aus.",
        "Mach alles abgesehen von der Heizung aus.",
        "Turn everything off except the freezer and the heating.",
        "Turn off the lights.",
        // It's in there for another reason.
        "Set the heating to 18 degrees and turn everything off.",
        "Is the heating off? Turn everything off.",
        "Turn off the heat lamp and everything else.",
      ])
        assert.ok(!(await off(args, words)).moved.includes("Radiator"), words);
    }
    const room = await off({ area: "Living Room" }, "Turn off the lights and the heating.");
    assert.ok(!room.moved.includes("Radiator"), "that order isn't about the heating");
    // Only the one in that room.
    for (const words of [
      "Turn off the heating in the office.",
      "Dreh die Heizung im Büro ab.",
      "Es ist zu warm im Büro. Dreh die Heizung ab.",
      "Mach die Heizung im Büro aus und im Wohnzimmer alles.",
    ]) {
      const home = [...usual(), { ...usual()[8]!, names: "Heater", areas: "Office" }];
      const { moved } = await off({ domain: ["climate"] }, words, undefined, home);
      assert.deepEqual(
        moved.filter((one) => /Radiator|Heater/.test(one)),
        ["Heater"],
        words,
      );
    }
    // Most have a name of their own, with a room or without.
    const nest = { names: "Nest", domain: "climate", areas: "Hallway", state: "heat" };
    const own = (words: string, before?: ReturnType<LastAsked>) =>
      off({ name: "Nest" }, words, before, [...usual(), { ...nest }]);
    // The last one is an answer to "Which heating do you mean?"
    for (const words of [
      "Turn off the Nest.",
      "Turn off the Nest in the hallway.",
      "Turn off the heating, but leave the lights on.",
      "The Nest.",
    ])
      assert.deepEqual((await own(words)).moved, ["Nest"], words);
    for (const words of ["What does the Nest say?", "Leave the Nest on."])
      assert.deepEqual((await own(words)).moved, [], words);
    const first = await own("Turn everything off.");
    assert.deepEqual(first.moved, []);
    for (const one of ["Nest", "heating"]) {
      const its = asked(first.questions, `The ${one} is still on. Should I turn it off, too?`);
      assert.deepEqual((await own("Yes, please.", its)).moved, ["Nest"], one);
    }
    // If that wasn't clear, his next question says a word that he understands for sure.
    const unclear = await own("Yes.", asked(first.questions, "Anything else?"));
    assert.match(unclear.text!, /Should I turn the heating off\?/);
    const { questions: open } = await off({ name: "Radiator" }, "Mach alles aus.");
    const german = asked(open, "Die Heizung ist noch an. Soll ich sie auch ausschalten?");
    assert.deepEqual((await off({ name: "Radiator" }, "Ja, bitte.", german)).moved, ["Radiator"]);
    // The hot water is something else.
    const boiler = { name: "Boiler" };
    const { moved, questions } = await off(boiler, "Turn off the heating.");
    const asks = asked(questions, "The boiler is still on. Should I turn it off, too?");
    assert.deepEqual([moved, (await off(boiler, "Yes, please.", asks)).moved], [[], ["Boiler"]]);
    assert.deepEqual((await off(boiler, "Turn off the boiler.")).moved, ["Boiler"]);
  },
};
