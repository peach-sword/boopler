import { mkdir, mkdtemp, readdir, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inflateSync } from "node:zlib";

import { readPrivateJson } from "../../shared/private-file.ts";
import type { Answer, Boopler, OwnPicture, Spot } from "../app/state.ts";
import { createSavedFile } from "./saved-file.ts";

/** Still sharp in a large window on a fine screen, also when somebody zooms in a little. */
const longestSide = 2_880;
/** Phones take up to 108 million of them, and each one needs four bytes of memory for a moment. */
const maxPixels = 110_000_000;
export const maxPictureBytes = 60_000_000;
/** For so long, people can change their mind after they have picked a room instead. */
const keptForMs = 7 * 86_400_000;

type Id = Boopler["id"];
/** Since when nobody uses it is an ISO time. */
type Kept = Omit<OwnPicture, "isUsed"> & { unusedSince?: string | undefined };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isPositive = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value > 0;
const uuid = "[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}";
const isName = (value: unknown): value is string =>
  typeof value === "string" && new RegExp(`^${uuid}$`).test(value);
/** Only our own files are called like this, so nobody else's ever gets deleted. */
const fileName = (name: string) => `boopler-${name}.webp`;
const isOurFile = (file: string) => new RegExp(`^boopler-${uuid}\\.webp$`).test(file);

const between = (low: number, value: number, high: number) =>
  Number(Math.min(high, Math.max(low, value)).toFixed(4));

/** Never quite at an edge, because the picture would have to be endlessly large there. */
function readSpot(value: unknown): Spot | undefined {
  if (!isRecord(value)) return undefined;
  let { x, y, zoom } = value;
  if (!isPositive(x) || !isPositive(y) || !isPositive(zoom)) return undefined;
  return { x: between(0.01, x, 0.99), y: between(0.01, y, 0.99), zoom: between(1, zoom, 10) };
}

function readKept(value: unknown): Kept | undefined {
  if (!isRecord(value)) return undefined;
  let { light, name, ratio, unusedSince } = value;
  let spot = readSpot(value.spot);
  if (!isName(name) || !isPositive(ratio) || !spot) return undefined;
  return {
    name,
    ratio,
    light: isPositive(light) ? light : 0,
    spot,
    ...(typeof unusedSince === "string" ? { unusedSince } : {}),
  };
}

const isOver = ({ unusedSince }: Kept) =>
  unusedSince !== undefined && Date.parse(unusedSince) < Date.now() - keptForMs;

/** How bright it is on average, from 0 to 1. It's made so small that only one pixel is left, and a PNG says plainly what's in that one. */
async function lightOf(picture: Uint8Array) {
  let png = await new Bun.Image(picture).resize(1, 1, { filter: "box" }).png().bytes();
  let view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  // Every part has its length, its name, what's in it, and a check.
  for (let at = 8; at < png.length; at += view.getUint32(at) + 12) {
    if (String.fromCharCode(...png.subarray(at + 4, at + 8)) !== "IDAT") continue;
    let pixel = inflateSync(png.subarray(at + 8, at + 8 + view.getUint32(at)));
    let [, red = 0, green = red, blue = red] = pixel;
    return (0.2126 * red + 0.7152 * green + 0.0722 * blue) / 255;
  }
  return 0.5;
}

/** Smaller, and the right way up. Only the picture itself is left: where, when and with which camera it was taken isn't in the new one. */
const smaller = (photo: Uint8Array) =>
  new Bun.Image(photo, { maxPixels })
    .resize(longestSide, longestSide, { fit: "inside", withoutEnlargement: true })
    .webp({ quality: 84 })
    .bytes();

/** An iPhone's photos (HEIC) and AVIF are in the same kind of box, and its name is right at the beginning. */
const isInBox = (photo: Uint8Array) => String.fromCharCode(...photo.subarray(4, 8)) === "ftyp";

/**
 * Makes a JPEG of one of those, from `photo` to `photo.jpg`. On Linux, Bun can't open them, but many computers have this small program. On a
 * Mac, Bun can, but it forgets to turn them the right way up, and the Mac's own program doesn't.
 */
function converter() {
  if (process.platform === "darwin")
    return "/usr/bin/sips -s format jpeg -s formatOptions 95 photo --out photo.jpg".split(" ");
  let program = Bun.which("heif-dec") ?? Bun.which("heif-convert");
  return program && [program, "-q", "95", "photo", "photo.jpg"];
}

/** What it makes is somewhere else, and goes right away. If this computer can't do it, it's the same photo as before. */
async function outOfBox(photo: Uint8Array) {
  let command = isInBox(photo) && converter();
  if (!command) return photo;
  let desk = await mkdtemp(join(tmpdir(), "boopler-photo-"));
  try {
    await writeFile(join(desk, "photo"), photo);
    await Bun.spawn(command, {
      cwd: desk,
      stdio: ["ignore", "ignore", "ignore"],
      timeout: 30_000,
    }).exited;
    // If there are several pictures in it, each has a number.
    let [made] = (await readdir(desk)).filter((name) => name.endsWith(".jpg")).toSorted();
    return made ? await Bun.file(join(desk, made)).bytes() : photo;
  } finally {
    await rm(desk, { recursive: true, force: true });
  }
}

