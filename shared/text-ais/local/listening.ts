import { readdir, readFile, readlink } from "node:fs/promises";
import { basename } from "node:path";

// Which ports of this computer somebody listens on. The system knows that, so nobody has to knock at all 65,535 of them.

/** Below this one are the system's own services, such as printers. */
const firstPort = 1_024;

const own = /^(?:127\.\d+\.\d+\.\d+|0\.0\.0\.0|\*|::1?)$/;

/** `0100007F:04D2` is 127.0.0.1:1234. Linux writes each group of four bytes backwards. */
const fromHex = (hex: string): string => {
  if (hex.length === 8)
    return hex
      .match(/../g)!
      .toReversed()
      .map((byte) => Number.parseInt(byte, 16))
      .join(".");
  if (/^0+$/.test(hex)) return "::";
  if (hex === "00000000000000000000000001000000") return "::1";
  // `::ffff:127.0.0.1`, as Java writes it.
  return hex.startsWith("0000000000000000FFFF0000") ? fromHex(hex.slice(24)) : hex;
};

/**
 * From `/proc/net/tcp` and `/proc/net/tcp6`: everything at this computer's own addresses. The state `0A` means that somebody listens there, and
 * `01` is one end of a connection.
 */
export const socketsInLinux = (table: string) =>
  table.split("\n").flatMap((line) => {
    const [, at = "", , state = "", , , , user = "", , id = ""] = line.trim().split(/\s+/);
    const [host = "", port = ""] = at.split(":");
    return /^0[1A]$/.test(state) && own.test(fromHex(host))
      ? [{ port: Number.parseInt(port, 16), listens: state === "0A", user, id }]
      : [];
  });

/** From `netstat -an -p tcp` on a Mac, such as `tcp4 0 0 127.0.0.1.1234 *.* LISTEN`. */
export const portsInMac = (table: string) =>
  table.split("\n").flatMap((line) => {
    const [, , , at = ""] = line.trim().split(/\s+/);
    const [, host = "", port] = /^(.+)\.(\d+)$/.exec(at) ?? [];
    return line.includes("LISTEN") && own.test(host) ? [Number(port)] : [];
  });

export const wordsOf = async (command: readonly string[]) => {
  const { stdout } = Bun.spawn([...command], { stdout: "pipe", stderr: "ignore", timeout: 3_000 });
  return new Response(stdout).text();
};
const onMac = async () => portsInMac(await wordsOf(["/usr/sbin/netstat", "-an", "-p", "tcp"]));
export const tablesInLinux = async (root = "/proc") => {
  const all = await Promise.all(
    ["tcp", "tcp6"].map((name) => readFile(`${root}/net/${name}`, "utf8").catch(() => "")),
  );
  return all.join("\n");
};
const listeners = async () => socketsInLinux(await tablesInLinux()).filter((one) => one.listens);
const onLinux = async () => (await listeners()).map(({ port }) => port);

/** Every port on which a program of this computer answers this computer. */
export const listeningPorts = async (): Promise<readonly number[]> => {
  const all = await (process.platform === "darwin" ? onMac() : onLinux()).catch(() => []);
  return [...new Set(all)].filter((port) => port >= firstPort).toSorted((a, b) => a - b);
};

/** The command of the program that listens there. Linux only tells that about the programs of whoever asks. */
const commandInLinux = async (port: number) => {
  const all = (await listeners()).filter((one) => one.port === port);
  const sockets = new Set(all.map(({ id }) => `socket:[${id}]`));
  for (const id of (await readdir("/proc")).filter((name) => /^\d+$/.test(name))) {
    const files = await readdir(`/proc/${id}/fd`).catch(() => []);
    const links = await Promise.all(
      files.map((file) => readlink(`/proc/${id}/fd/${file}`).catch(() => "")),
    );
    if (links.some((link) => sockets.has(link)))
      return (await readFile(`/proc/${id}/cmdline`, "utf8")).split("\0").filter(Boolean);
  }
  return [];
};
const commandOnMac = async (port: number) => {
  const listed = await wordsOf(["/usr/sbin/lsof", "-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-Fp"]);
  const id = /^p(\d+)$/m.exec(listed)?.[1];
  if (!id) return [];
  // The name of an app can have spaces in it, so it comes without its options.
  const [path, all] = await Promise.all(
    ["comm=", "args="].map((what) => wordsOf(["/bin/ps", "-ww", "-o", what, "-p", id])),
  );
  return [path!.trim(), ...all!.trim().slice(path!.trim().length).trim().split(/\s+/)];
};

/** They run all kinds of programs, so only what they run says something. */
const runners = /^(?:python[\d.]*|node|bun|deno|java|ruby|uv|uvicorn)$/i;
/** The same with files that have such a name in every project. */
const plainNames = /^(?:server|main|app|api|run|start|serve|index|__main__)$/i;
/** They only bring somebody to another program, maybe on another computer. So their name tells nobody anything. */
const waysOn =
  /^(?:(?:auto)?sshd?|kubectl|socat|cloudflared|tailscaled|nginx|caddy|haproxy|traefik|docker-proxy|com\.docker\.backend|rootlessport|pasta)\b/i;

/** `python3 -m mlx_lm.server` is "mlx_lm", and `python3 /home/me/textgen/server.py` is "textgen". Undefined if nobody can tell. */
export const nameIn = ([path = "", ...args]: readonly string[]): string | undefined => {
  // Some give themselves a title, such as `sshd: me@pts/0`.
  const program = basename(path.replace(/: .*$/s, ""));
  if (!runners.test(program)) return waysOn.test(program) ? undefined : program || undefined;
  const at = args.findIndex((arg) => arg === "-m" || !arg.startsWith("-"));
  if (args[at] === "-m") return args[at + 1]?.split(".")[0];
  const parts = (args[at] ?? "").split("/").filter(Boolean);
  const last = parts.at(-1)?.replace(/\.\w+$/, "") ?? "";
  const name = plainNames.test(last) ? parts.at(-2) : last;
  return name && !name.startsWith(".") ? name : undefined;
};

/** What a program calls itself. That's good enough for the page, and it proves nothing. */
export const nameAt = async (port: number) => {
  const command = process.platform === "darwin" ? commandOnMac : commandInLinux;
  return nameIn(await command(port).catch(() => []));
};
