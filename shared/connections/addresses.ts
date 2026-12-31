import { isIP } from "node:net";

import type { FetchLike } from "@modelcontextprotocol/client";

// `fritz.box` is what the most common router in Germany and Switzerland calls its network.
const homeNames = /(?:^|\.)(?:local|localdomain|lan|home|internal|home\.arpa|fritz\.box)$/;

/**
 * Whether this is on this computer or in somebody's home network. Many things at home have no
 * encryption, such as Home Assistant. What is sent to them stays at home. Everywhere else, encryption
 * is a must.
 */
export const isAtHome = (host: string): boolean => {
  const name = host.toLowerCase().replace(/^\[|\]$|\.$/g, "");
  if (isIP(name) === 4) {
    const [a = 0, b = 0] = name.split(".").map(Number);
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 172 && b >= 16 && b < 32) ||
      (a === 192 && b === 168) ||
      (a === 169 && b === 254) ||
      // The addresses of a private network such as Tailscale's.
      (a === 100 && b >= 64 && b < 128)
    );
  }
  if (isIP(name) === 6) {
    // The address of an older network, written as a new one.
    const [, high, low] = /^::ffff:([\da-f]+):([\da-f]+)$/.exec(name) ?? [];
    if (!high || !low) return /^::1?$|^f[cd]|^fe[89ab]/.test(name);
    return isAtHome(
      [high, low].flatMap((part) => [parseInt(part, 16) >> 8, parseInt(part, 16) & 255]).join("."),
    );
  }
  return name === "localhost" || !name.includes(".") || homeNames.test(name);
};

/**
 * Whether a service may send him, people or their keys to this address. At home, that also goes without
 * encryption. A service on the internet has no business at somebody's home. If it uses a name that secretly
 * leads there, nothing gets through either, because nobody's router has a certificate for that name.
 */
export const mayName = (service: URL, url: URL) => {
  const isHome = isAtHome(url.hostname);
  if (url.protocol === "https:") return !isHome || isAtHome(service.hostname);
  return url.protocol === "http:" && isHome && isAtHome(service.hostname);
};

/**
 * Every request to a service goes through this. A service can name other addresses, for example where it
 * gives out its keys. If one on the internet could name some at home, he'd knock at people's routers for a
 * stranger. The MCP package follows a redirect only to the same address.
 */
export const fetchFor =
  (service: URL, fetch: FetchLike): FetchLike =>
  async (to, init) => {
    if (!mayName(service, new URL(to))) throw new Error("the service named a forbidden address");
    return fetch(to, init);
  };

/** What somebody typed in, such as `homeassistant.local:8123` or `mcp.example.com`, as an address. */
export const addressOf = (typed: string): URL | undefined => {
  const text = typed.trim();
  const isWhole = /^https?:\/\//i.test(text);
  const url = URL.parse(isWhole ? text : `https://${text}`);
  if (!url?.hostname || url.username || url.password || /\s/.test(text)) return undefined;
  if (!isAtHome(url.hostname)) url.protocol = "https:";
  else if (!isWhole) url.protocol = "http:";
  url.hash = "";
  return url;
};

/** The short way to show an address, such as `homeassistant.local:8123`. */
export const shown = (url: URL) => `${url.host}${url.pathname.replace(/\/$/, "")}`;
