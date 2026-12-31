# Models on somebody's own computer

Hearing, speaking and local AI need models, and small programs that run them. They have between 100 MB and 14 GB, so nobody gets them with the
software. They come once somebody wants them, and go again when nobody does.

```ts
let models = openModels(join(folder, "models"));
await models.fetch(files, { onProgress, signal });
```

- **Several files are one thing,** with one progress in bytes.
- **It goes on after a break,** also after the program has started again. It stops at once with an `AbortSignal`.
- **A file only gets its real name once its sum is right.** So whatever is there works. If only an old half was damaged, it gets one try from the
  beginning.
- **Everything else goes on while he checks the sum.** He reads the file piece by piece into the same place. A stream of a file that's still in memory
  never waits, so nobody else got a turn until its end: 13 seconds with 14 GB, in which he heard no press.
- **`have()` is quick.** It compares size and time with what was checked once, and reads no gigabytes. If somebody has touched a file, it counts
  as missing.
- **Everything that can go wrong has one word:** `offline`, `no-room`, `wrong-sum` or `failed`. 1 GB always stays free.
- **Nothing comes twice:** a second call waits for the first one, and a second program with the same folder gets told so.
- **Archives** (`.tar.gz`) get unpacked after their sum is right.

An address always has a fixed revision in it, such as `https://huggingface.co/<name>/resolve/<commit>/<file>`. Behind `main`, somebody can change
the file, and then its sum is wrong for everybody.

## The program that runs them

`llama-server` comes from the people behind [llama.cpp](https://github.com/ggml-org/llama.cpp) (MIT). It runs models that hear and models that think, on
the graphics card or on the processor. It has 18 MB on a Mac and 33 MB on Linux. Hearing and local AI each start one of their own.

```ts
let program = llamaServerFor(); // undefined on an old Mac with an Intel processor
await models.fetch([program, model]);
let server = await startLlamaServer({
  program: llamaServerIn(models.at(program)),
  args: ["-m", models.at(model)],
});
await server.request("/v1/chat/completions", { method: "POST", body, signal });
await server.stop();
```

- **Only we can use it.** It listens on this computer alone and wants a random key, so no other program and no website gets an answer.
- **Nothing goes through a proxy.** If the computer has one, Bun also uses it for requests to the computer itself. Then the proxy would hear every word. So
  use `server.request`, or give `fetch` the option `proxy: false`.
- **It never stays behind.** If our program ends or crashes, the server ends, too, and gives back its memory. A small shell in between takes care of that.
- **`no-memory` or `failed`** says why it didn't start.
- **A newer one:** take the build and its sums from the
  [releases](https://github.com/ggml-org/llama.cpp/releases) (`gh api repos/ggml-org/llama.cpp/releases/tags/<build>` has them as `digest`).

## Checks

They need no internet and no model, only a made-up server and a made-up `llama-server`:

```sh
mise exec -- bun run models-check
```
