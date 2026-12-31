import assert from "node:assert/strict";

import { credentialDigest } from "../pairing.ts";
import { createGiver, type Gift } from "./give.ts";
import {
  cut,
  markOf,
  pieceBytes,
  proofText,
  write,
  type PartName,
  type Question,
} from "./handover.ts";
import { makePackage, placesIn } from "./package.ts";
import { homeAssistant } from "./home-assistant.ts";
import { internetService, type Skill } from "./skills.ts";
import { batteryMark, firstMarks, startMarks } from "./start.ts";
import { createTaker, type News, type Part, type TakerDeps } from "./take.ts";

// Offline: both halves of the handover against each other, with an invented Wi-Fi and invented keys.
const encoder = new TextEncoder();
const bytes = (text: string) => encoder.encode(text);
const sha256 = async (content: Uint8Array) =>
  new Bun.CryptoHasher("sha256").update(content).digest("hex");
const hmac = async (key: Uint8Array, text: Uint8Array) =>
  new Bun.CryptoHasher("sha256", key).update(text).digest("hex");

const key = "made-up-key";
const home = { name: "Zuhause 🏠", password: 'pass "word" \\ ü' };
const settings = { name: "Kitchen", color: "#129c6e", offAfterSeconds: 30, quieterDb: 0 };
const lamps = (address = "http://homeassistant.local:8123/api/webhook/made-up") =>
  homeAssistant({ address, mark: "x", devices: [{ id: "light.kitchen", name: "Kitchen" }] });
// Something at home that gets his sign-in with every request.
const bridgeAt = (address: string, certificate?: string): Skill => ({
  id: "bridge",
  tools: [{ name: "set_light", description: "On", parameters: {} }],
  recipe: {
    kind: "request",
    method: "PUT",
    address,
    headers: { "hue-application-key": "{{sign-in}}" },
    takes: "beginning",
  },
  ...(certificate && { certificate }),
});
const service = (id: string, address = `https://mcp.${id}.com/mcp`) =>
  internetService({ id, name: id, address });
const packageOf = (words: string, skills: readonly Skill[] = [lamps()], known = startMarks) =>
  bytes(
    makePackage(
      { place: "Zurich", timeZone: "Europe/Zurich", own: words, skills },
      new Date("2026-12-28T20:00:00Z"),
      known,
    ),
  );
const signIn = (id: string, content = `token for ${id}`) =>
  ({ part: `sign-in ${id}`, content: bytes(content) }) as const;
const gift = (words = "first"): Gift => ({
  wifi: home,
  settings,
  parts: [
    { part: "key", content: bytes(key) },
    { part: "package", content: packageOf(`${words} ${"ü".repeat(8_000)}`) },
    signIn("home-assistant"),
  ],
});
const only = (...parts: Gift["parts"]): Gift => ({ parts });
// As the phone gives it to him. It doesn't know how old his program is.
const giftForAnyAge = (): Gift => ({
  ...gift(),
  parts: gift().parts.map((each) =>
    each.part === "package" ? { ...each, older: packageOf("older", [lamps()], firstMarks) } : each,
  ),
});
const changedPackage = (skills: readonly Skill[], words = "second") =>
  ({ part: "package", content: packageOf(words, skills) }) as const;

// Such as the software makes them for `add.key`.
const secret = "5e".repeat(32);
const certificate = `-----BEGIN CERTIFICATE-----\n${"AbC+/9=\n".repeat(60)}-----END CERTIFICATE-----\n`;
const longCertificate = (length: number) =>
  certificate.replace("AbC+", "A".repeat(length - certificate.length + 4));
const programAt = (address = "192.168.178.20:9443") =>
  ({ part: "program", content: bytes(JSON.stringify({ certificate, address })) }) as const;
const atHome = () => [{ part: "home", content: bytes(secret) }, programAt()] as const;

const [keyIsKnown, otherKey] = [await sha256(bytes(key)), "another-made-up-key"];

