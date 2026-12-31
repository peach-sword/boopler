import { mkdir, symlink, truncate, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { DownloadError, type Models } from "../../models/models.ts";

// A made-up computer, to try out what he finds on one, and what he makes of it. Its files are as large as real ones, take no room, and only have
// a beginning. And nothing ever gets downloaded.

type Field = string | number | readonly string[];
const small = (value: number) => {
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32LE(value);
  return bytes;
};
const large = (value: number) => Buffer.concat([small(value), small(0)]);
const text = (value: string) =>
  Buffer.concat([large(Buffer.byteLength(value)), Buffer.from(value)]);

/** The beginning of a model for llama.cpp, see `gguf.ts`. */
export const madeUpModel = (architecture: string, more: Readonly<Record<string, Field>> = {}) => {
  const fields: Readonly<Record<string, Field>> = {
    "general.architecture": architecture,
    [`${architecture}.context_length`]: 131_072,
    "tokenizer.ggml.tokens": ["<bos>", "<eos>", "a"],
    "tokenizer.chat_template": "{% if tools %}{{ tools }}{% endif %}",
    ...more,
  };
  const all = Object.entries(fields).map(([name, value]) =>
    Buffer.concat([
      text(name),
      ...(typeof value === "string"
        ? [small(8), text(value)]
        : typeof value === "number"
          ? [small(4), small(value)]
          : [small(9), small(8), large(value.length), ...value.map(text)]),
    ]),
  );
  return Buffer.concat([Buffer.from("GGUF"), small(3), large(0), large(all.length), ...all]);
};

/** With `gigabytes`, the file is that large. */
export const put = async (path: string, content: string | Buffer, gigabytes?: number) => {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, content);
  if (gigabytes) await truncate(path, gigabytes * 1e9);
};

/** One of Ollama's lists, and it says which of its files is the model. */
const listOf = (digest: string, more: object = {}, type = "model") =>
  JSON.stringify({
    layers: [{ mediaType: `application/vnd.ollama.image.${type}`, digest: `sha256:${digest}` }],
    ...more,
  });

/** A home folder with what the real programs leave there, also what he can't use. See `files.ts`. */
export const madeUpHome = async (home: string) => {
  const studio = join(home, "Big disk");
  const hub = join(home, ".cache/huggingface/hub/models--org--Llama-4-Scout-GGUF");
  const ollama = join(home, ".ollama/models");
  const lists = join(ollama, "manifests/registry.ollama.ai/library");
  const [five, six] = ["5".repeat(64), "6".repeat(64)];
  const llama = "Llama-4-Scout-17B-16E-Instruct-UD-Q2_K_XL";
  const eyes = { "mistral3.vision.block_count": 24 };
  const experts = { "llama4.expert_count": 16, "llama4.expert_used_count": 1 };
  await Promise.all([
    put(join(home, ".lmstudio/settings.json"), JSON.stringify({ downloadsFolder: studio })),
    put(join(studio, "org/Qwen3.5-9B-GGUF/Qwen3.5-9B-Q4_K_M.gguf"), madeUpModel("qwen35"), 5.7),
    // Its eyes, one that can't use tools, one that's too small, a broken one, and one that only LM Studio can run.
    put(join(studio, "org/Qwen3.5-9B-GGUF/mmproj-Qwen3.5-9B-F16.gguf"), madeUpModel("clip"), 0.9),
    put(
      join(studio, "org/nomic/nomic-embed.gguf"),
      madeUpModel("bert", { "tokenizer.chat_template": "" }),
      0.6,
    ),
    put(join(studio, "org/tiny/tiny.gguf"), madeUpModel("llama"), 0.1),
    put(join(studio, "org/broken/broken.gguf"), Buffer.from("GGUF\x03\0\0\0".padEnd(99, "?")), 2),
    put(join(studio, "mlx-community/gemma-4/model.safetensors"), "…"),
    // Hugging Face only has links to its files. This model is in two parts.
    put(join(hub, "blobs/abc"), madeUpModel("llama4", experts), 30),
    put(join(hub, `snapshots/1/${llama}-00002-of-00002.gguf`), madeUpModel("llama4"), 10),
    put(
      join(home, ".local/share/Jan/data/llamacpp/models/janhq/Jan-v3-4B-instruct-gguf/model.gguf"),
      madeUpModel("qwen3"),
      2.5,
    ),
    put(
      join(home, ".docker/models/bundles/sha256", five, "model/model.gguf"),
      madeUpModel("mistral3", { "general.name": "Ministral 3 8B" }),
      5.2,
    ),
    put(join(lists, "gemma4/e4b"), listOf(five)),
    put(
      join(ollama, `blobs/sha256-${five}`),
      madeUpModel("gemma4", { "general.name": "Source" }),
      5.5,
    ),
    // Mistral's eyes are in the same file, and the other one is for Apple's chips. Only Ollama can run them.
    put(join(lists, "mistral-small3.2/24b"), listOf(six)),
    put(join(ollama, `blobs/sha256-${six}`), madeUpModel("mistral3", eyes), 15.2),
    put(
      join(lists, "gemma4/latest"),
      listOf(five, { runner: "mlx", format: "safetensors" }, "tensor"),
    ),
  ]);
  await symlink("../../blobs/abc", join(hub, `snapshots/1/${llama}-00001-of-00002.gguf`));
};

