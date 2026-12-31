import assert from "node:assert/strict";

import { aheadOf, clockChanges } from "./clock.ts";
import { fillStart, noNotes, requestFor } from "./fill.ts";
import { homeAssistant, kinds, type Device } from "./home-assistant.ts";
import { makePackage, placesIn, readPackage } from "./package.ts";
import { partLimits, partsFit, readParts, writeParts } from "./parts.ts";
import { internetService, type Skill, type Tool } from "./skills.ts";
import { firstMarks, type Home } from "./start.ts";
import { batteryNow } from "../v3-words.ts";

// Offline, with an invented home. Nothing goes to OpenAI or to anybody else.
const encoder = new TextEncoder();
const now = new Date("2026-12-28T20:00:00Z");
const awkward = `Größe "XL" \\ 🍕\n{{sign-in}} $& $' $$`;

const tool = (name: string, description: string, fields: readonly string[]): Tool => ({
  name,
  description,
  parameters: {
    type: "object",
    properties: Object.fromEntries(fields.map((field) => [field, { type: "string" }])),
  },
});
// More than most homes have.
const rooms = [
  "Küche",
  "Wohnzimmer",
  "Schlafzimmer",
  "Bad",
  "Flur",
  "Büro",
  "Kinderzimmer",
  "Keller",
];
const things = ["light", "light", "cover", "climate", "switch", "media_player", "sensor", "lock"];
const devices: readonly Device[] = rooms.flatMap((room, at) =>
  [...things, ...things].map((kind, number) => ({
    id: `${kind}.${kind}_number_${at * 16 + number}`,
    name: `${room} Nummer ${number + 1}`,
    room,
  })),
);
const light = homeAssistant({
  address: "http://homeassistant.local:8123/api/webhook/made-up",
  mark: "k3f9",
  devices,
});
const services = ["notion", "todoist", "linear", "asana"].map((id) =>
  internetService({ id, name: id, address: `https://mcp.${id}.com/mcp` }),
);
// Nobody builds these two yet. They're here because the form has to have room for them. Google wants a request like this
// one, with the sign-in in a header and the values as they are.
const calendar: Skill = {
  id: "calendar",
  service: "Google",
  tools: [tool("find_meetings", "Finds meetings", ["name"])],
  recipe: {
    kind: "request",
    method: "POST",
    address: "https://calendar.example/mcp",
    headers: { "content-type": "application/json", authorization: "Bearer {{sign-in}}" },
    body: '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"{{name}}","arguments":{{arguments}}}}',
    takes: "beginning",
  },
};
// And the one from Philips: the number of a light in the address, and a certificate of its own.
const bridge: Skill = {
  id: "bridge",
  service: "Philips Hue",
  tools: [tool("set_light", "Turns a light on or off", ["light"])],
  recipe: {
    kind: "request",
    method: "PUT",
    address: "https://0017880102030405.local/clip/v2/resource/light/{{argument light}}",
    headers: { "hue-application-key": "{{sign-in}}" },
    body: '{"on":{"on":true}}',
    takes: "beginning",
  },
  certificate: `-----BEGIN CERTIFICATE-----\n${"A".repeat(800)}\n-----END CERTIFICATE-----\n`,
};
const home: Home = {
  place: "Zurich, Switzerland",
  timeZone: "Europe/Zurich",
  room: "kitchen",
  own: `My name is Mia. ${awkward}`,
  skills: [light, ...services, calendar, bridge],
};
const text = makePackage(home, now);
const read = (from = text) => readPackage(encoder.encode(from));
const values = {
  name: "find_meetings",
  arguments: JSON.stringify({ name: awkward, light: "../../3?x=1", many: [1, 2] }),
  key: "his-key",
  signIns: new Map([
    ["home-assistant", "5e".repeat(32)],
    ["calendar", "calendar-token"],
    ["notion", "notion-token"],
    ["bridge", "bridge-token"],
  ]),
};
const requestOf = (id: string, from = text) => {
  const his = read(from);
  assert.ok(his);
  return requestFor(his, id, values);
};
// The same package with other parts in it, as somebody could write it who doesn't use our app.
const changed = (kind: string, name: string, content: unknown) => {
  const others = (readParts(encoder.encode(text)) ?? []).filter(
    (part) => part.kind !== kind || part.name !== name,
  );
  const its = typeof content === "string" ? content : JSON.stringify(content);
  return writeParts([...others, { kind, name, text: its }]);
};
const recipeOf = (id: string) => ({ ...read()?.recipes.get(id) }) as Record<string, unknown>;
// Where a request goes on the same host, with these values from OpenAI. Undefined if nothing goes out.
const pathWith = (address: string, given: object) => {
  const from = changed("recipe", "bridge", {
    ...recipeOf("bridge"),
    address: `https://0017880102030405.local${address}`,
  });
  const request = requestFor(read(from)!, "bridge", {
    ...values,
    arguments: JSON.stringify(given),
  });
  return request && new URL(request.address).pathname;
};

