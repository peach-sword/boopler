import { existsSync } from "node:fs";
import { join } from "node:path";

/** Whether the optional direct pairing-code device bridge is installed beside this checkout. */
export const hasDeviceBridgeFiles = () =>
  existsSync(join(import.meta.dir, "../devices/server.ts")) &&
  existsSync(join(import.meta.dir, "../devices/node_modules/matter-server"));

export async function serveDevices(...args: string[]): Promise<void> {
  const entry = join(import.meta.dir, "../devices/server.ts");
  if (!existsSync(entry)) {
    throw new Error("Direct pairing-code device bridge is not included in this build.");
  }
  const mod = (await import(entry)) as {
    readonly serveDevices: (...rest: string[]) => Promise<void>;
  };
  return mod.serveDevices(...args);
}