const pretend = (changes: Partial<TakerDeps> = {}) => {
  const kept = new Map<PartName, Part>();
  const log: News[] = [];
  let isGone = false;
  let knowsWifi = false;
  const deps: TakerDeps = {
    number: "TEST-0001",
    model: "stand-in",
    sha256,
    hmac,
    freshNumber: () => crypto.getRandomValues(new Uint8Array(16)).toHex(),
    wifi: {
      networks: async () => [
        home.name,
        "Neighbor",
        ...Array.from({ length: 40 }, (_, at) => `Net ${at}`),
      ],
      join: async (name, password) => {
        await Bun.sleep(1);
        if (name !== home.name) return "not-there";
        return password === home.password ? "joined" : "wrong-password";
      },
      isJoined: () => knowsWifi,
    },
    reachesOpenAi: async () => true,
    placesIn,
    store: {
      fingerprints: () => new Map([...kept].map(([part, { fingerprint }]) => [part, fingerprint])),
      package: () => kept.get("package")?.content,
      keep: async (news) => {
        for (const part of news.forgets) kept.delete(part);
        for (const [part, one] of news.parts) kept.set(part, one);
        knowsWifi ||= news.wifi !== undefined;
        log.push({ ...news, parts: new Map(news.parts) });
        return true;
      },
    },
    leave: () => {
      isGone = true;
    },
    ...changes,
  };
  return {
    kept,
    log,
    isGone: () => isGone,
    // Somebody holds his button until his ring is empty.
    empty: () => {
      kept.clear();
      knowsWifi = false;
    },
    // One question after the other, without our app.
    ask: () => {
      const taker = createTaker(deps);
      return async (message: Question | Uint8Array) => {
        let answer = new Uint8Array();
        for (const piece of cut(message instanceof Uint8Array ? message : write(message)))
          answer = new Uint8Array(await taker.answer(piece));
        return JSON.parse(new TextDecoder().decode(answer.subarray(1)));
      };
    },
    // Every connection starts from the beginning. The app knows the key, if nobody says something else.
    connect: (
      exchanged: (piece: Uint8Array, answer: Uint8Array) => void = () => undefined,
      knows: readonly string[] = [keyIsKnown],
    ) => {
      const taker = createTaker(deps);
      return createGiver({
        sha256,
        hmac,
        knows,
        wait: () => Bun.sleep(1),
        exchange: async (piece) => {
          const answer = await taker.answer(piece);
          exchanged(piece, answer);
          return answer;
        },
      });
    },
  };
};
const textOf = (one: ReturnType<typeof pretend>, part: PartName) =>
  new TextDecoder().decode(one.kept.get(part)?.content);

