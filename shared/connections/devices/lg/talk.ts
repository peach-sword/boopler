import { rm } from "node:fs/promises";
import { createServer } from "node:net";
import { dirname } from "node:path";
import { connect, type TLSSocket } from "node:tls";

import { Explained, newDoor, NoAnswer } from "../program.ts";

// How a program talks to one of LG's TVs, as in LG's own code for other people's apps (Apache 2.0):
// https://github.com/ConnectSDK/Connect-SDK-Android-Core, in `WebOSTVServiceSocketClient.java`.
// What real TVs do differently is from the library that Home Assistant uses (Apache 2.0): https://github.com/home-assistant-libs/aiowebostv

/** Where a TV is. Only a made-up one listens somewhere else than all others. */
export type Place = { readonly host: string; readonly port?: number };
/** Where the TV is, and how to recognise it. */
export type Door = Place & {
  // From when somebody added it, as in LG's code. Without one, it's the first time. Many TVs have the same key in it, so it only says that
  // it's a TV by LG. Which one it is, it says itself.
  readonly certificate?: string;
};
type Payload = Readonly<Record<string, unknown>>;
type Message = {
  readonly type?: string;
  readonly id?: string;
  readonly payload?: Payload;
  readonly error?: string;
};
export type Talk = {
  // Once nobody can say anything any more, whoever has ended it.
  readonly ended: Promise<void>;
  readonly isOpen: () => boolean;
  readonly request: (uri: string, payload?: Payload, ms?: number) => Promise<Payload>;
  readonly close: () => void;
};

/** The TV said no, such as "403 User denied access". */
export class TvError extends Error {
  /** Somebody in front of it did, or nobody said yes in time. */
  readonly isNo: boolean;
  constructor(message: string) {
    super(message);
    this.isNo = message.startsWith("403");
  }
}
/** No line opened: nobody is there, or somebody with another certificate. */
export class NoWay extends NoAnswer {}
/** Somebody has taken him off the TV's own list, or the TV has a new certificate. */
export class Forgotten extends Explained {
  constructor() {
    super(
      "the TV doesn't let him in any more. Somebody has to allow it again, on his page under Connections",
    );
  }
}

/** Only what he needs. The TV shows people that he wants something, and they say yes once. */
const permissions = [
  "CONTROL_POWER",
  "CONTROL_AUDIO",
  "CONTROL_INPUT_MEDIA_PLAYBACK",
  "CONTROL_INPUT_TV",
  "LAUNCH",
  "READ_INSTALLED_APPS",
  "READ_RUNNING_APPS",
  "READ_INPUT_DEVICE_LIST",
  "READ_TV_CHANNEL_LIST",
  // Its own number in the network. Without it, nobody could wake it up.
  "READ_NETWORK_STATE",
  // Whether it's on. Some also listen in standby.
  "READ_POWER_STATE",
];

/** Where every TV listens. */
export const usualPort = 3_001;
/** A TV that's off isn't there at all, so nobody should wait for it. */
const openMs = 1_500;
/** One that's on takes a few milliseconds. */
export const answerMs = 1_500;
/** While it starts, or while it opens an app, it can take longer. */
const doneMs = 5_000;
/** After two minutes, the TV itself takes its question away. */
const yesMs = 130_000;

type Line = { readonly line: TLSSocket; readonly certificate: string };
/**
 * An encrypted line to whoever is there. If a certificate is known, it has to be exactly that one, or nobody says a word. He compares it himself,
 * because Bun refuses one that has run out, and a TV keeps its own for as long as it lives. It's the same line that everything goes through later.
 */
const lineTo = ({ certificate, host, port = usualPort }: Door) =>
  new Promise<Line>((resolve, reject) => {
    const line = connect({ host, port, rejectUnauthorized: false }, () => {
      const { raw } = line.getPeerCertificate() as { readonly raw?: Buffer };
      const its = raw?.toString("base64") ?? "";
      if (!its || (certificate && certificate !== its))
        return fail(new NoWay("that's another certificate"));
      clearTimeout(timer);
      resolve({ line, certificate: its });
    });
    const fail = (why: NoAnswer) => {
      clearTimeout(timer);
      line.destroy();
      reject(why);
    };
    const timer = setTimeout(() => fail(new NoAnswer("nobody answers there")), openMs);
    line.on("error", () => fail(new NoWay("nobody is there")));
  });
/** The WebSocket that goes through this line. Both meet in a folder that only this user can open. */
const socketThrough = async (line: TLSSocket, host: string) => {
  const door = await newDoor();
  const tidy = () => {
    meeting.close();
    void rm(dirname(door), { recursive: true, force: true });
  };
  const meeting = createServer((own) => {
    meeting.close();
    own.pipe(line);
    line.pipe(own);
    for (const one of [own, line])
      for (const event of ["error", "close"])
        one.on(event, () => {
          own.destroy();
          line.destroy();
        });
  });
  await new Promise<void>((resolve, reject) => {
    meeting.on("error", reject);
    meeting.listen(door, resolve);
  }).catch((error: unknown) => {
    tidy();
    throw error;
  });
  const socket = new WebSocket(`ws+unix://${door}:/`, { headers: { Host: host } } as never);
  for (const event of ["open", "close"]) socket.addEventListener(event, tidy, { once: true });
  return socket;
};

const messageIn = (data: unknown): Message => {
  try {
    return (JSON.parse(String(data)) as Message | null) ?? {};
  } catch {
    return {};
  }
};

