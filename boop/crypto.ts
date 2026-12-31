// The encryption that every phone, every browser and Bun bring along (Web Crypto). Only the order of the steps is ours. So please bring in no library
// for it: an app with an encryption of its own needs papers for Apple, see software/boopler/phone/README.md.
//
// A page only gets it if the browser trusts where it comes from. A file inside the app counts, and so does localhost.
export type Bytes = Uint8Array<ArrayBuffer>;

export const random = (length: number): Bytes => crypto.getRandomValues(new Uint8Array(length));

export const join = (...parts: readonly Uint8Array[]): Bytes => {
  const all = new Uint8Array(parts.reduce((length, part) => length + part.length, 0));
  let at = 0;
  for (const part of parts) {
    all.set(part, at);
    at += part.length;
  }
  return all;
};

export const sha256 = async (bytes: Uint8Array): Promise<Bytes> =>
  new Uint8Array(await crypto.subtle.digest("SHA-256", bytes.slice()));

export const hmac = async (key: Uint8Array, message: Uint8Array): Promise<Bytes> => {
  const its = await crypto.subtle.importKey(
    "raw",
    key.slice(),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return new Uint8Array(await crypto.subtle.sign("HMAC", its, message.slice()));
};

const curve = { name: "X25519" };

// A key for one session. Only its public half can be read.
export const makeKey = async () => {
  const { privateKey, publicKey } = (await crypto.subtle.generateKey(curve, false, [
    "deriveBits",
  ])) as CryptoKeyPair;
  return { privateKey, publicKey: new Uint8Array(await crypto.subtle.exportKey("raw", publicKey)) };
};

// Throws for the few keys with which everybody would know the secret.
export const agreeOn = async (privateKey: CryptoKey, theirs: Uint8Array): Promise<Bytes> => {
  const their = await crypto.subtle.importKey("raw", theirs.slice(), curve, false, []);
  const secret = new Uint8Array(
    await crypto.subtle.deriveBits({ ...curve, public: their }, privateKey, 256),
  );
  if (secret.every((byte) => byte === 0)) throw new Error("everybody would know this secret");
  return secret;
};

export const tagBytes = 16;

// AES-GCM. What it closes gets 16 bytes longer, and it only opens what nobody has changed.
export const makeLock = async (key: Uint8Array) => {
  const its = await crypto.subtle.importKey("raw", key.slice(), "AES-GCM", false, [
    "encrypt",
    "decrypt",
  ]);
  return {
    close: async (iv: Bytes, message: Uint8Array): Promise<Bytes> =>
      new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, its, message.slice())),
    open: async (iv: Bytes, message: Uint8Array): Promise<Bytes> =>
      new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv }, its, message.slice())),
  };
};
export type Lock = Awaited<ReturnType<typeof makeLock>>;
