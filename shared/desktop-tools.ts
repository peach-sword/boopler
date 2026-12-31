import { chmod, lstat, mkdir, mkdtemp, readlink, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";

import { fetchPublicPage, publicUrl, type PublicFetchTransport } from "./public-web.ts";
import { isAllowedRelativePath, isProtectedName, type Workspace } from "./workspace.ts";
import type { WorkspaceJournal } from "./workspace-journal.ts";

export type HostPlatform = "darwin" | "linux";
export type PlatformSupportLevel = "supported" | "conditional" | "unsupported";

export type PlatformSupportDetail = {
  readonly status: PlatformSupportLevel;
  readonly mechanism: string;
};

export type DesktopIntegrationStatus = {
  readonly id:
    | "local_clock"
    | "weather"
    | "workspace_files"
    | "workspace_journal"
    | "notes"
    | "reminders"
    | "clipboard"
    | "open_url"
    | "open_app"
    | "scoped_shell";
  readonly effect: "read" | "change" | "mixed";
  readonly boundary: string;
  readonly platforms: Readonly<Record<HostPlatform, PlatformSupportDetail>>;
  readonly currentPlatform: string;
  readonly availableNow: boolean;
  readonly reason: string;
};

export type ReminderItem = {
  readonly id: string;
  readonly title: string;
  readonly list: string;
  readonly due?: string;
  readonly completed?: boolean;
};

export type NotesAdapter = {
  readonly backend: string;
  readonly list: (signal: AbortSignal) => Promise<{
    readonly lists: readonly string[];
    readonly count: number;
  }>;
  readonly read: (
    listName: string | undefined,
    signal: AbortSignal,
  ) => Promise<{ readonly list: string; readonly items: readonly string[] }>;
  readonly add: (
    input: { readonly list: string; readonly text: string; readonly turnId: number },
    signal: AbortSignal,
  ) => Promise<{
    readonly ok: true;
    readonly id: string;
    readonly list: string;
    readonly text: string;
    readonly verified: true;
    readonly journalEntryId?: string;
  }>;
};

export type RemindersAdapter = {
  readonly backend: string;
  readonly allowedLists?: readonly string[];
  readonly list: (
    listName: string | undefined,
    signal: AbortSignal,
  ) => Promise<{ readonly list: string; readonly items: readonly ReminderItem[] }>;
  readonly add: (
    input: { readonly title: string; readonly list: string; readonly due?: string },
    signal: AbortSignal,
  ) => Promise<{
    readonly ok: true;
    readonly id: string;
    readonly title: string;
    readonly list: string;
    readonly due?: string;
    readonly verified: true;
  }>;
};

export type ClipboardAdapter = {
  readonly backend: string;
  readonly read: (signal: AbortSignal) => Promise<string>;
  readonly write: (
    text: string,
    signal: AbortSignal,
  ) => Promise<{ readonly ok: true; readonly bytes: number; readonly verified: true }>;
};

export type AllowedApp = {
  readonly id: string;
  readonly label: string;
  readonly aliases?: readonly string[];
  readonly target: string;
};

export type OpenAdapter = {
  readonly backend: string;
  readonly openUrl: (
    url: string,
    signal: AbortSignal,
  ) => Promise<{
    readonly ok: true;
    readonly url: string;
    readonly method: string;
    readonly verified: true;
  }>;
  readonly openApp: (
    app: AllowedApp,
    signal: AbortSignal,
  ) => Promise<{
    readonly ok: true;
    readonly appId: string;
    readonly label: string;
    readonly method: string;
    readonly verified: true;
  }>;
};

export type ScopedShellOptions = {
  readonly enabled: boolean;
  readonly mode?: "read-only" | "workspace-rw";
  readonly bwrapPath?: string;
  readonly timeoutMs?: number;
  readonly allowedCommands?: readonly string[];
};

export type DesktopToolsOptions = {
  readonly notes?: NotesAdapter | { readonly root: string; readonly path?: string };
  readonly reminders?: RemindersAdapter;
  readonly clipboard?: {
    readonly adapter?: ClipboardAdapter;
    readonly allowRead?: boolean;
    readonly allowWrite?: boolean;
  };
  readonly open?: {
    readonly adapter?: OpenAdapter;
    readonly allowUrls?: boolean;
    readonly allowedUrlHosts?: readonly string[];
    readonly allowedApps?: readonly AllowedApp[];
  };
  readonly weather?: {
    readonly buildUrl?: (location: string) => string;
  };
  readonly shell?: ScopedShellOptions;
};

const maxClipboardBytes = 8 * 1024;
const maxShellStdoutBytes = 8 * 1024;
const maxShellStderrBytes = 4 * 1024;
const maxNoteTextBytes = 2 * 1024;
const maxReminderTitleChars = 240;

const defaultReadOnlyShellCommands = [
  "ls",
  "cat",
  "head",
  "tail",
  "wc",
  "grep",
  "rg",
  "find",
  "stat",
  "file",
  "sort",
  "uniq",
  "cut",
  "tr",
  "diff",
  "pwd",
] as const;

const forbiddenPrograms = new Set([
  "sh",
  "bash",
  "zsh",
  "fish",
  "dash",
  "csh",
  "tcsh",
  "ksh",
  "cmd",
  "cmd.exe",
  "powershell",
  "pwsh",
  "osascript",
  "python",
  "python3",
  "node",
  "bun",
  "deno",
  "perl",
  "ruby",
  "php",
  "sudo",
  "su",
  "doas",
  "ssh",
  "scp",
  "sftp",
  "curl",
  "wget",
  "nc",
  "ncat",
  "socat",
  "chmod",
  "chown",
  "mount",
  "umount",
  "ln",
  "env",
  "xargs",
  "awk",
  "sed",
]);

const forbiddenShellPattern =
  /(?:^|\s|[/\\])(?:\.env|\.(?:ssh|gnupg|aws|kube|config|git)|devices\.(?:json(?:\.\S+)?|lock)|journal\.(?:json(?:\.\S+)?|lock)|control\.sock|companion\.(?:crt|key|csr)|ca\.(?:crt|key)|chatgpt-(?:host|client|auth)\.(?:json(?:\.\S+)?|lock)|credentials?|secrets?|private[-_]?key|id_(?:rsa|dsa|ecdsa|ed25519)|passwd|shadow|sudoers)(?:$|\s|[/\\:.])|(?:\.\.(?:[/\\]|$))|(?:^|\s)(?:\/etc|\/proc|\/sys|\/root|\/home|\/var|\/dev|\/run|~(?:\/|$))/i;

const shellMetacharPattern = /[;&|`$<>()\n\r\0]/;

export const validateAllowedApp = (app: AllowedApp): AllowedApp => {
  const id = app.id.trim();
  const label = app.label.trim();
  const target = app.target.trim();
  if (
    !/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(id) ||
    !label ||
    label.length > 80 ||
    !target ||
    target.length > 160 ||
    /[\p{Cc}]/u.test(label) ||
    /[\p{Cc}]/u.test(target) ||
    target.includes("..") ||
    shellMetacharPattern.test(target)
  )
    throw new Error(`Invalid allowed app configuration: ${app.id}`);
  const base = target.split(/[\\/]/).at(-1)?.toLowerCase() ?? "";
  if (forbiddenPrograms.has(base) || isProtectedName(base))
    throw new Error(`Forbidden app target: ${app.id}`);
  return Object.freeze({
    id,
    label,
    target,
    ...(app.aliases?.length ? { aliases: Object.freeze([...app.aliases]) } : {}),
  });
};

export const readLocalClock = (nowMs: number, timeZone: string) => {
  const date = new Date(nowMs);
  const formatter = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    weekday: "long",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
  const parts = Object.fromEntries(
    formatter.formatToParts(date).map((part) => [part.type, part.value]),
  );
  const localDate = `${parts.year}-${parts.month}-${parts.day}`;
  const localTime = `${parts.hour}:${parts.minute}`;
  const weekday = parts.weekday ?? "";
  return {
    iso: date.toISOString(),
    localDate,
    localTime,
    weekday,
    timeZone,
    speak: `It is ${localTime} on ${weekday}, ${localDate} (${timeZone}).`,
  };
};

export const sanitizeLocation = (raw: string) => {
  const location = raw.trim().replace(/\s+/g, " ");
  if (
    !location ||
    location.length > 80 ||
    !/^[\p{L}\p{N}\s,.-]+$/u.test(location) ||
    /(?:https?:|@|token=|key=|password=|secret=|\.\.)/i.test(location)
  )
    throw new Error("Invalid location");
  return location;
};

const maxWeatherBytes = 256 * 1024;

type Named = readonly { readonly value?: string }[];
type WeatherHour = {
  readonly time?: string;
  readonly chanceofrain?: string;
  readonly chanceofsnow?: string;
  readonly weatherDesc?: Named;
};
/** What wttr.in sends, as far as we use it. */
type WeatherReply = {
  readonly current_condition?: readonly {
    readonly temp_C?: string;
    readonly weatherDesc?: Named;
  }[];
  readonly nearest_area?: readonly {
    readonly areaName?: Named;
    readonly region?: Named;
    readonly country?: Named;
  }[];
  readonly weather?: readonly {
    readonly date?: string;
    readonly mintempC?: string;
    readonly maxtempC?: string;
    readonly hourly?: readonly WeatherHour[];
  }[];
};

const nameOf = (named: Named | undefined) => named?.[0]?.value?.trim() ?? "";
const highest = (all: readonly (string | undefined)[]) =>
  Math.max(0, ...all.map(Number).filter(Number.isFinite));

/** One day in a line. While people are asleep, the rain doesn't count. */
const weatherOfDay = ({
  date = "",
  hourly = [],
  maxtempC,
  mintempC,
}: NonNullable<WeatherReply["weather"]>[number]) => {
  const awake = hourly.filter(({ time }) => Number(time) >= 600);
  const noon = awake.find(({ time }) => Number(time) >= 1_200) ?? awake[0];
  const [rain, snow] = [
    highest(awake.map(({ chanceofrain }) => chanceofrain)),
    highest(awake.map(({ chanceofsnow }) => chanceofsnow)),
  ];
  const weekday = new Date(`${date}T12:00:00Z`).toLocaleDateString("en", {
    weekday: "long",
    timeZone: "UTC",
  });
  return [
    `${weekday} ${date}: ${mintempC} to ${maxtempC}°C`,
    `at noon ${nameOf(noon?.weatherDesc).toLowerCase()}`,
    `chance of rain ${rain}%`,
    ...(snow > 0 ? [`chance of snow ${snow}%`] : []),
  ].join(", ");
};

export const fetchScopedWeather = async (params: {
  readonly location: string;
  readonly signal: AbortSignal;
  readonly transport?: PublicFetchTransport;
  readonly buildUrl?: (location: string) => string;
}) => {
  const location = sanitizeLocation(params.location);
  const urlString = params.buildUrl
    ? params.buildUrl(location)
    : `https://wttr.in/${encodeURIComponent(location)}?format=j1`;
  const page = await fetchPublicPage(
    publicUrl(urlString).href,
    params.signal,
    params.transport,
    maxWeatherBytes,
  );
  if (page.truncated) throw new Error("Weather answer too large");
  const {
    current_condition: now,
    nearest_area: areas,
    weather = [],
  } = JSON.parse(page.content) as WeatherReply;
  const [current, area] = [now?.[0], areas?.[0]];
  if (current?.temp_C === undefined) throw new Error("No weather for this place");
  // There's a Zurich in California, too. With the place that was really meant, the AI notices that.
  const place = [area?.areaName, area?.region, area?.country]
    .map(nameOf)
    .filter(Boolean)
    .join(", ");
  const summary = `${current.temp_C}°C, ${nameOf(current.weatherDesc).toLowerCase()}`;
  const days = weather.map(weatherOfDay);
  return {
    location,
    ...(place ? { place } : {}),
    sourceUrl: page.url,
    temperatureC: Number(current.temp_C),
    summary,
    days,
    speak: [
      `Weather for "${location}"${place ? `, measured in ${place}` : ""}. Right now: ${summary}`,
      ...days,
    ]
      .map((one) => `${one}.`)
      .join(" "),
  };
};

const parseNotes = (content: string) => {
  const byList = new Map<string, string[]>();
  for (const rawLine of content.split(/\r?\n/)) {
    const match = rawLine.match(/^- \[([^\]]+)\]\s+(.+)$/);
    if (!match) continue;
    const list = match[1]!.trim();
    const item = match[2]!.trim();
    const current = byList.get(list) ?? [];
    current.push(item);
    byList.set(list, current);
  }
  return byList;
};

