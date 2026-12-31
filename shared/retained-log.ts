import { appendFileSync, chmodSync, mkdirSync, renameSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, relative, sep } from "node:path";

export const retainedLogDir = "logs";
export const retainedLogMaxBytes = 2_000_000;
export const privatePath = "[private path]";

const pathInText = /(?:^|[\s'"(=,:])(?:~|\/|[A-Za-z]:[\\/]|\\\\)[^\s'"(),]*/;
const urls = /[a-z][a-z0-9+.-]*:\/\/\S*/gi;

// A record as the profile folder keeps it: a path inside the profile becomes
// relative to it, and any other text that names a folder, such as the home
// folder or an absolute path in an error, is replaced, so the kept lines name
// no account or folder of this computer.
export const retainedRecord = (
  value: unknown,
  profileDir: string,
  home: string = homedir(),
): unknown => {
  if (typeof value === "string") {
    if (value === profileDir || value.startsWith(`${profileDir}${sep}`))
      return relative(profileDir, value) || ".";
    const text = value.replace(urls, "");
    if ((home.length > 1 && value.includes(home)) || isAbsolute(text) || pathInText.test(text))
      return privatePath;
    return value;
  }
  if (Array.isArray(value)) return value.map((entry) => retainedRecord(entry, profileDir, home));
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [key, retainedRecord(entry, profileDir, home)]),
    );
  return value;
};

// A companion's own log records, kept in its profile folder so each turn can be
// rebuilt after the process ends, also when the desktop app reads only status
// lines from its output. At most two files of maxBytes each, mode 600 in a
// mode 700 folder. The records are the default safe diagnostics, never audio,
// words or keys, and retainedRecord takes out this computer's paths. Writing is
// synchronous, so a crash keeps every record before it. A folder or file that
// can't be prepared or written is reported once and never stops the companion.
export const createRetainedLog = (
  profileDir: string,
  name: string,
  maxBytes = retainedLogMaxBytes,
) => {
  const directory = join(profileDir, retainedLogDir);
  const path = join(directory, name);
  let reported = false;
  const report = (error: unknown) => {
    const { code, name: kind } = error as NodeJS.ErrnoException;
    if (!reported) console.error(`the retained log can't be written: ${code ?? kind}`);
    reported = true;
  };
  let ready = false;
  let size = 0;
  try {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    chmodSync(directory, 0o700);
    const existing = statSync(path, { throwIfNoEntry: false });
    if (existing) chmodSync(path, 0o600);
    size = existing?.size ?? 0;
    ready = true;
  } catch (error) {
    report(error);
  }
  const write = (record: Record<string, unknown>) => {
    if (!ready) return;
    const line = JSON.stringify(retainedRecord(record, profileDir));
    const bytes = Buffer.byteLength(line) + 1;
    try {
      if (size > 0 && size + bytes > maxBytes) {
        renameSync(path, `${path}.1`);
        size = 0;
      }
      appendFileSync(path, `${line}\n`, { mode: 0o600 });
      size += bytes;
    } catch (error) {
      report(error);
    }
  };
  return { path, write };
};
