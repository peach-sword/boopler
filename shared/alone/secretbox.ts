// The encryption that Home Assistant has for phone apps: `crypto_secretbox` from libsodium, so XSalsa20 with Poly1305.
// This one is for the stand-in, because nothing in Bun has it. README.md describes each step for the firmware, and the
// check compares all of them with what libsodium makes.
export const nonceBytes = 24;
const proofBytes = 16;
const blockBytes = 64;

// "expand 32-byte k"
const constants = [0x61707865, 0x3320646e, 0x79622d32, 0x6b206574] as const;
// Which four numbers belong together, first the columns and then the rows.
const quarters = [
  [0, 4, 8, 12],
  [5, 9, 13, 1],
  [10, 14, 2, 6],
  [15, 3, 7, 11],
  [0, 1, 2, 3],
  [5, 6, 7, 4],
  [10, 11, 8, 9],
  [15, 12, 13, 14],
] as const;

const numbers = (bytes: Uint8Array) => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return Uint32Array.from({ length: bytes.length / 4 }, (_, at) => view.getUint32(at * 4, true));
};
const toBytes = (words: Uint32Array) => {
  const bytes = new Uint8Array(words.length * 4);
  const view = new DataView(bytes.buffer);
  words.forEach((word, at) => view.setUint32(at * 4, word, true));
  return bytes;
};

const layOut = (key: Uint32Array, input: Uint32Array) =>
  Uint32Array.of(
    constants[0],
    ...key.subarray(0, 4),
    constants[1],
    ...input,
    constants[2],
    ...key.subarray(4),
    constants[3],
  );

const stir = (start: Uint32Array) => {
  const x = start.slice();
  const turn = (to: number, one: number, other: number, by: number) => {
    const sum = (x[one]! + x[other]!) >>> 0;
    x[to]! ^= (sum << by) | (sum >>> (32 - by));
  };
  for (let round = 0; round < 10; round += 1)
    for (const [a, b, c, d] of quarters) {
      turn(b, a, d, 7);
      turn(c, b, a, 9);
      turn(d, c, b, 13);
      turn(a, d, c, 18);
    }
  return x;
};

// Every message has a key of its own.
export const ownKeyOf = (key: Uint8Array, nonce: Uint8Array) => {
  const mixed = stir(layOut(numbers(key), numbers(nonce.subarray(0, 16))));
  return toBytes(Uint32Array.from([0, 5, 10, 15, 6, 7, 8, 9], (at) => mixed[at]!));
};

// As many bytes as it needs. The first 32 are the key for the proof, and the text gets what follows.
export const streamOf = (key: Uint8Array, nonce: Uint8Array, length: number) => {
  const own = numbers(ownKeyOf(key, nonce));
  const stream = new Uint8Array(Math.ceil(length / blockBytes) * blockBytes);
  for (let block = 0; block * blockBytes < length; block += 1) {
    const start = layOut(own, Uint32Array.of(...numbers(nonce.subarray(16)), block, 0));
    const end = stir(start).map((word, at) => word + start[at]!);
    stream.set(toBytes(end), block * blockBytes);
  }
  return stream;
};

const bigOf = (bytes: Uint8Array) =>
  bytes.reduceRight((sum, byte) => (sum << 8n) | BigInt(byte), 0n);
const prime = (1n << 130n) - 5n;

const proofOf = (key: Uint8Array, text: Uint8Array) => {
  const factor = bigOf(key.subarray(0, 16)) & 0x0ffffffc0ffffffc0ffffffc0fffffffn;
  let sum = 0n;
  for (let at = 0; at < text.length; at += 16) {
    const block = text.subarray(at, at + 16);
    sum = ((sum + bigOf(block) + (1n << BigInt(8 * block.length))) * factor) % prime;
  }
  sum += bigOf(key.subarray(16, 32));
  return Uint8Array.from({ length: proofBytes }, (_, at) =>
    Number((sum >> BigInt(8 * at)) & 0xffn),
  );
};

const mix = (text: Uint8Array, stream: Uint8Array) =>
  text.map((byte, at) => byte ^ stream[32 + at]!);

// The nonce, the proof and the encrypted text, in this order. The nonce must never be the same twice.
export const seal = (key: Uint8Array, nonce: Uint8Array, text: Uint8Array) => {
  const stream = streamOf(key, nonce, 32 + text.length);
  const hidden = mix(text, stream);
  const sealed = new Uint8Array(nonceBytes + proofBytes + text.length);
  sealed.set(nonce);
  sealed.set(proofOf(stream, hidden), nonceBytes);
  sealed.set(hidden, nonceBytes + proofBytes);
  return sealed;
};

// Undefined if it wasn't made with this key, or if somebody has changed it.
export const unseal = (key: Uint8Array, sealed: Uint8Array) => {
  if (sealed.length < nonceBytes + proofBytes) return undefined;
  const hidden = sealed.subarray(nonceBytes + proofBytes);
  const stream = streamOf(key, sealed.subarray(0, nonceBytes), 32 + hidden.length);
  const proof = proofOf(stream, hidden);
  return proof.every((byte, at) => byte === sealed[nonceBytes + at])
    ? mix(hidden, stream)
    : undefined;
};
