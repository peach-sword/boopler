import { join } from "node:path";

/*
 * Makes the icon in the forms that Linux and the Mac want, from `window/icon.svg`. Only needed after somebody has changed that one. It
 * takes `rsvg-convert` (librsvg).
 */
const folder = join(import.meta.dir, "..", "window");

const png = async (size: number) =>
  new Uint8Array(
    await new Response(
      Bun.spawn(["rsvg-convert", "-w", `${size}`, "-h", `${size}`, join(folder, "icon.svg")])
        .stdout,
    ).arrayBuffer(),
  );

await Bun.write(join(folder, "icon.png"), await png(512));

/** A Mac icon is a list of pictures, each one with a name for its size. */
const macSizes = { icp4: 16, ic11: 32, ic12: 64, ic07: 128, ic08: 256, ic09: 512, ic10: 1024 };
const block = (name: string, content: Uint8Array) => {
  let bytes = new Uint8Array(8 + content.length);
  bytes.set(new TextEncoder().encode(name));
  new DataView(bytes.buffer).setUint32(4, bytes.length);
  bytes.set(content, 8);
  return bytes;
};
let pictures = await Promise.all(
  Object.entries(macSizes).map(async ([name, size]) => block(name, await png(size))),
);
await Bun.write(join(folder, "icon.icns"), block("icns", Buffer.concat(pictures)));
