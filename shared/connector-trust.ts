import { createHash } from "node:crypto";
import { constants, type Stats } from "node:fs";
import { access, lstat, readlink, realpath, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, join } from "node:path";

import { valueProblem, type McpConfig, type ValueProblem } from "./mcp-client.ts";

// What Boopler may start or call for a connector. The person approves one exact
// invocation; every later start checks the same rules and the same approval.

type StdioConfig = Extract<McpConfig, { transport: "stdio" }>;
export type Invocation = Pick<StdioConfig, "command" | "args" | "cwd"> & {
  readonly valueNames: readonly string[];
};

export type LaunchView = {
  readonly program: string;
  readonly resolvedProgram: string;
  readonly args: readonly string[];
  readonly folder: string | null;
  readonly valueNames: readonly string[];
  readonly approval: string;
};

export type LaunchProblem =
  | "command_not_absolute"
  | "shell_command"
  | "package_runner"
  | "inline_code"
  | "script_not_named"
  | "not_executable"
  | "unsafe_folder"
  | "unsafe_environment"
  | "credential_in_command"
  | "credential_in_address"
  | "argument_needs_entry"
  | "address_needs_entry"
  | ValueProblem
  | "launch_not_approved"
  | "launch_changed";

// Programs that run whatever their arguments say.
const launchers = new Set(
  (
    "sh bash zsh fish dash ash ksh mksh csh tcsh busybox toybox cmd powershell pwsh wscript cscript " +
    "mshta rundll32 osascript env sudo doas su runuser pkexec xargs nohup timeout nice ionice setsid " +
    "stdbuf time watch script expect ssh find awk gawk mawk make chroot nsenter unshare systemd-run " +
    "flatpak snap open xdg-open start"
  ).split(" "),
);
// These fetch or pick the code at each start, so nobody can approve it once.
const packageRunners = new Set(
  "npx npm pnpm pnpx yarn yarnpkg corepack bunx uvx uv pipx pip poetry docker podman nerdctl go cargo".split(
    " ",
  ),
);
const interpreters = new Set(
  "node nodejs bun deno tsx ts-node python pythonw pypy perl ruby php lua luajit tclsh wish rscript julia java dotnet mono".split(
    " ",
  ),
);
const inlineCode = /^(?:-c|-e|-p|-r|-pe|--eval|--print|--run|-command|-encodedcommand)$/i;

// These variables make a program load other code, whatever its arguments say.
const codeLoadingVariable =
  /^(?:PATH|LD_.*|DYLD_.*|NODE_OPTIONS|NODE_PATH|NODE_REPL_.*|BUN_.*|DENO_.*|PYTHON.*|PERL.*|RUBY.*|GEM_.*|BUNDLE_.*|PHP.*|LUA_.*|JAVA_TOOL_OPTIONS|_JAVA_OPTIONS|JDK_JAVA_OPTIONS|CLASSPATH|DOTNET_.*|BASH_ENV|ENV|SHELLOPTS|BASHOPTS|IFS)$/i;

const programNames = (path: string) => {
  const name = basename(path)
    .toLowerCase()
    .replace(/\.(?:exe|com)$/, "");
  return [name, name.replace(/[-.\d]+$/, "")];
};
const isOneOf = (set: ReadonlySet<string>, names: readonly string[]) =>
  names.some((name) => set.has(name));

const kindOf = (names: readonly string[]) =>
  isOneOf(launchers, names) || names.some((name) => /\.(?:bat|cmd|ps1)$/.test(name))
    ? "launcher"
    : isOneOf(packageRunners, names)
      ? "runner"
      : isOneOf(interpreters, names)
        ? "interpreter"
        : "program";

export const commandProblem = (
  command: string,
  args: readonly string[],
  resolved = command,
): LaunchProblem | undefined => {
  if (!isAbsolute(command)) return "command_not_absolute";
  const kinds = [kindOf(programNames(command)), kindOf(programNames(resolved))];
  if (kinds.includes("launcher")) return "shell_command";
  if (kinds.includes("runner")) return "package_runner";
  if (!kinds.includes("interpreter")) return undefined;
  const [script] = args;
  if (script !== undefined && inlineCode.test(script)) return "inline_code";
  // Anything before the script could load other code, so the script comes first.
  return script === undefined || !isAbsolute(script) ? "script_not_named" : undefined;
};

const runsScript = (command: string, resolved: string) =>
  [command, resolved].some((path) => kindOf(programNames(path)) === "interpreter");

const credentialName = (name: string) =>
  !/(?:file|path|dir|folder|env|name)$/i.test(name) &&
  /(?:^|[^a-z])(?:token|secret|password|passwd|pwd|passphrase|api[-_]?key|access[-_]?key|private[-_]?key|key|auth|authorization|bearer|credentials?|session|cookie|sig|signature)(?:$|[^a-z])/i.test(
    name.replace(/([a-z\d])([A-Z])/g, "$1-$2"),
  );