export const createWorkspaceNotesAdapter = (params: {
  readonly workspace: Workspace;
  readonly journal?: WorkspaceJournal;
  readonly root: string;
  readonly path?: string;
  readonly now?: () => number;
}): NotesAdapter => {
  const notePath = params.path?.trim() || "butler-notes.md";
  if (!isAllowedRelativePath(notePath)) throw new Error("Invalid or protected notes path");
  if (!params.workspace.rootNames().includes(params.root))
    throw new Error("Notes root must be a configured workspace root");
  const now = params.now ?? Date.now;

  const readCurrentContent = async (signal: AbortSignal) => {
    const target = await params.workspace.inspect(params.root, notePath, true);
    if (!target.file) return { target, content: "" };
    const bytes = await params.workspace.readBytes(target, signal);
    return { target, content: new TextDecoder("utf-8", { fatal: true }).decode(bytes) };
  };

  return {
    backend: `workspace:${params.root}/${notePath}`,
    list: async (signal) => {
      const { content } = await readCurrentContent(signal);
      const parsed = parseNotes(content);
      const lists = [...parsed.keys()].toSorted();
      const count = [...parsed.values()].reduce((sum, items) => sum + items.length, 0);
      return { lists, count };
    },
    read: async (listName, signal) => {
      const { content } = await readCurrentContent(signal);
      const parsed = parseNotes(content);
      if (listName) {
        const key = [...parsed.keys()].find(
          (candidate) => candidate.toLowerCase() === listName.trim().toLowerCase(),
        );
        return { list: key ?? listName.trim(), items: key ? (parsed.get(key) ?? []) : [] };
      }
      const all = [...parsed.entries()].flatMap(([list, items]) =>
        items.map((item) => `[${list}] ${item}`),
      );
      return { list: "All", items: all };
    },
    add: async ({ list, text, turnId }, signal) => {
      const cleanList = list.trim() || "Notes";
      const cleanText = text.trim();
      if (
        !cleanText ||
        Buffer.byteLength(cleanText) > maxNoteTextBytes ||
        /[\p{Cc}]/u.test(cleanText) ||
        /[\p{Cc}\]]/u.test(cleanList)
      )
        throw new Error("Invalid note text or list name");
      const { target, content } = await readCurrentContent(signal);
      const stamp = new Date(now()).toISOString().slice(0, 16);
      const id = crypto.randomUUID();
      const header = content || "# Boopler Notes\n";
      const prefix = header.endsWith("\n") ? header : `${header}\n`;
      const nextContent = `${prefix}- [${cleanList}] ${cleanText} (${stamp})\n`;
      if (!params.journal) {
        throw new Error("Adding workspace notes requires a configured per-profile journal");
      }
      const recorded = await params.journal.runMutation({
        action: "write",
        turnId,
        target,
        content: nextContent,
        signal,
      });
      return {
        ok: true,
        id,
        list: cleanList,
        text: cleanText,
        verified: true,
        journalEntryId: recorded.entry.id,
      };
    },
  };
};

