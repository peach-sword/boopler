import { lookup } from "node:dns/promises";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP } from "node:net";

const maxContentBytes = 32 * 1024;
const maxDownloadBytes = 1024 * 1024;

export const publicUrl = (value: string) => {
  const url = new URL(value);
  const host = url.hostname
    .replace(/^\[|\]$/g, "")
    .toLowerCase()
    .replace(/\.$/, "");
  if (
    !["https:", "http:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.port ||
    !host.includes(".") ||
    isIP(host) ||
    /(?:^|\.)(?:localhost|local|internal|lan|home|test|invalid)$/i.test(host)
  )
    throw new Error("Public HTTP(S) page required");
  return url;
};

const publicIp = (address: string) => {
  if (isIP(address) === 4) {
    const [a, b, c] = address.split(".").map(Number) as [number, number, number, number];
    return (
      a !== 0 &&
      a !== 10 &&
      a !== 127 &&
      a < 224 &&
      !(a === 100 && b >= 64 && b <= 127) &&
      !(a === 169 && b === 254) &&
      !(a === 172 && b >= 16 && b <= 31) &&
      !(a === 192 && (b === 0 || b === 168 || (b === 88 && c === 99))) &&
      !(a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) &&
      !(a === 203 && b === 0 && c === 113)
    );
  }
  // Only global unicast IPv6. Exclude special-purpose and transition ranges.
  return (
    isIP(address) === 6 &&
    /^[23][0-9a-f]{3}:/i.test(address) &&
    !/^(?:2001:(?:0:|db8:|[0-9a-f]{1,2}:)|2002:|3fff:)/i.test(address)
  );
};

type Address = { readonly address: string; readonly family: number };
type Page = {
  readonly status: number;
  readonly location?: string;
  readonly text: string;
  readonly contentType?: string;
  readonly truncated?: boolean;
};
export type PublicFetchTransport = {
  readonly resolve: (host: string) => Promise<readonly Address[]>;
  readonly request: (url: URL, address: Address, signal: AbortSignal) => Promise<Page>;
};

const readableType =
  /^\s*(?:$|text\/|application\/(?:[\w.-]+\+)?(?:json|xml)\b|application\/xhtml)/i;

const decodeText = (bytes: Uint8Array, contentType: string, stream: boolean) => {
  const charset = /charset="?([\w-]+)/i.exec(contentType)?.[1] ?? "utf-8";
  try {
    return new TextDecoder(charset as "utf-8").decode(bytes, { stream });
  } catch {
    return new TextDecoder().decode(bytes, { stream });
  }
};

const namedEntities: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  auml: "ä",
  ouml: "ö",
  uuml: "ü",
  Auml: "Ä",
  Ouml: "Ö",
  Uuml: "Ü",
  eacute: "é",
  egrave: "è",
  agrave: "à",
  ndash: "–",
  mdash: "—",
  hellip: "…",
  laquo: "«",
  raquo: "»",
  rsquo: "’",
  lsquo: "‘",
  ldquo: "“",
  rdquo: "”",
  bdquo: "„",
  euro: "€",
};

const decodeEntities = (text: string) =>
  text.replace(/&(?:#x([0-9a-f]{1,6})|#(\d{1,7})|([a-z]{2,8}));/gi, (whole, hex, decimal, name) => {
    if (name) return namedEntities[name as string] ?? whole;
    const code = hex ? Number.parseInt(hex as string, 16) : Number(decimal);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });

const tidy = (parts: readonly string[]) =>
  decodeEntities(parts.join(""))
    .replace(/[^\S\n]+/g, " ")
    .replace(/ ?\n[ \n]*/g, "\n")
    .trim();

const readableHtml = (html: string) => {
  const body: string[] = [];
  const title: string[] = [];
  const cleaned = new HTMLRewriter()
    .on("script, style, noscript, template, svg, iframe", {
      element: (element) => {
        element.remove();
      },
    })
    .transform(html);
  new HTMLRewriter()
    .on("title", { text: ({ text }) => void title.push(text) })
    .on("p, div, br, li, h1, h2, h3, h4, h5, h6, tr, section, article, header, footer", {
      element: () => void body.push("\n"),
    })
    .onDocument({ text: ({ text }) => void body.push(text) })
    .transform(cleaned);
  return { title: tidy(title).slice(0, 200), text: tidy(body) };
};

