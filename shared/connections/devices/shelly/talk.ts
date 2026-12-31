import { Explained, NoAnswer } from "../program.ts";
import { valuesOf, type Values } from "./parts.ts";

/** Where a Shelly is. Those that have left the factory since July 2026 only talk with encryption. */
export type Place = {
  readonly host: string;
  // Only a made-up one listens somewhere else than all others.
  readonly port?: number;
  readonly isEncrypted?: true;
};
/** What a Shelly says about itself to everybody who asks. */
export type Who = {
  readonly place: Place;
  // Its own number in the network, such as "A8032AB636EC". It never changes.
  readonly id: string;
  readonly isOld: boolean;
  readonly model: string;
  // Somebody has set a password. Then it doesn't tell anything else without that.
  readonly isLocked: boolean;
};
/** An open line to one of the newer ones. */
export type Line = {
  readonly ask: (what: string, how?: Values) => Promise<Values>;
  // Once nobody can say anything any more, whoever has ended it.
  readonly ended: Promise<void>;
  readonly close: () => void;
};

/** Somebody has set a password on it. */
export class Locked extends Explained {
  constructor() {
    super("somebody has set a password on it, and he can't use it with one");
  }
}
const cant = () => new Explained("it can't do that right now");
/** It has heard him, or nobody is there any more, but it hasn't said a word for the whole time. */
export class Silent extends NoAnswer {
  constructor() {
    super("it didn't answer in time");
  }
}

/** They're small, and on a weak Wi-Fi they take their time. */
const answerMs = 4_000;
const longest = 262_144;
/**
 * Nobody but Shelly knows who has signed these certificates. So the encryption keeps others from listening, but doesn't say who's there. He asks for
 * its own number instead. And there's no key or password in anything that he says to a Shelly.
 */
const tls = { rejectUnauthorized: false };

const addressOf = ({ host, isEncrypted, port }: Place, scheme: "http" | "ws", path: string) =>
  `${scheme}${isEncrypted ? "s" : ""}://${host}${port === undefined ? "" : `:${port}`}/${path}`;

const get = (place: Place, path: string) =>
  fetch(addressOf(place, "http", path), {
    keepalive: false,
    redirect: "manual",
    signal: AbortSignal.timeout(answerMs),
    tls,
    // Otherwise, it would go to the proxy that some computers use for the internet.
    proxy: false,
  } as unknown as RequestInit);
/** Whatever answers there can say as much as it wants, so he only listens for a while. */
const read = async ({ body }: Response): Promise<Values> => {
  let text = "";
  const words = new TextDecoder();
  for await (const part of body ?? []) {
    text += words.decode(part, { stream: true });
    if (text.length > longest) throw new Error("nobody has that much to say");
  }
  return valuesOf(JSON.parse(text));
};

/** Asks who's there. Every Shelly answers that, also with a password. Whoever isn't one doesn't know the question. */
export const whoIs = async (place: Place): Promise<Who | undefined> => {
  try {
    const answer = await get(place, "shelly");
    const to = URL.parse(answer.headers.get("location") ?? "");
    if (!place.isEncrypted && to?.protocol === "https:") {
      const port = to.port ? { port: Number(to.port) } : {};
      return await whoIs({ host: place.host, isEncrypted: true, ...port });
    }
    if (!answer.ok) return undefined;
    const { auth, auth_en: isLocked = auth, gen, mac, model, type } = await read(answer);
    if (typeof mac !== "string" || !/^[\da-f]{12}$/i.test(mac)) return undefined;
    // The old ones have no number for that yet, and call their model a type.
    const its = gen === undefined ? type : model;
    if (typeof its !== "string") return undefined;
    const id = mac.toUpperCase();
    return { place, id, isOld: gen === undefined, model: its, isLocked: isLocked === true };
  } catch {
    return undefined;
  }
};

/** One request to an old one. */
export const askOld = async (
  place: Place,
  path: string,
  what: Readonly<Record<string, string>> = {},
): Promise<Values> => {
  const whole = Object.keys(what).length ? `${path}?${new URLSearchParams(what)}` : path;
  try {
    const answer = await get(place, whole);
    if (answer.status === 401) throw new Locked();
    if (!answer.ok) throw cant();
    return await read(answer);
  } catch (error) {
    if (error instanceof Explained) throw error;
    const isLate = error instanceof Error && error.name === "TimeoutError";
    throw isLate ? new Silent() : new NoAnswer("it hung up");
  }
};

/** Opens a line to a newer one, and only gives it out if it's the right one. A new line takes them half a second with encryption, so it stays open. */
export const openLine = async ({ id, place }: Pick<Who, "id" | "place">): Promise<Line> => {
  const socket = new WebSocket(addressOf(place, "ws", "rpc"), { tls } as never);
  const me = `boopler-${crypto.randomUUID().slice(0, 8)}`;
  const waiting = new Map<number, (frame: Values) => void>();
  const { promise: ended, resolve: end } = Promise.withResolvers<void>();
  let count = 0;
  const { promise: opened, resolve: open, reject: fail } = Promise.withResolvers<void>();
  const nobody = () => fail(new NoAnswer("nobody answers there"));
  const timer = setTimeout(() => socket.close(), answerMs);
  socket.addEventListener("open", () => open());
  socket.addEventListener("error", nobody);
  socket.addEventListener("close", () => {
    clearTimeout(timer);
    nobody();
    for (const answer of waiting.values()) answer({});
    end();
  });
  socket.addEventListener("message", ({ data }) => {
    let frame: Values = {};
    try {
      frame = valuesOf(JSON.parse(String(data)));
    } catch {
      // Nobody can do anything with that.
    }
    // It also tells what's new, and that has no number.
    waiting.get(frame.id as number)?.(frame);
  });

  const ask: Line["ask"] = (what, how = {}) => {
    const { promise, resolve, reject } = Promise.withResolvers<Values>();
    const number = (count += 1);
    const done = (frame: Values) => {
      clearTimeout(limit);
      waiting.delete(number);
      const { code } = valuesOf(frame.error);
      if (frame.result !== undefined) resolve(valuesOf(frame.result));
      else if (code === 401) reject(new Locked());
      else reject(code === undefined ? new NoAnswer("it hung up") : cant());
    };
    const limit = setTimeout(() => {
      waiting.delete(number);
      reject(new Silent());
      // Nobody knows whether anybody is still there.
      socket.close();
    }, answerMs);
    waiting.set(number, done);
    const params = Object.keys(how).length ? { params: how } : {};
    socket.send(JSON.stringify({ id: number, src: me, method: what, ...params }));
    return promise;
  };

  try {
    await opened;
    const { mac } = await ask("Shelly.GetDeviceInfo");
    if (mac !== id) throw new NoAnswer("somebody else is there");
    clearTimeout(timer);
  } catch (error) {
    socket.close();
    throw error;
  }
  return { ask, ended, close: () => socket.close() };
};
