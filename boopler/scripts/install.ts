import { cp, mkdir, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

import { inAppMenu } from "./app-menu.ts";

/*
 * Puts the package from `scripts/package.ts` on this Linux computer, only for its own user and without a password. After that, it's in
 * the app menu.
 */
if (process.platform !== "linux") throw new Error("On a Mac, drag Boopler.app into Applications.");

const root = join(import.meta.dir, "..");
const share = process.env.XDG_DATA_HOME ?? join(homedir(), ".local", "share");
const folder = join(share, "boopler");

// A running program can't be overwritten, but it can be taken away. It goes on until the window starts the new one.
await rm(folder, { recursive: true, force: true });
await cp(join(root, "out", `Boopler-linux-${process.arch}`), folder, { recursive: true });

let icons = join(share, "icons", "hicolor");
await mkdir(join(icons, "512x512", "apps"), { recursive: true });
await Bun.write(
  join(icons, "512x512", "apps", "boopler.png"),
  Bun.file(join(root, "window", "icon.png")),
);
await mkdir(join(share, "applications"), { recursive: true });
await Bun.write(join(share, "applications", "boopler.desktop"), inAppMenu(folder));
console.log(`Boopler is in the app menu now. Everything is in ${folder}.`);
