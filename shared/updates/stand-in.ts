import { constants, createHash, createPrivateKey, generateKeyPairSync, sign } from "node:crypto";
import { crc32 } from "node:zlib";

import type { Bytes } from "./program.ts";
import type { Source } from "./source.ts";

// Plays the place on the internet where his new programs are, with a key of its own and programs that do nothing. He'd
// refuse them, because no real Boopler knows this key. `boopler/main.ts --made-up-updates` starts it for the program.

const turned = (bytes: Uint8Array) => bytes.toReversed();
const bigOf = (bytes: Uint8Array) => BigInt(`0x${Buffer.from(bytes).toString("hex")}`);
const bytesOf = (value: bigint, length: number) =>
  Buffer.from(value.toString(16).padStart(length * 2, "0"), "hex");

// As Espressif's tools make one, but empty.
export const madeUpProgram = (version: string, length = 8_192): Bytes => {
  const its = Buffer.alloc(length);
  its.set([0xe9, 1]);
  its.writeUInt16LE(5, 12);
  its.writeUInt32LE(0xabcd_5432, 32);
  its.write(version, 48, 32, "latin1");
  its.write("made-up", 80, 32, "latin1");
  return its;
};

// What `espsecure.py sign_data --version 2` puts behind it.
export const signed = (program: Bytes, privateKey: string): Bytes => {
  const key = createPrivateKey(privateKey);
  const n = Buffer.from(key.export({ format: "jwk" }).n!, "base64url");
  const modulus = bigOf(n);
  // Two numbers that make it quicker for the chip. Each round of the second one doubles the bits that are right.
  const helper = (1n << 6_144n) % modulus;
  let inverse = 1n;
  for (let bits = 1; bits < 32; bits *= 2)
    inverse = BigInt.asUintN(32, inverse * (2n - modulus * inverse));
  const how = { key, padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: 32 };
  const block = Buffer.alloc(1_216);
  block.set([0xe7, 2]);
  block.set(createHash("sha256").update(program).digest(), 4);
  block.set(turned(n), 36);
  block.writeUInt32LE(65_537, 420);
  block.set(turned(bytesOf(helper, 384)), 424);
  block.writeUInt32LE(Number(BigInt.asUintN(32, -inverse)), 808);
  block.set(turned(sign("sha256", program, how)), 812);
  block.writeUInt32LE(crc32(block.subarray(0, 1_196)), 1_196);
  return Buffer.concat([program, block, Buffer.alloc(4_096 - block.length, 0xff)]);
};

export const madeUpKey = () => {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 3_072 });
  return {
    secret: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
    open: publicKey.export({ type: "spki", format: "pem" }).toString(),
  };
};

export const startMadeUpUpdates = () => {
  const key = madeUpKey();
  const files = new Map<string, Bytes | string>();
  const asked: string[] = [];
  const serve = (port: number) =>
    Bun.serve({
      hostname: "127.0.0.1",
      port,
      fetch: (request) => {
        const { pathname } = new URL(request.url);
        asked.push(pathname);
        const file = files.get(pathname);
        return file === undefined ? new Response(null, { status: 404 }) : new Response(file);
      },
    });
  let server = serve(0);
  const port = server.port!;
  // The program first, so that nobody asks for one that isn't there yet.
  const bringOut = (version: string, bytes = signed(madeUpProgram(version), key.secret)) => {
    const url = `/boopler/${version}.bin`;
    files.set(url, bytes);
    files.set("/boopler/manifest.json", JSON.stringify({ version, url, size: bytes.length }));
  };
  const source: Source = { from: `http://127.0.0.1:${port}`, keys: [key.open] };
  // After that, nobody answers there until it comes back.
  const stop = () => server.stop(true);
  const comeBack = () => {
    server = serve(port);
  };
  return { source, key, files, asked, bringOut, stop, comeBack };
};
