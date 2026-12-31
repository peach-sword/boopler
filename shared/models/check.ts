import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { chmod, mkdtemp, readdir, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  DownloadError,
  openModels,
  type ModelFile,
  type ModelsOptions,
  type Progress,
} from "./models.ts";

import { llamaServerFor, LlamaServerError, startLlamaServer } from "./llama-server.ts";

// The download of large files from a made-up server on this computer, and a made-up llama-server without any model.

const sumOf = (bytes: Uint8Array) => new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
const noise = (size: number) => crypto.getRandomValues(new Uint8Array(size));

const start = async (options: ModelsOptions = {}) => {
  const folder = await mkdtemp(join(tmpdir(), "boopler-models-"));
  const [voice, words] = [noise(60_000), noise(50_000)];
  const contents: Record<string, Uint8Array> = { "/voice": voice, "/words": words };
  const now = {
    /** The line breaks after so many bytes. */
    breaksAfter: Number.POSITIVE_INFINITY,
    knowsRanges: true,
    status: 200,
    /** It answers, and then nothing comes. */
    isSilent: false,
    pieceMs: 0,
  };
  const asked: { path: string; from: number }[] = [];
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    development: false,
    fetch(request) {
      const { pathname: path } = new URL(request.url);
      const range = /bytes=(\d+)-/.exec(request.headers.get("range") ?? "");
      const from = range && now.knowsRanges ? Number(range[1]) : 0;
      asked.push({ path, from });
      if (now.status !== 200) return new Response("no", { status: now.status });
      const rest = contents[path]!.subarray(from);
      if (from > 0 && rest.length === 0) return new Response("no", { status: 416 });
      let sent = 0;
      return new Response(
        new ReadableStream({
          async pull(controller) {
            if (now.isSilent) return void (await Bun.sleep(10_000));
            if (now.pieceMs) await Bun.sleep(now.pieceMs);
            if (sent >= rest.length) return controller.close();
            if (sent >= now.breaksAfter) return controller.error(new Error("the line broke"));
            controller.enqueue(rest.slice(sent, sent + 10_000));
            sent += 10_000;
          },
        }),
        { status: from > 0 ? 206 : 200 },
      );
    },
  });
  const file = (path: string, bytes: Uint8Array, name: string): ModelFile => ({
    url: `http://127.0.0.1:${server.port}${path}`,
    sha256: sumOf(bytes),
    bytes: bytes.length,
    path: name,
  });
  const files = [file("/voice", voice, "speech/voice.bin"), file("/words", words, "words.bin")];
  const models = openModels(folder, { againMs: 5, silentMs: 200, ...options });
  return {
    asked,
    contents,
    file,
    files,
    folder,
    models,
    now,
    end: async () => {
      await server.stop(true);
      await rm(folder, { recursive: true, force: true });
    },
  };
};
const failsWith = (why: string) => (error: unknown) =>
  error instanceof DownloadError && error.why === why;

const doesNotStart =
  (why: string, details = "") =>
  (error: unknown) =>
    error instanceof LlamaServerError && error.why === why && error.details.includes(details);

