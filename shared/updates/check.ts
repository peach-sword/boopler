import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import example from "./espressif-example.json";
import { offerPath, openUpdates, readOffer, type Updates } from "./offer.ts";
import { isNewer, isVersion, mostBytes, readProgram, type Bytes } from "./program.ts";
import { ourSource, type Source } from "./source.ts";
import { madeUpKey, madeUpProgram, signed, startMadeUpUpdates } from "./stand-in.ts";

// Whether our software only offers what he would take. Free, and nothing leaves this computer.
//   mise exec -- bun shared/updates/check.ts
const folder = await mkdtemp(join(tmpdir(), "boopler-updates-"));
const place = startMadeUpUpdates();
const { source, key, files, asked, bringOut } = place;

const log: string[] = [];
let count = 0;
const openFrom = async (from: Source, its: string) => {
  log.length = 0;
  const updates = await openUpdates({
    folder: its,
    source: from,
    log: (event, { problem = "" }) => log.push(`${event} ${String(problem)}`.trim()),
  });
  await updates.look();
  updates.close();
  return updates;
};
const open = (its = join(folder, `${(count += 1)}`)) => openFrom(source, its);
const ask = (updates: Updates, path: string, method = "GET") =>
  updates.answer(new Request(`https://192.168.1.5:8443${path}`, { method }));
// What a Boopler gets, in the order in which he asks.
const get = async (updates: Updates) => {
  const answer = ask(updates, offerPath);
  if (answer.status !== 200) return answer.status;
  const text = await answer.text();
  const offer = readOffer(text);
  assert.ok(offer && text.length <= 511, text);
  const program = ask(updates, offer.url);
  assert.equal(program.status, 200);
  const bytes: Bytes = new Uint8Array(await program.arrayBuffer());
  assert.equal(bytes.length, offer.size);
  assert.equal(readProgram(bytes, source.keys).version, offer.version);
  return offer.version;
};
const changed = (bytes: Bytes, change: (its: Buffer) => unknown): Bytes => {
  const its = Buffer.from(bytes);
  change(its);
  return its;
};
const sign = (program: Bytes) => signed(program, key.secret);
const good = sign(madeUpProgram("1.2.3"));
const addressIn = (url: unknown) =>
  readOffer(JSON.stringify({ version: "1.2.3", url, size: 1 }))?.url;

