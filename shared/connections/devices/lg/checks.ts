import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { openConnections, type Connections } from "../../connections.ts";
import type { Connecting } from "../../types.ts";
import { startTv, type MadeUpTv } from "./stand-in.ts";

// LG's TVs, against a made-up one on this computer. It's a part of `connections-check`.
const look = "mcp__devices__look_at_devices";
const change = "mcp__devices__change_devices";
const shows = ["HDMI 1", "PlayStation", "Netflix", "YouTube", "Live TV", "SRF 1 HD", "3sat"];

type Opened = {
  readonly tv: MadeUpTv;
  // Only when a check wants one.
  readonly other: MadeUpTv | undefined;
  readonly connections: Connections;
  // What the page has shown, one step after the other.
  readonly steps: Connecting[];
  readonly said: readonly string[];
  readonly logs: readonly string[];
  readonly folder: string;
  // As after a restart of the program.
  readonly again: () => Promise<Connections>;
};
type Said = {
  readonly devices?: readonly Readonly<Record<string, unknown>>[];
  readonly done?: readonly string[];
  readonly problems?: readonly { readonly problem: string }[];
};

const withTv = async (run: (opened: Opened) => Promise<void>, otherName?: string) => {
  const said: string[] = [];
  const logs: string[] = [];
  const steps: Connecting[] = [];
  const folder = await mkdtemp(join(tmpdir(), "boopler-tv-"));
  const tv = await startTv({ log: (what) => said.push(what) });
  const other = otherName ? await startTv({ number: 2, name: otherName }) : undefined;
  const all: Connections[] = [];
  const open = async () => {
    const connections = await openConnections({
      folder,
      backTo: "http://127.0.0.1:9000/connected",
      keyring: { read: async () => undefined, write: async () => undefined },
      calendar: false,
      messages: false,
      // With a lot to do, this computer can take a second or two for one look.
      tvs: { madeUp: [tv, ...(other ? [other] : [])], wakeMs: 4_000, searchAgainMs: 0 },
      onChange: () => {
        const step = all.at(-1)?.connecting();
        if (step && step !== steps.at(-1)) steps.push(step);
      },
      log: (event, fields) => logs.push(JSON.stringify({ event, ...fields })),
    });
    all.push(connections);
    return connections;
  };
  const connections = await open();
  try {
    await run({
      tv,
      other,
      connections,
      steps,
      said,
      logs,
      folder,
      again: async () => {
        await all.at(-1)!.close();
        return open();
      },
    });
  } finally {
    await Promise.all(all.map((one) => one.close()));
    tv.stop();
    other?.stop();
    await rm(folder, { recursive: true, force: true });
  }
};

const add = (connections: Connections, address?: string) =>
  connections.act({ do: "connect", service: "lg-tv", ...(address ? { address } : {}) });
const failure = (connections: Connections) => {
  const step = connections.connecting();
  return step?.step === "failed" ? step.why : step?.step;
};
const call = async (connections: Connections, tool: string, args: object = {}): Promise<Said> => {
  const { signal } = new AbortController();
  const { text } = await connections.call(tool, { ...args }, { boopler: "b-00000001", signal });
  return text.startsWith("{") ? (JSON.parse(text) as Said) : { problems: [{ problem: text }] };
};
const tell = (connections: Connections, args: object) =>
  call(connections, change, { devices: ["TV"], ...args });
const seen = async (connections: Connections) => (await call(connections, look)).devices![0]!;
const problemOf = ({ problems = [] }: Said) => problems[0]?.problem ?? "";
const until = async (isTrue: () => boolean | Promise<boolean>, what: string) => {
  for (let tries = 0; !(await isTrue()); tries += 1) {
    assert.ok(tries < 1_000, what);
    await Bun.sleep(10);
  }
};

