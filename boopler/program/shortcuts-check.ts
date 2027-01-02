import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { startShellys } from "../../shared/connections/devices/shelly/stand-in.ts";
import { startStandIn } from "../../shared/connections/stand-in.ts";
import { hostClock } from "../../shared/clock.ts";
import { addDevice, changeDevices, checkProfileDir, newCredential } from "../../shared/pairing.ts";
import { createPresses, type Press } from "../../shared/press.ts";
import { openDesktopClient } from "../../shared/v3-desktop-client.ts";
import type { Choice, PressThing, Shortcut, Shortcuts } from "../app/state.ts";
import { createToolHub } from "../../shared/tool-hub.ts";
import { openProgram, type Program } from "./program.ts";
import { inWords, shortcutTool, withShortcuts } from "./shortcut-tool.ts";

/*
 * The whole way from a finger to a lamp: the software itself with its encrypted connection, a made-up Home Assistant, and two Booplers
 * that press like the test app.
 */
const folder = await mkdtemp(join(process.env.TMPDIR ?? tmpdir(), "boopler-shortcuts-check-"));
const home = startStandIn("home");
const shellys = await startShellys();
home.things.push(
  { names: "Blind, Rollladen", area: "Living room", domain: "cover", kind: "blind", state: "open" },
  { names: "Garage", domain: "cover", kind: "garage", state: "closed" },
  { names: "Front door", domain: "lock", state: "locked" },
  { names: "Freezer", domain: "switch", state: "on" },
  { names: "Heating", domain: "climate", state: "heat" },
  { names: "Gate opener", domain: "switch", state: "off" },
  { names: "Coffee machine", area: "Kitchen", domain: "switch", state: "off" },
  { names: "Dinner", domain: "scene", state: "", holds: ["light.ceiling_lamp"] },
  { names: "Arriving", domain: "scene", state: "", holds: ["cover.garage"] },
  { names: "From an app", domain: "scene", state: "", maker: "tuya" },
);
home.scripts.push(
  {
    id: "movie_night",
    alias: "Filmabend für alle",
    sequence: [{ action: "light.turn_off", target: { entity_id: "light.ceiling_lamp" } }],
  },
  {
    id: "come_home",
    alias: "Come home",
    sequence: [{ action: "cover.open_cover", target: { entity_id: "cover.garage" } }],
  },
);

const logs: { event: string; fields: Record<string, unknown> }[] = [];
/** Not every computer has a keyring, and nobody wants made-up keys in theirs. */
let keys: string | undefined;
const keyring = {
  read: async () => keys,
  async write(all: string | undefined) {
    keys = all;
  },
};
const open = (port = 0) =>
  openProgram({
    profileDir: folder,
    port,
    isLocal: true,
    backTo: "http://127.0.0.1:9000/connected",
    keyring,
    shellys: { madeUp: shellys, searchAgainMs: 0, searchMs: 150 },
    log: (event, fields) => logs.push({ event, fields }),
  });
const paths = await checkProfileDir(folder);
const tokens = new Map<string, string>();
for (const name of ["Kitchen", "Office"]) {
  let token = newCredential();
  await changeDevices(paths, (devices) =>
    addDevice(devices, name, token, new Date().toISOString()),
  );
  tokens.set(name, token);
}
let program: Program = await open();
const idOf = (room: string) => program.state().booplers.find((one) => one.room === room)!.id;
const [kitchen, office] = [idOf("kitchen"), idOf("office")];