const readBoundedStream = async (stream: ReadableStream<Uint8Array>, maxBytes: number) => {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let truncated = false;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (total < maxBytes) {
      const take = Math.min(value.byteLength, maxBytes - total);
      chunks.push(value.subarray(0, take));
      total += take;
      if (take < value.byteLength) truncated = true;
    } else {
      truncated = true;
    }
  }
  const joined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    joined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { text: new TextDecoder("utf-8", { fatal: false }).decode(joined), truncated };
};

const runSpawn = async (
  argv: readonly string[],
  options: {
    readonly stdin?: string;
    readonly signal: AbortSignal;
    readonly timeoutMs: number;
    readonly maxStdout: number;
    readonly maxStderr: number;
  },
) => {
  const stop = AbortSignal.any([options.signal, AbortSignal.timeout(options.timeoutMs)]);
  stop.throwIfAborted();
  const proc = Bun.spawn([...argv], {
    stdin: options.stdin !== undefined ? new TextEncoder().encode(options.stdin) : "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const onAbort = () => {
    try {
      proc.kill("SIGKILL");
    } catch {
      // Process already ended.
    }
  };
  stop.addEventListener("abort", onAbort, { once: true });
  try {
    const [stdout, stderr, exitCode] = await Promise.all([
      readBoundedStream(proc.stdout, options.maxStdout),
      readBoundedStream(proc.stderr, options.maxStderr),
      proc.exited,
    ]);
    stop.throwIfAborted();
    return {
      exitCode,
      stdout: stdout.text,
      stderr: stderr.text,
      stdoutTruncated: stdout.truncated,
      stderrTruncated: stderr.truncated,
    };
  } finally {
    stop.removeEventListener("abort", onAbort);
  }
};

const which = (binary: string): string | undefined => Bun.which(binary) ?? undefined;

export const probeNativeClipboard = (): {
  readonly available: boolean;
  readonly backend: string;
  readonly reason: string;
  readonly adapter?: ClipboardAdapter;
} => {
  if (process.platform === "darwin") {
    const pbpaste = which("pbpaste");
    const pbcopy = which("pbcopy");
    if (!pbpaste || !pbcopy)
      return { available: false, backend: "none", reason: "pbpaste/pbcopy not found" };
    return {
      available: true,
      backend: "macos-pbcopy",
      reason: "macOS pbcopy/pbpaste available",
      adapter: {
        backend: "macos-pbcopy",
        read: async (signal) => {
          const res = await runSpawn([pbpaste], {
            signal,
            timeoutMs: 3_000,
            maxStdout: maxClipboardBytes,
            maxStderr: 1_024,
          });
          if (res.exitCode !== 0) throw new Error("Clipboard read failed");
          return res.stdout;
        },
        write: async (text, signal) => {
          const bytes = Buffer.byteLength(text);
          if (bytes > maxClipboardBytes) throw new Error("Clipboard text exceeds limit");
          const res = await runSpawn([pbcopy], {
            stdin: text,
            signal,
            timeoutMs: 3_000,
            maxStdout: 512,
            maxStderr: 1_024,
          });
          if (res.exitCode !== 0) throw new Error("Clipboard write failed");
          return { ok: true, bytes, verified: true };
        },
      },
    };
  }
  if (process.platform === "linux") {
    if (process.env.WAYLAND_DISPLAY) {
      const paste = which("wl-paste");
      const copy = which("wl-copy");
      if (paste && copy) {
        return {
          available: true,
          backend: "linux-wayland",
          reason: "Wayland wl-copy/wl-paste available",
          adapter: {
            backend: "linux-wayland",
            read: async (signal) => {
              const res = await runSpawn([paste, "--no-newline"], {
                signal,
                timeoutMs: 3_000,
                maxStdout: maxClipboardBytes,
                maxStderr: 1_024,
              });
              if (res.exitCode !== 0) throw new Error("Clipboard read failed");
              return res.stdout;
            },
            write: async (text, signal) => {
              const bytes = Buffer.byteLength(text);
              if (bytes > maxClipboardBytes) throw new Error("Clipboard text exceeds limit");
              const res = await runSpawn([copy], {
                stdin: text,
                signal,
                timeoutMs: 3_000,
                maxStdout: 512,
                maxStderr: 1_024,
              });
              if (res.exitCode !== 0) throw new Error("Clipboard write failed");
              return { ok: true, bytes, verified: true };
            },
          },
        };
      }
    }
    if (process.env.DISPLAY) {
      const xclip = which("xclip");
      if (xclip) {
        return {
          available: true,
          backend: "linux-x11-xclip",
          reason: "X11 xclip available",
          adapter: {
            backend: "linux-x11-xclip",
            read: async (signal) => {
              const res = await runSpawn([xclip, "-selection", "clipboard", "-o"], {
                signal,
                timeoutMs: 3_000,
                maxStdout: maxClipboardBytes,
                maxStderr: 1_024,
              });
              if (res.exitCode !== 0) throw new Error("Clipboard read failed");
              return res.stdout;
            },
            write: async (text, signal) => {
              const bytes = Buffer.byteLength(text);
              if (bytes > maxClipboardBytes) throw new Error("Clipboard text exceeds limit");
              const res = await runSpawn([xclip, "-selection", "clipboard", "-i"], {
                stdin: text,
                signal,
                timeoutMs: 3_000,
                maxStdout: 512,
                maxStderr: 1_024,
              });
              if (res.exitCode !== 0) throw new Error("Clipboard write failed");
              return { ok: true, bytes, verified: true };
            },
          },
        };
      }
    }
    return {
      available: false,
      backend: "none",
      reason: "No active Wayland/X11 session or clipboard utility found",
    };
  }
  return {
    available: false,
    backend: "none",
    reason: "Native clipboard helper not enabled on this platform",
  };
};

export const probeNativeOpen = (): {
  readonly available: boolean;
  readonly backend: string;
  readonly reason: string;
  readonly adapter?: OpenAdapter;
} => {
  if (process.platform === "darwin") {
    const openBin = which("open");
    if (!openBin) return { available: false, backend: "none", reason: "macOS open not found" };
    return {
      available: true,
      backend: "macos-open",
      reason: "macOS open available",
      adapter: {
        backend: "macos-open",
        openUrl: async (url, signal) => {
          const res = await runSpawn([openBin, "--", url], {
            signal,
            timeoutMs: 5_000,
            maxStdout: 512,
            maxStderr: 1_024,
          });
          if (res.exitCode !== 0) throw new Error("Failed to open URL");
          return { ok: true, url, method: "macos-open", verified: true };
        },
        openApp: async (app, signal) => {
          const flag = app.target.includes(".") ? "-b" : "-a";
          const res = await runSpawn([openBin, flag, app.target], {
            signal,
            timeoutMs: 5_000,
            maxStdout: 512,
            maxStderr: 1_024,
          });
          if (res.exitCode !== 0) throw new Error("Failed to open app");
          return {
            ok: true,
            appId: app.id,
            label: app.label,
            method: "macos-open",
            verified: true,
          };
        },
      },
    };
  }
  if (process.platform === "linux" && (process.env.WAYLAND_DISPLAY || process.env.DISPLAY)) {
    const xdgOpen = which("xdg-open");
    const gtkLaunch = which("gtk-launch");
    if (xdgOpen) {
      return {
        available: true,
        backend: "linux-xdg",
        reason: gtkLaunch
          ? "Linux xdg-open and gtk-launch available"
          : "Linux xdg-open available (gtk-launch missing for desktop IDs)",
        adapter: {
          backend: "linux-xdg",
          openUrl: async (url, signal) => {
            const res = await runSpawn([xdgOpen, url], {
              signal,
              timeoutMs: 5_000,
              maxStdout: 512,
              maxStderr: 1_024,
            });
            if (res.exitCode !== 0) throw new Error("Failed to open URL");
            return { ok: true, url, method: "linux-xdg-open", verified: true };
          },
          openApp: async (app, signal) => {
            if (!gtkLaunch) throw new Error("gtk-launch unavailable for desktop app launch");
            const res = await runSpawn([gtkLaunch, app.target], {
              signal,
              timeoutMs: 5_000,
              maxStdout: 512,
              maxStderr: 1_024,
            });
            if (res.exitCode !== 0) throw new Error("Failed to open app");
            return {
              ok: true,
              appId: app.id,
              label: app.label,
              method: "linux-gtk-launch",
              verified: true,
            };
          },
        },
      };
    }
  }
  return {
    available: false,
    backend: "none",
    reason: "No active desktop opener available on this host",
  };
};

const parseSimpleArgv = (command: string): readonly string[] => {
  const trimmed = command.trim();
  if (!trimmed || trimmed.length > 512) throw new Error("Shell command is empty or too long");
  if (shellMetacharPattern.test(trimmed))
    throw new Error("Shell chaining, pipes, redirects, and subshells are not permitted");
  if (forbiddenShellPattern.test(trimmed))
    throw new Error("Command references a protected file or system path");

  const tokens: string[] = [];
  let current = "";
  let quote: "'" | '"' | undefined;
  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i]!;
    if (quote) {
      if (ch === quote) quote = undefined;
      else current += ch;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      continue;
    }
    if (/\s/.test(ch)) {
      if (current) {
        tokens.push(current);
        current = "";
      }
      continue;
    }
    current += ch;
  }
  if (quote) throw new Error("Unterminated quote in command");
  if (current) tokens.push(current);
  if (!tokens.length) throw new Error("Missing command");
  return tokens;
};

