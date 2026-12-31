import { readFile } from "node:fs/promises";

// A model holds gigabytes, and the same computer also renders, compiles or edits a video. Whoever has one in memory can look here whether
// it should let go of it for now.

/** With less than this part of its memory left, a computer begins to move things to the disk, and everything gets slow. */
const least = 0.1;

const sizeIn = (text: string, name: string) =>
  Number(new RegExp(`^${name}:\\s+(\\d+)`, "m").exec(text)?.[1] ?? Number.NaN);

/** Reads what Linux writes about its memory. What it only keeps to be faster counts as free. */
export const isShortIn = (meminfo: string) =>
  sizeIn(meminfo, "MemAvailable") < least * sizeIn(meminfo, "MemTotal");

/** Whether this computer is short of memory right now. If it doesn't tell, it isn't. */
export const isShortOfMemory = async (): Promise<boolean> => {
  if (process.platform !== "darwin")
    return isShortIn(await readFile("/proc/meminfo", "utf8").catch(() => ""));
  // The Mac decides that itself: 1 is normal, 2 is a warning, and with 4, it ends programs.
  const { stdout } = Bun.spawn(["/usr/sbin/sysctl", "-n", "kern.memorystatus_vm_pressure_level"], {
    stdout: "pipe",
    stderr: "ignore",
    timeout: 3_000,
  });
  return Number(await new Response(stdout).text()) > 1;
};
