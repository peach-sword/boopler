/** Bytes as text, because the page and the phone only pass on text. The native app uses it, too, so this file needs nothing from a browser. */
export const toHex = (bytes: Uint8Array) =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");

export function fromHex(text: string) {
  if (!/^(?:[0-9a-f]{2})*$/.test(text)) throw new Error("these aren't bytes");
  return Uint8Array.from({ length: text.length / 2 }, (_, at) =>
    Number.parseInt(text.slice(at * 2, at * 2 + 2), 16),
  );
}