const knownToken =
  /(?:^|[^A-Za-z0-9])(?:sk[-_]|rk_|pk_live_|gh[pousr]_|github_pat_|xox[a-z]-|xapp-|AKIA|ASIA|AIza|ya29\.|glpat-|npm_|pypi-|lin_api_|ntn_|secret_|hf_|dop_v1_|SG\.|eyJ)(?=[A-Za-z0-9_.-]*\d)[A-Za-z0-9_.-]{8,}/;

// A run of 20 or more letters and digits that no word or version looks like.
const randomLooking = (text: string) =>
  text
    .split(/[^A-Za-z0-9]+/)
    .some(
      (piece) =>
        piece.length >= 20 &&
        /\d/.test(piece) &&
        /[A-Za-z]/.test(piece) &&
        new Set(piece).size >= 8,
    );
const uuid = /[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/i;

const tokenInAddress = (text: string) => {
  let plain = text;
  try {
    plain = decodeURIComponent(text);
  } catch {
    // The raw text is checked instead.
  }
  return knownToken.test(plain) || randomLooking(plain) || uuid.test(plain);
};

export const credentialInAddress = (address: string) => {
  if (!URL.canParse(address)) return false;
  const url = new URL(address);
  return (
    url.password !== "" ||
    tokenInAddress(url.username) ||
    [...url.searchParams].some(
      ([name, value]) => value !== "" && (credentialName(name) || tokenInAddress(value)),
    ) ||
    url.pathname.split("/").some(tokenInAddress) ||
    (url.hash !== "" && (tokenInAddress(url.hash) || /=/.test(url.hash)))
  );
};

const pathLike = /^(?:[/~]|\.{1,2}[/\\]|[A-Za-z]:[/\\])/;

export const credentialInArgs = (args: readonly string[]) =>
  args.some((arg, index) => {
    if (knownToken.test(arg)) return true;
    if (/\b(?:bearer|basic)\s+\S{4,}/i.test(arg)) return true;
    const addresses = arg.match(/[a-z][a-z0-9+.-]*:\/\/[^\s"'<>]+/gi) ?? [];
    if (addresses.some(credentialInAddress)) return true;
    const assignment = /^-{0,2}([A-Za-z][\w.-]*)\s*[=:]\s*\S/.exec(arg);
    if (assignment && credentialName(assignment[1]!)) return true;
    if ([...arg.matchAll(/"([^"]+)"\s*:\s*"[^"]+"/g)].some(([, name]) => credentialName(name!)))
      return true;
    const next = args[index + 1];
    if (/^--?[A-Za-z][\w.-]*$/.test(arg) && credentialName(arg) && next && !next.startsWith("-"))
      return true;
    return !pathLike.test(arg) && addresses.length === 0 && randomLooking(arg);
  });

// Words and options that servers commonly take and that nobody uses as a key.
const plainWord =
  /^(?:mcp|serve|server|start|run|stdio|http|https|sse|streamable-http|true|false|on|off|yes|no|read-only|readonly|info|debug|warn|error)$/i;
const plainOption = /^(?:-[A-Za-z]|--[a-z]+(?:-[a-z]+)*)$/;
const plainSegment =
  /^(?:mcp|sse|api|http|stream|streamable|message|messages|server|servers|public|v\d{1,2})$/i;

const plainOrigin = (text: string) => {
  if (!/^https?:\/\//i.test(text) || !URL.canParse(text)) return false;
  const url = new URL(text);
  return (
    url.username === "" &&
    url.password === "" &&
    url.search === "" &&
    url.hash === "" &&
    !url.hostname.split(".").some(tokenInAddress)
  );
};

// Another app's file isn't trusted to keep its keys in the right place, and a
// key can look like any word. So an imported address or argument passes only
// in a shape that is clearly none; the person types anything else themselves.
export const plainAddress = (address: string) =>
  plainOrigin(address) &&
  new URL(address).pathname.split("/").every((part) => part === "" || plainSegment.test(part));

const plainValue = async (text: string) =>
  plainWord.test(text) ||
  plainAddress(text) ||
  (isAbsolute(text) &&
    (await stat(text).then(
      () => true,
      () => false,
    )));

export const plainArguments = async (args: readonly string[]) => {
  const checks = await Promise.all(
    args.map((arg) => {
      if (plainOption.test(arg)) return true;
      const at = arg.indexOf("=");
      return at > 0 && plainOption.test(arg.slice(0, at))
        ? plainValue(arg.slice(at + 1))
        : plainValue(arg);
    }),
  );
  return checks.every(Boolean);
};

const posix = process.platform !== "win32";
const ownerAllowed = (uid: number) => uid === 0 || uid === process.getuid?.();

// Neither a group nor anyone else may change the file or folder.
const onlyOwnerWrites = (info: Stats) => (info.mode & 0o022) === 0 && ownerAllowed(info.uid);

const partsOf = (path: string) => path.split("/").filter((part) => part !== "" && part !== ".");

// Follows a path the way the system does, one name and one link at a time.
// Another user or group must not be able to redirect any step of it. A sticky
// folder such as /tmp protects the entries inside it, but isn't itself safe to
// load code from, so `nearest` asks the last folder to be unshared too.
const pathTrusted = async (path: string, nearest: boolean): Promise<boolean> => {
  if (!posix) return true;
  const rest = partsOf(path);
  let at = "/";
  for (let links = 0; links <= 40;) {
    const here = await lstat(at).catch(() => undefined);
    if (!here || !ownerAllowed(here.uid)) return false;
    if (!here.isDirectory()) return rest.length === 0;
    const last = rest.length === 0 || (rest.length === 1 && rest[0] !== "..");
    const sticky = (here.mode & 0o1000) !== 0 && !(nearest && last);
    if (!onlyOwnerWrites(here) && !sticky) return false;
    const name = rest.shift();
    if (name === undefined) return true;
    if (name === "..") {
      at = dirname(at);
      continue;
    }
    const next = join(at, name);
    const info = await lstat(next).catch(() => undefined);
    if (!info?.isSymbolicLink()) {
      at = next;
      continue;
    }
    if (!ownerAllowed(info.uid)) return false;
    const target = await readlink(next);
    rest.unshift(...partsOf(target));
    if (isAbsolute(target)) at = "/";
    links += 1;
  }
  return false;
};

const trustedFile = async (
  path: string,
  executable: boolean,
): Promise<{ readonly real: string } | { readonly problem: LaunchProblem }> => {
  const real = await realpath(path).catch(() => undefined);
  const info = real === undefined ? undefined : await stat(real).catch(() => undefined);
  if (real === undefined || !info?.isFile()) return { problem: "not_executable" };
  if (posix && !onlyOwnerWrites(info)) return { problem: "not_executable" };
  const usable = await access(real, executable ? constants.X_OK : constants.R_OK).then(
    () => true,
    () => false,
  );
  if (!usable) return { problem: "not_executable" };
  return (await pathTrusted(path, true)) ? { real } : { problem: "unsafe_folder" };
};

export const checkLaunch = async (
  invocation: Invocation,
): Promise<
  | { readonly ok: true; readonly launch: LaunchView }
  | { readonly ok: false; readonly problem: LaunchProblem }
> => {
  const refuse = (problem: LaunchProblem) => ({ ok: false as const, problem });
  const { command, args = [], cwd, valueNames } = invocation;
  const lexical = commandProblem(command, args);
  if (lexical) return refuse(lexical);
  if (credentialInArgs(args)) return refuse("credential_in_command");
  if (valueNames.some((name) => codeLoadingVariable.test(name)))
    return refuse("unsafe_environment");
  const program = await trustedFile(command, true);
  if ("problem" in program) return refuse(program.problem);
  const resolved = commandProblem(command, args, program.real);
  if (resolved) return refuse(resolved);
  const script = runsScript(command, program.real) ? await trustedFile(args[0]!, false) : undefined;
  if (script && "problem" in script) return refuse(script.problem);
  const folder = cwd === undefined ? null : await realpath(cwd).catch(() => undefined);
  if (folder === undefined || (cwd !== undefined && !(await pathTrusted(cwd, true))))
    return refuse("unsafe_folder");
  const names = valueNames.toSorted();
  return {
    ok: true,
    launch: {
      program: command,
      resolvedProgram: program.real,
      args: [...args],
      folder: cwd ?? null,
      valueNames: names,
      approval: createHash("sha256")
        .update(
          JSON.stringify([command, program.real, args, script?.real ?? null, cwd, folder, names]),
        )
        .digest("hex"),
    },
  };
};

// Runs before every connection of a saved connector, first start and restart alike.
export const connectionProblem = async (
  config: McpConfig,
  approval: string | undefined,
): Promise<LaunchProblem | undefined> => {
  const unprotected = valueProblem(config);
  if (unprotected) return unprotected;
  if (config.transport === "http")
    return credentialInAddress(config.url) ? "credential_in_address" : undefined;
  if (approval === undefined) return "launch_not_approved";
  const checked = await checkLaunch({ ...config, valueNames: Object.keys(config.env ?? {}) });
  if (!checked.ok) return checked.problem;
  return checked.launch.approval === approval ? undefined : "launch_changed";
};
