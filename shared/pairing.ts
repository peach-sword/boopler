import { timingSafeEqual } from "node:crypto";
import { open, readFile, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { posixPermissions, sha256Hex } from "./desktop.ts";
import { insideGitCheckout } from "./revision.ts";

export type Device = {
  readonly id: string;
  readonly label: string;
  readonly credentialSha256: string;
  readonly pairedAt: string;
};

export type DeviceList = readonly Device[];

export type ProfilePaths = {
  readonly dir: string;
  readonly devices: string;
  readonly lock: string;
  readonly control: string;
  readonly cert: string;
  readonly key: string;
  readonly ca: string;
};

export const devicesVersion = 1;
const idPattern = /^b-[0-9a-f]{8}$/;
const digestPattern = /^[0-9a-f]{64}$/;

export const isDeviceId = (id: string) => idPattern.test(id);

export const credentialDigest = (credential: string) => sha256Hex(credential);

export const profilePaths = (dir: string): ProfilePaths => ({
  dir,
  devices: join(dir, "devices.json"),
  lock: join(dir, "devices.lock"),
  control: join(dir, "control.sock"),
  cert: join(dir, "companion.crt"),
  key: join(dir, "companion.key"),
  ca: join(dir, "ca.crt"),
});

export const checkProfileDir = async (path: string): Promise<ProfilePaths> => {
  const dir = await realpath(path).catch(() => {
    throw new Error(`profile folder ${path} doesn't exist`);
  });
  const info = await stat(dir);
  if (!info.isDirectory()) throw new Error(`profile folder ${dir} is not a folder`);
  if (posixPermissions && info.uid !== process.getuid?.())
    throw new Error(`profile folder ${dir} belongs to another user; run this as its owner`);
  if (posixPermissions && (info.mode & 0o077) !== 0)
    throw new Error(`profile folder ${dir} is open to other users; run chmod 700 on it`);
  if (insideGitCheckout(dir)) throw new Error(`profile folder ${dir} is inside a Git checkout`);
  return profilePaths(dir);
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const parseDevice = (value: unknown): Device => {
  if (
    !isRecord(value) ||
    typeof value.id !== "string" ||
    !isDeviceId(value.id) ||
    typeof value.label !== "string" ||
    typeof value.credentialSha256 !== "string" ||
    !digestPattern.test(value.credentialSha256) ||
    typeof value.pairedAt !== "string"
  )
    throw new Error("devices.json holds an unreadable device record");
  return {
    id: value.id,
    label: value.label,
    credentialSha256: value.credentialSha256,
    pairedAt: value.pairedAt,
  };
};

export const readDevices = async (paths: ProfilePaths): Promise<DeviceList> => {
  const info = await stat(paths.devices).catch(() => undefined);
  if (!info) return [];
  if (posixPermissions && (info.mode & 0o077) !== 0)
    throw new Error(`${paths.devices} is readable by other users; run chmod 600 on it`);
  const parsed: unknown = JSON.parse(await readFile(paths.devices, "utf8"));
  if (!isRecord(parsed) || parsed.version !== devicesVersion || !Array.isArray(parsed.devices))
    throw new Error(`${paths.devices} is not a version ${devicesVersion} device list`);
  return parsed.devices.map(parseDevice);
};

const bearer = (authorization: string | null) =>
  authorization?.startsWith("Bearer ") ? authorization.slice("Bearer ".length) : "";

// What the list would say about whoever comes with this.
export const authorizationDigest = (authorization: string) =>
  credentialDigest(bearer(authorization));

export const matchDevice = (devices: DeviceList, authorization: string | null) => {
  const presented = Buffer.from(credentialDigest(bearer(authorization)), "hex");
  return devices.reduce<Device | undefined>(
    (found, device) =>
      timingSafeEqual(Buffer.from(device.credentialSha256, "hex"), presented) ? device : found,
    undefined,
  );
};

const labelPattern = /^[A-Za-z0-9][A-Za-z0-9 _-]{0,31}$/;

const hex = (bytes: number) =>
  Buffer.from(crypto.getRandomValues(new Uint8Array(bytes))).toString("hex");

export const newCredential = () => hex(32);

export const checkLabel = (label: string) => {
  if (!labelPattern.test(label))
    throw new Error(
      "--label is 1 to 32 letters, digits, spaces, _ or -, starting with a letter or digit",
    );
  return label;
};

const writeDevices = async (paths: ProfilePaths, devices: DeviceList) => {
  const next = `${paths.devices}.next`;
  await writeFile(next, `${JSON.stringify({ version: devicesVersion, devices }, null, 2)}\n`, {
    mode: 0o600,
    flag: "w",
  });
  await rename(next, paths.devices);
};

const processAlive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const takeLock = async (paths: ProfilePaths) => {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const handle = await open(paths.lock, "wx", 0o600);
      await handle.writeFile(String(process.pid));
      await handle.close();
      return;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      const holder = Number(await readFile(paths.lock, "utf8").catch(() => ""));
      if (Number.isInteger(holder) && holder > 0 && processAlive(holder))
        throw new Error(`another pairing command (process ${holder}) is changing this profile`, {
          cause: error,
        });
      await rm(paths.lock, { force: true });
    }
  }
  throw new Error(`could not lock ${paths.lock}`);
};

export const changeDevices = async <T>(
  paths: ProfilePaths,
  change: (devices: DeviceList) => { readonly devices: DeviceList; readonly result: T },
): Promise<T> => {
  await takeLock(paths);
  try {
    const { devices, result } = change(await readDevices(paths));
    await writeDevices(paths, devices);
    return result;
  } finally {
    await rm(paths.lock, { force: true });
  }
};

const newDeviceId = (taken: ReadonlySet<string>): string => {
  const id = `b-${hex(4)}`;
  return taken.has(id) ? newDeviceId(taken) : id;
};

export const addDevice = (
  devices: DeviceList,
  label: string,
  credential: string,
  pairedAt: string,
) => {
  const credentialSha256 = credentialDigest(credential);
  if (devices.some((device) => device.credentialSha256 === credentialSha256))
    throw new Error("the new credential matches a paired device; pair again");
  const device: Device = {
    id: newDeviceId(new Set(devices.map(({ id }) => id))),
    label,
    credentialSha256,
    pairedAt,
  };
  return { devices: [...devices, device], result: device };
};

// A device that has its secret already. One that was removed before may get its old ID back. One that's
// still in the list is never replaced: whoever comes only knows its number, and that's printed on its back.
export const putDevice = (
  devices: DeviceList,
  { id, label, credentialSha256, pairedAt }: Omit<Device, "id"> & { readonly id?: string },
) => {
  const taken = new Set(devices.map((known) => known.id));
  const device: Device = {
    id: id === undefined || taken.has(id) ? newDeviceId(taken) : id,
    label,
    credentialSha256,
    pairedAt,
  };
  return { devices: [...devices, device], result: device };
};

export const removeDevice = (devices: DeviceList, id: string) => {
  const removed = devices.find((device) => device.id === id);
  if (!removed) throw new Error(`no paired device ${id}; see the list command`);
  return { devices: devices.filter((device) => device.id !== id), result: removed };
};
