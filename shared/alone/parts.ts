// The form of what a Boopler gets when he works without a computer. It's one text in parts, made so that he hardly
// needs any memory for it. Each part has a line with its kind, its name and its length in bytes, and then the part:
//
//   boopler 1
//   start - 5210
//   {"type":"session.start", …}
//   recipe home-assistant 388
//   {"kind":"request", …}
//   end
//
// So he can pass a long part on piece by piece, jump over the others, and keeps only the one he needs right now.
export type Part = {
  readonly kind: string;
  // "-" for a part of which there's only one.
  readonly name: string;
  readonly text: string;
};

export const partLimits = { bytes: 32 * 1024, lineBytes: 96 } as const;

const opening = "boopler 1";
const closing = "end";
const headOf = /^([a-z]{1,16}) ([A-Za-z0-9_-]{1,64}) (\d{1,5})$/;
const lineEnd = 10;

const encoder = new TextEncoder();
const sizeOf = (text: string) => encoder.encode(text).length;

export const writeParts = (parts: readonly Part[]) => {
  const lines = parts.flatMap(({ kind, name, text }) => {
    const head = `${kind} ${name} ${sizeOf(text)}`;
    if (!headOf.test(head)) throw new Error(`not a part: ${head.slice(0, 80)}`);
    return [head, text];
  });
  return [opening, ...lines, closing, ""].join("\n");
};

export const partsFit = (text: string) => sizeOf(text) <= partLimits.bytes;

// Undefined when anything is missing, too long or cut off. He then keeps the one he has.
export const readParts = (bytes: Uint8Array): readonly Part[] | undefined => {
  if (bytes.length > partLimits.bytes) return undefined;
  const decoder = new TextDecoder();
  const parts: Part[] = [];
  let at = 0;
  const line = () => {
    const end = bytes.indexOf(lineEnd, at);
    if (end < 0 || end - at > partLimits.lineBytes) return undefined;
    const text = decoder.decode(bytes.subarray(at, end));
    at = end + 1;
    return text;
  };
  if (line() !== opening) return undefined;
  for (;;) {
    const head = line();
    if (head === closing) return at === bytes.length ? parts : undefined;
    const [, kind, name, size] = headOf.exec(head ?? "") ?? [];
    if (!kind || !name || !size) return undefined;
    const end = at + Number(size);
    if (bytes[end] !== lineEnd) return undefined;
    parts.push({ kind, name, text: decoder.decode(bytes.subarray(at, end)) });
    at = end + 1;
  }
};
