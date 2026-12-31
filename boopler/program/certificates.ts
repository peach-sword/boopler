import "reflect-metadata";

import { createPrivateKey, webcrypto, X509Certificate } from "node:crypto";
import { readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";

import {
  AuthorityKeyIdentifierExtension,
  BasicConstraintsExtension,
  ExtendedKeyUsage,
  ExtendedKeyUsageExtension,
  KeyUsageFlags,
  KeyUsagesExtension,
  SubjectAlternativeNameExtension,
  SubjectKeyIdentifierExtension,
  X509Certificate as ReadableCertificate,
  X509CertificateGenerator,
} from "@peculiar/x509";

import type { ProfilePaths } from "../../shared/pairing.ts";

/**
 * Every Boopler remembers the program's own certificate authority and checks this one name. So a new address of the computer or a
 * new server certificate never locks him out.
 */
export const serverName = "boopler.internal";

const day = 86_400_000;
/** The authority has to outlive him, because every Boopler would have to be added again after it. */
const authorityDays = 30 * 365;
/** Apple's systems take server certificates of up to 825 days. */
const serverDays = 397;
const renewWithinDays = 60;

const curve = { name: "ECDSA", namedCurve: "P-256" } as const;
const signing = { name: "ECDSA", hash: "SHA-256" } as const;
const provider = webcrypto as unknown as Crypto;
const { subtle } = provider;

const randomHex = (bytes: number) => {
  let value = webcrypto.getRandomValues(new Uint8Array(bytes));
  // The number of a certificate is never negative.
  value[0] = (value[0] ?? 0) & 0x7f;
  return Buffer.from(value).toString("hex");
};

const generateKeys = () =>
  subtle.generateKey(curve, true, ["sign", "verify"]) as Promise<CryptoKeyPair>;

async function keyText(key: CryptoKey) {
  let body = Buffer.from(await subtle.exportKey("pkcs8", key)).toString("base64");
  return `-----BEGIN PRIVATE KEY-----\n${body.replaceAll(/.{1,64}/g, "$&\n")}-----END PRIVATE KEY-----\n`;
}

async function writeWhole(path: string, text: string, mode: number) {
  let partial = `${path}.${randomHex(4)}.partial`;
  await writeFile(partial, text, { mode, flag: "wx" });
  await rename(partial, path).catch(async (error: unknown) => {
    await rm(partial, { force: true });
    throw error;
  });
}

const readIfThere = (path: string) => readFile(path, "utf8").catch(() => undefined);

const from = (now: Date) => new Date(now.getTime() - 5 * 60_000);
const until = (now: Date, days: number) => new Date(now.getTime() + days * day);

async function makeAuthority(certFile: string, keyFile: string, now: Date) {
  let keys = await generateKeys();
  let certificate = await X509CertificateGenerator.createSelfSigned(
    {
      serialNumber: randomHex(16),
      name: `CN=Boopler ${randomHex(4)}`,
      notBefore: from(now),
      notAfter: until(now, authorityDays),
      keys,
      signingAlgorithm: signing,
      extensions: [
        new BasicConstraintsExtension(true, 0, true),
        new KeyUsagesExtension(KeyUsageFlags.keyCertSign | KeyUsageFlags.cRLSign, true),
        await SubjectKeyIdentifierExtension.create(keys.publicKey, false, provider),
      ],
    },
    provider,
  );
  await writeWhole(keyFile, await keyText(keys.privateKey), 0o600);
  await writeWhole(certFile, certificate.toString("pem"), 0o644);
}

/** The authority that every Boopler of this program trusts. An existing one is never replaced. */
async function openAuthority(paths: ProfilePaths, now: Date) {
  let keyFile = join(paths.dir, "ca.key");
  let [certText, keyPem] = await Promise.all([readIfThere(paths.ca), readIfThere(keyFile)]);
  if (certText === undefined && keyPem === undefined) {
    await makeAuthority(paths.ca, keyFile, now);
    [certText, keyPem] = await Promise.all([readIfThere(paths.ca), readIfThere(keyFile)]);
  }
  if (certText === undefined || keyPem === undefined)
    throw new Error(
      `${paths.dir} holds only one of ca.crt and ca.key. Put the other one back. Without it, every Boopler would have to be added again.`,
    );
  if (((await stat(keyFile)).mode & 0o077) !== 0)
    throw new Error(`${keyFile} can be read by other users. Run chmod 600 on it.`);
  let der = createPrivateKey(keyPem).export({ type: "pkcs8", format: "der" });
  return {
    certificate: new X509Certificate(certText),
    signingKey: await subtle.importKey("pkcs8", der, curve, false, ["sign"]),
  };
}

type Authority = Awaited<ReturnType<typeof openAuthority>>;

function isStillGood(
  authority: Authority,
  certText: string | undefined,
  keyPem: string | undefined,
  address: string,
  now: Date,
) {
  if (certText === undefined || keyPem === undefined) return false;
  try {
    let certificate = new X509Certificate(certText);
    return (
      certificate.verify(authority.certificate.publicKey) &&
      certificate.checkPrivateKey(createPrivateKey(keyPem)) &&
      certificate.checkHost(serverName) !== undefined &&
      certificate.checkIP(address) !== undefined &&
      now.getTime() < certificate.validToDate.getTime() - renewWithinDays * day
    );
  } catch {
    return false;
  }
}

/**
 * Makes sure that there is a certificate for this address which every Boopler of this program accepts. Says whether it's a new one,
 * because a server that already runs has to load it.
 */
export async function ensureCertificate(paths: ProfilePaths, address: string, now = new Date()) {
  let authority = await openAuthority(paths, now);
  let [certText, keyPem] = await Promise.all([readIfThere(paths.cert), readIfThere(paths.key)]);
  if (isStillGood(authority, certText, keyPem, address, now)) return false;

  let keys = await generateKeys();
  let certificate = await X509CertificateGenerator.create(
    {
      serialNumber: randomHex(16),
      subject: "CN=Boopler",
      issuer: authority.certificate.subject.replaceAll("\n", ", "),
      notBefore: from(now),
      notAfter: until(now, serverDays),
      publicKey: keys.publicKey,
      signingKey: authority.signingKey,
      signingAlgorithm: signing,
      extensions: [
        new BasicConstraintsExtension(false, undefined, true),
        new KeyUsagesExtension(KeyUsageFlags.digitalSignature, true),
        new ExtendedKeyUsageExtension([ExtendedKeyUsage.serverAuth]),
        new SubjectAlternativeNameExtension([
          { type: "dns", value: serverName },
          { type: "dns", value: "localhost" },
          ...[...new Set(["127.0.0.1", address])].map((value) => ({ type: "ip" as const, value })),
        ]),
        await SubjectKeyIdentifierExtension.create(keys.publicKey, false, provider),
        await AuthorityKeyIdentifierExtension.create(
          new ReadableCertificate(authority.certificate.toString()).publicKey,
          false,
          provider,
        ),
      ],
    },
    provider,
  );
  await writeWhole(paths.key, await keyText(keys.privateKey), 0o600);
  await writeWhole(paths.cert, certificate.toString("pem"), 0o644);
  return true;
}
