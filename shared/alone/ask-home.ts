import type { HomeTool } from "./home-assistant.ts";
import { nonceBytes, seal, unseal } from "./secretbox.ts";

// His half of the encrypted way to Home Assistant. The firmware follows the same steps, and README.md has an example
// that it can be checked against.
//
// Nearly no Home Assistant has a certificate, so everybody in the Wi-Fi can listen, answer in its place, and send
// something again that they've heard. What they can't do is read or make a message without the secret. The rest is up
// to him:
// - Both directions have the same key, and an old answer stays a real one. So he makes up a number and only believes an
//   answer that begins with the next one. Neither an old answer nor his own question can do that.
// - `{}` means nothing. Home Assistant says it after a success, but also when it couldn't read the message.
// - Whether something has happened, he only hears in an answer like that, from the script that took his message.
export type AskHomeDeps = {
  // The 64 characters from Home Assistant.
  readonly secret: string;
  // To the address in his recipe. The body of the answer, whatever it is.
  readonly post: (body: string) => Promise<string>;
  readonly random?: (bytes: number) => Uint8Array;
};

// What the AI hears when nothing comes back that he can trust. The firmware says the same.
export const silences = {
  // He only wanted to know something, or he didn't get as far as sending it.
  nothingSent: "Home Assistant can't be reached. Nothing has changed.",
  sent: "Home Assistant doesn't answer any more, so nobody knows whether it worked.",
} as const;

// Every message is filled up with blanks to a multiple of this. Otherwise its length could say what's in it.
const roomBytes = 256;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export const sealMessage = (key: Uint8Array, nonce: Uint8Array, kind: string, data: unknown) => {
  const text = encoder.encode(JSON.stringify(data));
  const filled = new Uint8Array(Math.ceil(text.length / roomBytes) * roomBytes).fill(0x20);
  filled.set(text);
  return JSON.stringify({
    type: kind,
    encrypted: true,
    encrypted_data: seal(key, nonce, filled).toBase64(),
  });
};

// Undefined if it isn't from Home Assistant.
export const openAnswer = (key: Uint8Array, body: string): unknown => {
  try {
    const { encrypted_data: sealed } = JSON.parse(body) as { encrypted_data?: unknown };
    const text = typeof sealed === "string" && unseal(key, Uint8Array.fromBase64(sealed));
    return text ? JSON.parse(decoder.decode(text)) : undefined;
  } catch {
    return undefined;
  }
};

// Also if the connection breaks, or if it takes too long.
const orNothing = <T>(said: Promise<T>) => said.catch(() => undefined);

const ownRandom = (bytes: number) => crypto.getRandomValues(new Uint8Array(bytes));

export const createAskHome = ({ secret, post, random = ownRandom }: AskHomeDeps) => {
  const key = Uint8Array.fromHex(secret);
  const send = async (kind: string, data: unknown) =>
    post(sealMessage(key, random(nonceBytes), kind, data));

  const ask = async (asks: string, values: object = {}) => {
    const n = new DataView(random(4).buffer).getUint32(0) >>> 2;
    const question = { a: { template: `{{ n + 1 }}|${asks}`, variables: { n, ...values } } };
    const answer = openAnswer(key, await send("render_template", question));
    const said = (answer as { a?: unknown } | undefined)?.a;
    const start = `${n + 1}|`;
    return typeof said === "string" && said.startsWith(start)
      ? said.slice(start.length).trim()
      : undefined;
  };

  // `call` is what OpenAI wants, as it sends it.
  const work = async ({ script, number, asks }: HomeTool, call: unknown): Promise<string> => {
    if (!script || !number) return (await orNothing(ask(asks, { call }))) ?? silences.nothingSent;
    // The script takes no number twice, none that's lower than the last one, and none that's older than ten seconds.
    const m = Number(await orNothing(ask(number)));
    if (!Number.isSafeInteger(m)) return silences.nothingSent;
    const data = { domain: "script", service: script, service_data: { m, call } };
    // Whatever comes back here, he doesn't look at it: not at the status, which is 400 when an action has failed, and not
    // at the text. Nothing at all may come back as well, while a slow device is still working. He asks afterwards every
    // time, and Home Assistant knows how far it is.
    await orNothing(send("call_service", data));
    return (await orNothing(ask(asks, { m, call }))) ?? silences.sent;
  };

  // One after the other. With two at once, the second could be the first to arrive, and then the first doesn't count.
  let last: Promise<unknown> = Promise.resolve();
  return (tool: HomeTool, call: unknown): Promise<string> => {
    const mine = last.then(() => work(tool, call));
    last = mine;
    return mine;
  };
};
