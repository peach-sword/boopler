import { createPrivateKey, X509Certificate } from "node:crypto";

import { assertPrivateFile } from "./desktop.ts";
import type { ProfilePaths } from "./pairing.ts";

export type ServerIdentity = {
  readonly caSha256: string;
  readonly caValidTo: string;
  readonly certValidTo: string;
};

const serverAuth = "1.3.6.1.5.5.7.3.1";

const parseCertificate = (pem: string, what: string, path: string) => {
  try {
    return new X509Certificate(pem);
  } catch {
    throw new Error(`${what} ${path} is not a readable PEM certificate`);
  }
};

const certificateProblem = (
  ca: X509Certificate,
  cert: X509Certificate,
  keyPem: string,
  bind: string,
  now: Date,
) => {
  if (!ca.ca) return "ca.crt is not a CA certificate";
  if (!ca.verify(ca.publicKey)) return "ca.crt is not a self-signed CA";
  if (now < ca.validFromDate || now > ca.validToDate)
    return `the CA in ca.crt is valid only from ${ca.validFromDate.toISOString()} to ${ca.validToDate.toISOString()}; it can't renew or vouch for a server certificate now, so the phone needs a new trust profile`;
  if (cert.ca) return "companion.crt is a CA certificate, not a server certificate";
  if (!cert.checkIssued(ca) || !cert.verify(ca.publicKey))
    return "companion.crt was not issued by the CA in ca.crt; renew it from that CA";
  if (now < cert.validFromDate || now > cert.validToDate)
    return `companion.crt is valid only from ${cert.validFromDate.toISOString()} to ${cert.validToDate.toISOString()}; renew it under the same CA`;
  if (cert.keyUsage === undefined || !cert.keyUsage.includes(serverAuth))
    return "companion.crt lacks the TLS server use (extended key usage serverAuth) the iPhone requires; renew it under the same CA";
  if (cert.checkIP(bind) === undefined)
    return `companion.crt doesn't name ${bind}; renew it under the same CA with that address`;
  const keyMatches = (() => {
    try {
      return cert.checkPrivateKey(createPrivateKey(keyPem));
    } catch {
      return false;
    }
  })();
  if (!keyMatches) return "companion.key doesn't belong to companion.crt";
  return undefined;
};

const readPem = (path: string, what: string) =>
  Bun.file(path)
    .text()
    .catch(() => {
      throw new Error(
        `${what} ${path} can't be read. Nothing was started; prepare the profile's TLS files first.`,
      );
    });

export const checkServerIdentity = async (
  paths: ProfilePaths,
  bind: string,
  now: Date,
): Promise<ServerIdentity> => {
  await assertPrivateFile(paths.key, "TLS key");
  const ca = parseCertificate(
    await readPem(paths.ca, "CA certificate"),
    "CA certificate",
    paths.ca,
  );
  const cert = parseCertificate(
    await readPem(paths.cert, "server certificate"),
    "server certificate",
    paths.cert,
  );
  const problem = certificateProblem(ca, cert, await readPem(paths.key, "TLS key"), bind, now);
  if (problem)
    throw new Error(
      `the shared pairing profile's TLS files don't check out: ${problem}. Nothing was started; check the profile's CA and server certificate.`,
    );
  return {
    caSha256: ca.fingerprint256,
    caValidTo: ca.validToDate.toISOString(),
    certValidTo: cert.validToDate.toISOString(),
  };
};
