import { fromPcm, toPcm } from "../bridge.ts";
import { fromHex, toHex } from "../hex.ts";
import type { Endpoint, HisConnection, Look, NewOne } from "./new-one.ts";

/*
 * A stand-in that isn't on the page, but in a terminal of the same computer. He has a microphone and a loudspeaker, so one can really talk to him
 * after the setup. This takes the place of Bluetooth, and it also carries the phone's sound to him.
 */

/** What the page tells him. */
export type ToHim =
  | { do: "down" | "up" | "press" | "sleep" | "connect" | "close" }
  | { do: "ask"; n: number; endpoint: Endpoint; hex: string }
  | { do: "hear"; hex: string; rate: number };

/** And what comes back. */
export type FromHim =
  | { is: "now"; look: Look; isAwake: boolean }
  /** Without `hex`, he has refused it, and the connection is over. */
  | { is: "answer"; n: number; hex?: string }
  | { is: "gone" };

/** What the page needs from him, wherever he is. */
export type AnyOne = Pick<
  NewOne,
  "isAwake" | "press" | "down" | "up" | "sleep" | "hear" | "connect"
>;

/** On the page: one that's somewhere else. Only whoever knows the word from his terminal gets to him. */
export function reachHim(
  port: number,
  word: string,
  onLook: (look: Look) => void,
): Promise<AnyOne> {
  let socket = new WebSocket(`ws://localhost:${port}/${word}`);
  let tell = (what: ToHim) => socket.send(JSON.stringify(what));
  let isAwake = false;
  let last = 0;
  let asked = new Map<number, { resolve(hex: string): void; reject(why: Error): void }>();
  let leave: (() => void) | undefined;

  function end() {
    for (let { reject } of asked.values()) reject(new Error("he's gone"));
    asked.clear();
    leave?.();
    leave = undefined;
  }
  function connect(onClosed: () => void = () => undefined): HisConnection | undefined {
    if (!isAwake) return undefined;
    end();
    leave = onClosed;
    tell({ do: "connect" });
    return {
      ask: async (endpoint, bytes) => {
        let n = (last += 1);
        let { promise, reject, resolve } = Promise.withResolvers<string>();
        asked.set(n, { resolve, reject });
        tell({ do: "ask", n, endpoint, hex: toHex(bytes) });
        return fromHex(await promise);
      },
      close: () => tell({ do: "close" }),
    };
  }

  socket.addEventListener("message", ({ data }: MessageEvent<string>) => {
    let message = JSON.parse(data) as FromHim;
    if (message.is === "gone") return end();
    if (message.is === "now") {
      ({ isAwake } = message);
      return onLook(message.look);
    }
    let waiting = asked.get(message.n);
    asked.delete(message.n);
    if (message.hex === undefined) waiting?.reject(new Error("he has refused it"));
    else waiting?.resolve(message.hex);
  });
  socket.addEventListener("close", end);

  let him: AnyOne = {
    isAwake: () => isAwake,
    press: () => tell({ do: "press" }),
    down: () => tell({ do: "down" }),
    up: () => tell({ do: "up" }),
    sleep: () => tell({ do: "sleep" }),
    hear: (samples, rate) => tell({ do: "hear", hex: toPcm(samples), rate }),
    connect,
  };
  return new Promise((resolve, reject) => {
    socket.addEventListener("open", () => resolve(him), { once: true });
    socket.addEventListener("error", () => reject(new Error("nobody's there")), { once: true });
  });
}

/** On his side: does what one page says. Call `show` whenever his ring changes. */
export function serveHim(him: NewOne, send: (message: FromHim) => void) {
  let connection: HisConnection | undefined;
  return {
    show: (look: Look) => send({ is: "now", look, isAwake: him.isAwake() }),
    async hear(message: ToHim) {
      switch (message.do) {
        case "connect":
          connection = him.connect(() => send({ is: "gone" }));
          if (!connection) send({ is: "gone" });
          return;
        case "close":
          connection?.close();
          return;
        case "ask": {
          let { endpoint, hex, n } = message;
          let answer = await connection?.ask(endpoint, fromHex(hex)).catch(() => undefined);
          send({ is: "answer", n, ...(answer && { hex: toHex(answer) }) });
          return;
        }
        case "hear":
          him.hear(fromPcm(message.hex), message.rate);
          return;
        default:
          him[message.do]();
      }
    },
  };
}