const systemMountArgs = async (): Promise<string[]> => {
  const args: string[] = ["--ro-bind", "/usr", "/usr"];
  for (const dir of ["/bin", "/lib", "/lib64"]) {
    const info = await lstat(dir).catch(() => undefined);
    if (!info) continue;
    if (info.isSymbolicLink()) {
      args.push("--symlink", await readlink(dir), dir);
    } else if (info.isDirectory()) {
      args.push("--ro-bind", dir, dir);
    }
  }
  return args;
};

export const createScopedShell = async (workspace: Workspace, options?: ScopedShellOptions) => {
  if (!options?.enabled) {
    return {
      enabled: false,
      available: false,
      mode: "read-only" as const,
      reason: "Opt-in scoped shell is disabled",
      parseCommand: parseSimpleArgv,
      run: async () => {
        throw new Error("Scoped shell is disabled");
      },
    };
  }
  const mode = options.mode ?? "read-only";
  if (process.platform !== "linux") {
    return {
      enabled: true,
      available: false,
      mode,
      reason: `Sandboxed shell is unsupported on ${process.platform}; refusing unsandboxed execution`,
      parseCommand: parseSimpleArgv,
      run: async () => {
        throw new Error("Sandboxed shell is unsupported on this platform");
      },
    };
  }
  const bwrap = options.bwrapPath ? resolve(options.bwrapPath) : which("bwrap");
  if (!bwrap || !isAbsolute(bwrap)) {
    return {
      enabled: true,
      available: false,
      mode,
      reason: "Bubblewrap (bwrap) not found; refusing unsandboxed execution",
      parseCommand: parseSimpleArgv,
      run: async () => {
        throw new Error("Bubblewrap sandbox is unavailable");
      },
    };
  }
  const bwrapStat = await lstat(bwrap).catch(() => undefined);
  if (!bwrapStat?.isFile()) {
    return {
      enabled: true,
      available: false,
      mode,
      reason: "Configured bwrap path is not an executable file",
      parseCommand: parseSimpleArgv,
      run: async () => {
        throw new Error("Bubblewrap sandbox is unavailable");
      },
    };
  }
  const allowedList = (options.allowedCommands ?? defaultReadOnlyShellCommands)
    .map((cmd) => cmd.trim())
    .filter((cmd) => /^[a-z0-9._-]+$/i.test(cmd) && !forbiddenPrograms.has(cmd.toLowerCase()));
  const allowedSet = new Set(allowedList);
  const timeoutMs = Math.max(500, Math.min(options.timeoutMs ?? 5_000, 10_000));

  // Probe that unprivileged bwrap works on this host.
  const probeMounts = await systemMountArgs();
  const selfTest = await runSpawn(
    [
      bwrap,
      ...probeMounts,
      "--proc",
      "/proc",
      "--dev",
      "/dev",
      "--tmpfs",
      "/tmp",
      "--unshare-all",
      "--die-with-parent",
      "--new-session",
      "--clearenv",
      "--setenv",
      "PATH",
      "/usr/bin:/bin",
      "--",
      "/usr/bin/env",
    ],
    {
      signal: new AbortController().signal,
      timeoutMs: 3_000,
      maxStdout: 512,
      maxStderr: 512,
    },
  ).catch(() => ({ exitCode: 1, stdout: "", stderr: "probe failed" }));

  if (selfTest.exitCode !== 0) {
    return {
      enabled: true,
      available: false,
      mode,
      reason: "Bubblewrap namespace sandbox self-check failed; refusing unsandboxed execution",
      parseCommand: parseSimpleArgv,
      run: async () => {
        throw new Error("Bubblewrap sandbox self-check failed");
      },
    };
  }

  const validateArgv = (command: string): readonly string[] => {
    const argv = parseSimpleArgv(command);
    const program = argv[0]!;
    if (program.includes("/") || program.includes("\\") || !allowedSet.has(program))
      throw new Error(`Command "${program}" is not permitted in scoped shell`);
    if (
      program === "find" &&
      argv.some((arg) =>
        ["-exec", "-execdir", "-ok", "-okdir", "-delete", "-fprint", "-fprintf"].includes(arg),
      )
    )
      throw new Error("Unsafe find action is not permitted");
    for (const arg of argv.slice(1)) {
      if (isAbsolute(arg) && !arg.startsWith("/workspace/") && arg !== "/workspace")
        throw new Error("Absolute paths outside /workspace are not permitted");
      if (arg.split("/").some((segment) => segment === ".." || isProtectedName(segment)))
        throw new Error("Protected path argument is not permitted");
    }
    return argv;
  };

  const run = async (rootName: string, command: string, signal: AbortSignal) => {
    const rootPath = workspace.rootPath(rootName);
    if (!rootPath) throw new Error("Unknown workspace root");
    const argv = validateArgv(command);
    const protectedEntries = await workspace.listProtectedEntries(rootName);
    const mounts = await systemMountArgs();
    const stubDir = await mkdtemp(join(tmpdir(), "butler-bwrap-mask-"));
    try {
      const denyFile = join(stubDir, "deny-file");
      const denyDir = join(stubDir, "deny-dir");
      await writeFile(denyFile, "", { mode: 0o600 });
      await chmod(denyFile, 0o000);
      await mkdir(denyDir, { mode: 0o700 });
      await chmod(denyDir, 0o000);

      const bwrapArgs: string[] = [
        bwrap,
        ...mounts,
        "--proc",
        "/proc",
        "--dev",
        "/dev",
        "--tmpfs",
        "/tmp",
        "--unshare-all",
        "--die-with-parent",
        "--new-session",
        "--clearenv",
        "--setenv",
        "PATH",
        "/usr/bin:/bin",
        "--setenv",
        "HOME",
        "/workspace",
        "--setenv",
        "LANG",
        "C.UTF-8",
        mode === "workspace-rw" ? "--bind" : "--ro-bind",
        rootPath,
        "/workspace",
      ];
      for (const entry of protectedEntries) {
        bwrapArgs.push(
          "--ro-bind",
          entry.kind === "dir" ? denyDir : denyFile,
          `/workspace/${entry.relativePath}`,
        );
      }
      bwrapArgs.push("--chdir", "/workspace", "--", ...argv);
      const res = await runSpawn(bwrapArgs, {
        signal,
        timeoutMs,
        maxStdout: maxShellStdoutBytes,
        maxStderr: maxShellStderrBytes,
      });
      return {
        ok: res.exitCode === 0,
        sandbox: "linux-bwrap",
        mode,
        root: rootName,
        argv,
        exitCode: res.exitCode,
        stdout: res.stdout,
        stderr: res.stderr,
        truncated: res.stdoutTruncated || res.stderrTruncated,
        speak:
          res.exitCode === 0
            ? res.stdout.trim().slice(0, 240) || `Ran ${argv[0]} in ${rootName}.`
            : `Scoped shell command exited with code ${res.exitCode}.`,
      };
    } finally {
      await chmod(join(stubDir, "deny-file"), 0o600).catch(() => undefined);
      await chmod(join(stubDir, "deny-dir"), 0o700).catch(() => undefined);
      await rm(stubDir, { recursive: true, force: true }).catch(() => undefined);
    }
  };

  return {
    enabled: true,
    available: true,
    mode,
    reason: `Linux Bubblewrap sandbox (${mode}) ready`,
    parseCommand: validateArgv,
    run,
  };
};

