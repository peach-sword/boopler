import { constants, createHash, createPublicKey, verify } from "node:crypto";
import { crc32 } from "node:zlib";

// Reads a signed program as it goes onto his chip, and checks what the chip checks as well. So our software never offers
// one that isn't ours, and none that he would refuse.
//
// Espressif describes both forms: the program at
// https://docs.espressif.com/projects/esp-idf/en/v5.5/esp32c3/api-reference/system/app_image_format.html, and the last 4 KB
// with the signature at https://docs.espressif.com/projects/esp-idf/en/v5.5/esp32c3/security/secure-boot-v2.html
export type Program = {
  readonly version: string;
  readonly bytes: Bytes;
};
export type Bytes = Uint8Array<ArrayBuffer>;

// Size of the smaller OTA firmware partition on the chip.
export const mostBytes = 0x1d_1000;
const [programMark, chip, descriptionMark] = [0xe9, 5, 0xabcd_5432];
const [signaturesBytes, blockBytes, crcAt] = [4_096, 1_216, 1_196];

// Three numbers from 0 to 999.
const versionPattern = /^(?:0|[1-9]\d{0,2})(?:\.(?:0|[1-9]\d{0,2})){2}$/;
export const isVersion = (text: unknown): text is string =>
  typeof text === "string" && versionPattern.test(text);
export const isNewer = (one: string, other: string) => {
  const [a, b] = [one, other].map((version) =>
    version.split(".").reduce((sum, part) => sum * 1_000 + Number(part), 0),
  );
  return a! > b!;
};

// Espressif writes the large numbers with the last byte first.
const turned = (bytes: Buffer) => Buffer.from(bytes.toReversed());

const isSignedBy = (keys: readonly string[], program: Uint8Array, signatures: Buffer) => {
  const digest = createHash("sha256").update(program).digest();
  // Up to three of them, for the three keys that he may know.
  return [0, 1, 2].some((at) => {
    const block = signatures.subarray(at * blockBytes, (at + 1) * blockBytes);
    const isWhole =
      block[0] === 0xe7 &&
      block[1] === 2 &&
      block.readUInt32LE(crcAt) === crc32(block.subarray(0, crcAt)) &&
      block.subarray(4, 36).equals(digest);
    if (!isWhole) return false;
    const [its, signature] = [turned(block.subarray(36, 420)), turned(block.subarray(812, crcAt))];
    return keys.some((pem) => {
      const key = createPublicKey(pem);
      const how = { key, padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: 32 };
      return (
        key.export({ format: "jwk" }).n === its.toString("base64url") &&
        verify("sha256", program, how, signature)
      );
    });
  });
};

// Fails for everything else, and says why.
export const readProgram = (bytes: Bytes, keys: readonly string[]): Program => {
  const its = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const isForHim =
    its.length > signaturesBytes &&
    its.length % signaturesBytes === 0 &&
    its[0] === programMark &&
    its.readUInt16LE(12) === chip &&
    its.readUInt32LE(32) === descriptionMark;
  if (!isForHim) throw new Error("this is no program for him");
  if (its.length > mostBytes) throw new Error("this is too large for his second place");
  const end = its.length - signaturesBytes;
  if (!isSignedBy(keys, its.subarray(0, end), its.subarray(end)))
    throw new Error("we haven't signed this");
  const [version = ""] = its.toString("latin1", 48, 80).split("\0");
  if (!isVersion(version)) throw new Error("its version isn't three numbers");
  return { version, bytes };
};
