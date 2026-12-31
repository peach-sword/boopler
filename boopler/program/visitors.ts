import { readFile } from "node:fs/promises";

type Peer = { address: string; port: number } | null;

const loopback = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);
const hex = (port: number) => port.toString(16).toUpperCase().padStart(4, "0");

/** Linux has a list of all connections with the user of each one. */
async function linuxUser(client: number, own: number) {
  for (let list of ["/proc/net/tcp", "/proc/net/tcp6"]) {
    let text = await readFile(list, "utf8").catch(() => "");
    for (let line of text.split("\n")) {
      let [, from, to, , , , , user] = line.trim().split(/\s+/);
      if (from?.endsWith(`:${hex(client)}`) && to?.endsWith(`:${hex(own)}`)) return Number(user);
    }
  }
  return undefined;
}

/** On the Mac, `lsof` only finds the connections of the user who asks. */
async function isOwnOnMac(client: number, own: number) {
  let asked = Bun.spawn(
    ["/usr/sbin/lsof", "-nP", "-a", `-u${process.getuid?.()}`, `-iTCP:${client}`, "-Fn"],
    {
      stdout: "pipe",
      stderr: "ignore",
    },
  );
  let names = (await new Response(asked.stdout).text()).split("\n");
  return names.some((name) => name.includes(`:${client}->`) && name.endsWith(`:${own}`));
}

/**
 * The page is only for the person whose computer this is: not for other computers, not for other users of this one, and not for other
 * websites that are open in the same browser.
 */
export function createVisitors(port: () => number) {
  /** Asking takes a moment on the Mac, and a browser sends many requests over the same connection. */
  let known = new Map<number, number>();
  const knownMs = 10_000;

  async function isOwnUser(peer: Peer) {
    if (!peer || !loopback.has(peer.address)) return false;
    if (process.platform === "linux") {
      let user = await linuxUser(peer.port, port());
      return user !== undefined && (user === process.getuid?.() || user === 0);
    }
    if (performance.now() < (known.get(peer.port) ?? 0)) return true;
    if (!(await isOwnOnMac(peer.port, port()))) return false;
    if (known.size > 200) known.clear();
    known.set(peer.port, performance.now() + knownMs);
    return true;
  }

  const hosts = () => ["localhost", "127.0.0.1", "[::1]"].map((name) => `${name}:${port()}`);

  return {
    /** Another website could send its visitors here under a name of its own. */
    isOwnHost: (request: Request) => hosts().includes(request.headers.get("host") ?? ""),
    /** Browsers say which page sends something. Whatever doesn't say it isn't our page. */
    isOwnPage: (request: Request) =>
      hosts().some((host) => request.headers.get("origin") === `http://${host}`),
    isOwnUser,
  };
}
