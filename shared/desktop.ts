export const sha256Hex = (data: Uint8Array | string) =>
  new Bun.CryptoHasher("sha256").update(data).digest("hex");

// Windows has no owner-only file modes; there the per-user profile folder's
// access list keeps other users out instead.
export const posixPermissions = process.platform !== "win32";

export const assertPrivateFile = async (path: string, label: string) => {
  const { stat } = await import("node:fs/promises");
  const info = await stat(path);
  if (posixPermissions && (info.mode & 0o077) !== 0) {
    throw new Error(`${label} ${path} is readable by other users; run chmod 600 on it`);
  }
};

export const readSecretFile = async (path: string, label: string) => {
  await assertPrivateFile(path, label);
  const value = (await Bun.file(path).text()).trim();
  if (value.length < 32) throw new Error(`${label} must hold at least 32 characters`);
  return value;
};