/** It answers like llama-server, and does what its first argument says. */
const madeUpServer = async () => {
  const folder = await mkdtemp(join(tmpdir(), "boopler-llama-"));
  const program = join(folder, "llama-server");
  const code = `#!${process.execPath}
const [how, port] = ["--how", "--port"].map((name) => process.argv[process.argv.indexOf(name) + 1]);
await Bun.write(${JSON.stringify(join(folder, "pid"))}, String(process.pid));
if (how === "too-large") { console.error("ggml_vulkan: Failed to allocate pinned memory"); process.exit(1); }
if (how === "deaf") process.on("SIGTERM", () => {});
await Bun.sleep(how === "slow" ? 60_000 : 200);
Bun.serve({ hostname: "127.0.0.1", port: Number(port), fetch(request) {
  const { pathname } = new URL(request.url);
  if (pathname === "/health") return Response.json({ status: "ok" });
  if (request.headers.get("authorization") !== "Bearer " + process.env.LLAMA_API_KEY) return new Response("no", { status: 401 });
  if (pathname === "/crash") process.exit(3);
  return Response.json({ settings: Object.keys(process.env).filter((name) => name.startsWith("LLAMA_")) });
} });
`;
  await writeFile(program, code);
  await chmod(program, 0o755);
  const isAlive = async () => {
    const pid = Number(await readFile(join(folder, "pid"), "utf8"));
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  return { program, isAlive, end: () => rm(folder, { recursive: true, force: true }) };
};

const checks: Readonly<Record<string, () => Promise<void>>> = {
  "two files come as one thing with one progress": async () => {
    const { asked, contents, end, files, folder, models } = await start();
    assert.equal(await models.have(files), false);
    const progress: Progress[] = [];
    const isInPlace: boolean[] = [];
    const onProgress = (one: Progress) => {
      progress.push(one);
      if (one.done === one.all) isInPlace.push(existsSync(models.at(files.at(-1)!)));
    };
    await models.fetch(files, { onProgress });
    assert.deepEqual(progress[0], { done: 0, all: 110_000 });
    assert.deepEqual(progress.at(-1), { done: 110_000, all: 110_000 });
    // Checking a large file takes a while. So he says that all of it is there before he begins with that, and once more at the end.
    assert.deepEqual(isInPlace, [false, true]);
    assert.deepEqual(new Uint8Array(await readFile(models.at(files[0]!))), contents["/voice"]);
    assert.equal(await models.have(files), true);
    // Nothing is left beside them.
    assert.deepEqual((await readdir(folder)).toSorted(), ["checked.json", "speech", "words.bin"]);
    // They're there, so nobody asks for them again.
    const count = asked.length;
    await models.fetch(files);
    assert.equal(asked.length, count);
    await end();
  },

  "it goes on after a break, also after a restart": async () => {
    const { asked, end, files, folder, models, now } = await start();
    now.breaksAfter = 20_000;
    now.pieceMs = 5;
    await models.fetch([files[0]!]);
    assert.ok(asked.length > 1);
    assert.ok(asked[1]!.from > 0, "it began again");
    // Somebody stops it, and starts the program again.
    now.breaksAfter = Number.POSITIVE_INFINITY;
    now.pieceMs = 70;
    const stop = new AbortController();
    const why = new Error("not now");
    const work = models.fetch(files, {
      signal: stop.signal,
      onProgress: ({ done }) => done > 60_000 && stop.abort(why),
    });
    await assert.rejects(work, (error) => error === why);
    now.pieceMs = 0;
    const again = openModels(folder);
    await again.fetch(files);
    assert.ok(asked.at(-1)!.from > 0, "it began again");
    assert.equal(await again.have(files), true);
    await end();
  },

  "a server that can't go on in the middle": async () => {
    const { end, files, models, now } = await start();
    now.knowsRanges = false;
    now.pieceMs = 70;
    const stop = new AbortController();
    const work = models.fetch([files[0]!], {
      signal: stop.signal,
      onProgress: ({ done }) => done > 0 && stop.abort(),
    });
    await assert.rejects(work);
    await models.fetch([files[0]!]);
    assert.equal(await models.have([files[0]!]), true);
    await end();
  },

  "nobody gets a wrong file": async () => {
    const { contents, end, file, folder, models } = await start();
    const wrong = { ...file("/voice", contents["/voice"]!, "voice.bin"), sha256: "0".repeat(64) };
    await assert.rejects(models.fetch([wrong]), failsWith("wrong-sum"));
    assert.equal(await models.have([wrong]), false);
    assert.deepEqual(await readdir(folder), []);
    await end();
  },

  "everything else goes on while he checks a large file": async () => {
    const { end, file, folder, models } = await start();
    const large = new Uint8Array(100_000_000);
    // All of it is there already, as at the end of a download.
    await writeFile(join(folder, "large.bin.part"), large);
    let turns = 0;
    const others = setInterval(() => (turns += 1), 1);
    await models.fetch([file("/large", large, "large.bin")]);
    clearInterval(others);
    assert.ok(turns > 10, `the others only got ${turns} turns`);
    await end();
  },
  "a server has a shorter file, or an old part is too long": async () => {
    const { asked, contents, end, files, models, now } = await start();
    contents["/voice"] = contents["/voice"]!.subarray(0, 30_000);
    for (const knowsRanges of [true, false]) {
      now.knowsRanges = knowsRanges;
      await assert.rejects(models.fetch([files[0]!]), failsWith("offline"));
    }
    assert.ok(asked.length < 15, "it asked again and again");
    await writeFile(`${models.at(files[1]!)}.part`, noise(70_000));
    await models.fetch([files[1]!]);
    assert.equal(await models.have([files[1]!]), true);
    await end();
  },

  "half a file from before a crash was damaged": async () => {
    const { end, files, models } = await start();
    const [, words] = files;
    await writeFile(`${models.at(words!)}.part`, noise(30_000));
    await models.fetch([words!]);
    assert.equal(await models.have([words!]), true);
    await end();
  },

  "no internet, no room and no such file are different things": async () => {
    const { end, files, folder, models, now } = await start();
    now.status = 503;
    await assert.rejects(models.fetch(files), failsWith("offline"));
    now.status = 404;
    await assert.rejects(models.fetch(files), failsWith("failed"));
    now.status = 200;
    const full = openModels(folder, { freeBytes: async () => 1_000_050_000 });
    await assert.rejects(full.fetch(files), failsWith("no-room"));
    await end();
  },

  "somebody who goes silent gets asked again": async () => {
    const { asked, end, files, models, now } = await start();
    now.isSilent = true;
    const work = models.fetch([files[1]!]);
    await Bun.sleep(300);
    now.isSilent = false;
    await work;
    assert.ok(asked.length > 1);
    await end();
  },

  "somebody changes a file, or takes it away": async () => {
    const { end, files, models } = await start();
    await models.fetch(files);
    await utimes(models.at(files[0]!), new Date(), new Date(1_000));
    assert.equal(await models.have(files), false);
    await models.fetch(files);
    assert.equal(await models.have(files), true);
    await models.remove([files[0]!]);
    assert.equal(await models.have([files[0]!]), false);
    assert.equal(await models.have([files[1]!]), true);
    assert.equal(await stat(models.at(files[0]!)).catch(() => "gone"), "gone");
    await end();
  },

  "two at the same time download it once": async () => {
    const { asked, end, files, folder, models } = await start();
    await Promise.all([models.fetch(files), openModels(folder).fetch(files)]);
    assert.equal(asked.length, 2);
    await end();
  },

  "an archive gets unpacked": async () => {
    const { contents, end, file, folder, models } = await start();
    const inside = join(folder, "inside");
    await Bun.write(join(inside, "bin", "program"), "#!/bin/sh\necho hello\n");
    await Bun.$`tar -czf ${join(folder, "it.tar.gz")} -C ${inside} .`.quiet();
    contents["/archive"] = new Uint8Array(await readFile(join(folder, "it.tar.gz")));
    const archive: ModelFile = {
      ...file("/archive", contents["/archive"], "program"),
      isArchive: true,
    };
    await models.fetch([archive]);
    assert.equal(await models.have([archive]), true);
    assert.match(await readFile(join(models.at(archive), "bin", "program"), "utf8"), /hello/);
    // The program leaves something there, and that doesn't matter.
    await writeFile(join(models.at(archive), "log.txt"), "started");
    assert.equal(await models.have([archive]), true);
    await models.remove([archive]);
    assert.equal(await models.have([archive]), false);
    await end();
  },
};

const servers: typeof checks = {
  "there is a program for this computer, with a fixed address and a sum": async () => {
    for (const system of ["darwin-arm64", "linux-x64", "linux-arm64"]) {
      const { sha256, url } = llamaServerFor(system)!;
      assert.match(url, /\/download\/b\d+\/llama-b\d+-bin-.*\.tar\.gz$/);
      assert.match(sha256, /^[0-9a-f]{64}$/);
    }
    assert.equal(llamaServerFor("darwin-x64"), undefined);
  },

  "it starts, answers only us, and ends": async () => {
    const { end, isAlive, program } = await madeUpServer();
    process.env.LLAMA_ARG_MODEL = "/somebody/elses.gguf";
    const server = await startLlamaServer({ program, args: ["--how", "well"] });
    delete process.env.LLAMA_ARG_MODEL;
    assert.equal((await fetch(server.url)).status, 401);
    const answer = await server.request("/");
    assert.deepEqual(await answer.json(), { settings: ["LLAMA_API_KEY"] });
    assert.equal(await isAlive(), true);
    await server.stop();
    assert.equal(await isAlive(), false);
    await server.ended;
    await end();
  },

  "a proxy in the settings of the computer hears nothing": async () => {
    const heard: string[] = [];
    const proxy = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch(request) {
        heard.push(request.url);
        return new Response("from the proxy");
      },
    });
    const { end, program } = await madeUpServer();
    process.env.HTTP_PROXY = `http://127.0.0.1:${proxy.port}`;
    try {
      const server = await startLlamaServer({ program, args: ["--how", "well"] });
      const body = JSON.stringify({ messages: ["private"] });
      const answer = await server.request("/v1/chat/completions", { method: "POST", body });
      assert.deepEqual(await answer.json(), { settings: ["LLAMA_API_KEY"] });
      assert.deepEqual(heard, []);
      // Without this, Bun really takes the proxy. Otherwise the check would prove nothing.
      assert.equal(await (await fetch(server.url)).text(), "from the proxy");
      await server.stop();
    } finally {
      delete process.env.HTTP_PROXY;
      await proxy.stop(true);
      await end();
    }
  },

  "it ends by itself, and we hear about it": async () => {
    const { end, program } = await madeUpServer();
    const server = await startLlamaServer({ program, args: ["--how", "well"] });
    await server.request("/crash").catch(() => undefined);
    await server.ended;
    await server.stop();
    await end();
  },

  "a model that's too large isn't just any problem": async () => {
    const { end, program } = await madeUpServer();
    const tooLarge = startLlamaServer({ program, args: ["--how", "too-large"] });
    await assert.rejects(tooLarge, doesNotStart("no-memory", "pinned memory"));
    const tooSlow = startLlamaServer({ program, args: ["--how", "slow"], startMs: 500 });
    await assert.rejects(tooSlow, doesNotStart("failed"));
    const nobody = startLlamaServer({ program: "/nowhere", args: [] });
    await assert.rejects(nobody, doesNotStart("failed"));
    await end();
  },

  "somebody changes their mind while it starts": async () => {
    const { end, isAlive, program } = await madeUpServer();
    const stop = new AbortController();
    const why = new Error("not now");
    setTimeout(() => stop.abort(why), 500);
    const work = startLlamaServer({ program, args: ["--how", "slow"], signal: stop.signal });
    await assert.rejects(work, (error) => error === why);
    assert.equal(await isAlive(), false);
    await end();
  },

  "it doesn't listen, and ends all the same": async () => {
    const { end, isAlive, program } = await madeUpServer();
    const server = await startLlamaServer({ program, args: ["--how", "deaf"] });
    await server.stop();
    assert.equal(await isAlive(), false);
    await end();
  },

  "our program crashes, and the server ends with it": async () => {
    const { end, isAlive, program } = await madeUpServer();
    const code = `import { startLlamaServer } from ${JSON.stringify(join(import.meta.dir, "llama-server.ts"))};
await startLlamaServer({ program: ${JSON.stringify(program)}, args: ["--how", "well"] });
console.log("ready");
await Bun.sleep(60_000);`;
    const ours = Bun.spawn([process.execPath, "-e", code], { stdout: "pipe" });
    for await (const _ of ours.stdout) break;
    assert.equal(await isAlive(), true);
    ours.kill("SIGKILL");
    await ours.exited;
    for (let count = 0; count < 40 && (await isAlive()); count += 1) await Bun.sleep(100);
    assert.equal(await isAlive(), false);
    await end();
  },
};

const [only] = Bun.argv.slice(2);
let [passed, failed] = [0, 0];
for (const [name, run] of Object.entries({ ...checks, ...servers })) {
  if (only && !name.includes(only)) continue;
  try {
    await run();
    passed += 1;
    console.log(`PASS  ${name}`);
  } catch (error) {
    failed += 1;
    console.log(`FAIL  ${name}\n${error instanceof Error ? error.stack?.slice(0, 1_200) : error}`);
  }
}
console.log(`${passed} of ${passed + failed} checks of the models passed`);
process.exit(failed ? 1 : 0);