const stepMs = 200;
/** Gets everything in a few seconds, however large it is, because only the progress is there. */
export const madeUpDownloads = (folder: string, takesMs = 12_000): Models => {
  const here = new Set<string>();
  /** What's there already after somebody has stopped it. */
  const parts = new Map<string, number>();
  return {
    at: ({ path }) => join(folder, path),
    have: async (files) => files.every(({ path }) => here.has(path)),
    fetch: async (files, { onProgress = () => undefined, signal } = {}) => {
      const all = files.reduce((sum, { bytes }) => sum + bytes, 0);
      const key = files.map(({ path }) => path).join(" ");
      for (let done = parts.get(key) ?? 0; done < all; done += (all * stepMs) / takesMs) {
        parts.set(key, done);
        onProgress({ done, all });
        await Bun.sleep(stepMs);
        if (signal?.aborted) throw new DownloadError("failed", "somebody has stopped it");
      }
      onProgress({ done: all, all });
      for (const { path } of files) here.add(path);
      parts.delete(key);
    },
    remove: async (files) => {
      for (const { path } of files) here.delete(path);
    },
  };
};

/** The system knows what a program is called. So this one is a real program, and it passes everything on to a made-up AI. */
export const startProgram = async (
  name: string,
  { key, model, to }: { key: string; model: string; to: string },
) => {
  const its = Bun.spawn([process.execPath, import.meta.path, to, model], {
    argv0: name,
    // It ends as soon as this is closed, also if we crash.
    stdin: "pipe",
    stdout: "pipe",
    env: { ...process.env, MADE_UP_KEY: key },
  });
  const { value } = await its.stdout.getReader().read();
  return { port: Number(new TextDecoder().decode(value)), stop: () => its.kill() };
};
if (import.meta.main && process.env.MADE_UP_KEY) {
  const [to, id] = process.argv.slice(2);
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    idleTimeout: 60,
    async fetch(request) {
      const { pathname: path } = new URL(request.url);
      if (path === "/v1/models") return Response.json({ object: "list", data: [{ id }] });
      if (request.method !== "POST") return new Response("Nothing here", { status: 404 });
      return fetch(`${to}${path}`, {
        proxy: false,
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${process.env.MADE_UP_KEY}`,
        },
        body: await request.text(),
        signal: request.signal,
      });
    },
  });
  console.log(server.port);
  process.stdin.on("end", () => process.exit()).resume();
}
