import { join } from "node:path";
import { parseArgs } from "node:util";

/*
 * The app in a browser, next to a Boopler that one can press. Nothing in here is real, so it needs no key, no Bluetooth and no account:
 *   mise exec -- bun phone/practice/serve.ts --port 24890
 */
let { values } = parseArgs({
  options: {
    port: { type: "string", default: "24890" },
    /** What `build.ts` has made, so the page is exactly the one that the native app has inside. */
    page: { type: "string" },
  },
});

const root = join(import.meta.dir, "../..");
const look = join(root, "app/actions/public");

const document = (title: string, code: string, style = "") => `<!doctype html>
<html lang="en"${style && ` style="${style}"`}>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
  <meta name="color-scheme" content="light dark" />
  <title>${title}</title>
  <link rel="icon" href="data:," />
  <link rel="stylesheet" href="theme.css" />
  <link rel="stylesheet" href="app.css" />
  <body></body>
  <script type="module" src="${code}"></script>
</html>`;

/** As much as an iPhone keeps for itself. */
const iphone = "--safe-top: 54px; --safe-bottom: 26px";

async function script(entry: string) {
  let built = await Bun.build({
    entrypoints: [join(import.meta.dir, "..", entry)],
    target: "browser",
    define: { "process.env.NODE_ENV": '"production"' },
  });
  if (!built.success) throw new AggregateError(built.logs, `${entry} can't be built`);
  return new Response(built.outputs[0], {
    headers: { ...forTheApp, "Content-Type": "text/javascript" },
  });
}
/** The app has no origin in there, so it has to be allowed to load its own script, font and pictures. */
const forTheApp = { "Access-Control-Allow-Origin": "*" };
const html = (text: string) => new Response(text, { headers: { "Content-Type": "text/html" } });
const file = (path: string) => new Response(Bun.file(path), { headers: forTheApp });
const isName = (name: string) => /^[A-Za-z-]+\.avif$/.test(name);

const server = Bun.serve({
  hostname: "localhost",
  port: Number(values.port),
  routes: {
    "/": () => html(document("Boopler on the phone", "practice.js")),
    "/app.html": async () =>
      html(
        values.page
          ? (await Bun.file(values.page).text()).replace("<html", `<html style="${iphone}"`)
          : document("Boopler", "app.js", iphone),
      ),
    "/practice.js": () => script("practice/page.tsx"),
    "/app.js": () => script("page/entry.tsx"),
    "/theme.css": () => file(join(root, "app/ui/public/lib/theme.css")),
    "/app.css": () => file(join(look, "app.css")),
    "/fonts/inter.woff2": () => file(join(look, "fonts/inter.woff2")),
    "/pictures/:name": async ({ params: { name } }) => {
      if (!isName(name)) return new Response("Not Found", { status: 404 });
      let his = join(look, "puck", name);
      return file(
        (await Bun.file(his).exists()) ? his : join(root, "../shared/rooms/pictures", name),
      );
    },
  },
});
console.log(`Open ${server.url}`);