/** One of them, with a finger on his button. */
async function boopler(name: string) {
  let inUse: readonly Press[] = [];
  let results: string[] = [];
  let sounds: string[] = [];
  let client = openDesktopClient({
    companion: {
      url: `https://127.0.0.1:${program.port()}`,
      token: tokens.get(name)!,
      ca: await Bun.file(paths.ca).text(),
    },
    captions: true,
    onSettings: ({ shortcuts = inUse }) => (inUse = shortcuts),
    onPressed: (result) => results.push(result),
    onSound: (kind) => sounds.push(kind),
    onCaption: (role, text) => said.push(`${role}: ${text}`),
  });
  let said: string[] = [];
  let finger = createPresses({ clock: hostClock, inUse: () => inUse, talks: client });
  client.connect();
  await client.until(client.isConnected, 3_000);
  let down = async (ms: number) => {
    finger.down();
    await Bun.sleep(ms);
    finger.up();
  };
  return {
    client,
    results,
    said,
    sounds,
    inUse: () => inUse,
    async press(press: Press) {
      let before = results.length;
      if (press === "held") await down(1_200);
      for (
        let count = press === "twice" ? 2 : press === "three-times" ? 3 : 0;
        count > 0;
        count -= 1
      ) {
        await down(60);
        if (count > 1) await Bun.sleep(160);
      }
      await client.until(() => results.length > before, 5_000);
      // Whatever follows right away would still belong to this one.
      await Bun.sleep(450);
      return results.at(-1);
    },
    async pressOnce() {
      await down(60);
    },
  };
}

/** What his picture on the page does about a press, one after the other. */
const seenOnPage = async (press: () => Promise<unknown>) => {
  let all: unknown[] = [];
  let stop = program.watch(() => {
    let { pressed } = program.state().booplers.find(({ id }) => id === office)!;
    if (all.at(-1) !== pressed) all.push(pressed);
  });
  await press();
  await Bun.sleep(1_100);
  stop();
  return all;
};

const lamp = (name: string) => home.lamps.find((one) => one.name === name)!;
const thing = (name: string) => home.things.find((one) => one.names.startsWith(name))!;
let choices: Choice[] = [];
const choose = (name: string, to: PressThing["to"] = "on"): PressThing => {
  let its = choices.find((one) => one.name === name);
  assert.ok(its, `${name} isn't there`);
  return { ...its, to };
};
const put = (id: string, press: Press, shortcut: Shortcut | null) =>
  program.do({ do: "set-shortcut", id, press, shortcut });

