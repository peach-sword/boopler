import { readdir, readFile, readlink } from "node:fs/promises";
import { basename, join } from "node:path";

import type { Gguf } from "./gguf.ts";

// How fast a model will probably be here, before anybody downloads 14 GB for it. Without the model, nobody can measure that. So it's an
// estimate from what the system says about the graphics chip, and the page calls it one. Once the model is here, his first words show it.
//
// We have only tried two computers: an Apple M4 Mac, and a laptop with a Radeon 890M. The large Gemma begins to speak after 0.5 to 1.1
// seconds on both of them. Without the graphics chip, the same laptop takes 24 seconds to read his instructions, instead of 3 to 7.

/** What would do the work. */
export type Chip =
  /** A graphics card with a memory of its own. */
  | { readonly kind: "card"; readonly bytes: number }
  /** A part of the processor. It uses the memory of the computer. */
  | { readonly kind: "inside"; readonly isStrong: boolean };

const [amd, intel, nvidia] = ["0x1002", "0x8086", "0x10de"];
/** With less than this, it isn't a card. Chips inside the processor get a small piece of the memory for themselves. */
const leastOnCard = 3 * 2 ** 30;

const read = (path: string) =>
  readFile(path, "utf8").then(
    (text) => text.trim(),
    () => "",
  );
const list = (path: string) => readdir(path).catch(() => [] as string[]);

/** Without a driver for Vulkan, llama.cpp uses the processor instead, and nobody hears of it. */
const driversFor = async (root: string) => {
  const places = ["etc", "usr/share", "usr/local/share", "run/opengl-driver/share"];
  const all = await Promise.all(places.map((one) => list(join(root, one, "vulkan/icd.d"))));
  const has = (name: RegExp) => all.flat().some((file) => name.test(file));
  return { [amd]: has(/radeon|amd/), [intel]: has(/intel/), [nvidia]: has(/nvidia|nouveau/) };
};

/** AMD tells how strong its chips are. The Radeon 890M has 32 units at 2,900 MHz, and two thirds of that should do. */
const isStrongAmd = async (root: string) => {
  const nodes = join(root, "sys/class/kfd/kfd/topology/nodes");
  const all = await Promise.all(
    (await list(nodes)).map((node) => read(join(nodes, node, "properties"))),
  );
  return all.some((text) => {
    const number = (name: string) => Number(new RegExp(`^${name} (\\d+)$`, "m").exec(text)?.[1]);
    // Before that, they can't do the sums that a model needs in one go.
    const isNew = number("gfx_target_version") >= 110_000;
    return isNew && number("simd_count") * number("max_engine_clk_fcompute") >= 60_000;
  });
};

const askNvidia = async () => {
  try {
    const { stdout } = Bun.spawn(
      ["nvidia-smi", "--query-gpu=memory.total", "--format=csv,noheader,nounits"],
      { stdout: "pipe", stderr: "ignore", timeout: 3_000 },
    );
    return await new Response(stdout).text();
  } catch {
    return "";
  }
};
/** One line for each card, in megabytes. The ones that use the memory of the computer have none of their own, and are strong. */
export const chipsInNvidia = (lines: string): readonly Chip[] =>
  lines
    .split("\n")
    .filter((line) => line.trim())
    .map((line) =>
      Number(line) > 0
        ? { kind: "card", bytes: Number(line) * 2 ** 20 }
        : { kind: "inside", isStrong: line.includes("N/A") },
    );

/** From the files in which Linux describes its hardware. */
export const chipsInLinux = async (
  root = "/",
  nvidiaSays = askNvidia,
): Promise<readonly Chip[]> => {
  const cards = join(root, "sys/class/drm");
  const drivers = await driversFor(root);
  const all = await Promise.all(
    (await list(cards))
      .filter((name) => /^card\d+$/.test(name))
      .map(async (name): Promise<readonly Chip[]> => {
        const its = join(cards, name, "device");
        const vendor = await read(join(its, "vendor"));
        if (!(drivers as Readonly<Record<string, boolean>>)[vendor]) return [];
        if (vendor === nvidia) return chipsInNvidia(await nvidiaSays());
        const bytes = Number(await read(join(its, "mem_info_vram_total")));
        if (bytes >= leastOnCard) return [{ kind: "card", bytes }];
        // Intel's newer ones have a driver of their own.
        const isStrong =
          vendor === amd
            ? await isStrongAmd(root)
            : basename(await readlink(join(its, "driver")).catch(() => "")) === "xe";
        return [{ kind: "inside", isStrong }];
      }),
  );
  return all.flat();
};

/** Our own program for a Mac only runs on Apple's chips, and all of those are strong enough. */
export const findChips = async (): Promise<readonly Chip[]> =>
  process.platform === "darwin" ? [{ kind: "inside", isStrong: true }] : chipsInLinux();

export type Weight = Pick<Gguf, "experts"> & { readonly bytes: number };

/** What the conversation takes besides the model. */
const besides = 1.5e9;
/**
 * So much a strong chip inside a processor can go through for each word. With 5.7 GB, his first word came after 0.9 seconds on the laptop, so
 * with this, it should be less than 2. After 3 seconds, nobody believes any more that he'll answer.
 */
const mostForInside = 10e9;
/** About nine tenths of such a model are its experts, and it only asks a few of them for each word. */
const busyBytesOf = ({ bytes, experts }: Weight) =>
  experts ? bytes * (0.1 + (0.9 * experts.used) / experts.all) : bytes;

/** Whether he'll probably answer quickly with it. */
export const isQuickWith = (weight: Weight, chips: readonly Chip[]) =>
  chips.some((chip) =>
    chip.kind === "card"
      ? weight.bytes + besides <= chip.bytes
      : chip.isStrong && busyBytesOf(weight) <= mostForInside,
  );
