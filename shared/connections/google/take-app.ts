import { readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

import { takeGoogleApp, type Taken } from "./our-app.ts";

// Keeps our app at Google in the keyring of this computer, from the file that Google gives out for it:
//
//   bun run google-app          the newest one in the Downloads
//   bun run google-app <file>
//
// The file is gone after that. What's in it is never printed.

const words: Record<Taken, string> = {
  taken: "The app is in the keyring, and the file is gone. Start the Boopler's software again.",
  "no-file": 'There\'s no "client_secret….json" in the Downloads.',
  "not-an-app": "That's not Google's file for an app.",
  "for-a-website": 'That app is for a website. Please make one of the type "Desktop app".',
  offline: "Google doesn't answer. The file is still there.",
  unknown: "Google doesn't know this app or its secret. The file is still there.",
  keyring: "The keyring didn't take it. The file is still there.",
};

const downloads = () => {
  const said =
    process.platform === "linux" && Bun.which("xdg-user-dir")
      ? Bun.spawnSync(["xdg-user-dir", "DOWNLOAD"]).stdout.toString().trim()
      : "";
  return said || join(homedir(), "Downloads");
};

const newestFirst = async (folder: string) => {
  const names = (await readdir(folder)).filter((name) => /^client_secret.*\.json$/.test(name));
  const files = await Promise.all(
    names.map(async (name) => {
      const file = join(folder, name);
      return { file, at: (await stat(file)).mtimeMs };
    }),
  );
  return files.toSorted((a, b) => b.at - a.at).map(({ file }) => file);
};

const [given] = Bun.argv.slice(2);
const taken = await takeGoogleApp(given ? [given] : await newestFirst(downloads()));
console.log(words[taken]);
process.exitCode = taken === "taken" ? 0 : 1;
