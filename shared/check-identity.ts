import { randomBytes } from "node:crypto";
import { chmod, copyFile, mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

const posix = process.platform !== "win32";

const runOpenSsl = (args: readonly string[]) => {
  const result = Bun.spawnSync(["openssl", ...args], { stdout: "ignore", stderr: "pipe" });
  if (result.exitCode !== 0)
    throw new Error(`openssl ${args[0] ?? ""} failed: ${result.stderr.toString().trim()}`);
};

const issueLocalIdentity = async (dir: string, addresses: readonly string[]) => {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  if (posix) await chmod(dir, 0o700);
  const caKey = join(dir, "ca.key");
  const caCert = join(dir, "ca.crt");
  const hasCa = (await Bun.file(caCert).exists()) || (await Bun.file(caKey).exists());
  if (!hasCa) {
    runOpenSsl([
      "req",
      "-x509",
      "-newkey",
      "ec",
      "-pkeyopt",
      "ec_paramgen_curve:P-256",
      "-nodes",
      "-days",
      "30",
      "-subj",
      "/CN=Boopler test CA",
      "-keyout",
      caKey,
      "-out",
      caCert,
    ]);
    if (posix) {
      await chmod(caKey, 0o600);
      await chmod(caCert, 0o644);
    }
  }
  const san = ["DNS:localhost", ...addresses.map((address) => `IP:${address}`)].join(",");
  const work = await mkdtemp(join(dir, ".issue-"));
  try {
    const key = join(work, "companion.key");
    const csr = join(work, "companion.csr");
    const ext = join(work, "companion.ext");
    const cert = join(work, "companion.crt");
    runOpenSsl([
      "req",
      "-newkey",
      "ec",
      "-pkeyopt",
      "ec_paramgen_curve:P-256",
      "-nodes",
      "-subj",
      "/CN=Boopler test companion",
      "-keyout",
      key,
      "-out",
      csr,
    ]);
    await writeFile(
      ext,
      `subjectAltName=${san}\nextendedKeyUsage=serverAuth\nbasicConstraints=critical,CA:FALSE\n`,
      { mode: 0o600 },
    );
    runOpenSsl([
      "x509",
      "-req",
      "-in",
      csr,
      "-CA",
      caCert,
      "-CAkey",
      caKey,
      "-CAserial",
      join(work, "ca.srl"),
      "-CAcreateserial",
      "-days",
      "30",
      "-extfile",
      ext,
      "-out",
      cert,
    ]);
    if (posix) {
      await chmod(key, 0o600);
      await chmod(cert, 0o644);
    }
    await rename(key, join(dir, "companion.key"));
    await rename(cert, join(dir, "companion.crt"));
  } finally {
    await rm(work, { recursive: true, force: true });
  }
  const token = join(dir, "token");
  if (!(await Bun.file(token).exists())) {
    await writeFile(token, `${randomBytes(32).toString("hex")}\n`, { mode: 0o600 });
    if (posix) await chmod(token, 0o600);
  }
};

// The offline checks need a throwaway CA and companion certificate for loopback.
// When BUTLER_CHECK_IDENTITY points to a prebuilt folder (such as in packaged checks),
// copy those files; otherwise issue a fresh ECDSA P-256 pair with openssl.
export const makeCheckIdentity = async (
  dir: string,
  _legacyScript?: string,
  addresses: readonly string[] = ["127.0.0.1"],
) => {
  const seed = process.env.BUTLER_CHECK_IDENTITY;
  if (seed === undefined || seed === "") {
    await issueLocalIdentity(dir, addresses);
    return;
  }
  await mkdir(dir, { recursive: true, mode: 0o700 });
  if (posix) await chmod(dir, 0o700);
  for (const [name, mode] of [
    ["ca.crt", 0o644],
    ["companion.crt", 0o644],
    ["ca.key", 0o600],
    ["companion.key", 0o600],
  ] as const) {
    await copyFile(join(seed, name), join(dir, name));
    if (posix) await chmod(join(dir, name), mode);
  }
  await writeFile(join(dir, "token"), `${randomBytes(32).toString("hex")}\n`, { mode: 0o600 });
};