const checks: Readonly<Record<string, () => Promise<void> | void>> = {
  "as long as there's no key, nobody is asked and nothing is offered": async () => {
    // Once there's a key, the next check says how quiet it is until the address answers.
    assert.deepEqual(ourSource, { from: "https://updates.boopler.ai", keys: [] });
    bringOut("1.0.0");
    for (const from of [ourSource, { ...source, keys: [] }]) {
      const its = join(folder, "quiet");
      asked.length = 0;
      const updates = await openFrom(from, its);
      assert.deepEqual(
        [ask(updates, offerPath).status, ask(updates, "/boopler/1.0.0.bin").status],
        [404, 404],
      );
      assert.deepEqual([asked, log, existsSync(its)], [[], [], false]);
    }
  },
  "what Espressif's own tool has signed counts": () => {
    const block = Buffer.from(example.block, "base64");
    const bytes = Buffer.concat([
      madeUpProgram("1.2.3"),
      block,
      Buffer.alloc(4_096 - block.length, 0xff),
    ]);
    assert.equal(readProgram(bytes, [example.key]).version, "1.2.3");
    assert.throws(() => readProgram(bytes, source.keys), /haven't signed/);
  },
  "nothing else is a program for him": () => {
    const secret = madeUpKey().secret;
    const refused: Readonly<Record<string, readonly [Bytes, RegExp]>> = {
      "somebody else's": [signed(madeUpProgram("1.2.3"), secret), /haven't signed/],
      "one without a signature": [madeUpProgram("1.2.3"), /haven't signed/],
      "one that's changed": [changed(good, (its) => (its[5_000]! ^= 1)), /haven't signed/],
      "a changed version": [changed(good, (its) => its.write("9", 48)), /haven't signed/],
      "a changed signature": [changed(good, (its) => (its[8_192 + 900]! ^= 1)), /haven't signed/],
      "a changed checksum": [changed(good, (its) => (its[8_192 + 1_196]! ^= 1)), /haven't signed/],
      "somebody else's key in it": [
        changed(good, (its) =>
          its.set(signed(madeUpProgram("1.2.3"), secret).subarray(8_228, 8_612), 8_228),
        ),
        /haven't signed/,
      ],
      "one for another chip": [
        sign(changed(madeUpProgram("1.2.3"), (its) => its.writeUInt16LE(9, 12))),
        /no program for him/,
      ],
      "one that's cut off": [good.slice(0, -100), /no program for him/],
      nothing: [new Uint8Array(), /no program for him/],
      "one that's too large": [sign(madeUpProgram("1.2.3", mostBytes)), /too large/],
      "one without three numbers": [sign(madeUpProgram("1")), /three numbers/],
    };
    for (const [name, [bytes, why]] of Object.entries(refused))
      assert.throws(() => readProgram(bytes, source.keys), why, name);
    // The largest that fits.
    const largest = sign(madeUpProgram("1.2.3", mostBytes - 4_096));
    assert.equal(readProgram(largest, source.keys).bytes.length, mostBytes);
  },
  "he gets the newest one, and never an older one": async () => {
    const its = join(folder, "newest");
    bringOut("1.2.3");
    assert.equal(await get(await open(its)), "1.2.3");
    for (const [version, wanted] of [
      ["1.2.2", "1.2.3"],
      ["1.2.3", "1.2.3"],
      ["1.10.0", "1.10.0"],
      ["1.9.9", "1.10.0"],
      ["2.0.0", "2.0.0"],
    ] as const) {
      bringOut(version);
      const updates = await open(its);
      assert.equal(await get(updates), wanted, version);
      assert.equal(ask(updates, "/boopler/1.2.2.bin").status, 404);
    }
    assert.deepEqual(await readdir(its), ["program.bin"]);
    // Without the internet, he still gets the last one.
    await place.stop();
    assert.equal(await get(await open(its)), "2.0.0");
    place.comeBack();
    assert.deepEqual(log, []);
  },
  "the last good one stays if the next one is broken": async () => {
    const its = join(folder, "broken");
    bringOut("1.2.3");
    assert.equal(await get(await open(its)), "1.2.3");
    const next = signed(madeUpProgram("1.2.4"), key.secret);
    const offer = { version: "1.2.4", url: "/boopler/1.2.4.bin", size: next.length };
    const broken: Readonly<Record<string, readonly [string, Bytes, RegExp]>> = {
      "not signed by us": [
        JSON.stringify(offer),
        signed(madeUpProgram("1.2.4"), madeUpKey().secret),
        /haven't signed/,
      ],
      "cut off": [JSON.stringify(offer), next.slice(0, 5_000), /as long as it should be/],
      "longer than it says": [JSON.stringify({ ...offer, size: 5_000 }), next, /too long/],
      "another version in it": [
        JSON.stringify({ ...offer, version: "1.2.5" }),
        next,
        /another version/,
      ],
      "no JSON": ["<html>", next, /nobody can read/],
      "an endless answer": ["x".repeat(600), next, /too long/],
      "another host": [
        JSON.stringify({ ...offer, url: "https://a.example/boopler/1.2.4.bin" }),
        next,
        /nobody can read/,
      ],
    };
    for (const [name, [text, bytes, why]] of Object.entries(broken)) {
      files.set(offerPath, text);
      files.set(offer.url, bytes);
      assert.equal(await get(await open(its)), "1.2.3", name);
      assert.match(log.join(), why, name);
    }
  },
  "it's quiet if nobody answers, and looks again soon": async () => {
    bringOut("1.2.3");
    asked.length = 0;
    await place.stop();
    const updates = await open();
    await updates.look();
    assert.equal(ask(updates, offerPath).status, 404);
    place.comeBack();
    await updates.look();
    assert.equal(await get(updates), "1.2.3");
    await updates.look();
    assert.deepEqual(asked, [offerPath, "/boopler/1.2.3.bin"]);
    assert.deepEqual(log, ["update-kept"]);
  },
  "it's quiet if there's nothing, and looks once a day": async () => {
    files.clear();
    asked.length = 0;
    await (await open()).look();
    assert.deepEqual([asked, log], [[offerPath], []]);
    // A broken one is still broken an hour later.
    bringOut("1.2.3");
    files.set("/boopler/1.2.3.bin", madeUpProgram("1.2.3"));
    asked.length = 0;
    await (await open()).look();
    assert.deepEqual(asked, [offerPath, "/boopler/1.2.3.bin"]);
  },
  "nobody can swap it on the disk": async () => {
    const its = join(folder, "swapped");
    bringOut("1.2.3");
    const updates = await open(its);
    const file = join(its, "program.bin");
    assert.deepEqual(
      new Uint8Array(await readFile(file)),
      new Uint8Array(files.get("/boopler/1.2.3.bin") as Bytes),
    );
    await writeFile(file, signed(madeUpProgram("9.9.9"), madeUpKey().secret));
    assert.equal(await get(updates), "1.2.3", "while it runs");
    files.clear();
    assert.equal(await get(await open(its)), 404, "after a new start");
    assert.match(log.join(), /update-dropped we haven't signed this/);
  },
  "he can only get these two": async () => {
    bringOut("1.2.3");
    const updates = await open();
    for (const path of [
      "/boopler/",
      "/boopler/1.2.4.bin",
      "/boopler/../ca.key",
      "/boopler/program.bin",
      "/boopler/manifest.json/",
    ])
      assert.equal(ask(updates, path).status, 404, path);
    for (const method of ["POST", "PUT", "DELETE"])
      assert.equal(ask(updates, offerPath, method).status, 405, method);
  },
  "versions are three numbers": () => {
    for (const version of ["0.0.0", "1.2.3", "999.999.999"]) assert.ok(isVersion(version), version);
    for (const version of [
      "1",
      "1.2",
      "1.2.3.4",
      "1.2.1000",
      "01.2.3",
      "1.2.3-a",
      " 1.2.3",
      "1.2.-3",
      1,
      null,
    ])
      assert.ok(!isVersion(version), String(version));
    assert.ok(
      isNewer("1.0.0", "0.999.999") && isNewer("0.10.0", "0.9.99") && !isNewer("1.2.3", "1.2.3"),
    );
  },
  "an address stays on the host and below /boopler/": () => {
    const longest = `/boopler/${"x".repeat(146)}.bin`;
    assert.equal(longest.length, 159);
    for (const url of ["/boopler/1.2.3.bin", "/boopler/small-1.0.0.bin", longest])
      assert.equal(addressIn(url), url);
    for (const url of [
      "//a.example/boopler/x.bin",
      "/x.bin",
      "/boopler/../x.bin",
      "/boopler/..bin",
      "/boopler/a/b.bin",
      "/boopler/x",
      "/boopler/%2e%2e.bin",
      "/boopler/x.bin?y",
      "\\boopler\\x.bin",
      longest.replace("x", "xx"),
      undefined,
      5,
    ])
      assert.equal(addressIn(url), undefined, String(url));
    for (const size of [0, -1, 1.5, mostBytes + 1, "1", null])
      assert.equal(
        readOffer(JSON.stringify({ version: "1.2.3", url: "/boopler/x.bin", size })),
        undefined,
        String(size),
      );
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
await place.stop();
await rm(folder, { recursive: true, force: true });
console.log(`${Object.keys(checks).length - failed} of ${Object.keys(checks).length} passed`);
process.exit(failed ? 1 : 0);
