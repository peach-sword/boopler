import { fromHex, toHex } from "./hex.ts";
import type { Connection } from "./meet.ts";
import type { Phone } from "./program.ts";
import type { PressProblem } from "./state.ts";
import { Trouble } from "./trouble.ts";

/** What the page needs from the phone around it. */
export interface PhoneAround extends Omit<Phone, "nameOf"> {
  /** What somebody has copied. Undefined if the phone doesn't say it. */
  paste(): Promise<string | undefined>;
  /** Opens a page in the browser. */
  open(address: string): void;
}

/*
 * The app is a page inside a small native app, and only text goes back and forth between the two. Each call has a number, and gets one answer. A
 * browser has no phone around the page, so there, the practice answers in the same way.
 */
type Call = { n: number; do: keyof Calls | "stop"; with?: readonly unknown[] };
type Answer = { n: number; is?: unknown; no?: string };

interface Calls {
  timeZone(): string;
  /** Gives the number of the connection. `stop` with the same number ends the search. */
  find(): number;
  ask(connection: number, endpoint: "session" | "home", hex: string): string;
  /** Answers once he's gone. */
  gone(connection: number): void;
  close(connection: number): void;
  /** 16 bits for each sample. */
  play(hex: string, rate: number): void;
  load(): string | undefined;
  save(kept: string): void;
  checkKey(key: string): string | undefined;
  paste(): string | undefined;
  open(address: string): void;
}

/** Sound as text, because nothing else gets across. */
export const toPcm = (samples: Float32Array) => {
  let pcm = new Uint8Array(samples.length * 2);
  let data = new DataView(pcm.buffer);
  for (let [at, sample] of samples.entries())
    data.setInt16(at * 2, Math.round(Math.max(-1, Math.min(1, sample)) * 32_767), true);
  return toHex(pcm);
};
export const fromPcm = (hex: string) => {
  let data = new DataView(fromHex(hex).buffer);
  return Float32Array.from(
    { length: data.byteLength / 2 },
    (_, at) => data.getInt16(at * 2, true) / 32_767,
  );
};

/** The page's side: a phone that passes everything on. */
export function reachPhone(post: (text: string) => void) {
  let last = 0;
  let open = new Map<number, { resolve(is: unknown): void; reject(why: Error): void }>();

  function call<Name extends keyof Calls>(name: Name, ...args: Parameters<Calls[Name]>) {
    let n = (last += 1);
    let answer = new Promise<ReturnType<Calls[Name]>>((resolve, reject) => {
      open.set(n, { resolve: resolve as (is: unknown) => void, reject });
    });
    post(JSON.stringify({ n, do: name, with: args } satisfies Call));
    return { n, answer };
  }
  const get = <Name extends keyof Calls>(name: Name, ...args: Parameters<Calls[Name]>) =>
    call(name, ...args).answer;

  function connectionOf(number: number): Connection {
    return {
      ask: async (endpoint, bytes) => fromHex(await get("ask", number, endpoint, toHex(bytes))),
      gone: get("gone", number),
      close: () => void get("close", number),
    };
  }

  return {
    hear(text: string) {
      let { is, n, no } = JSON.parse(text) as Answer;
      let waiting = open.get(n);
      open.delete(n);
      if (no === undefined) waiting?.resolve(is);
      else waiting?.reject(new Trouble(no as PressProblem));
    },
    async phone(): Promise<PhoneAround> {
      return {
        timeZone: await get("timeZone"),
        async find(signal) {
          let { answer, n } = call("find");
          let stop = () => post(JSON.stringify({ n, do: "stop" } satisfies Call));
          signal.addEventListener("abort", stop, { once: true });
          try {
            return connectionOf(await answer);
          } finally {
            signal.removeEventListener("abort", stop);
          }
        },
        play: (samples, rate) => get("play", toPcm(samples), rate),
        load: () => get("load"),
        save: (kept) => get("save", kept),
        checkKey: async (key) =>
          (await get("checkKey", key)) as Awaited<ReturnType<Phone["checkKey"]>>,
        paste: () => get("paste"),
        open: (address) => void get("open", address),
      };
    },
  };
}

/** The other side: does what the page asks for. */
export function servePhone(phone: PhoneAround, post: (text: string) => void) {
  let last = 0;
  let connections = new Map<number, Connection>();
  let searches = new Map<number, AbortController>();
  const connection = (number: number) => {
    let found = connections.get(number);
    if (!found) throw new Trouble("lost");
    return found;
  };

  const doers: { [Name in keyof Calls]: (n: number, ...args: Parameters<Calls[Name]>) => unknown } =
    {
      timeZone: () => phone.timeZone,
      async find(n) {
        let search = new AbortController();
        searches.set(n, search);
        try {
          let found = await phone.find(search.signal);
          last += 1;
          connections.set(last, found);
          return last;
        } finally {
          searches.delete(n);
        }
      },
      ask: async (_, number, endpoint, hex) =>
        toHex(await connection(number).ask(endpoint, fromHex(hex))),
      gone: (_, number) => connection(number).gone,
      close(_, number) {
        connections.get(number)?.close();
        connections.delete(number);
      },
      play: (_, hex, rate) => phone.play(fromPcm(hex), rate),
      load: () => phone.load(),
      save: (_, kept) => phone.save(kept),
      checkKey: (_, key) => phone.checkKey(key),
      paste: () => phone.paste(),
      open: (_, address) => phone.open(address),
    };

  return {
    async hear(text: string) {
      let { do: name, n, with: args = [] } = JSON.parse(text) as Call;
      if (name === "stop") return searches.get(n)?.abort(new Error("stopped"));
      try {
        let is = await (doers[name] as (n: number, ...args: readonly unknown[]) => unknown)(
          n,
          ...args,
        );
        post(JSON.stringify({ n, is } satisfies Answer));
      } catch (error) {
        let no = error instanceof Trouble ? error.problem : "lost";
        post(JSON.stringify({ n, no } satisfies Answer));
      }
    },
  };
}
