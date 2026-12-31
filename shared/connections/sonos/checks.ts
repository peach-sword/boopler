import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createToolHub } from "../../tool-hub.ts";
import { abilitiesOf } from "../../v3-words.ts";
import { openConnections, type Connections } from "../connections.ts";
import { withConnections } from "../hub.ts";
import { startSonos, type MadeUpSonos } from "./stand-in.ts";

// Sonos, against a made-up one on this computer. It's a part of `connections-check`.
const day = 24 * 60 * 60_000;
const boopler = "b-00000001";
const firstLook = "see_what_it_can_do";

type Opened = {
  readonly sonos: MadeUpSonos;
  readonly connections: Connections;
  readonly folder: string;
  readonly clock: { ahead: number };
  readonly network: { isDown: boolean };
  // As after a restart of the program.
  readonly again: () => Promise<Connections>;
};

const withSonos = async (run: (opened: Opened) => Promise<void>) => {
  const folder = await mkdtemp(join(tmpdir(), "boopler-sonos-"));
  const sonos = startSonos();
  const clock = { ahead: 0 };
  const network = { isDown: false };
  const logs: string[] = [];
  let keys: string | undefined;
  const all: Connections[] = [];
  const open = async () => {
    const connections = await openConnections({
      folder,
      backTo: "http://127.0.0.1:9000/connected",
      keyring: { read: async () => keys, write: async (value) => void (keys = value) },
      calendar: false,
      messages: false,
      addresses: { sonos: sonos.mcpAt },
      fetch: async (to, init) => {
        if (network.isDown) throw new TypeError("no network");
        return fetch(to, init);
      },
      now: () => Date.now() + clock.ahead,
      log: (event, fields) => logs.push(JSON.stringify({ event, ...fields })),
    });
    all.push(connections);
    return connections;
  };
  try {
    const again = async () => {
      await all.at(-1)!.close();
      return open();
    };
    await run({ sonos, connections: await open(), folder, clock, network, again });
    await Promise.all(all.map((one) => one.close()));
    // What Sonos's terms forbid: its tools in a file. And a key is only in the keyring.
    const file = await readFile(join(folder, "connections.json"), "utf8").catch(() => "");
    assert.doesNotMatch(file, /play_radio|group_id/);
    const shown = JSON.stringify([all.map((one) => [one.connections(), one.tools()]), logs, file]);
    for (const key of sonos.knownKeys()) assert.ok(!shown.includes(key), "a key somewhere else");
  } finally {
    await Promise.all(all.map((one) => one.close()));
    await sonos.stop();
    await rm(folder, { recursive: true, force: true });
  }
};

const until = async (isTrue: () => boolean, what: string) => {
  for (let tries = 0; !isTrue(); tries += 1) {
    assert.ok(tries < 500, what);
    await Bun.sleep(10);
  }
};
const click = (connections: Connections) => connections.act({ do: "connect", service: "sonos" });
const failure = (connections: Connections) => {
  const step = connections.connecting();
  return step?.step === "failed" ? step.why : step?.step;
};
/** Does what a person does in the browser. */
const allow = async (connections: Connections) => {
  const step = connections.connecting();
  assert.equal(step?.step, "sign-in", JSON.stringify(step));
  const page = await fetch((step as { url: string }).url);
  const link = (await page.text()).match(/<a href="([^"]+)">Allow</)?.[1];
  assert.ok(link, "Sonos doesn't ask");
  const back = await fetch(new URL(link, page.url), { redirect: "manual" });
  assert.equal(await connections.finish(back.headers.get("location")!), true);
  return connections.connections()[0]!;
};

