import { readdir, readFile, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";

import { readGguf, type Gguf } from "./gguf.ts";

// The models that somebody has downloaded already, with whatever program. Our own llama.cpp can run most of them right where they are: without a
// copy, and also when that program isn't running. It only looks in the folders that these programs use, never through the whole computer.

export type ModelOnDisk = Omit<Gguf, "title" | "hasEyes"> & {
  readonly path: string;
  /** What people call it. */
  readonly name: string;
  /** The program that it belongs to, such as "LM Studio". */
  readonly program: string;
  readonly bytes: number;
};

export type OnDisk = {
  readonly files: readonly ModelOnDisk[];
  /** Programs with models that only they can run, such as Ollama on a newer Mac. Somebody has to open them. */
  readonly needed: readonly string[];
};

type Folder = { readonly program: string; readonly path: string };
export type Stores = {
  readonly ollama: readonly string[];
  readonly huggingFace: readonly string[];
  readonly others: readonly Folder[];
};

/** Where these programs keep their models. Nobody has to change that, but LM Studio lets people do it on a page. */
export const usualStores = async (
  home = homedir(),
  env: Readonly<Record<string, string | undefined>> = process.env,
  isMac = process.platform === "darwin",
): Promise<Stores> => {
  const [data, caches] = isMac
    ? [join(home, "Library/Application Support"), join(home, "Library/Caches")]
    : [env.XDG_DATA_HOME ?? join(home, ".local/share"), env.XDG_CACHE_HOME ?? join(home, ".cache")];
  const studio = join(home, ".lmstudio");
  const picked = await readFile(join(studio, "settings.json"), "utf8")
    .then((text) => (JSON.parse(text) as { downloadsFolder?: unknown }).downloadsFolder)
    .catch(() => undefined);
  return {
    ollama: [
      env.OLLAMA_MODELS ?? join(home, ".ollama/models"),
      // As a service on Linux.
      ...(isMac ? [] : ["/usr/share/ollama/.ollama/models", "/var/lib/ollama"]),
    ],
    // The same folder on every system. llama.cpp and MLX use it, too.
    huggingFace: [env.HF_HUB_CACHE ?? join(env.HF_HOME ?? join(home, ".cache/huggingface"), "hub")],
    others: [
      {
        program: "LM Studio",
        path: typeof picked === "string" ? picked : join(studio, "models"),
      },
      { program: "LM Studio", path: join(home, ".cache/lm-studio/models") },
      { program: "Jan", path: join(data, "Jan/data/llamacpp/models") },
      { program: "GPT4All", path: join(data, "nomic.ai/GPT4All") },
      { program: "Docker", path: join(env.MODELS_PATH ?? join(home, ".docker/models"), "bundles") },
      { program: "llama.cpp", path: env.LLAMA_CACHE ?? join(caches, "llama.cpp") },
      // Whoever only has the files often puts them here.
      { program: "", path: join(home, "models") },
    ],
  };
};

/** Models for searching, for pictures and for hearing are smaller, or come in another kind of file. */
const leastBytes = 500e6;
/** What a model needs besides, such as eyes, or the second part of a very large one. */
const isPart = (file: string) =>
  /mmproj|^mtp-|-(?!00001)\d{5}-of-\d{5}\.gguf$/i.test(basename(file));

/** Without its folder, and without how its numbers are written: `org/gemma-4-E4B-it-Q4_K_M.gguf` is `gemma-4-E4B-it`. */
export const plainName = (id: string) =>
  basename(id)
    .replace(/\.gguf$|:latest$/i, "")
    .replace(/-\d{5}-of-\d{5}$/, "")
    .replace(/[-_.](?:UD-)?(?:I?Q\d\w*|BF16|F16|F32|MXFP4\w*)$/i, "");
/** `gemma-4-E4B-it-qat-UD-Q4_K_XL.gguf` is "gemma 4 E4B" for people. */
export const shortName = (file: string) =>
  plainName(file)
    .replace(/[-_](?:it|instruct|chat|qat|gguf)(?=[-_]|$)/gi, "")
    .replace(/[-_]+/g, " ")
    .trim();
/** Jan and Docker call every file `model.gguf`. Jan's folder has the name, and Docker's only has a number. */
const nameOf = (path: string, title: string | undefined) => {
  if (!/^model\.gguf$/i.test(basename(path))) return shortName(path);
  const folder = basename(dirname(path));
  return folder === "model" ? (title ?? folder) : shortName(folder);
};

const filesIn = async (path: string) => {
  const all = await readdir(path, { recursive: true }).catch(() => []);
  return all.map((file) => join(path, file));
};
type Candidate = { readonly path: string; readonly program: string; readonly name?: string };

const inFolder = async ({ path, program }: Folder) => {
  const all = await filesIn(path);
  const files = all.filter((file) => file.endsWith(".gguf") && !isPart(file));
  return {
    files: files.map((file): Candidate => ({ path: file, program })),
    // Only LM Studio itself runs the ones for Apple's chips.
    needed: program && all.some((file) => file.endsWith(".safetensors")) ? [program] : [],
  };
};

/** One folder for each model, and some of them hold thousands of other files. */
const inHuggingFace = async (path: string) => {
  const folders = (await readdir(path).catch(() => [])).filter((one) => one.startsWith("models--"));
  const all = await Promise.all(
    folders.map((one) => inFolder({ path: join(path, one, "snapshots"), program: "Hugging Face" })),
  );
  return { files: all.flatMap(({ files }) => files), needed: [] };
};

/** Ollama has a list for each name, and it says which of its files is the model. */
const inOllama = async (path: string) => {
  const program = "Ollama";
  const lists = await filesIn(join(path, "manifests"));
  const all = await Promise.all(
    lists.map(async (file) => {
      const list = await readFile(file, "utf8")
        .then(
          (text) =>
            JSON.parse(text) as {
              readonly format?: string;
              readonly layers?: readonly { readonly mediaType: string; readonly digest: string }[];
            },
        )
        .catch(() => undefined);
      const its = list?.layers?.find(({ mediaType }) => mediaType.endsWith("ollama.image.model"));
      const [name = "", tag] = file.split("/").slice(-2);
      return {
        files:
          its && /^sha256:[0-9a-f]{64}$/.test(its.digest)
            ? [
                {
                  path: join(path, "blobs", its.digest.replace(":", "-")),
                  program,
                  name: tag === "latest" ? name : `${name}:${tag}`,
                },
              ]
            : [],
        needed: list?.format === "safetensors" ? [program] : [],
      };
    }),
  );
  return {
    files: all.flatMap(({ files }) => files),
    needed: all.flatMap(({ needed }) => needed),
  };
};

/** Only the ones that can use tools. Without those, he could only chat. */
export const findOnDisk = async (stores?: Stores): Promise<OnDisk> => {
  const { huggingFace, ollama, others } = stores ?? (await usualStores());
  const found: readonly { files: readonly Candidate[]; needed: readonly string[] }[] =
    await Promise.all([
      ...ollama.map(inOllama),
      ...others.map(inFolder),
      ...huggingFace.map(inHuggingFace),
    ]);
  const files = new Map<string, ModelOnDisk>();
  const needed = new Set(found.flatMap((one) => one.needed));
  for (const { name, path, program } of found.flatMap((one) => one.files)) {
    // Hugging Face only has links to its files, and two names can stand for the same one.
    const real = await realpath(path).catch(() => undefined);
    if (!real || files.has(real)) continue;
    const { size: bytes } = await stat(real);
    const its = bytes >= leastBytes ? await readGguf(real) : undefined;
    if (!its) continue;
    const { hasEyes, title, ...rest } = its;
    if (hasEyes || !its.canUseTools) {
      // Of 18 models that many people have, llama.cpp accepts 13 of Ollama's files, and only 9 of those have a form for tools.
      if (program === "Ollama") needed.add(program);
      continue;
    }
    files.set(real, { ...rest, name: name ?? nameOf(path, title), program, path: real, bytes });
  }
  return { files: [...files.values()], needed: [...needed] };
};
