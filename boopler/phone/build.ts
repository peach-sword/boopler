import { join } from "node:path";
import { parseArgs } from "node:util";

import { Glob } from "bun";

/*
 * Makes one file of the whole page: its script, its styles, the font and all pictures. The native app has it inside, so it needs no internet:
 *   bun phone/build.ts --out <file.html>
 */
let { values } = parseArgs({ options: { out: { type: "string" } } });
if (!values.out) throw new Error("--out says where the page goes");

const root = join(import.meta.dir, "..");
const look = join(root, "app/actions/public");
const inside = async (path: string) => Buffer.from(await Bun.file(path).bytes()).toString("base64");
const text = (path: string) => Bun.file(path).text();

let built = await Bun.build({
  entrypoints: [join(import.meta.dir, "page/entry.tsx")],
  target: "browser",
  minify: true,
  define: { "process.env.NODE_ENV": '"production"' },
});
if (!built.success) throw new AggregateError(built.logs, "the page can't be built");

let pictures: Record<string, string> = {};
for (let folder of [join(look, "puck"), join(root, "../shared/rooms/pictures")])
  for await (let file of new Glob("*.avif").scan({ cwd: folder }))
    pictures[file.replace(".avif", "")] = await inside(join(folder, file));

let font = `data:font/woff2;base64,${await inside(join(look, "fonts/inter.woff2"))}`;
let styles = [
  await text(join(root, "app/ui/public/lib/theme.css")),
  (await text(join(look, "app.css"))).replace("./fonts/inter.woff2", font),
];
/** Nothing in there may end the element that it's in. */
const safe = (code: string) => code.replaceAll("</script", "<\\/script");

// It may load nothing from anywhere, and send nothing. Everything goes through the native app.
let policy = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  "img-src blob:",
  "font-src data:",
].join("; ");

let page = `<!doctype html>
<html lang="en">
<meta charset="utf-8" />
<meta http-equiv="Content-Security-Policy" content="${policy}" />
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, viewport-fit=cover" />
<meta name="color-scheme" content="light dark" />
<title>Boopler</title>
<style>${styles.join("\n")}</style>
<body></body>
<script>window.pictures = ${JSON.stringify(pictures)}</script>
<script type="module">${safe(await built.outputs[0]!.text())}</script>
</html>
`;
await Bun.write(values.out, page);
console.log(
  `${values.out}: ${(page.length / 1e6).toFixed(1)} MB, ${Object.keys(pictures).length} pictures`,
);