export type ScopedShell = Awaited<ReturnType<typeof createScopedShell>>;

const workspaceMechanisms = {
  darwin: "macOS directory handles held by the bundled butler-folder-helper (openat, O_NOFOLLOW)",
  linux: "Linux O_DIRECTORY|O_NOFOLLOW handles via /proc/self/fd",
} as const;

export const desktopPlatformInventory = (context: {
  readonly currentPlatform?: string;
  readonly workspaceEnabled: boolean;
  // The live boundary's answer for the configured roots; see createWorkspace.
  readonly workspaceStatus?:
    | { readonly usable: true; readonly backend: string }
    | { readonly usable: false; readonly reason: string };
  readonly journalEnabled: boolean;
  readonly webEnabled: boolean;
  readonly notesConfigured: boolean;
  readonly notesBackend?: string;
  readonly remindersConfigured: boolean;
  readonly remindersBackend?: string;
  readonly clipboardReadEnabled: boolean;
  readonly clipboardWriteEnabled: boolean;
  readonly clipboardReason: string;
  readonly openUrlEnabled: boolean;
  readonly openAppCount: number;
  readonly openReason: string;
  readonly shellAvailable: boolean;
  readonly shellReason: string;
}): readonly DesktopIntegrationStatus[] => {
  const currentPlatform = context.currentPlatform ?? process.platform;
  const workspaceUsable =
    context.workspaceEnabled &&
    (currentPlatform === "linux" || currentPlatform === "darwin") &&
    context.workspaceStatus?.usable === true;
  const workspaceReason = !context.workspaceEnabled
    ? "No workspace roots configured"
    : currentPlatform !== "linux" && currentPlatform !== "darwin"
      ? `Anchored workspace boundary unavailable on ${currentPlatform}`
      : context.workspaceStatus?.usable === false
        ? context.workspaceStatus.reason
        : context.workspaceStatus
          ? "Anchored workspace roots configured"
          : "Workspace boundary not checked yet";
  return [
    {
      id: "local_clock",
      effect: "read",
      boundary: "Local Intl.DateTimeFormat clock; zero network or filesystem access",
      platforms: {
        darwin: { status: "supported", mechanism: "Intl.DateTimeFormat (local)" },
        linux: { status: "supported", mechanism: "Intl.DateTimeFormat (local)" },
      },
      currentPlatform,
      availableNow: true,
      reason: "Available on macOS and Linux",
    },
    {
      id: "weather",
      effect: "read",
      boundary: "Approved public-web pinned HTTPS fetch only; private IPs and credentials denied",
      platforms: {
        darwin: { status: "conditional", mechanism: "public-web pinned HTTPS fetch" },
        linux: { status: "conditional", mechanism: "public-web pinned HTTPS fetch" },
      },
      currentPlatform,
      availableNow: context.webEnabled,
      reason: context.webEnabled
        ? "Approved public web retrieval configured"
        : "Requires configured public web retrieval",
    },
    {
      id: "workspace_files",
      effect: "mixed",
      boundary:
        "Configured workspace roots only; anchored openat handles; symlinks, hard links, secrets and Boopler profile dirs denied",
      platforms: {
        darwin: { status: "supported", mechanism: workspaceMechanisms.darwin },
        linux: { status: "supported", mechanism: workspaceMechanisms.linux },
      },
      currentPlatform,
      availableNow: workspaceUsable,
      reason: workspaceReason,
    },
    {
      id: "workspace_journal",
      effect: "change",
      boundary:
        "Per-profile 0700/0600 bounded journal outside workspace roots with atomic commits, SHA-256 backups, and identity verification",
      platforms: {
        darwin: {
          status: "supported",
          mechanism: "Per-profile atomic journal + 0600 backup store",
        },
        linux: {
          status: "supported",
          mechanism: "Per-profile atomic journal + 0600 backup store",
        },
      },
      currentPlatform,
      availableNow: context.journalEnabled && workspaceUsable,
      reason: !context.journalEnabled
        ? "No profile journal directory configured"
        : workspaceUsable
          ? "Per-profile reversible journal active"
          : `Journal waits for the workspace: ${workspaceReason}`,
    },
    {
      id: "notes",
      effect: "mixed",
      boundary:
        "Explicitly selected notes store (workspace Markdown file with reversible journal, or configured OS notes adapter); additions treated as changes",
      platforms: {
        darwin: {
          status: "conditional",
          mechanism:
            "Workspace-scoped bounded Markdown notes file, Apple Notes (JXA/AppleScript) with explicit folder selection, or configured adapter",
        },
        linux: {
          status: "conditional",
          mechanism: "Workspace-scoped bounded Markdown notes file or configured adapter",
        },
      },
      currentPlatform,
      availableNow: context.notesConfigured,
      reason: context.notesConfigured
        ? `Notes backend active (${context.notesBackend ?? "configured"})`
        : "No notes backend configured",
    },
    {
      id: "reminders",
      effect: "mixed",
      boundary:
        "Explicitly selected reminder list with checkable item ID result; additions treated as changes",
      platforms: {
        darwin: {
          status: "conditional",
          mechanism: "macOS EventKit (EKEventStore) helper targeting an explicit reminder list",
        },
        linux: {
          status: "unsupported",
          mechanism: "No native EventKit equivalent; requires configured adapter or MCP connector",
        },
      },
      currentPlatform,
      availableNow: context.remindersConfigured,
      reason: context.remindersConfigured
        ? `Reminders backend active (${context.remindersBackend ?? "configured"})`
        : "Native reminders unsupported on this host without a configured reminders backend",
    },
    {
      id: "clipboard",
      effect: "mixed",
      boundary:
        "Bounded 8 KB UTF-8 text; read is explicit opt-in; write treated as a change; no shell interpolation",
      platforms: {
        darwin: { status: "conditional", mechanism: "pbpaste / pbcopy" },
        linux: {
          status: "conditional",
          mechanism: "Wayland wl-paste/wl-copy or X11 xclip with active desktop session",
        },
      },
      currentPlatform,
      availableNow: context.clipboardReadEnabled || context.clipboardWriteEnabled,
      reason: context.clipboardReason,
    },
    {
      id: "open_url",
      effect: "change",
      boundary:
        "Public HTTP(S) URLs only (optional host allowlist), non-shell OS launch, treated as a change",
      platforms: {
        darwin: { status: "conditional", mechanism: "open -- <url>" },
        linux: { status: "conditional", mechanism: "xdg-open <url> with active desktop session" },
      },
      currentPlatform,
      availableNow: context.openUrlEnabled,
      reason: context.openUrlEnabled ? context.openReason : "URL opening disabled or unavailable",
    },
    {
      id: "open_app",
      effect: "change",
      boundary:
        "Explicit user-configured app allowlist only; shells and interpreters denied; treated as a change",
      platforms: {
        darwin: { status: "conditional", mechanism: "open -b <bundleId> / open -a <appName>" },
        linux: {
          status: "conditional",
          mechanism: "gtk-launch <desktopId> with active desktop session",
        },
      },
      currentPlatform,
      availableNow: context.openAppCount > 0,
      reason:
        context.openAppCount > 0
          ? `${context.openAppCount} allowlisted app(s) configured (${context.openReason})`
          : "No allowlisted apps configured",
    },
    {
      id: "scoped_shell",
      effect: "change",
      boundary:
        "Opt-in only; Linux Bubblewrap (--unshare-all --clearenv), single workspace root bind, 0000 masks on protected entries, direct argv without sh -c",
      platforms: {
        darwin: {
          status: "unsupported",
          mechanism: "Refused until verified OS sandbox profile confines workspace and secrets",
        },
        linux: {
          status: "conditional",
          mechanism: "Bubblewrap (bwrap) with --unshare-all, --clearenv, and secret bind masks",
        },
      },
      currentPlatform,
      availableNow: context.shellAvailable,
      reason: context.shellReason,
    },
  ];
};

export const validateReminderInput = (input: {
  readonly title: string;
  readonly list: string;
  readonly due?: string;
  readonly allowedLists?: readonly string[];
}) => {
  const title = input.title.trim();
  const list = input.list.trim() || "Reminders";
  const due = input.due?.trim() || undefined;
  if (!title || title.length > maxReminderTitleChars || /[\p{Cc}]/u.test(title))
    throw new Error("Invalid reminder title");
  if (!list || list.length > 80 || /[\p{Cc}]/u.test(list)) throw new Error("Invalid reminder list");
  if (
    input.allowedLists?.length &&
    !input.allowedLists.some((allowed) => allowed.toLowerCase() === list.toLowerCase())
  )
    throw new Error("Reminder list is not in Boopler's allowed lists");
  if (due && !/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2})?)?$/.test(due))
    throw new Error("Invalid reminder due date format");
  return { title, list, ...(due ? { due } : {}) };
};

export const validateClipboardText = (text: string) => {
  if (!text || Buffer.byteLength(text) > maxClipboardBytes)
    throw new Error("Clipboard text is empty or exceeds 8 KB limit");
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if ((code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) || code === 0x7f)
      throw new Error("Clipboard text contains disallowed control characters");
  }
  return text;
};