export const tvChecks: Readonly<Record<string, () => Promise<void>>> = {
  "somebody clicks LG TV, says yes on its screen, and he uses it": () =>
    withTv(async ({ connections, steps, tv }) => {
      assert.ok(connections.available().includes("lg-tv"));
      await add(connections);
      assert.equal(connections.connecting(), undefined);
      assert.deepEqual(
        steps.map((one) => [one.step, "to" in one && one.to]),
        [
          ["looking", "LG TV"],
          ["permission", "TV"],
        ],
      );
      const [its] = connections.connections();
      assert.deepEqual(
        { ...its, id: "", can: its!.can.map(({ name }) => name) },
        {
          id: "",
          name: "TV",
          service: "lg-tv",
          address: "lg:made-up-tv-1",
          kinds: ["tv"],
          isOn: true,
          mayOnlyRead: false,
          status: "ready",
          can: ["look", "change"],
        },
      );
      assert.deepEqual(await seen(connections), {
        name: "TV",
        kind: "tv",
        isOn: true,
        volume: 12,
        isMuted: false,
        shows: "HDMI 1",
        canShow: shows,
      });
      await tell(connections, { do: "louder" });
      assert.equal(tv.now.volume, 17);
      await tell(connections, { do: "quieter" });
      assert.equal(tv.now.volume, 12);
      await tell(connections, { volume: 30 });
      assert.equal(tv.now.volume, 30);
      await tell(connections, { do: "mute" });
      assert.equal(tv.now.isMuted, true);
      await tell(connections, { do: "unmute" });
      assert.equal(tv.now.isMuted, false);
      await tell(connections, { do: "pause" });
      assert.equal(tv.now.isPlaying, false);
      await tell(connections, { do: "resume" });
      assert.equal(tv.now.isPlaying, true);
      await tell(connections, { show: "netflix" });
      assert.equal(tv.now.app, "netflix");
      assert.equal((await seen(connections)).shows, "Netflix");
      await tell(connections, { show: "PlayStation" });
      assert.equal(tv.now.app, "com.webos.app.hdmi2");
      await tell(connections, { show: "SRF 1" });
      assert.deepEqual([tv.now.app, tv.now.channel], ["com.webos.app.livetv", "1_1"]);
      await tell(connections, { show: "Channel 2" });
      assert.equal(tv.now.channel, "1_2");
      await tell(connections, { show: "1" });
      assert.equal(tv.now.channel, "1_1");
    }),
  "he turns the TV off and on again, and says which setting that needs": () =>
    withTv(async ({ connections, tv }) => {
      await add(connections);
      assert.deepEqual((await tell(connections, { isOn: false })).done, ["TV"]);
      await until(() => !tv.now.isOn, "it goes off");
      assert.deepEqual(await seen(connections), {
        name: "TV",
        kind: "tv",
        isOn: false,
        canShow: shows,
      });
      assert.equal(connections.connections()[0]?.status, "ready", "a TV may be off");
      assert.equal(problemOf(await tell(connections, { do: "louder" })), "it's off");
      // Whoever wants to see something wants it on.
      assert.deepEqual((await tell(connections, { show: "YouTube" })).done, ["TV"]);
      assert.deepEqual([tv.now.isOn, tv.now.app], [true, "youtube.leanback.v4"]);
      tv.now.wakes = false;
      await tell(connections, { isOn: false });
      await until(() => !tv.now.isOn, "it goes off");
      assert.match(problemOf(await tell(connections, { isOn: true })), /Turn on via Wi-Fi/);
    }),
  "a firewall drops its answer, and he finds it anyway": () =>
    withTv(async ({ connections, tv }) => {
      tv.now.isHidden = true;
      await add(connections);
      assert.deepEqual(
        connections.connections().map(({ name, status }) => [name, status]),
        [["TV", "ready"]],
      );
    }),
  "with a loudspeaker of its own, the TV only gets louder and quieter": () =>
    withTv(async ({ connections, tv }) => {
      tv.now.hasOwnSpeaker = true;
      await add(connections);
      assert.equal((await seen(connections)).volume, undefined);
      assert.match(
        problemOf(await tell(connections, { volume: 20 })),
        /only gets louder or quieter/,
      );
      await tell(connections, { do: "louder" });
      assert.equal(tv.now.volume, 17);
    }),
  "no TV, a no, nobody there, or a change of mind": () =>
    withTv(async ({ connections, steps, tv }) => {
      tv.turnOff();
      await add(connections);
      assert.equal(failure(connections), "no-tv");
      tv.turnOn();
      tv.now.says = "no";
      await add(connections);
      assert.equal(failure(connections), "refused");
      tv.now.says = "nothing";
      steps.length = 0;
      const waiting = add(connections);
      await until(() => steps.at(-1)?.step === "permission", "the TV asks");
      await connections.act({ do: "stop-connecting" });
      await waiting;
      assert.deepEqual([connections.connecting(), connections.connections()], [undefined, []]);
    }),
  "nobody waits for a TV with a thousand channels": () =>
    withTv(async ({ connections, tv }) => {
      tv.now.listMs = 2_000;
      await add(connections);
      await tell(connections, { do: "louder" });
      assert.deepEqual([tv.now.volume, tv.now.lines], [17, 1]);
      assert.equal((await seen(connections)).canShow, undefined, "he hasn't waited");
      await until(async () => "canShow" in (await seen(connections)), "it tells its channels");
      assert.deepEqual((await seen(connections)).canShow, shows);
      // Without the lists, nobody could wake it up.
      await tell(connections, { isOn: false });
      assert.deepEqual((await tell(connections, { isOn: true })).done, ["TV"]);
    }),
  "with several TVs, somebody picks one, and the next time it's the other one": () =>
    withTv(async ({ connections, other, tv }) => {
      const names = () => connections.connections().map(({ name }) => name);
      await add(connections);
      const step = connections.connecting();
      assert.ok(step?.step === "choose");
      assert.deepEqual(step.from.map(({ name }) => name).toSorted(), [
        "TV OLED55C1",
        "TV UP75006LF",
      ]);
      await add(connections, step.from.find(({ name }) => name.includes("UP75006LF"))!.id);
      assert.deepEqual([names(), tv.now.keys.size, other!.now.keys.size], [["TV"], 0, 1]);
      await add(connections);
      assert.deepEqual([names(), tv.now.keys.size], [["TV", "TV 2"], 1]);
      await tell(connections, { isOn: false });
      await until(() => !other!.now.isOn, "it goes off");
      assert.equal(tv.now.isOn, true);
    }, "[LG] webOS TV UP75006LF"),
  "in standby, some still talk to him, and nothing turns them on by mistake": () =>
    withTv(async ({ connections, said, tv }) => {
      tv.now.isAlwaysReady = true;
      await add(connections);
      assert.deepEqual((await tell(connections, { isOn: false })).done, ["TV"]);
      assert.equal(tv.now.power.processing, "Request Active Standby");
      assert.equal((await seen(connections)).isOn, false);
      tv.now.power = { state: "Active Standby" };
      const offs = () => said.filter((what) => what.startsWith("system/turnOff")).length;
      assert.deepEqual((await tell(connections, { isOn: false })).done, ["TV"]);
      assert.deepEqual([offs(), tv.now.power.state], [1, "Active Standby"]);
      assert.deepEqual((await tell(connections, { isOn: true })).done, ["TV"]);
      assert.equal(tv.now.power.state, "Active");
      // Old ones have no word for that. They show nothing.
      Object.assign(tv.now, { isOld: true, app: "" });
      assert.deepEqual((await tell(connections, { isOn: false })).done, ["TV"]);
      assert.equal(offs(), 1);
      tv.turnOff();
      assert.match(problemOf(await tell(connections, { isOn: false })), /most likely off already/);
    }),
  "while it starts, it lets nobody in for a moment, and he waits for it": () =>
    withTv(async ({ connections, tv }) => {
      await add(connections);
      await tell(connections, { isOn: false });
      await until(() => !tv.now.isOn, "it goes off");
      tv.now.bootMs = 900;
      assert.deepEqual((await tell(connections, { show: "Netflix" })).done, ["TV"]);
      assert.deepEqual([tv.now.app, connections.connections()[0]?.status], ["netflix", "ready"]);
    }),
  "it falls asleep without a word, and he turns it on again": () =>
    withTv(async ({ connections, tv }) => {
      await add(connections);
      tv.turnOff({ isSilent: true });
      assert.equal((await seen(connections)).isOn, false);
      await until(() => tv.now.lines === 0, "he hangs up, so he only waits for that line once");
      assert.deepEqual(await tell(connections, { show: "Netflix" }), { done: ["TV"] });
      assert.deepEqual([tv.now.isOn, tv.now.app], [true, "netflix"]);
    }),
  "a TV that has forgotten him asks nobody by itself, and somebody allows it again": () =>
    withTv(async ({ again, connections, said, tv }) => {
      await add(connections);
      const [{ id } = { id: "" }] = connections.connections();
      await connections.act({ do: "change-connection", id, name: "Living room TV" });
      tv.now.keys.clear();
      tv.now.says = "nothing";
      let restarted = await again();
      const statusNow = () => restarted.connections()[0]?.status;
      const mute = () => call(restarted, change, { devices: ["Living room TV"], do: "mute" });
      const began = performance.now();
      assert.match(problemOf(await mute()), /allow it again/);
      assert.ok(performance.now() - began < 20_000, "he doesn't wait a minute for a yes");
      assert.equal(statusNow(), "signed-out");
      const { length } = said;
      assert.match(problemOf(await mute()), /allow it again/);
      assert.equal(said.length, length, "he doesn't even try it");
      restarted = await again();
      assert.equal(statusNow(), "signed-out", "also after a restart");
      tv.now.says = "yes";
      const [{ address } = { address: "" }] = restarted.connections();
      await add(restarted, address);
      const [its, ...others] = restarted.connections();
      assert.deepEqual(
        [its?.id, its?.name, its?.status, others.length],
        [id, "Living room TV", "ready", 0],
      );
      await mute();
      assert.equal(tv.now.isMuted, true);
    }),
  "another one at its address gets nothing, and a new certificate needs a new yes": () =>
    withTv(async ({ connections, said, tv }) => {
      await add(connections);
      await tell(connections, { do: "mute" });
      const heard = () => said.filter((what) => !/^it's (on|off)$/.test(what)).length;
      const before = heard();
      const { itself } = tv.now;
      tv.now.itself = "somebody-else";
      await tv.newCertificate();
      assert.equal(problemOf(await tell(connections, { do: "unmute" })), "it's off");
      assert.equal(heard(), before, "not even his key");
      assert.equal(connections.connections()[0]?.status, "ready");
      // Now it's the TV itself.
      tv.now.itself = itself;
      assert.match(problemOf(await tell(connections, { do: "unmute" })), /allow it again/);
      assert.equal(heard(), before);
      const [its] = connections.connections();
      assert.equal(its?.status, "signed-out");
      await add(connections, its!.address);
      await tell(connections, { do: "unmute" });
      assert.deepEqual([tv.now.isMuted, connections.connections()[0]?.status], [false, "ready"]);
    }),
  "after a restart he still may, and once it's off the list, nobody keeps the key": () =>
    withTv(async ({ again, connections, folder, logs, said, tv }) => {
      await add(connections);
      const [{ id } = { id: "" }] = connections.connections();
      await connections.act({ do: "change-connection", id, name: "Living room TV" });
      tv.now.changesKeys = true;
      await seen(await again());
      const restarted = await again();
      const asked = () => said.filter((what) => what === "somebody asks").length;
      const both = await Promise.all([seen(restarted), seen(restarted)]);
      assert.deepEqual(
        both.map(({ name }) => name),
        ["Living room TV", "Living room TV"],
      );
      assert.equal(tv.now.lines, 1, "two at the same time share a line");
      assert.equal(asked(), 1, "it doesn't ask again");
      // Somebody adds it once more. It asks, and everything else stays.
      await restarted.act({ do: "change-connection", id, mayOnlyRead: true });
      await add(restarted);
      const [its, ...others] = restarted.connections();
      assert.deepEqual(
        [its?.id, its?.name, its?.mayOnlyRead, others.length, asked()],
        [id, "Living room TV", true, 0, 2],
      );
      const file = Bun.file(join(folder, "tvs.json"));
      assert.ok(
        [...tv.now.keys].some((key) => key && JSON.stringify(logs).includes(key)) === false,
      );
      assert.match(await file.text(), new RegExp([...tv.now.keys].at(-1)!));
      await restarted.act({ do: "disconnect", id });
      assert.deepEqual([restarted.connections(), restarted.tools()], [[], []]);
      assert.deepEqual((await file.json()) as unknown, { version: 1, tvs: {} });
    }),
};