/** Opens a line, and hears who's there. The TV lets everybody do that. */
const dial = async (door: Door, signal?: AbortSignal) => {
  const { certificate, line } = await lineTo(door);
  const socket = await socketThrough(line, `${door.host}:${door.port ?? usualPort}`).catch(
    (error: unknown) => {
      line.destroy();
      throw error;
    },
  );
  const waiting = new Map<string, (message: Message) => void>();
  const ended = Promise.withResolvers<void>();
  const over = Promise.withResolvers<never>();
  // Whoever still waits hears it. If nobody does, that's fine, too.
  over.promise.catch(() => undefined);
  let isOpen = true;
  // Whoever changes their mind only stops what comes before the yes.
  let canStop = true;
  let count = 0;
  const end = (why: NoAnswer) => {
    isOpen = false;
    over.reject(why);
    ended.resolve();
  };
  const close = () => {
    end(new NoAnswer("the TV is gone"));
    socket.close();
    line.destroy();
  };
  for (const event of ["close", "error"])
    socket.addEventListener(event, () => end(new NoAnswer("the TV is gone")));
  socket.addEventListener("message", ({ data }) => {
    const message = messageIn(data);
    // Real TVs say hello without a number.
    waiting.get(message.id ?? message.type ?? "")?.(message);
  });
  const within = <T>(work: Promise<T>, ms: number) => {
    const { promise, reject } = Promise.withResolvers<never>();
    const timer = setTimeout(() => reject(new NoAnswer("the TV didn't answer in time")), ms);
    const stop = () => canStop && reject(signal?.reason);
    signal?.addEventListener("abort", stop, { once: true });
    return Promise.race([work, promise, over.promise]).finally(() => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", stop);
    });
  };
  /** Sends something, and takes the first answer that `isLast` wants. It can also stop everything with an error. */
  const say = async (
    type: string,
    more: object,
    ms: number = answerMs,
    isLast: (message: Message) => boolean = () => true,
  ) => {
    const id = type === "hello" ? type : `${type}_${(count += 1)}`;
    const { promise, reject, resolve } = Promise.withResolvers<Message>();
    waiting.set(id, (message) => {
      if (message.type === "error")
        return reject(new TvError(message.error ?? "it didn't say why"));
      try {
        if (isLast(message)) resolve(message);
      } catch (error) {
        reject(error);
      }
    });
    socket.send(JSON.stringify({ id, type, ...more }));
    try {
      return await within(promise, ms);
    } finally {
      waiting.delete(id);
    }
  };

  try {
    signal?.throwIfAborted();
    const { promise: opened, resolve } = Promise.withResolvers<void>();
    socket.addEventListener("open", () => resolve(), { once: true });
    await within(opened, openMs);
    const me = { appId: "app.boopler", appName: "Boopler", sdkVersion: "1.6.0" };
    const { payload } = await say("hello", { payload: me }, doneMs);
    const its = String(payload?.deviceUUID ?? "");
    if (!/^[\w.-]{4,64}$/.test(its)) throw new NoAnswer("that's no TV by LG");
    const begin = () => {
      canStop = false;
    };
    const id = `lg:${its}`;
    return { begin, certificate, close, ended: ended.promise, id, isOpen: () => isOpen, say };
  } catch (error) {
    close();
    throw error;
  }
};

/**
 * What the TV there calls itself, or `undefined` if there's none by LG. It stays the same for as long as the TV lives, and it's also its address in the
 * list of connections. Nobody gets a question on the screen for that.
 */
export const whoIs = async ({ host, port = usualPort }: Place): Promise<string | undefined> => {
  const line = await dial({ host, port }).catch(() => undefined);
  line?.close();
  return line?.id;
};

/**
 * Opens a line to this TV, and to no other. With a `key`, it lets him in. Without one, it asks the people in front of it, and `onQuestion` says
 * so.
 */
export const openTalk = async ({
  door,
  id,
  key,
  onQuestion = () => undefined,
  signal,
}: {
  readonly door: Door;
  readonly id: string;
  readonly key?: string | undefined;
  readonly onQuestion?: () => void;
  readonly signal?: AbortSignal | undefined;
}): Promise<{ readonly talk: Talk; readonly key: string; readonly certificate: string }> => {
  const { begin, certificate, close, ended, id: its, isOpen, say } = await dial(door, signal);
  try {
    if (its !== id) throw new NoAnswer("that's another TV");
    const register = {
      ...(key ? { "client-key": key } : {}),
      pairingType: "PROMPT",
      manifest: { manifestVersion: 1, permissions },
    };
    // With a key, nobody has to say anything.
    const waitMs = key ? doneMs : yesMs;
    const { payload } = await say("register", { payload: register }, waitMs, ({ type }) => {
      if (type === "registered") return true;
      // Nobody wants a question on the screen now that they didn't ask for.
      if (key) throw new Forgotten();
      onQuestion();
      return false;
    }).catch((error: unknown) => {
      if (!key || !(error instanceof TvError)) throw error;
      // While it starts, it lets nobody in for a moment, also not with the right key.
      throw error.isNo ? new Forgotten() : new NoAnswer("the TV isn't ready yet");
    });
    begin();
    const request = async (uri: string, more: Payload = {}, ms: number = doneMs) => {
      const what = { uri: `ssap://${uri}`, payload: more };
      const { payload: answer = {} } = await say("request", what, ms);
      if (answer.returnValue === false) throw new TvError(String(answer.errorText ?? uri));
      return answer;
    };
    return {
      key: String(payload?.["client-key"] ?? key ?? ""),
      certificate,
      talk: { close, ended, isOpen, request },
    };
  } catch (error) {
    close();
    throw error;
  }
};