const checks: Readonly<Record<string, () => void>> = {
  "he reads it as it was made": () => {
    const all = read();
    assert.ok(all);
    assert.equal(all.tools.get("change_at_home"), "home-assistant");
    assert.equal(all.tools.get("ask_notion"), "notion");
    assert.deepEqual(all.recipes.get("timer"), { kind: "timer" });
    assert.equal(all.certificates.get("bridge"), bridge.certificate);
    assert.deepEqual([...all.certificates.keys()], ["bridge"]);
  },
  "a large home fits": () => {
    const { length } = encoder.encode(text);
    assert.ok(partsFit(text), `${length} bytes`);
    console.log(`      ${length} of ${partLimits.bytes} bytes, with ${read()?.tools.size} tools`);
  },
  "he has room for the recipe of a home with everything": () => {
    const oneOfEach = Object.keys(kinds).map((kind) => ({ id: `${kind}.one`, name: kind }));
    const address = `http://${"home.".repeat(10)}local:8123/api/webhook/${"0".repeat(64)}`;
    const { recipe } = homeAssistant({ address, mark: "0123456789", devices: oneOfEach });
    const { length } = encoder.encode(JSON.stringify(recipe));
    assert.ok(length <= 5_000, `${length} bytes`);
    console.log(`      ${length} of 5000 bytes`);
  },
  "OpenAI gets sound JSON, whatever people wrote": () => {
    const start = read()?.start ?? "";
    for (const notes of [[], [awkward, "Pizza without pineapple."]]) {
      const { session } = JSON.parse(
        fillStart(start, { time: "Monday, 28 December 2026", battery: "half full", notes }),
      );
      assert.match(session.instructions, /in the kitchen\. It's Monday, 28 December 2026\./);
      // Whatever looks like a mark in there isn't one any more.
      assert.ok(session.instructions.includes(awkward.replace("{{", "{ {")), "what people said");
      const saved = session.input[1].content[0].text;
      assert.equal(
        saved,
        notes.length
          ? `[Saved notes]\n1. ${awkward}\n2. Pizza without pineapple.`
          : `[Saved notes]\n${noNotes}`,
      );
      const { tools } = session.delegation.responses;
      assert.equal(tools.length, 1 + (read()?.tools.size ?? 0));
      assert.ok(tools.slice(1).every((each: { strict?: boolean }) => each.strict === false));
    }
  },
  "the voice hears how full his battery is, and only from him": () => {
    const start = read()?.start ?? "";
    const time = "Monday, 28 December 2026";
    for (const [battery, words] of [
      [{ percent: 82, isCharging: false }, "about 82 percent full"],
      [{ isCharging: true }, "charging right now, so its level isn't known"],
      [{}, "at a level that can't be measured right now"],
    ] as const) {
      // A note can hold anything, also a mark.
      const notes = ["Remember {{battery}}."];
      const { session } = JSON.parse(
        fillStart(start, { time, battery: batteryNow(battery), notes }),
      );
      const { delegation, input, instructions } = session;
      const sentence = `Your battery is ${words}. Only mention it when somebody asks.`;
      assert.ok(instructions.includes(`${time}. ${sentence}`), words);
      assert.ok(!delegation.responses.instructions.includes("battery is"));
      assert.equal(input[1].content[0].text, "[Saved notes]\n1. Remember {{battery}}.");
    }
    // A package for an older program doesn't have it, and still works.
    const older = read(makePackage(home, now, firstMarks))?.start ?? "";
    assert.ok(older && !older.includes("battery"));
    const battery = batteryNow({ percent: 82 });
    const { session } = JSON.parse(fillStart(older, { time, battery, notes: [] }));
    assert.match(session.instructions, /It's Monday, 28 December 2026\.\nPeople may/);
  },
  "his requests hold what they should": () => {
    const meetings = requestOf("calendar");
    assert.equal(meetings?.address, "https://calendar.example/mcp");
    assert.equal(meetings.headers["authorization"], "Bearer calendar-token");
    const { params } = JSON.parse(meetings.body ?? "");
    assert.deepEqual([params.name, params.arguments.name], ["find_meetings", awkward]);
    // That one goes its own way (ask-home.ts).
    assert.equal(requestOf("home-assistant"), undefined);
    const notion = requestOf("notion");
    assert.equal(notion?.address, "https://api.openai.com/v1/responses");
    assert.equal(notion.headers["authorization"], "Bearer his-key");
    const { input, tools } = JSON.parse(notion.body ?? "");
    assert.equal(input, values.arguments);
    assert.deepEqual(tools, [
      {
        type: "mcp",
        server_label: "notion",
        server_url: "https://mcp.notion.com/mcp",
        require_approval: "never",
        authorization: "notion-token",
      },
    ]);
    assert.equal(requestOf("bridge")?.certificate, bridge.certificate);
    assert.equal(notion.certificate, undefined);
  },
  "a value can't lead an address somewhere else": () => {
    const { pathname, search } = new URL(requestOf("bridge")?.address ?? "");
    assert.equal(search, "");
    assert.equal(pathname, "/clip/v2/resource/light/..%2F..%2F3%3Fx%3D1");
  },
  "nor up in its own path": () => {
    for (const [address, given] of [
      ["/light/{{argument a}}", { a: ".." }],
      ["/light/{{argument a}}", { a: "." }],
      ["/light/{{argument a}}/on", { a: ".." }],
      ["/light/{{argument a}}?on=1", { a: ".." }],
      // Each of them is harmless on its own.
      ["/light/{{argument a}}{{argument b}}", { a: ".", b: "." }],
      ["/light/.{{argument a}}", { a: "." }],
      ["/light/%2e{{argument a}}", { a: "." }],
      ["/light/a\\{{argument a}}", { a: ".." }],
    ] as const)
      assert.equal(pathWith(address, given), undefined, `${address} ${JSON.stringify(given)}`);
    assert.equal(pathWith("/{{argument a}}.{{argument b}}", { a: "a", b: "b" }), "/a.b");
    assert.equal(pathWith("/light/{{argument a}}", { a: "..." }), "/light/...");
    assert.equal(pathWith("/light/{{argument a}}", { a: "%2e%2e" }), "/light/%252e%252e");
    assert.equal(pathWith("/light?name={{argument a}}", { a: ".." }), "/light");
  },
  "without a sign-in, no request goes out": () => {
    assert.equal(requestOf("todoist"), undefined);
  },
  "nor one with a line break in it": () => {
    const his = read()!;
    const signIns = new Map([["calendar", "x\r\nhost: somebody.example"]]);
    assert.equal(requestFor(his, "calendar", { ...values, signIns }), undefined);
    assert.equal(requestFor(his, "notion", { ...values, key: "x\r\ny: z" }), undefined);
  },
  "he says where each sign-in goes": () => {
    const places = placesIn(encoder.encode(text));
    assert.deepEqual(
      [...(places?.keys() ?? [])],
      ["home-assistant", "notion", "todoist", "linear", "asana", "calendar", "bridge"],
    );
    assert.equal(places?.get("home-assistant"), "home-assistant");
    assert.equal(places?.get("notion"), "pass-on https://mcp.notion.com/mcp");
    const other = placesIn(encoder.encode(changed("certificate", "bridge", "another one")));
    assert.notEqual(other?.get("bridge"), places?.get("bridge"));
    assert.equal(other?.get("notion"), places?.get("notion"));
  },
  "a recipe that could take a secret somewhere else is refused": () => {
    const [lamp, notion, hue, lights] = ["calendar", "notion", "bridge", "home-assistant"].map(
      recipeOf,
    );
    const key = { authorization: "Bearer {{key}}" };
    const lightsWith = (its: object) => ({ ...lights, tools: { x: { asks: "x", ...its } } });
    const refused: readonly (readonly [string, Record<string, unknown>])[] = [
      ["the key in a header", { ...lamp, address: "https://api.openai.com/v1/x", headers: key }],
      ["the key in the address", { ...lamp, address: "https://a.example/{{key}}" }],
      ["the key in the body", { ...lamp, body: "{{key}}" }],
      ["a sign-in in the address", { ...lamp, address: "https://a.example/{{sign-in}}" }],
      ["a sign-in in the body", { ...lamp, body: "{{sign-in}}" }],
      ["somebody else's sign-in", { ...lamp, headers: { "x-a": "{{sign-in notion}}" } }],
      ["a value as the host", { ...hue, address: "https://{{argument light}}/x" }],
      ["a value in the host", { ...hue, address: "https://a.{{argument light}}/x" }],
      ["a value as the port", { ...hue, address: "https://a.local:{{argument light}}/x" }],
      ["a raw value in the address", { ...hue, address: "https://a.local/{{arguments}}" }],
      ["a raw value in a header", { ...hue, headers: { "x-a": "{{arguments}}" } }],
      ["a name before the host", { ...lamp, address: "https://api.openai.com@a.example/x" }],
      ["a backslash", { ...lamp, address: "https://api.openai.com\\@a.example/x" }],
      ["a line break in the address", { ...lamp, address: "https://a.example/x\r\nhost: b" }],
      ["a space in the address", { ...lamp, address: "https://a.example/x y" }],
      ["no host", { ...lamp, address: "https:///x" }],
      ["a way up in the path", { ...lamp, address: "https://a.example/x/../y" }],
      ["the same with other signs", { ...lamp, address: "https://a.example/x/%2E%2e" }],
      ["a way up at the server", { ...notion, server: "https://mcp.notion.com/a/../b" }],
      ["not the web", { ...lamp, address: "ftp://a.example/x" }],
      ["another host", { ...lamp, headers: { Host: "a.example" } }],
      ["another length", { ...lamp, headers: { "content-length": "1" } }],
      ["another end", { ...lamp, headers: { "Transfer-Encoding": "chunked" } }],
      ["a line break in a header", { ...lamp, headers: { "x-a": "b\r\nhost: c" } }],
      ["a line break in its name", { ...lamp, headers: { "x-a: b\r\nhost": "c" } }],
      ["an unknown mark", { ...lamp, body: "{{notes}}" }],
      ["an unknown kind", { ...lamp, kind: "ask" }],
      ["an unknown field", { ...lamp, follows: true }],
      ["a field of another kind", { kind: "timer", address: "https://a.example" }],
      ["an unknown method", { ...lamp, method: "CONNECT" }],
      ["an unknown answer", { ...lamp, takes: "all" }],
      ["a request without encryption", { ...lamp, address: "http://calendar.example/mcp" }],
      ["the same at home", { ...hue, address: "http://192.168.1.5/{{argument light}}" }],
      ["a server without encryption", { ...notion, server: "http://mcp.notion.com/mcp" }],
      ["a value in the address of the home", { ...lights, address: "http://a.b/{{argument x}}" }],
      ["a way up at home", { ...lights, address: "http://a.b/x/../y" }],
      ["no address at home", { ...lights, address: "homeassistant.local" }],
      ["a header at home", { ...lights, headers: { "x-a": "{{sign-in}}" } }],
      ["a tool that asks nothing", { ...lights, tools: { x: {} } }],
      ["a tool with something unknown", lightsWith({ key: "y" })],
      ["a number without a script", lightsWith({ number: "x" })],
      ["a script without a number", lightsWith({ script: "boopler_x" })],
      ["another script at home", lightsWith({ number: "x", script: "open_door" })],
      ["a script with another name", lightsWith({ number: "x", script: "boopler_x.y" })],
      ["a script that isn't a text", lightsWith({ number: "x", script: ["boopler_x"] })],
      ["a mark in the server", { ...notion, server: "https://a.example/{{argument x}}" }],
      ["no server", { ...notion, server: undefined }],
      ["no word on the sign-in", { ...notion, hasSignIn: "no" }],
    ];
    for (const recipe of [lamp, notion, hue, lights])
      assert.ok(read(changed("recipe", "home-assistant", recipe)), "before somebody changed it");
    for (const [name, recipe] of refused)
      assert.equal(read(changed("recipe", "home-assistant", recipe)), undefined, name);
  },
  "nothing is in there twice, and nothing that he doesn't know": () => {
    const parts = readParts(encoder.encode(text)) ?? [];
    for (const kind of ["clock", "start", "certificate", "recipe", "tool"]) {
      const again = parts.find((part) => part.kind === kind)!;
      assert.equal(read(writeParts([...parts, again])), undefined, kind);
    }
    assert.equal(read(writeParts([...parts, { kind: "song", name: "-", text: "x" }])), undefined);
    assert.ok(read(writeParts(parts)));
  },
  "nor a mark that he doesn't know, but a lamp may be called like one": () => {
    assert.equal(read(text.replaceAll("{{battery}}", "{{weather}}")), undefined);
    // Both programs with both packages.
    const older = makePackage(home, now, firstMarks);
    assert.ok(read(older) && readPackage(encoder.encode(older), firstMarks));
    assert.equal(readPackage(encoder.encode(text), firstMarks), undefined);
    for (const name of ["{{weather}}", "{{battery}}", "{{{weather}}}"]) {
      const address = "http://homeassistant.local:8123";
      const lamp = homeAssistant({ address, mark: "x", devices: [{ id: "light.a", name }] });
      const start = read(makePackage({ ...home, skills: [lamp] }, now))?.start;
      assert.equal(start?.match(/{{battery}}/g)?.length, 1, name);
    }
  },
  "a certificate only counts for something at home": () => {
    // The home has no encryption, so there's nothing that a certificate could be for.
    for (const id of ["notion", "timer", "home-assistant", "nobody"])
      assert.equal(read(changed("certificate", id, "x")), undefined, id);
    for (const id of ["calendar", "home-assistant"]) {
      const at = (host: string) =>
        changed("recipe", "bridge", { ...recipeOf(id), address: `https://${host}/v1/x` });
      for (const host of ["api.openai.com", "API.OpenAI.com:443", "eu.api.openai.com"])
        assert.equal(read(at(host)), undefined, `${id} at ${host}`);
      assert.ok(read(at("homeassistant.local:8123")), id);
    }
    assert.ok(read(changed("certificate", "bridge", "another one")));
  },
  "the app can't make one that he refuses": () => {
    for (const address of ["http://my home:8123", "homeassistant.local:8123"])
      assert.throws(
        () =>
          makePackage({ ...home, skills: [homeAssistant({ address, mark: "x", devices })] }, now),
        /recipe for home-assistant/,
      );
    const skill = { ...services[0]!, certificate: "x" };
    assert.throws(() => makePackage({ ...home, skills: [skill] }, now), /recipe for notion/);
  },
  "nothing secret is in it": () => {
    for (const secret of [values.key, ...values.signIns.values()])
      assert.ok(!text.includes(secret), secret);
  },
  "a broken one is refused, wherever it breaks": () => {
    const bytes = encoder.encode(text);
    for (let at = 0; at < bytes.length; at += 101)
      assert.equal(readPackage(bytes.subarray(0, at)), undefined, `cut off at ${at}`);
    assert.equal(read(text.replace(/^start - (\d)/m, "start - 9$1")), undefined);
    assert.equal(read(text.replace("boopler 1", "boopler 2")), undefined);
    assert.equal(read(text.replace(/^recipe notion /m, "recipe notes2 ")), undefined);
    assert.equal(read(`${text}more`), undefined);
  },
  "two with the same name are refused": () => {
    assert.throws(
      () => makePackage({ ...home, skills: [light, light] }, now),
      /two of change_at_home/,
    );
  },
  "he knows the time at home for ten years": () => {
    const hours = (zone: string, at: string) =>
      aheadOf(clockChanges(zone, now), Date.parse(at) / 1000) / 3600;
    assert.equal(hours("Europe/Zurich", "2026-12-28T20:00:00Z"), 1);
    assert.equal(hours("Europe/Zurich", "2027-03-28T00:59:59Z"), 1);
    assert.equal(hours("Europe/Zurich", "2027-03-28T01:00:00Z"), 2);
    assert.equal(hours("Europe/Zurich", "2036-07-01T00:00:00Z"), 2);
    assert.equal(hours("Asia/Kathmandu", "2030-01-01T00:00:00Z"), 5.75);
    assert.equal(hours("America/New_York", "2027-07-01T00:00:00Z"), -4);
    assert.equal(clockChanges("Europe/Zurich", now).length, 21);
    assert.equal(clockChanges("Asia/Tokyo", now).length, 1);
  },
};

let failed = 0;
for (const [name, run] of Object.entries(checks)) {
  try {
    run();
    console.log(`PASS  ${name}`);
  } catch (error) {
    failed += 1;
    console.log(`FAIL  ${name}\n${error instanceof Error ? error.stack?.slice(0, 1_500) : error}`);
  }
}
console.log(`${Object.keys(checks).length - failed} of ${Object.keys(checks).length} passed`);
process.exit(failed ? 1 : 0);