const clip = (text: string, limit: number) => {
  const bytes = Buffer.from(text);
  return bytes.byteLength <= limit
    ? { content: text, clipped: false }
    : {
        content: new TextDecoder().decode(bytes.subarray(0, limit), { stream: true }),
        clipped: true,
      };
};

const requestPinned: PublicFetchTransport["request"] = (url, address, signal) =>
  new Promise((resolve, reject) => {
    const request = (url.protocol === "https:" ? httpsRequest : httpRequest)(
      url,
      {
        method: "GET",
        headers: {
          accept: "text/html, text/plain, application/json",
          "accept-encoding": "identity",
        },
        signal,
        // Preserve hostname and certificate verification while connecting only to
        // the address checked by the host. Do not reuse a socket across requests.
        agent: false,
        family: address.family,
        lookup: (_host, _options, callback) => callback(null, address.address, address.family),
      },
      (response) => {
        const status = response.statusCode ?? 500;
        const location = response.headers.location;
        if (status >= 300 && status < 400) {
          response.destroy();
          resolve({ status, location, text: "" });
          return;
        }
        if (status < 200 || status >= 300) {
          response.destroy();
          reject(new Error("Public page refused"));
          return;
        }
        const contentType = response.headers["content-type"] ?? "";
        if (!readableType.test(contentType)) {
          response.destroy();
          reject(new Error("Public page is not readable text"));
          return;
        }
        const chunks: Buffer[] = [];
        let size = 0;
        const finish = (truncated: boolean) =>
          resolve({
            status,
            contentType,
            truncated,
            text: decodeText(
              Buffer.concat(chunks).subarray(0, maxDownloadBytes),
              contentType,
              truncated,
            ),
          });
        response.on("data", (chunk: Buffer) => {
          size += chunk.length;
          chunks.push(chunk);
          if (size <= maxDownloadBytes) return;
          finish(true);
          response.destroy();
        });
        response.on("error", reject);
        response.on("aborted", () => reject(new Error("Public page ended early")));
        response.on("end", () => finish(false));
      },
    );
    request.on("error", reject);
    request.end();
  });

const network: PublicFetchTransport = {
  resolve: async (host) => lookup(host, { all: true, verbatim: true }),
  request: requestPinned,
};

export const fetchPublicPage = async (
  value: string,
  signal: AbortSignal,
  transport: PublicFetchTransport = network,
  contentLimit = maxContentBytes,
) => {
  const stop = AbortSignal.any([signal, AbortSignal.timeout(15_000)]);
  let url = publicUrl(value);
  for (let redirects = 0; redirects <= 3; redirects += 1) {
    stop.throwIfAborted();
    const addresses = await transport.resolve(url.hostname);
    stop.throwIfAborted();
    if (
      !addresses.length ||
      addresses.some(({ address, family }) => isIP(address) !== family || !publicIp(address))
    )
      throw new Error("Non-public destination");
    const page = await transport.request(url, addresses[0]!, stop);
    stop.throwIfAborted();
    if (page.status >= 300 && page.status < 400 && page.location) {
      url = publicUrl(new URL(page.location, url).href);
      continue;
    }
    if (
      page.status < 200 ||
      page.status >= 300 ||
      Buffer.byteLength(page.text) > 4 * maxDownloadBytes
    )
      throw new Error("Public page unavailable or too large");
    const html =
      /html/i.test(page.contentType ?? "") || /^\s*<(?:!doctype|html)\b/i.test(page.text);
    const readable = html ? readableHtml(page.text) : { title: "", text: page.text };
    const { content, clipped } = clip(readable.text, contentLimit);
    return {
      url: url.href,
      content,
      ...(readable.title ? { title: readable.title } : {}),
      ...(clipped || page.truncated ? { truncated: true } : {}),
    };
  }
  throw new Error("Too many redirects");
};
