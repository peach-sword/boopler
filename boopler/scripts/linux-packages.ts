import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";

import manifest from "../package.json" with { type: "json" };
import { inAppMenu } from "./app-menu.ts";

/*
 * Makes a `.deb` for Ubuntu and Debian and an `.rpm` for Fedora out of the folder from `scripts/package.ts`. A package of the system brings
 * what their desktops don't have. And only with one does the window start on Ubuntu 24.04 and newer, because of its sandbox.
 */
if (process.platform !== "linux") throw new Error("These get made on Linux.");

const root = join(import.meta.dir, "..");
const from = join(root, "out", `Boopler-linux-${process.arch}`);
const to = join(root, "out", "linux");
const made = join(root, "build", "linux");
const place = "/opt/boopler";

async function run(...command: string[]) {
  let child = Bun.spawn(command, { cwd: root, stdout: "inherit", stderr: "inherit" });
  if ((await child.exited) !== 0) throw new Error(`${command.join(" ")} failed`);
}

/** For everybody who is logged in, because the program belongs to the person and not to the system. */
const forEverybody = (command: string) => `for run in /run/user/[0-9]*; do
  name=$(id -nu "\${run##*/}" 2>/dev/null) || continue
  runuser -u "$name" -- env XDG_RUNTIME_DIR="$run" systemctl --user ${command} boopler.service >/dev/null 2>&1 || true
done
`;
const files = {
  "boopler.desktop": inAppMenu(place),
  // The window may only have its sandbox if this belongs to the system. And whoever runs an older version gets the new one right away.
  "after-install.sh": `#!/bin/sh
chmod 4755 ${place}/chrome-sandbox
${forEverybody("try-restart")}`,
  // Before an update, this gets called, too: with "upgrade" for a .deb, and with a 1 for an .rpm.
  "before-remove.sh": `#!/bin/sh
case "$1" in upgrade | 1) exit 0 ;; esac
${forEverybody("disable --now")}`,
};
await mkdir(made, { recursive: true });
for (let [name, text] of Object.entries(files)) await Bun.write(join(made, name), text);

const description = {
  name: "boopler",
  arch: process.arch === "arm64" ? "arm64" : "amd64",
  version: manifest.version,
  // Every one is newer than the one before. Otherwise a system wouldn't take it.
  release: new Date().toISOString().replaceAll(/\D/g, "").slice(0, 12),
  maintainer: "Peach Sword <hello@boopler.ai>",
  vendor: "Peach Sword",
  homepage: "https://boopler.ai",
  description: "Your Booplers, and what they're up to",
  section: "utils",
  contents: [
    { src: from, dst: place, type: "tree" },
    { src: join(made, "boopler.desktop"), dst: "/usr/share/applications/boopler.desktop" },
    {
      src: join(root, "window", "icon.png"),
      dst: "/usr/share/icons/hicolor/512x512/apps/boopler.png",
    },
  ],
  scripts: {
    postinstall: join(made, "after-install.sh"),
    preremove: join(made, "before-remove.sh"),
  },
  // What the program, its window and llama.cpp need. The names with "t64" are the ones since Ubuntu 24.04 and Debian 13. They have to come
  // first, because on Ubuntu, something else also calls itself "libasound2".
  overrides: {
    deb: {
      depends: [
        "avahi-utils",
        "libasound2t64 | libasound2",
        "libgbm1",
        "libgomp1",
        "libgtk-3-0t64 | libgtk-3-0",
        "libnss3",
        "libsecret-1-0",
        "libstdc++6 (>= 12)",
        "xdg-utils",
      ],
    },
    rpm: {
      depends: [
        "alsa-lib",
        "avahi-tools",
        "gtk3",
        "libgomp",
        "libsecret",
        "libstdc++ >= 12",
        "mesa-libgbm",
        "nss",
        "xdg-utils",
      ],
    },
  },
  deb: { compression: "zstd" },
  rpm: { compression: "zstd" },
};
const file = join(made, "nfpm.json");
await Bun.write(file, JSON.stringify(description, null, 2));

// Only its maker can read the folder. In the package, everybody has to.
await run("chmod", "-R", "go+rX", from);
await rm(to, { recursive: true, force: true });
await mkdir(to, { recursive: true });
const nfpm = ["mise", "exec", "nfpm@2.49.2", "--", "nfpm", "package"];
for (let kind of ["deb", "rpm"]) await run(...nfpm, "-f", file, "-p", kind, "-t", to);