const checks: Readonly<Record<string, () => Promise<void>>> = {
  "a new one gets everything, in pieces that fit": async () => {
    const one = pretend();
    const steps: string[] = [];
    let pieces = 0;
    let secrets = 0;
    const app = one.connect((piece, answer) => {
      pieces += 1;
      assert.ok(piece.length <= pieceBytes && answer.length <= pieceBytes);
      secrets += Number(new TextDecoder().decode(answer).includes(key));
    });
    assert.deepEqual(await app.give(gift(), (step) => steps.push(step)), { isKept: true });
    assert.deepEqual(steps, ["wifi", "key", "package", "sign-in home-assistant", "keep"]);
    assert.equal(textOf(one, "key"), key);
    assert.match(textOf(one, "package"), /first ü/);
    assert.deepEqual([one.log[0]?.wifi, one.log[0]?.settings], [home, settings]);
    assert.ok(one.isGone());
    assert.equal(secrets, 0);
    console.log(`      ${pieces} pieces there and back, for a package of 22 KB`);
  },
  "later he only gets what's new": async () => {
    const one = pretend();
    await one.connect().give(gift());
    const steps: string[] = [];
    const { wifi: _, ...later } = gift("second");
    assert.deepEqual(await one.connect().give(later, (step) => steps.push(step)), { isKept: true });
    assert.deepEqual(steps, ["package", "keep"]);
    assert.deepEqual([...(one.log[1]?.parts.keys() ?? [])], ["package"]);
    assert.match(textOf(one, "package"), /second ü/);
  },
  "the app can ask what he has and sees": async () => {
    const one = pretend();
    const app = one.connect();
    assert.deepEqual(await app.tell(), {
      is: "here",
      number: "TEST-0001",
      model: "stand-in",
      wifi: "none",
      has: {},
    });
    const networks = await app.networks();
    assert.deepEqual([networks[0], networks.length], [home.name, 12]);
    await app.give(gift());
    const { wifi, has } = (await one.connect().tell())!;
    assert.equal(wifi, "joined");
    assert.equal(has.key, markOf(await sha256(bytes(key))));
  },
  "somebody with many services gets a longer answer": async () => {
    const one = pretend();
    const services = Array.from({ length: 30 }, (_, at) => `service-${at}`);
    const all = changedPackage(services.map((id) => service(id)));
    await one.connect().give({
      wifi: home,
      parts: [gift().parts[0]!, all, ...services.map((id) => signIn(id))],
    });
    let longest = 0;
    const has = (
      await one.connect((_, answer) => (longest = Math.max(longest, answer.length))).tell()
    )?.has;
    assert.equal(Object.keys(has ?? {}).length, 32);
    assert.equal(longest, pieceBytes);
  },
  "with the wrong password he keeps nothing, and the next try works": async () => {
    const one = pretend();
    const app = one.connect();
    const wrong = { ...gift(), wifi: { ...home, password: "wrong" } };
    assert.deepEqual(await app.give(wrong), { isKept: false, why: "wrong-password" });
    assert.deepEqual(await app.give({ ...gift(), wifi: { name: "Gone", password: "" } }), {
      isKept: false,
      why: "not-there",
    });
    assert.equal(one.kept.size, 0);
    assert.deepEqual(await app.give(gift()), { isKept: true });
  },
  "without the internet he waits, and then keeps what he has": async () => {
    let isOnline = false;
    const one = pretend({ reachesOpenAi: async () => isOnline });
    const app = one.connect();
    assert.deepEqual(await app.give(gift()), { isKept: false, why: "no-internet" });
    assert.deepEqual([one.kept.size, one.isGone()], [0, false]);
    isOnline = true;
    const steps: string[] = [];
    assert.deepEqual(await app.give(gift(), (step) => steps.push(step)), { isKept: true });
    assert.deepEqual(steps, ["wifi", "keep"]);
  },
  "if the connection breaks, the old ones stay, wherever it breaks": async () => {
    const one = pretend();
    await one.connect().give(gift());
    const before = textOf(one, "package");
    for (let at = 1; at < 55; at += 3) {
      let count = 0;
      const app = one.connect(() => {
        count += 1;
        if (count === at) throw new Error("gone");
      });
      const { wifi: _, ...later } = gift("second");
      const end = await app.give(later).catch(() => "gone");
      if (one.log.length > 1) break;
      assert.equal(end, "gone", `after ${at} pieces`);
      assert.equal(textOf(one, "package"), before, `after ${at} pieces`);
    }
  },
  "what arrives broken is refused": async () => {
    const one = pretend();
    const say = one.ask();
    const take = {
      do: "take",
      part: "key",
      bytes: 5,
      sha256: await sha256(bytes("right")),
    } as const;
    for (const content of ["wrong", "righ", "right!", ""]) {
      assert.deepEqual(await say(take), { is: "ok" });
      assert.deepEqual(await say(bytes(content)), { is: "no", why: "broken" }, content);
    }
    assert.deepEqual(await say({ ...take, bytes: 513 }), { is: "no", why: "too-long" });
    assert.deepEqual(await say({ do: "keep" }), { is: "no", why: "incomplete" });
    for (const strange of [
      "",
      "{}",
      "[]",
      "nonsense",
      '{"do":"dance"}',
      `{"do":"join","name":"${"x".repeat(3_000)}"}`,
      '{"do":"take","part":"../key","bytes":1}',
    ])
      assert.deepEqual(
        await say(bytes(strange)),
        { is: "no", why: "not-understood" },
        strange.slice(0, 40),
      );
    assert.deepEqual(await say(take), { is: "ok" });
    assert.deepEqual(await say(bytes("right")), { is: "ok" });
    assert.equal(one.kept.size, 0);
  },
  "the end of a message that's too long isn't a question": async () => {
    const one = pretend();
    // The last piece holds nothing but a question that would switch his Bluetooth off.
    const room = pieceBytes - 1;
    const question = new TextDecoder().decode(write({ do: "leave" }));
    const long = bytes(" ".repeat(5 * room) + question);
    assert.deepEqual(await one.ask()(long), { is: "no", why: "not-understood" });
    assert.equal(one.isGone(), false);
  },
  "a package for a newer one is refused, and the old one stays": async () => {
    const one = pretend();
    await one.connect().give(gift());
    const newer = { parts: [{ part: "package" as const, content: bytes("boopler 2\n") }] };
    assert.deepEqual(await one.connect().give(newer), { isKept: false, why: "not-understood" });
    assert.match(textOf(one, "package"), /first ü/);
  },

  "an older program gets the package without the marks that it doesn't know": async () => {
    for (const [known, words, tries] of [
      [startMarks, /first ü/, ["package"]],
      [firstMarks, /older/, ["package", "package"]],
    ] as const) {
      const one = pretend({ placesIn: (content) => placesIn(content, known) });
      const steps: string[] = [];
      const end = await one.connect().give(giftForAnyAge(), (step) => steps.push(step));
      assert.deepEqual(end, { isKept: true });
      assert.deepEqual(steps, ["wifi", "key", ...tries, "sign-in home-assistant", "keep"]);
      assert.match(textOf(one, "package"), words);
      assert.equal(textOf(one, "package").includes(batteryMark), known === startMarks);
    }
  },
  "but only if he has refused the newest one, and not if something else went wrong": async () => {
    const tries = async (one: ReturnType<typeof pretend>) => {
      const steps: string[] = [];
      const end = await one.connect().give(giftForAnyAge(), (step) => steps.push(step));
      return { end, count: steps.filter((step) => step === "package").length };
    };
    const lost = pretend({
      sha256: async (all) => (all.length > 5_000 ? "0".repeat(64) : sha256(all)),
    });
    assert.deepEqual(await tries(lost), { end: { isKept: false, why: "broken" }, count: 1 });
    const offline = pretend({ reachesOpenAi: async () => false });
    assert.deepEqual(await tries(offline), {
      end: { isKept: false, why: "no-internet" },
      count: 1,
    });
    // Once the connection is gone, nothing more goes to him, wherever it breaks. And he keeps nothing.
    const older = pretend({ placesIn: (content) => placesIn(content, firstMarks) });
    for (let at = 1, end: unknown = "gone"; end === "gone"; at += 4) {
      let count = 0;
      const app = older.connect(() => {
        count += 1;
        if (count === at) throw new Error("gone");
      });
      const before = older.kept.size;
      end = await app.give(giftForAnyAge()).catch(() => "gone");
      if (end === "gone") assert.deepEqual([count, before, older.kept.size], [at, 0, 0]);
      else assert.match(textOf(older, "package"), /older/);
    }
  },

  // ---- A sign-in only counts for the place that it came with
  "a new text changes nothing about the sign-ins": async () => {
    const one = pretend();
    const skills = [lamps(), service("notion")];
    await one.connect().give({
      ...gift(),
      parts: [
        ...gift().parts.slice(0, 1),
        changedPackage(skills),
        signIn("home-assistant"),
        signIn("notion"),
      ],
    });
    const steps: string[] = [];
    const again = only(changedPackage(skills, "third"));
    assert.deepEqual(await one.connect().give(again, (step) => steps.push(step)), { isKept: true });
    assert.deepEqual(steps, ["package", "keep"]);
    assert.deepEqual([...one.kept.keys()].length, 4);
  },
  "if it goes somewhere else, it has to come along again": async () => {
    const one = pretend();
    const all = [signIn("home-assistant"), signIn("notion")];
    const first = changedPackage([lamps(), service("notion")]);
    await one.connect().give({ ...gift(), parts: [...gift().parts.slice(0, 1), first, ...all] });
    const elsewhere = changedPackage([
      lamps(),
      service("notion", "https://mcp.somebody.example/mcp"),
    ]);
    assert.deepEqual(await one.connect().give(only(elsewhere)), {
      isKept: false,
      why: "incomplete",
    });
    assert.equal(textOf(one, "package"), new TextDecoder().decode(first.content));
    // The app that has it gives it again, and only this one. The order doesn't matter.
    const steps: string[] = [];
    const whole = only(...all, elsewhere);
    assert.deepEqual(await one.connect().give(whole, (step) => steps.push(step)), { isKept: true });
    assert.deepEqual(steps, ["package", "sign-in notion", "keep"]);
  },
  "the same for things at home, and for their certificates": async () => {
    const lamp = "https://192.168.1.5";
    for (const [name, before, after] of [
      ["another address", bridgeAt(lamp), bridgeAt("https://192.168.1.66")],
      ["another path", bridgeAt(lamp), bridgeAt(`${lamp}/x`)],
      ["another certificate", bridgeAt(lamp, "his"), bridgeAt(lamp, "somebody else's")],
      ["no certificate any more", bridgeAt(lamp, "his"), bridgeAt(lamp)],
      ["another kind", bridgeAt(lamp), { ...lamps(), id: "bridge" }],
      ["the same the other way around", { ...lamps(), id: "bridge" }, bridgeAt(lamp)],
    ] as const) {
      const one = pretend();
      const parts = [gift().parts[0]!, changedPackage([before]), signIn("bridge")];
      assert.deepEqual(await one.connect().give({ wifi: home, parts }), { isKept: true }, name);
      const end = await one.connect().give(only(changedPackage([after])));
      assert.deepEqual(end, { isKept: false, why: "incomplete" }, name);
    }
  },
  "his secret for Home Assistant never leaves him, so it stays with a new address": async () => {
    const one = pretend();
    await one.connect().give(gift());
    const moved = changedPackage([lamps("http://192.168.1.66/api/webhook/made-up")]);
    assert.deepEqual(await one.connect().give(only(moved)), { isKept: true });
    assert.equal(textOf(one, "sign-in home-assistant"), "token for home-assistant");
  },
  "in two steps it doesn't work either, because he forgets what he doesn't need": async () => {
    const one = pretend();
    await one.connect().give(gift());
    assert.deepEqual(await one.connect().give(only(changedPackage([]))), { isKept: true });
    assert.deepEqual([...one.kept.keys()], ["key", "package"]);
    const back = only(changedPackage([lamps("http://192.168.1.66")]));
    assert.deepEqual(await one.connect().give(back), { isKept: false, why: "incomplete" });
  },

  // ---- Whoever can't show that he's theirs
  "somebody else only hears who he is": async () => {
    const one = pretend();
    await one.connect().give(gift());
    const say = one.ask();
    const { asks, has, number } = await say({ do: "tell" });
    assert.match(asks, /^[0-9a-f]{32}$/);
    assert.deepEqual([number, has], ["TEST-0001", { key: markOf(keyIsKnown) }]);
    const content = packageOf("somebody else's");
    const questions: readonly Question[] = [
      { do: "look" },
      { do: "join", name: "Somebody else's", password: "x" },
      { do: "take", part: "package", bytes: content.length, sha256: await sha256(content) },
      { do: "settings", settings },
      { do: "keep" },
    ];
    for (const question of questions)
      assert.deepEqual(await say(question), { is: "no", why: "not-yours" }, question.do);
    const strange = one.connect(undefined, [await sha256(bytes(otherKey))]);
    const steps: string[] = [];
    assert.deepEqual(await strange.give(gift("second"), (step) => steps.push(step)), {
      isKept: false,
      why: "not-yours",
    });
    assert.deepEqual(steps, []);
    assert.deepEqual([one.log.length, one.isGone()], [1, true]);
  },
  "nobody can use a proof that they've heard": async () => {
    const one = pretend();
    await one.connect().give(gift());
    const heard: Uint8Array[] = [];
    const app = one.connect((piece) => heard.push(piece));
    assert.equal((await app.tell())?.asks, undefined);
    const proof = heard.find((piece) => new TextDecoder().decode(piece).includes('"prove"'))!;
    // The same one again, and one for a number that has had its try already.
    const say = one.ask();
    assert.deepEqual(await say(proof.subarray(1)), { is: "no", why: "not-yours" });
    const { asks } = await say({ do: "tell" });
    const right = await hmac(bytes(keyIsKnown), bytes(proofText(asks)));
    assert.deepEqual(await say({ do: "prove", proof: "0".repeat(64) }), {
      is: "no",
      why: "not-yours",
    });
    assert.deepEqual(await say({ do: "prove", proof: right }), { is: "no", why: "not-yours" });
    const next = await say({ do: "tell" });
    assert.notEqual(next.asks, asks);
    const nowRight = await hmac(bytes(keyIsKnown), bytes(proofText(next.asks)));
    assert.deepEqual(await say({ do: "prove", proof: nowRight }), { is: "ok" });
    assert.deepEqual(await say({ do: "look" }).then(({ is }) => is), "networks");
  },
  "the example in the README is right": async () => {
    const asks = "000102030405060708090a0b0c0d0e0f";
    assert.equal(keyIsKnown, "1f0991ebdd753c9eafe74bc140e4e9f0be27ef196f1b36f4aec4e15944c1dcbf");
    const proof = await hmac(bytes(keyIsKnown), bytes(proofText(asks)));
    assert.equal(proof, "5d665d36055d6f55376f66f69783990b863bc0609823467464ee531d3d6bd97b");
  },

  // ---- Three cases that have to work
  "somebody has a new key at OpenAI, and it breaks anywhere": async () => {
    const [old, fresh] = [keyIsKnown, await sha256(bytes(otherKey))];
    const change = only({ part: "key", content: bytes(otherKey) });
    // An app that only has the new one can't show anything. So it keeps the fingerprint of the old one.
    const late = pretend();
    await late.connect().give(gift());
    const forgetful = late.connect(undefined, [fresh]);
    assert.deepEqual(await forgetful.give(change), { isKept: false, why: "not-yours" });
    for (let at = 1; ; at += 1) {
      const one = pretend();
      await one.connect().give(gift());
      let count = 0;
      const app = one.connect(() => {
        count += 1;
        if (count === at) throw new Error("gone");
      }, [old, fresh]);
      const end = await app.give(change).catch(() => "gone");
      // Wherever it broke, the app gets in again, and he ends up with the new one.
      assert.equal((await one.connect(undefined, [old, fresh]).tell())?.asks, undefined, `${at}`);
      assert.deepEqual(await one.connect(undefined, [old, fresh]).give(change), { isKept: true });
      assert.equal(textOf(one, "key"), otherKey);
      // From then on, the app only needs the new one, and the old one is worth nothing any more.
      assert.equal((await one.connect(undefined, [fresh]).tell())?.asks, undefined);
      assert.ok((await one.connect(undefined, [old]).tell())?.asks);
      if (end !== "gone") break;
      assert.ok(at < 40, "it never got through");
    }
  },
  "the phone is gone, and the new one doesn't know the key": async () => {
    const one = pretend();
    await one.connect().give(gift());
    const before = new Map(one.kept);
    const phone = () => one.connect(undefined, []);
    const parts = [
      { part: "key" as const, content: bytes(otherKey) },
      ...gift("the new phone's").parts.slice(1),
    ];
    // The app can see that he belongs to somebody, so it can say what will be gone before anybody empties him.
    assert.ok((await phone().tell())?.asks);
    assert.deepEqual(await phone().give({ wifi: home, parts }), {
      isKept: false,
      why: "not-yours",
    });
    assert.deepEqual(one.kept, before);
    one.empty();
    assert.deepEqual(await phone().give({ wifi: home, parts }), { isKept: true });
    assert.equal(textOf(one, "key"), otherKey);
  },
  "from our software to the phone, and back": async () => {
    const one = pretend();
    // The software only keeps this number of his secret.
    const known = credentialDigest(secret);
    const software = (...more: readonly string[]) => one.connect(undefined, [known, ...more]);
    const phone = () => one.connect();
    assert.deepEqual(await software().give({ ...only(...atHome()), wifi: home, settings }), {
      isKept: true,
    });
    assert.deepEqual([...one.kept.keys()], ["home", "program"]);
    // The phone knows nothing by which he belongs to the software. So the software lets him go, and gives him the key.
    assert.deepEqual(await phone().give(gift()), { isKept: false, why: "not-yours" });
    const { wifi: _, ...alone } = gift();
    assert.deepEqual(await software().give(alone), { isKept: true });
    assert.deepEqual([...one.kept.keys()], ["key", "package", "sign-in home-assistant"]);
    // Whoever has the same key can change him now, and his secret with the software counts for nothing.
    assert.deepEqual(await phone().give({ ...only(), settings }), { isKept: true });
    assert.deepEqual(await software().give(only(...atHome())), { isKept: false, why: "not-yours" });
    // Back: the software needs the key as well. Then he forgets everything from his time alone.
    assert.deepEqual(await software(keyIsKnown).give(only(...atHome())), { isKept: true });
    assert.deepEqual([...one.kept.keys()], ["home", "program"]);
    assert.ok((await phone().tell())?.asks);
  },
  "one who came in over the Wi-Fi knows his software, too": async () => {
    const one = pretend();
    // He got his secret and the certificate with `add.key`, and never through the handover.
    for (const { part, content } of atHome())
      one.kept.set(part, { fingerprint: await sha256(content), content });
    const software = () => one.connect(undefined, [credentialDigest(secret)]);
    assert.ok((await one.connect(undefined, []).tell())?.asks);
    assert.equal((await software().tell())?.asks, undefined);
    // A new address changes nothing about whose he is, and needs no new secret.
    const steps: string[] = [];
    const moved = only(programAt("homelab.fritz.box:9443"));
    const end = await software().give({ ...moved, wifi: home }, (step) => steps.push(step));
    assert.deepEqual([end, steps], [{ isKept: true }, ["wifi", "program", "keep"]]);
    assert.equal(textOf(one, "home"), secret);
    assert.equal((await software().tell())?.asks, undefined);
  },
  "his home and its program have one form": async () => {
    const say = pretend().ask();
    const take = async (part: PartName, content: Uint8Array) => {
      const wanted = await say({
        do: "take",
        part,
        bytes: content.length,
        sha256: await sha256(content),
      });
      const { is, why } = wanted.is === "ok" ? await say(content) : wanted;
      return why ?? is;
    };
    const program = (changes: object) =>
      bytes(JSON.stringify({ certificate, address: "192.168.178.20:9443", ...changes }));
    assert.equal(await take("home", bytes(secret)), "ok");
    for (const address of ["boopler.local:9443", "10.0.0.7:1", "[fd00::1]:9443"])
      assert.equal(await take("program", program({ address })), "ok", address);
    assert.equal(await take("program", program({ certificate: longCertificate(2_048) })), "ok");
    for (const [name, content] of [
      ["nothing", ""],
      ["a letter too few", secret.slice(1)],
      ["capital letters", secret.toUpperCase()],
      ["a line break", `${secret.slice(1)}\n`],
      ["text instead of digits", "x".repeat(64)],
    ] as const)
      assert.equal(await take("home", bytes(content)), "not-understood", name);
    for (const [name, changes] of [
      ["no certificate", { certificate: undefined }],
      ["no address", { address: undefined }],
      ["his secret in there, too", { secret }],
      ["no text", { address: 9443 }],
      ["something else than a certificate", { certificate: "PRIVATE KEY" }],
      ["a certificate that's too long", { certificate: longCertificate(2_049) }],
      ["no port", { address: "192.168.178.20" }],
      ["a path", { address: "192.168.178.20:9443/x" }],
      ["a whole address", { address: "https://192.168.178.20:9443" }],
      ["an address that's too long", { address: `${"a".repeat(128)}:1` }],
    ] as const)
      assert.equal(await take("program", program(changes)), "not-understood", name);
    // The same for all: one byte more than there's room for, and he doesn't even want it.
    for (const [part, most] of [
      ["key", 512],
      ["package", 32 * 1024],
      ["sign-in home-assistant", 3_072],
      ["home", 64],
      ["program", 2_560],
    ] as const) {
      const asked = { do: "take", part, sha256: await sha256(bytes("")) } as const;
      assert.equal((await say({ ...asked, bytes: most + 1 })).why, "too-long", part);
      assert.equal((await say({ ...asked, bytes: most })).is, "ok", part);
      await say(bytes(""));
    }
  },
  "never both at once, and nothing by half": async () => {
    const [its, program] = atHome();
    const alone = gift().parts;
    const halves: readonly (readonly [string, Gift["parts"]])[] = [
      ["both", [...alone, its, program]],
      ["a key with a program", [...alone, program]],
      ["only his secret", [its]],
      ["only the program", [program]],
    ];
    for (const [name, parts] of halves) {
      const end = await pretend().connect().give({ wifi: home, parts });
      assert.deepEqual(end, { isKept: false, why: "incomplete" }, name);
    }
    // The same for one who has a home already, or a key.
    const settled = pretend();
    await settled.connect().give({ wifi: home, parts: atHome() });
    const known = settled.connect(undefined, [credentialDigest(secret)]);
    const end = await known.give(only(changedPackage([])));
    assert.deepEqual(end, { isKept: false, why: "incomplete" });
    const free = pretend();
    await free.connect().give(gift());
    assert.deepEqual(await free.connect().give(only(program)), {
      isKept: false,
      why: "incomplete",
    });
  },
  "tell reports battery and charging only to his own app, never to a stranger": async () => {
    let reading: { readonly percent?: number; readonly isCharging?: boolean } = {
      percent: 82,
      isCharging: false,
    };
    const one = pretend({ battery: () => reading });
    const fresh = await one.connect().tell();
    assert.equal(fresh?.battery, 82);
    assert.equal(fresh?.isCharging, false);
    await one.connect().give(gift());
    const savedBefore = textOf(one, "package");

    reading = { percent: 4, isCharging: false };
    const stranger = await one.connect(undefined, []).tell();
    assert.ok(stranger?.asks);
    assert.equal(stranger?.battery, undefined);
    assert.equal(stranger?.isCharging, undefined);

    const check = one.connect();
    const refreshed = await check.tell();
    assert.equal(refreshed?.asks, undefined);
    assert.equal(refreshed?.battery, 4);
    assert.equal(refreshed?.isCharging, false);
    await check.leave();
    assert.equal(one.isGone(), true);
    assert.equal(textOf(one, "package"), savedBefore);

    const charging = pretend({ battery: () => ({ isCharging: true }) });
    const whileCharging = await charging.connect().tell();
    assert.equal(whileCharging?.battery, undefined);
    assert.equal(whileCharging?.isCharging, true);
  },
};

let failed = 0;
for (const [name, run] of Object.entries(checks)) {
  try {
    await run();
    console.log(`PASS  ${name}`);
  } catch (error) {
    failed += 1;
    console.log(`FAIL  ${name}\n${error instanceof Error ? error.stack?.slice(0, 1_200) : error}`);
  }
}
console.log(`${Object.keys(checks).length - failed} of ${Object.keys(checks).length} passed`);
process.exit(failed ? 1 : 0);
