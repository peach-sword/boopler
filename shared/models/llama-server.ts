import { join } from "node:path";

import type { ModelFile } from "./models.ts";

// llama.cpp's own server runs the models that hear, and the ones that think, on almost every computer. It's one small program for each
// system, made by the people behind llama.cpp, with an MIT license: https://github.com/ggml-org/llama.cpp

// The first ones that hear are from December 2026. Whoever takes a newer one has to take its sums from the same page.
const build = "b13792";
const releases = `https://github.com/ggml-org/llama.cpp/releases/download/${build}`;

// The ones for Linux use every graphics card that speaks Vulkan, and the processor if there's none.
const programs: Readonly<
  Record<string, Pick<ModelFile, "bytes" | "sha256"> & { readonly name: string }>
> = {
  "darwin-arm64": {
    name: "macos-arm64",
    bytes: 17_968_696,
    sha256: "9a8e82addf5aefb2f08de4264abaa7f9cf4647c045371f86dd74c5feba30abd2",
  },
  "linux-arm64": {
    name: "ubuntu-vulkan-arm64",
    bytes: 28_481_597,
    sha256: "9e1428da6f78922ebd55e19117c215fa3f415fd01957ac800647f5fe2b900ad5",
  },
  "linux-x64": {
    name: "ubuntu-vulkan-x64",
    bytes: 33_064_020,
    sha256: "1dd2989e86cff8376f7bfa9a037258a86c8c753703b320df6c3185f167ab847c",
  },
};

/** What to download for this computer. Undefined if there's none for it, such as for an old Mac with an Intel processor. */
export const llamaServerFor = (
  system = `${process.platform}-${process.arch}`,
): ModelFile | undefined => {
  const its = programs[system];
  if (!its) return undefined;
  const { bytes, name, sha256 } = its;
  const url = `${releases}/llama-${build}-bin-${name}.tar.gz`;
  return { url, sha256, bytes, path: `llama-${name}-${build}`, isArchive: true };
};

/** The program itself in the unpacked folder. */
export const llamaServerIn = (folder: string) => join(folder, `llama-${build}`, "llama-server");

/** The model needs more memory than there is, or something else is wrong. */
export class LlamaServerError extends Error {
  constructor(
    readonly why: "no-memory" | "failed",
    message: string,
    /** The last lines that it wrote. They can name files and folders, so they never go into a log. */
    readonly details = "",
  ) {
    super(message);
    this.name = "LlamaServerError";
  }
}

export type LlamaServer = {
  /** Such as `http://127.0.0.1:41873`. */
  readonly url: string;
  /** Without it, the server answers nobody: no other program on this computer, and no website in a browser. */
  readonly key: string;
  /** Asks the server, with its key. Whoever uses `fetch` instead also needs `proxy: false`, see below. */
  readonly request: (
    path: string,
    init?: RequestInit & { readonly headers?: Readonly<Record<string, string>> },
  ) => Promise<Response>;
  /** Resolves as soon as it has ended, also when nobody has stopped it. */
  readonly ended: Promise<void>;
  readonly stop: () => Promise<void>;
};

// A large model comes from the disk, and an old one is slow.
const longestStartMs = 180_000;
const lookEveryMs = 100;
const lastWords = 4_000;

// It would go on with gigabytes in memory if this program crashed. So a small shell stands in between: it notices when nobody holds
// the other end of its input any more, and ends the server. A signal to the shell goes on to the server, and only interrupts the waiting.
const together = `exec 3<&0
"$@" 3<&- </dev/null &
server=$!
{ cat <&3 >/dev/null; kill "$server"; sleep 2; kill -9 "$server"; } 2>/dev/null &
watcher=$!
trap 'kill "$server" 2>/dev/null' TERM INT
wait "$server"
code=$?
while kill -0 "$server" 2>/dev/null; do
  wait "$server"
  code=$?
done
kill "$watcher" 2>/dev/null
exit $code`;

/** Nobody listens there right now. */
const freePort = () => {
  const listener = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
  const { port } = listener;
  listener.stop(true);
  return port;
};

/**
 * Some computers send everything through a proxy, and Bun also does that with requests to this very computer. Then the proxy would get
 * the key, and everything that somebody has said.
 */
const direct = { proxy: false } as const;

const outOfMemory =
  /out of memory|failed to allocate|unable to allocate|OutOfDeviceMemory|bad_alloc/i;

/** Starts it and waits until it can answer. `args` say what it should do, such as `["-m", "/…/model.gguf"]`. */
export const startLlamaServer = async ({
  args,
  program,
  signal,
  startMs = longestStartMs,
}: {
  readonly program: string;
  readonly args: readonly string[];
  readonly signal?: AbortSignal;
  readonly startMs?: number;
}): Promise<LlamaServer> => {
  signal?.throwIfAborted();
  const port = freePort();
  const key = Buffer.from(crypto.getRandomValues(new Uint8Array(24))).toString("base64url");
  const url = `http://127.0.0.1:${port}`;
  // Its settings can also come from the environment. Only ours count.
  const environment = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !name.startsWith("LLAMA_")),
  );
  const fixed = ["--host", "127.0.0.1", "--port", String(port), "--no-ui", "--offline"];
  const server = Bun.spawn(["/bin/sh", "-c", together, "sh", program, ...fixed, ...args], {
    // Every program on this computer can read arguments, but not this.
    env: { ...environment, LLAMA_API_KEY: key },
    stdin: "pipe",
    stdout: "ignore",
    stderr: "pipe",
  });
  let words = "";
  const listening = (async () => {
    const decoder = new TextDecoder();
    for await (const bytes of server.stderr)
      words = (words + decoder.decode(bytes, { stream: true })).slice(-lastWords);
  })().catch(() => undefined);
  let hasEnded = false;
  const ended = server.exited.then(async () => {
    hasEnded = true;
    await server.stdin.end();
  });
  const stop = async () => {
    // Then the shell asks the server to end, and two seconds later nobody asks any more.
    await server.stdin.end();
    await ended;
  };

  const request: LlamaServer["request"] = (path, init) =>
    fetch(`${url}${path}`, {
      ...init,
      ...direct,
      headers: { ...init?.headers, authorization: `Bearer ${key}` },
    });

  const until = performance.now() + startMs;
  const isStarting = () => !hasEnded && signal?.aborted !== true && performance.now() < until;
  while (isStarting()) {
    const answer = await fetch(`${url}/health`, {
      ...direct,
      signal: AbortSignal.timeout(1_000),
    }).catch(() => undefined);
    if (answer?.ok) return { url, key, request, ended, stop };
    await Promise.race([Bun.sleep(lookEveryMs), ended]);
  }
  await stop();
  signal?.throwIfAborted();
  await listening;
  throw new LlamaServerError(
    outOfMemory.test(words) ? "no-memory" : "failed",
    `llama-server didn't start (${server.exitCode ?? server.signalCode})`,
    words,
  );
};