const refusals: Record<string, Answer> = {
  ERR_IMAGE_FORMAT_UNSUPPORTED: { ok: false, why: "picture-format" },
  ERR_IMAGE_TOO_MANY_PIXELS: { ok: false, why: "picture-too-large" },
  ERR_IMAGE_UNKNOWN_FORMAT: { ok: false, why: "picture-unreadable" },
  ERR_IMAGE_DECODE_FAILED: { ok: false, why: "picture-unreadable" },
};
const codeOf = (error: unknown) => (error as { code?: string } | undefined)?.code ?? "";

/**
 * People's own pictures of the places where their Booplers are. They stay in a folder on this computer, together with a list of whose they
 * are. People choose where the program keeps its things, so other files can be around. None of them is ever touched.
 */
export async function openOwnPictures(
  profileDir: string,
  onChange: () => void,
  onProblem: (error: unknown) => void,
) {
  let folder = join(profileDir, "boopler-pictures");
  let list = join(folder, "pictures.json");
  const pathOf = (name: string) => join(folder, fileName(name));
  let kept = new Map<Id, Kept>();
  // He also works without his picture, so a damaged list is no reason not to start.
  let saved = await readPrivateJson(list).catch(onProblem);
  /** Without a list of ours, nobody knows whose files these are. */
  let isOurs = saved?.version === 1 && isRecord(saved.pictures);
  for (let [id, value] of isOurs ? Object.entries(saved?.pictures ?? {}) : []) {
    let one = readKept(value);
    if (one && Bun.file(pathOf(one.name)).size > 0) kept.set(id, one);
  }
  let { done, save } = createSavedFile(
    list,
    () => ({ version: 1, pictures: Object.fromEntries(kept) }),
    onProblem,
  );

  const isKept = (name: string) => [...kept.values()].some((one) => one.name === name);
  const take = (file: string) => rm(join(folder, file), { force: true });
  // Pictures of ours that a crash has left behind.
  let known = new Set([...kept.values()].map(({ name }) => fileName(name)));
  for (let file of isOurs ? await readdir(folder) : [])
    if (isOurFile(file) && !known.has(file)) await take(file).catch(onProblem);

  /** The list comes before the first picture. So after a crash, there's always one that says what's ours. */
  async function makeList() {
    await mkdir(folder, { recursive: true, mode: 0o700 });
    if (await Bun.file(list).exists()) await rename(list, `${list}.${Date.now()}.old`);
    save();
    await done();
    isOurs = true;
  }
  let making: Promise<void> | undefined;
  /** Whoever gives a picture in the same moment waits for the same list. */
  async function begin() {
    if (isOurs) return;
    making ??= makeList().finally(() => {
      making = undefined;
    });
    await making;
  }

  function put(id: Id, next: Kept | undefined) {
    let before = kept.get(id);
    if (next) kept.set(id, next);
    else if (!kept.delete(id)) return;
    onChange();
    save();
    if (before && before.name !== next?.name) take(fileName(before.name)).catch(onProblem);
  }

  return {
    of(id: Id): OwnPicture | undefined {
      let one = kept.get(id);
      if (!one) return undefined;
      let { unusedSince, ...picture } = one;
      return { ...picture, isUsed: unusedSince === undefined };
    },

    /** Somebody gives him one, in whatever format. He hangs in it from now on. */
    async give(id: Id, photo: Uint8Array): Promise<Answer> {
      let picture: Uint8Array;
      try {
        picture = await smaller(await outOfBox(photo));
      } catch (error) {
        let refusal = refusals[codeOf(error)];
        if (!refusal) throw error;
        return refusal;
      }
      let { height, width } = await new Bun.Image(picture).metadata();
      let light = await lightOf(picture);
      let name: string = crypto.randomUUID();
      await begin();
      await writeFile(pathOf(name), picture, { mode: 0o600 });
      // Nearly all of it can be seen like that.
      put(id, { name, ratio: width / height, light, spot: { x: 0.5, y: 0.42, zoom: 1 } });
      return { ok: true };
    },

    /** With a spot, he hangs in it again. */
    place(id: Id, wanted: Spot) {
      let one = kept.get(id);
      let spot = readSpot(wanted);
      if (one && spot) put(id, { ...one, spot, unusedSince: undefined });
    },
    /** Somebody picks a room instead. */
    putAway(id: Id) {
      let one = kept.get(id);
      if (one && !one.unusedSince) put(id, { ...one, unusedSince: new Date().toISOString() });
    },
    remove: (id: Id) => put(id, undefined),
    /** Only of those who are still here, and only for a while if nobody uses them. */
    tidy(ids: readonly Id[]) {
      for (let [id, one] of kept) if (!ids.includes(id) || isOver(one)) put(id, undefined);
    },

    /** Only a picture that belongs to somebody, whatever is asked for. */
    read: (name: string) => (isKept(name) ? Bun.file(pathOf(name)) : undefined),
    saved: done,
  };
}
