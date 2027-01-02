import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { startStandIn } from "../../shared/connections/stand-in.ts";
import { addDevice, changeDevices, checkProfileDir, newCredential } from "../../shared/pairing.ts";
import type { Action } from "../app/state.ts";
import { readAction } from "./actions.ts";
import { openProgram } from "./program.ts";

/*
 * Anything can come in at `/act`. An unknown name for a service once ended the whole program, and a strange list of Booplers for a service stayed
 * and broke the page. So this breaks every field of every action, and then tries the worst ones on the software itself.
 */
const unhandled: unknown[] = [];
process.on("unhandledRejection", (error) => unhandled.push(error));

type Fields<One> = One extends Action ? Required<Omit<One, "do">> : never;
/** One that's right for each. The ones without fields are missing here. */
const right: { [Do in Action["do"]]?: Fields<Extract<Action, { do: Do }>> } = {
  "looks-like": { quarters: 2 },
  change: {
    id: "b-1",
    name: "Desk",
    room: "kitchen",
    color: "#112233",
    thinkingColor: "#445566",
  },
  place: { id: "b-1", spot: { x: 0.5, y: 0.5, zoom: 1 } },
  remove: { id: "b-1" },
  "find-choices": { id: "b-1" },
  "look-into": { id: "b-1", choice: "c" },
  "set-shortcut": { id: "b-1", press: "twice", shortcut: { do: "ask", says: "Hi" } },
  "try-shortcut": { id: "b-1", press: "held" },
  "close-farewell": { id: "b-1" },
  "forget-said": { id: "s-1" },
  connect: { service: "home-assistant", address: "http://127.0.0.1:1" },
  "show-code": { picture: "AAAA" },
  "change-connection": {
    id: "c-1",
    name: "Lamp",
    isOn: true,
    mayOnlyRead: false,
    mayOpenDoors: false,
    allowed: ["b-1"],
  },
  "change-item": { id: "c-1", item: "i", name: "Lamp", isUsed: true },
  "look-at-items": { id: "c-1" },
  disconnect: { id: "c-1" },
  "run-on": { ai: "practice" },
  "say-untrained": { account: "a" },
  "save-key": { ai: "openai", key: "k" },
  "remove-key": { ai: "openai" },
  "sign-in": { ai: "chatgpt", isOther: true },
  "use-local": { id: "m" },
  "find-models": { address: "http://127.0.0.1:1", key: "" },
  "use-other": { address: "http://127.0.0.1:1", model: "m" },
  "choose-voice": { of: "openai", voice: "marin" },
  set: { settings: { theme: "dark" } },
};
const strange = [null, 5, [null], { x: 1 }, () => 1];
/** In these, one of the strange ones is fine. */
const isFine = (name: string, value: unknown) =>
  (name === "allowed" && value === null) ||
  (name === "shortcut" && (value === null || Object.hasOwn(Object(value), "x"))) ||
  (["spot", "settings"].includes(name) && Object.hasOwn(Object(value), "x"));

for (const [name, fields] of Object.entries(right)) {
  const whole = { do: name, ...fields };
  assert.deepEqual(readAction(whole), whole, `${name} as it is`);
  assert.deepEqual(readAction({ ...whole, more: 1 }), whole, `${name} with more`);
  for (const field of Object.keys(fields))
    for (const value of strange)
      if (!isFine(field, value))
        assert.equal(readAction({ ...whole, [field]: value }), undefined, `${name}.${field}`);
}
console.log("PASS  every field of every action only takes what it can be");

for (const value of [...strange, undefined, "add", {}, { do: 1 }, { do: "toString" }, { do: "x" }])
  assert.equal(readAction(value), undefined);
assert.deepEqual(readAction({ do: "add" }), { do: "add" });
assert.equal(readAction({ do: "connect" }), undefined);
// Without an ID, it would forget everything.
assert.equal(readAction({ do: "forget-said", id: null }), undefined);
console.log("PASS  what isn't an action isn't one");

const folder = await mkdtemp(join(process.env.TMPDIR ?? tmpdir(), "boopler-actions-check-"));
const home = startStandIn("home");
let keys: string | undefined;
const paths = await checkProfileDir(folder);
await changeDevices(paths, (devices) =>
  addDevice(devices, "Kitchen", newCredential(), new Date().toISOString()),
);
const program = await openProgram({
  profileDir: folder,
  port: 0,
  isLocal: true,
  backTo: "http://127.0.0.1:9000/connected",
  keyring: {
    read: async () => keys,
    async write(all) {
      keys = all;
    },
  },
  log: () => undefined,
});
const send = (action: object) => program.do(action as Action);
await send({ do: "connect", service: "home-assistant", address: home.address });
for (let tries = 0; tries < 100 && program.state().connecting?.step !== "sign-in"; tries += 1)
  await Bun.sleep(20);
const page = await fetch((program.state().connecting as { url: string }).url);
const [, yes] = /<a href="([^"]+)">Allow</.exec(await page.text())!;
const back = await fetch(new URL(yes!, page.url), { redirect: "manual" });
assert.ok(await program.finishConnecting(back.headers.get("location")!));
const [connection] = program.state().connections;
const before = JSON.stringify([connection, program.state().booplers]);
for (const action of [
  { do: "connect", service: "nobody-knows-it" },
  { do: "connect", service: "__proto__", address: "x" },
  { do: "connect", address: 5 },
  { do: "connect", address: null },
  { do: "change-connection", id: connection!.id, allowed: 5 },
  { do: "change-connection", id: connection!.id, allowed: [null] },
  { do: "change-connection", id: connection!.id, isOn: "no" },
  { do: "change", id: program.state().booplers[0]!.id, name: null },
  { do: "set" },
])
  assert.deepEqual(await send(action), { ok: false, why: "failed" }, JSON.stringify(action));
await Bun.sleep(100);
assert.deepEqual(unhandled, [], "the program would have ended");
assert.equal(JSON.stringify([connection, program.state().booplers]), before);
assert.ok((await send({ do: "change-connection", id: connection!.id, allowed: [] })).ok);
console.log("PASS  the software goes on, nothing has changed, and what's right still works");

await program.close();
await home.stop();
await rm(folder, { recursive: true, force: true });
console.log("All action checks passed");
process.exit(0);