const checks: Readonly<Record<string, () => Promise<void>>> = {
  "Home Assistant gets connected, and only harmless things are in the list": async () => {
    await program.do({ do: "connect", service: "home-assistant", address: home.address });
    let step: ReturnType<Program["state"]>["connecting"] = null;
    for (let tries = 0; tries < 100 && step?.step !== "sign-in"; tries += 1) {
      await Bun.sleep(20);
      step = program.state().connecting;
    }
    assert.equal(step?.step, "sign-in");
    let page = await fetch((step as { url: string }).url);
    let [, yes] = /<a href="([^"]+)">Allow</.exec(await page.text())!;
    let back = await fetch(new URL(yes!, page.url), { redirect: "manual" });
    assert.ok(await program.finishConnecting(back.headers.get("location")!));
    let answer = await program.do({ do: "find-choices", id: kitchen });
    assert.ok(answer.ok);
    choices = answer.choices!;
    assert.deepEqual(
      choices.map(({ kind, name, room }) => [kind, name, room ?? ""].join("|")).toSorted(),
      [
        "blinds|Blind|Living room",
        "device|Coffee machine|Kitchen",
        "light|Bedside lamp|Bedroom",
        "light|Ceiling lamp|Living room",
        "light|Kitchen lamp|Kitchen",
        "light|Reading lamp|Living room",
        "list|Shopping List|",
        "scene|Arriving|",
        "scene|Come home|",
        "scene|Dinner|",
        "scene|Filmabend für alle|",
        "scene|From an app|",
      ],
    );
  },
  "a scene that moves a door, or that nobody can look into, isn't for a press": async () => {
    let look = (name: string) =>
      program.do({ do: "look-into", id: kitchen, choice: choose(name).id });
    for (let name of ["Dinner", "Filmabend für alle", "Kitchen lamp"])
      assert.deepEqual(await look(name), { ok: true }, name);
    // From "relaxed" on, he starts all of them by voice, but a cushion can press, too.
    let scene = { do: "home", things: [choose("Come home"), choose("Arriving")] } as const;
    await put(kitchen, "held", { do: "home", things: [...scene.things] });
    for (let howCareful of ["relaxed", "without-asking", "careful"] as const) {
      await program.do({ do: "set", settings: { howCareful } });
      for (let name of ["Arriving", "Come home"])
        assert.deepEqual(await look(name), { ok: false, why: "shortcut-door" }, name);
      assert.deepEqual(await look("From an app"), { ok: false, why: "shortcut-unseen" });
      let answer = await program.do({ do: "try-shortcut", id: kitchen, press: "held" });
      assert.deepEqual(answer.ok ? [] : answer.problems?.map(({ why }) => why), ["door", "door"]);
    }
    assert.deepEqual([home.seen.scripts, thing("Garage").state], [[], "closed"], "he only looks");
    await put(kitchen, "held", null);
  },
  "both have shortcuts of their own, and hear only which ones": async () => {
    let things = [
      choose("Ceiling lamp", "off"),
      choose("Reading lamp", "off"),
      choose("Blind", "off"),
    ];
    assert.ok((await put(kitchen, "twice", { do: "home", things })).ok);
    let over = [choose("Ceiling lamp", "over"), choose("Reading lamp", "over")];
    assert.ok((await put(office, "twice", { do: "home", things: over })).ok);
    let list = choose("Shopping List");
    assert.ok((await put(office, "held", { do: "add", list, item: " Coffee  beans " })).ok);
    let [one, other] = [await boopler("Kitchen"), await boopler("Office")];
    await one.client.until(() => one.inUse().length > 0 && other.inUse().length > 0, 2_000);
    assert.deepEqual([one.inUse(), other.inUse()], [["twice"], ["twice", "held"]]);

    lamp("Ceiling lamp").isOn = true;
    assert.equal(await one.press("twice"), "done");
    assert.deepEqual(
      [lamp("Ceiling lamp").isOn, lamp("Reading lamp").isOn, thing("Blind").state],
      [false, false, "closed"],
    );
    assert.equal(await other.press("twice"), "done");
    assert.deepEqual([lamp("Ceiling lamp").isOn, lamp("Reading lamp").isOn], [true, true]);
    // With only one of them on, all go off.
    lamp("Reading lamp").isOn = false;
    assert.equal(await other.press("twice"), "done");
    assert.deepEqual([lamp("Ceiling lamp").isOn, lamp("Reading lamp").isOn], [false, false]);
    assert.equal(await other.press("held"), "done");
    assert.deepEqual(home.list.items, ["Coffee beans"]);
    // Nothing is on that one for him.
    assert.equal(thing("Blind").state, "closed");
    assert.deepEqual([one.sounds, other.sounds], [[], []], "nobody wakes up");
    assert.ok(program.state().booplers.every(({ light }) => light === "off"));
    assert.equal(program.state().said.length, 0, "no conversation");
    one.client.dispose();
    other.client.dispose();
  },
  "what the first press of several begins never costs anything": async () => {
    await Bun.sleep(500);
    let { cost } = program.state().runsOn;
    let file = (await Bun.file(join(folder, "usage.json")).json()) as { entries: unknown[] };
    assert.deepEqual([cost.dollars, cost.isMore, file.entries], [0, false, []]);
  },
  "two presses right after each other are two, also if the home is slow": async () => {
    let one = await boopler("Office");
    await one.client.until(() => one.inUse().length > 0, 2_000);
    home.now.waitMs = 300;
    let before = lamp("Ceiling lamp").isOn;
    let [a, b] = await Promise.all([
      program.do({ do: "try-shortcut", id: office, press: "twice" }),
      program.do({ do: "try-shortcut", id: office, press: "twice" }),
    ]);
    home.now.waitMs = 0;
    assert.ok(a.ok && b.ok);
    assert.equal(lamp("Ceiling lamp").isOn, before);
    one.client.dispose();
  },
  "the picture on the page counts along, turns, and says what came of it": async () => {
    let one = await boopler("Office");
    await one.client.until(() => one.inUse().length > 0, 2_000);
    home.now.waitMs = 500;
    assert.deepEqual(await seenOnPage(() => one.press("twice")), [1, 2, "runs", "done", undefined]);
    home.now.waitMs = 0;
    assert.deepEqual(await seenOnPage(() => one.press("held")), ["hold", "done", undefined]);
    assert.deepEqual(await seenOnPage(one.pressOnce), [1, undefined]);
    await one.pressOnce();
    await Bun.sleep(700);
    one.client.dispose();
  },
  "what isn't there any more fails, and the rest still happens": async () => {
    lamp("Ceiling lamp").isOn = true;
    let gone = {
      id: choose("Kitchen lamp").id.replace("Kitchen lamp", "Old lamp"),
      name: "Old lamp",
    };
    let things: PressThing[] = [
      { ...gone, kind: "light", to: "on" },
      choose("Ceiling lamp", "off"),
    ];
    await put(kitchen, "three-times", { do: "home", things });
    assert.deepEqual(await program.do({ do: "try-shortcut", id: kitchen, press: "three-times" }), {
      ok: false,
      why: "shortcut-failed",
      problems: [{ name: "Old lamp", why: "gone" }],
    });
    assert.equal(lamp("Ceiling lamp").isOn, false);
  },
  "nobody gets a door onto a press by writing to the program, at no level": async () => {
    for (let howCareful of ["careful", "relaxed", "without-asking"] as const) {
      await program.do({ do: "set", settings: { howCareful } });
      for (let [name, domain] of [
        ["Garage", "cover"],
        ["Front door", "lock"],
        ["Gate opener", "switch"],
        ["Freezer", "switch"],
        ["Heating", "climate"],
      ]) {
        let [service] = choices[0]!.id.split("|");
        let id = `${service}|${domain}||${name}`;
        let things: PressThing[] = [{ id, name: name!, kind: "device", to: "off" }];
        await put(kitchen, "held", { do: "home", things });
        let answer = await program.do({ do: "try-shortcut", id: kitchen, press: "held" });
        assert.equal(answer.ok, false, `${name} at ${howCareful}`);
      }
    }
    await program.do({ do: "set", settings: { howCareful: "careful" } });
    await put(kitchen, "held", null);
    let states = ["Garage", "Front door", "Gate opener", "Freezer", "Heating"].map(
      (name) => thing(name).state,
    );
    assert.deepEqual(states, ["closed", "locked", "off", "on", "heat"]);
  },
  "a press in the middle of a talk ends it, and does nothing else": async () => {
    let one = await boopler("Kitchen");
    await one.client.until(() => one.inUse().length > 0, 2_000);
    lamp("Ceiling lamp").isOn = true;
    await one.pressOnce();
    assert.ok(await one.client.until(() => one.client.view().light === "listening", 5_000));
    await one.pressOnce();
    await Bun.sleep(160);
    await one.pressOnce();
    await Bun.sleep(700);
    assert.deepEqual([one.client.view().light, one.results], ["off", []]);
    assert.equal(lamp("Ceiling lamp").isOn, true);
    one.client.dispose();
  },
  "a sentence of one's own opens a talk that begins with it": async () => {
    let says = "  Will it   rain today?\r\n\r\n\r\n\r\nAsk me where.  ";
    await put(kitchen, "held", { do: "ask", says });
    assert.deepEqual(
      program.state().booplers.find(({ id }) => id === kitchen)!.shortcuts.held,
      { do: "ask", says: "Will it rain today?\n\nAsk me where." },
      "a prompt keeps its lines",
    );
    let one = await boopler("Kitchen");
    await one.client.until(() => one.inUse().includes("held"), 2_000);
    void one.press("held");
    assert.ok(await one.client.until(() => one.client.view().light === "listening", 6_000));
    assert.ok(
      await one.client.until(() => one.said.join("").includes("Will it rain today?"), 3_000),
    );
    one.client.tap();
    await one.client.until(() => !one.client.busy(), 2_000);
    one.client.dispose();
  },
  "everything is still there after a restart, and nothing of it runs again": async () => {
    home.seen.orders.length = 0;
    let port = program.port();
    await program.close();
    let one: Awaited<ReturnType<typeof boopler>>;
    program = await open(port);
    one = await boopler("Kitchen");
    await one.client.until(() => one.inUse().length > 0, 2_000);
    assert.deepEqual(one.inUse(), ["twice", "three-times", "held"]);
    assert.deepEqual(home.seen.orders, []);
    lamp("Ceiling lamp").isOn = true;
    assert.equal(await one.press("twice"), "done");
    assert.equal(lamp("Ceiling lamp").isOn, false);
    // Somebody takes it off again while he's connected.
    await put(kitchen, "twice", null);
    await one.client.until(() => !one.inUse().includes("twice"), 2_000);
    assert.deepEqual(one.inUse(), ["three-times", "held"]);

    // Without the software, he fails, and it doesn't happen later.
    await program.close();
    assert.equal(await one.press("three-times"), "failed");
    home.seen.orders.length = 0;
    program = await open(port);
    await Bun.sleep(500);
    assert.deepEqual(home.seen.orders, []);
    one.client.dispose();
  },
  "Shellys go onto a press as well, and what he may not switch by voice doesn't": async () => {
    await program.do({ do: "connect", service: "shelly" });
    let all: Choice[] = [];
    for (let tries = 0; tries < 60 && all.length === 0; tries += 1) {
      await Bun.sleep(50);
      let answer = await program.do({ do: "find-choices", id: kitchen });
      all = (answer.ok && answer.choices?.filter(({ id }) => id.startsWith("device|"))) || [];
    }
    const names = async () => {
      let answer = await program.do({ do: "find-choices", id: kitchen });
      assert.ok(answer.ok);
      all = answer.choices!.filter(({ id }) => id.startsWith("device|"));
      return all.map(({ name }) => name);
    };
    let lamps = ["Kitchen ceiling", "Office lamp", "Reading lamp", "TV strip"];
    assert.deepEqual(await names(), lamps);
    // From "relaxed" on, he may move the blinds and use the plugs by voice, so they can be on a press. The aquarium and the garage never are.
    let its = program.state().connections.find((one) => one.service === "shelly")!;
    for (let { id: item, name } of its.items!)
      if (name === "Aquarium" || name === "Garage")
        await program.do({ do: "change-item", id: its.id, item, isUsed: true });
    await program.do({ do: "set", settings: { howCareful: "relaxed" } });
    let more = await names();
    for (let name of [...lamps, "Bedroom blinds", "Printer"]) assert.ok(more.includes(name), name);
    for (let name of ["Aquarium", "Garage", "Shelly 9718"]) assert.ok(!more.includes(name), name);

    const isOn = (name: string) =>
      program
        .state()
        .connections.find((one) => one.service === "shelly")!
        .items!.find((one) => one.name === name)!.isOn === true;
    let things = ["Office lamp", "Reading lamp", "Bedroom blinds"].map((name): PressThing => ({
      ...all.find((one) => one.name === name)!,
      to: name === "Bedroom blinds" ? "off" : "over",
    }));
    await put(kitchen, "held", { do: "home", things });
    let isAnyOn = isOn("Office lamp") || isOn("Reading lamp");
    for (let count = 0; count < 2; count += 1) {
      assert.deepEqual(await program.do({ do: "try-shortcut", id: kitchen, press: "held" }), {
        ok: true,
      });
      isAnyOn = !isAnyOn;
      await program.do({ do: "look-at-items", id: its.id });
      await Bun.sleep(300);
      assert.deepEqual([isOn("Office lamp"), isOn("Reading lamp")], [isAnyOn, isAnyOn]);
    }
    await program.do({ do: "set", settings: { howCareful: "careful" } });
    await put(kitchen, "held", null);
  },
  "by voice, he only saves it, asks before he replaces one, and a yes counts once": async () => {
    let saved: Shortcuts = {};
    let hub = withShortcuts(await createToolHub({ workspaceRoots: [], connectors: [] }), {
      now: () => saved,
      async find(_, names) {
        return {
          all: choices,
          found: names.map((name) => choices.filter((one) => one.name === name)),
        };
      },
      async lookInto(_, choice) {
        let answer = await program.do({ do: "look-into", id: kitchen, choice });
        return answer;
      },
      save(_, press, shortcut) {
        saved = { ...saved, [press]: shortcut };
        return true;
      },
    });
    let conversation = hub.openConversation({
      deviceId: kitchen,
      conversationId: crypto.randomUUID(),
      route: "official",
      account: "made-up",
      currentAccount: () => "made-up",
    });
    let say = (
      work: string,
      args: Record<string, unknown>,
      answers: string[] = [],
      isPress = false,
    ) =>
      conversation.call(
        {
          name: shortcutTool,
          args: { when: "with each press from now on", press: "twice", ...args },
          work,
          answers,
          isPress,
        },
        new AbortController().signal,
      );
    let isOn = lamp("Ceiling lamp").isOn;
    let onTwice = () => saved.twice && inWords(saved.twice);
    let ceiling = { home: [{ name: "Ceiling lamp", to: "off" }] };
    let reading = { home: [{ name: "Reading lamp", to: "on or off" }] };
    assert.equal((await say("1", ceiling)).kind, "done");
    assert.equal(onTwice(), '"Ceiling lamp" off');
    // His AI can't say yes by itself, and neither can words that came before anybody has heard the question.
    for (let args of [reading, { ...reading, theirAnswer: "yes" }]) {
      let answer = await say("2", args);
      assert.deepEqual([answer.kind, answer.wantsYes], ["blocked", true]);
    }
    await say("3", { ...reading, theirAnswer: "yes" });
    await say("4", { ...reading, theirAnswer: "unclear" }, ["2"]);
    await say("5", { ...reading, when: "right now" }, ["4"]);
    assert.equal(onTwice(), '"Ceiling lamp" off');
    assert.equal((await say("6", { ...reading, theirAnswer: "yes" }, ["4"])).kind, "done");
    assert.equal(onTwice(), '"Reading lamp" on or off');
    assert.equal((await say("7", { ...ceiling, theirAnswer: "yes" }, ["4"])).kind, "blocked");
    for (let args of [
      { press: "once", ...ceiling },
      { press: "held", home: [{ name: "Front door", to: "off" }] },
      { press: "long press", home: [{ name: "Front door", to: "off" }] },
      { press: "long press", home: [{ name: "Come home", to: "on" }] },
      {
        press: "long press",
        what: "a door, a lock, heating, an oven or a washing machine",
        ask: "x",
      },
    ])
      assert.equal((await say("8", args)).kind, "blocked", JSON.stringify(args));
    assert.equal((await say("9", { press: "long press", ...ceiling }, [], true)).kind, "blocked");
    assert.deepEqual(Object.keys(saved), ["twice"]);
    await say("10", { what: "nothing any more" });
    assert.equal(saved.twice, undefined);
    assert.equal(lamp("Ceiling lamp").isOn, isOn, "nothing has moved");
  },
  "a strange file or a strange page can't put anything else on a press": async () => {
    for (let strange of [
      { do: "ask", says: "  " },
      { do: "home", things: [] },
      { do: "home", things: [{ id: "x", name: "y", kind: "lock", to: "off" }] },
      { do: "add", list: { id: 1, name: "x" }, item: "y" },
      { do: "open" },
      "twice",
    ])
      assert.deepEqual(await put(kitchen, "twice", strange as unknown as Shortcut), {
        ok: false,
        why: "failed",
      });
    assert.equal((await put(kitchen, "once" as Press, { do: "ask", says: "Hi" })).ok, false);
  },
};

let failed = 0;
const [only] = Bun.argv.slice(2);
for (let [name, run] of Object.entries(checks)) {
  if (only && !name.includes(only) && !name.startsWith("Home Assistant gets")) continue;
  try {
    await run();
    console.log(`PASS  ${name}`);
  } catch (error) {
    failed += 1;
    console.log(`FAIL  ${name}\n${error instanceof Error ? error.stack : error}`);
  }
}
await program.close();
await home.stop();
shellys.stop();
await rm(folder, { recursive: true, force: true });
console.log(failed ? `${failed} failed` : "All shortcut checks passed");
process.exit(failed ? 1 : 0);
