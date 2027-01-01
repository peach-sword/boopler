import { existsSync } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { parseArgs } from "node:util";

import { Glob, type BunPlugin } from "bun";

import { assets } from "./app/assets.ts";

/*
 * Makes one file of the whole program: Bun, the program, and its page. Remix compiles what the browser gets only once somebody asks for
 * it, and the compilers for that can't be part of one file. So everything gets compiled here, and the finished files go into it.
 */
if (process.env.NODE_ENV !== "production") throw new Error("Use `bun run build`");

let { values } = parseArgs({
  options: {
    /** Such as `bun-darwin-arm64`. Without it, it's for this computer. */
    target: { type: "string" },
    out: { type: "string", default: join(import.meta.dir, "build", "boopler") },
  },
});

const root = import.meta.dir;
const made = join(root, "build", "page");
await rm(made, { recursive: true, force: true });
await mkdir(join(made, "files"), { recursive: true });

/** What `app/assets.ts` answers for each file, so the program doesn't have to ask it. */
let entries: Record<string, unknown> = {};
let hrefs: Record<string, string> = {};
let wanted = new Set<string>();
for (let files of ["app/**/public/**", "../shared/rooms/pictures/*"])
  for await (let file of new Glob(files).scan({ cwd: root, onlyFiles: true })) {
    if (/\.tsx?$/.test(file)) {
      let entry = await assets.getScriptEntry(file);
      entries[file] = entry;
      // Some files only come once a browser needs them, and then they're only in the import map. Without two of those, the page does nothing
      // in Firefox and Safari.
      let { imports = {}, scopes = {} } = entry.importMap;
      let later = [imports, ...Object.values(scopes)].flatMap((all) => Object.values(all));
      for (let href of [entry.href, ...entry.preloads, ...later]) wanted.add(href);
    } else if (/\.(css|avif|svg|woff2|mp3)$/.test(file)) {
      hrefs[file] = await assets.getHref(file);
      wanted.add(hrefs[file]);
    }
  }

let imports: string[] = [];
let files: string[] = [];
let bytes = 0;
for (let [n, href] of [...wanted].entries()) {
  let answer = await assets.fetch(new Request(`http://localhost${href}`));
  if (!answer?.ok) throw new Error(`${href} can't be made`);
  let body = await answer.bytes();
  bytes += body.length;
  await Bun.write(join(made, "files", `${n}.bin`), body);
  imports.push(`import f${n} from "./files/${n}.bin" with { type: "file" };`);
  files.push(
    `${JSON.stringify(href)}: [f${n}, ${JSON.stringify(answer.headers.get("Content-Type"))}],`,
  );
}

await Bun.write(
  join(made, "assets.ts"),
  `${imports.join("\n")}

const entries = ${JSON.stringify(entries)};
const hrefs = ${JSON.stringify(hrefs)};
const files = {
${files.join("\n")}
};

/** Everything has its content in its address, so it never changes. */
const headers = { "Cache-Control": "public, max-age=31536000, immutable" };

export const assets = {
  getScriptEntry: async (id) => entries[id.replace("file:///", "")],
  getHref: async (id) => hrefs[id],
  fetch: async (request) => {
    let found = files[new URL(request.url).pathname];
    if (!found) return null;
    return new Response(Bun.file(found[0]), { headers: { ...headers, "Content-Type": found[1] } });
  },
};
`,
);

const finishedPage: BunPlugin = {
  name: "finished-page",
  setup(build) {
    build.onResolve({ filter: /\/assets\.ts$/ }, ({ importer, path }) =>
      resolve(dirname(importer), path) === join(root, "app", "assets.ts")
        ? { path: join(made, "assets.ts") }
        : undefined,
    );
    // A component says with its own address where the browser finds it. In one file, all of them would have the same.
    build.onLoad({ filter: /\/public\/.*\.tsx$/ }, async ({ path }) => ({
      loader: "tsx",
      contents: (await Bun.file(path).text()).replaceAll(
        "import.meta.url",
        JSON.stringify(`file:///${relative(root, path)}`),
      ),
    }));
  },
};

function revision() {
  if (process.env.BOOPLER_REVISION) return process.env.BOOPLER_REVISION;
  let git = (...args: string[]) => Bun.spawnSync(["git", ...args], { cwd: root }).stdout.toString();
  let head = git("rev-parse", "--short=12", "HEAD").trim();
  return git("status", "--porcelain", "--", dirname(root)).trim() ? `${head}-dirty` : head;
}

const devicesPackPath = join(root, "../devices/pack.ts");
const devicesServerPath = join(root, "../devices/server.ts");
const hasDevicesPack = existsSync(devicesPackPath) && existsSync(devicesServerPath);
const devicesBridgePlugin: BunPlugin = {
  name: "devices-bridge",
  setup(build) {
    if (!hasDevicesPack) return;
    build.onLoad({ filter: /\/boopler\/devices-server\.ts$/ }, () => ({
      loader: "ts",
      contents: `export { serveDevices } from "../devices/server.ts";
export const hasDeviceBridgeFiles = () => true;
`,
    }));
  },
};
const optionalPlugins: BunPlugin[] = [];
if (hasDevicesPack) {
  const { devicesInside } = (await import(devicesPackPath)) as {
    readonly devicesInside: BunPlugin;
  };
  optionalPlugins.push(devicesBridgePlugin, devicesInside);
}

let result = await Bun.build({
  entrypoints: [join(root, "main.ts")],
  compile: {
    outfile: values.out,
    ...(values.target ? { target: values.target as Bun.Build.CompileTarget } : {}),
  },
  plugins: [finishedPage, ...optionalPlugins],
  define: {
    "process.env.NODE_ENV": '"production"',
    BUTLER_BUILD_REVISION: JSON.stringify(revision()),
    BOOPLER_HAS_DEVICES: hasDevicesPack ? "true" : "false",
    // Google's file for our app there. Without it, the program looks into the keyring of its computer.
    ...(process.env.BOOPLER_GOOGLE_APP
      ? { BOOPLER_GOOGLE_APP: JSON.stringify(process.env.BOOPLER_GOOGLE_APP) }
      : {}),
  },
});
for (let log of result.logs) console.error(log);
if (!result.success) process.exit(1);
await assets.close();
console.log(
  `${relative(process.cwd(), values.out)}: the page has ${wanted.size} files, ${(bytes / 1e6).toFixed(1)} MB`,
);