/** A conversation begins. Its AI sees these tools, and uses them by their own names. */
const converse = async (connections: Connections) => {
  const hub = withConnections(
    await createToolHub({ workspaceRoots: [], connectors: [] }),
    connections,
  );
  const mine = () => hub.definitions("made-up", boopler).filter(({ server }) => server === "Sonos");
  const conversation = hub.openConversation({
    deviceId: boopler,
    conversationId: crypto.randomUUID(),
    route: "official",
    account: "made-up",
    currentAccount: () => "made-up",
  });
  return {
    offered: () => mine().map(({ name }) => name.replace("mcp__sonos__", "")),
    /** What the voice hears that he can do. */
    words: () => abilitiesOf(mine()),
    use: async (name: string, args: Readonly<Record<string, unknown>> = {}) => {
      const { signal } = new AbortController();
      const answer = await conversation.call({ name: `mcp__sonos__${name}`, args }, signal);
      return { isDone: answer.kind === "done", text: answer.speak };
    },
  };
};

export const sonosChecks: Readonly<Record<string, () => Promise<void>>> = {
  "somebody clicks Sonos, signs in there, and he plays music": () =>
    withSonos(async ({ connections, sonos }) => {
      assert.ok(connections.available().includes("sonos"));
      await click(connections);
      const { searchParams: asked } = new URL((connections.connecting() as { url: string }).url);
      assert.deepEqual(
        [asked.get("resource"), asked.get("scope")],
        [sonos.mcpAt, "playback-control-all partner-content:read"],
      );
      const its = await allow(connections);
      assert.deepEqual(
        [its.name, its.service, its.status, its.can.length],
        ["Sonos", "sonos", "ready", 34],
      );
      const { use } = await converse(connections);
      const { text } = await use("get_households_and_groups_and_players");
      const [{ groups }] = JSON.parse(text) as [{ groups: { groupId: string }[] }];
      const group_id = groups[0]!.groupId;
      assert.equal((await use("play_radio", { group_id, radio_name: "SRF 3" })).isDone, true);
      assert.deepEqual(
        [sonos.groups[0]!.source?.name, sonos.groups[0]!.isPlaying],
        ["SRF 3", true],
      );
      // An hour later, he gets a new key by himself.
      sonos.endKeys();
      assert.equal((await use("pause", { group_id })).isDone, true);
      assert.equal(sonos.groups[0]!.isPlaying, false);
      assert.match((await use("pause", { group_id: "RINCON_1:2" })).text, /No group has the ID/);
    }),

  "he asks Sonos for its tools in every conversation, and does nothing from an older list": () =>
    withSonos(async ({ connections, sonos }) => {
      await click(connections);
      await allow(connections);
      const group_id = sonos.groups[0]!.groupId;
      sonos.seen.length = 0;
      for (const which of ["one conversation", "another one right after it"]) {
        const { use } = await converse(connections);
        assert.equal((await use("get_group_volume", { group_id })).isDone, true, which);
        assert.deepEqual(sonos.seen.splice(0), ["list", "get_group_volume"], which);
      }

      // Now Sonos has changed two of them, and the AI is faster than the new list.
      sonos.now.tools = sonos.now.tools.map((one) => {
        if (one.name === "pause") return { ...one, name: "stop_playback" };
        if (one.name !== "set_group_volume") return one;
        return { ...one, description: "Sets how loud a group is, from 0 to 10." };
      });
      sonos.now.listMs = 200;
      const { offered, use } = await converse(connections);
      assert.ok(offered().includes("pause"), "the AI still sees the last list");
      const [gone, different, same] = await Promise.all([
        use("pause", { group_id }),
        use("set_group_volume", { group_id, volume: 60 }),
        use("get_group_volume", { group_id }),
      ]);
      for (const { isDone, text } of [gone, different]) {
        assert.equal(isDone, false);
        assert.match(text, /Nothing has happened yet, because your tools for Sonos are new/);
      }
      assert.equal(same.text, '{"volume":20,"muted":false}');
      assert.deepEqual(
        sonos.seen,
        ["list", "get_group_volume"],
        "nothing went out before the list",
      );
      assert.deepEqual(
        ["pause", "stop_playback"].map((one) => offered().includes(one)),
        [false, true],
      );
      assert.equal((await use("set_group_volume", { group_id, volume: 6 })).isDone, true);
    }),

  "without a list from Sonos, the AI finds out why, and the voice hears the same as ever": () =>
    withSonos(async ({ again, connections, network, sonos }) => {
      await click(connections);
      const { id } = await allow(connections);
      const before = (await converse(connections)).words();
      assert.match(before, /right now: Use Sonos \(play and stop music and radio on the speakers/);
      assert.doesNotMatch(before, /get_now_playing|play_radio/);

      // The computer starts without a network.
      network.isDown = true;
      let its = await again();
      let { offered, use, words } = await converse(its);
      assert.deepEqual([offered(), words()], [[firstLook], before]);
      assert.match((await use(firstLook)).text, /Sonos can't be reached right now/);
      assert.equal(its.connections()[0]!.status, "unreachable");
      network.isDown = false;
      assert.match((await use(firstLook)).text, /your tools for Sonos are new/);
      assert.deepEqual([offered().length, words()], [34, before]);
      assert.equal(its.connections()[0]!.status, "ready");
      assert.match(
        (await use(firstLook)).text,
        /your tools for Sonos are new/,
        "also a moment later",
      );

      // Somebody has taken it away at Sonos, and he only notices after a restart.
      sonos.now.renews = false;
      sonos.endKeys();
      its = await again();
      ({ offered, use, words } = await converse(its));
      assert.match((await use(firstLook)).text, /Sonos wants a new sign-in/);
      assert.deepEqual([offered(), words()], [[firstLook], before]);
      const { address, status } = its.connections()[0]!;
      assert.equal(status, "signed-out");
      sonos.now.renews = true;
      await its.act({ do: "connect", service: "sonos", address });
      const now = await allow(its);
      assert.deepEqual([now.id, now.status, offered().length], [id, "ready", 34]);

      await its.act({ do: "change-connection", id, mayOnlyRead: true });
      assert.ok(offered().every((one) => one.startsWith("get_")));
      assert.match(words(), /Use Sonos \(tell what's playing on the speakers at home/);
    }),

  "once Sonos ends this, its row goes, and whoever uses it can take it off": () =>
    withSonos(async ({ clock, connections, sonos }) => {
      const hasRow = () => connections.available().includes("sonos");
      sonos.now.status = 503;
      await click(connections);
      assert.deepEqual([failure(connections), hasRow()], ["not-mcp", true], "a bad moment");
      sonos.now.status = 404;
      await click(connections);
      assert.deepEqual([failure(connections), hasRow()], ["withdrawn", false]);
      clock.ahead = day + 60_000;
      assert.equal(hasRow(), true, "the next day, somebody can try again");

      // Every key is too old right away, so he asks for a new one before each request.
      sonos.now.status = undefined;
      sonos.now.keySeconds = 10;
      await click(connections);
      const { id } = await allow(connections);
      const group_id = sonos.groups[0]!.groupId;
      sonos.now.status = 410;
      const later = await converse(connections);
      assert.match(
        (await later.use("pause", { group_id })).text,
        /Sonos has stopped letting AIs in for good/,
      );
      const [its] = connections.connections();
      assert.deepEqual([its!.status, its!.isWithdrawn, hasRow()], ["unreachable", true, false]);

      // They have only made a mistake.
      sonos.now.status = undefined;
      assert.equal((await (await converse(connections)).use("pause", { group_id })).isDone, true);
      const [now] = connections.connections();
      assert.deepEqual([now!.status, now!.isWithdrawn, hasRow()], ["ready", undefined, true]);

      // First somebody takes it away there, and then Sonos ends it. A new sign-in wouldn't help any more.
      sonos.now.renews = false;
      sonos.endKeys();
      await converse(connections);
      await until(() => connections.connections()[0]!.status === "signed-out", "he notices");
      assert.equal(connections.connections()[0]!.isWithdrawn, undefined);
      sonos.now.status = 410;
      const last = await converse(connections);
      assert.match((await last.use("pause", { group_id })).text, /has stopped letting AIs in/);
      assert.equal(connections.connections()[0]!.isWithdrawn, true);
      await connections.act({ do: "disconnect", id });
      assert.deepEqual([connections.connections(), hasRow()], [[], false]);
    }),
};
