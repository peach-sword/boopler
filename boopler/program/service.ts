import { mkdir, rm } from "node:fs/promises";
import { homedir, userInfo } from "node:os";
import { join } from "node:path";

/** What starts the program: the file itself in a package, or Bun with `main.ts` in a checkout. */
export type Command = readonly string[];

async function run(...command: string[]) {
  let child = Bun.spawn(command, { stdout: "ignore", stderr: "pipe" });
  let problem = await new Response(child.stderr).text();
  if ((await child.exited) !== 0) throw new Error(problem.trim() || `${command[0]} failed`);
}

/** For systemd, which has signs of its own for a percent and a dollar. */
const quoted = (text: string) =>
  `"${text.replaceAll(/["\\]/g, "\\$&").replaceAll("%", "%%").replaceAll("$", "$$$$")}"`;
const escaped = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

const linux = {
  file: () =>
    join(
      process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"),
      "systemd",
      "user",
      "boopler.service",
    ),
  text: (command: Command) => `[Unit]
Description=Boopler

[Service]
ExecStart=${command.map(quoted).join(" ")}
Restart=on-failure
RestartSec=2

[Install]
WantedBy=default.target
`,
  async start() {
    await run("systemctl", "--user", "daemon-reload");
    await run("systemctl", "--user", "enable", "boopler.service");
    // Also takes the place of an older version that still runs.
    await run("systemctl", "--user", "restart", "boopler.service");
  },
  stop: () => run("systemctl", "--user", "disable", "--now", "boopler.service"),
};

const label = "app.boopler.program";
const macSession = () => `gui/${userInfo().uid}`;

const mac = {
  file: () => join(homedir(), "Library", "LaunchAgents", `${label}.plist`),
  // The Mac slows down what it takes for a background task. He has to answer in time, so he counts as something people use.
  text: (command: Command) => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${label}</string>
  <key>ProgramArguments</key>
  <array>${command.map((part) => `<string>${escaped(part)}</string>`).join("")}</array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
  <key>ProcessType</key><string>Interactive</string>
</dict>
</plist>
`,
  async start() {
    await mac.stop().catch(() => undefined);
    // The old one needs a moment until it's gone.
    for (let tries = 0; ; tries += 1) {
      try {
        return await run("launchctl", "bootstrap", macSession(), mac.file());
      } catch (error) {
        if (tries === 20) throw error;
        await Bun.sleep(250);
      }
    }
  },
  stop: () => run("launchctl", "bootout", `${macSession()}/${label}`),
};

const system = () => (process.platform === "darwin" ? mac : linux);

/** From now on, the program runs whenever its person is logged in, also without the window. It starts again if it ever crashes. */
export async function runInBackground(command: Command) {
  let { file, start, text } = system();
  await mkdir(join(file(), ".."), { recursive: true });
  await Bun.write(file(), text(command));
  await start();
}

export async function stopInBackground() {
  let { file, stop } = system();
  await stop().catch(() => undefined);
  await rm(file(), { force: true });
  if (process.platform !== "darwin") await run("systemctl", "--user", "daemon-reload");
}
