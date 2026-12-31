import {
  attributeArgs,
  checkKeyShape,
  keyFromStdinLimit,
  parseKeyFromChannel,
  parseSearchItems,
  searchItemsArgs,
  type KeyEntry,
} from "./key-entry.ts";

export {
  checkKeyShape,
  describeEntry,
  isKeyShaped,
  keyEntry,
  keyService,
  type KeyEntry,
} from "./key-entry.ts";

export const keyPrompt =
  "OpenAI project key for Boopler (input hidden; paste it, then press Enter): ";

// Checked before any Secret Service tool is looked for, so macOS gets this
// instead of a hint to install a Linux tool.
const requireSecretService = () => {
  if (process.platform !== "linux")
    throw new Error(
      "the key commands use the Linux Secret Service only; on macOS, save the key in the Boopler desktop app, which seals it with the macOS Keychain",
    );
};

const runTool = async (tool: string, args: readonly string[], input?: string) => {
  const child = Bun.spawn([tool, ...args], {
    stdin: input === undefined ? "ignore" : new TextEncoder().encode(input),
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  const line = stderr.trim().split("\n")[0] ?? "";
  const problem = line.startsWith(`${tool}: `) ? line.slice(tool.length + 2) : line;
  return { stdout, failed: code !== 0, problem };
};

const secretTool = (args: readonly string[], input?: string) => {
  requireSecretService();
  if (!Bun.which("secret-tool"))
    throw new Error("secret-tool isn't installed; install libsecret (it provides secret-tool)");
  return runTool("secret-tool", args, input);
};

const unreachable = (tool: string, problem: string) =>
  new Error(
    `couldn't read the Secret Service (${tool}: ${problem}); nothing was changed. Unlock or start the desktop's keyring and try again`,
  );

const lockedKeyring =
  "it's in a locked keyring that wasn't unlocked. Unlock the desktop's keyring and try again";

export const findKey = async (entry: KeyEntry) => {
  requireSecretService();
  if (!Bun.which("busctl"))
    throw new Error(
      "busctl isn't installed; it comes with systemd and lets the companion see keys in locked keyrings",
    );
  const result = await runTool("busctl", searchItemsArgs(entry));
  if (result.failed) throw unreachable("busctl", result.problem || "no answer");
  const found = parseSearchItems(result.stdout);
  if (found === undefined) throw unreachable("busctl", "unexpected SearchItems reply");
  return found;
};

export const storeKey = async (entry: KeyEntry, key: string) => {
  const result = await secretTool(
    ["store", `--label=${entry.label}`, ...attributeArgs(entry)],
    checkKeyShape(key),
  );
  if (result.failed)
    throw new Error(`the Secret Service didn't store the key (secret-tool: ${result.problem})`);
};

const lookup = async (entry: KeyEntry) => {
  const result = await secretTool(["lookup", ...attributeArgs(entry)]);
  if (result.failed && result.problem !== "") throw unreachable("secret-tool", result.problem);
  const key = result.stdout.trim();
  return result.failed || key === "" ? undefined : key;
};

export const readKey = async (entry: KeyEntry) => {
  const key = await lookup(entry);
  if (key === undefined && (await findKey(entry)).locked)
    throw new Error(`couldn't read the key: ${lockedKeyring}`);
  return key;
};

export const removeKey = async (entry: KeyEntry) => {
  const before = await findKey(entry);
  if (!before.stored) return false;
  if (before.locked) await lookup(entry);
  const result = await secretTool(["clear", ...attributeArgs(entry)]);
  if (result.failed && result.problem !== "")
    throw new Error(
      `couldn't remove the key from the Secret Service (secret-tool: ${result.problem}). Unlock or start the desktop's keyring and try again`,
    );
  const after = await findKey(entry);
  if (after.locked) throw new Error(`the key is still stored: ${lockedKeyring}`);
  if (after.stored)
    throw new Error("the Secret Service still holds the key after removing it; remove it again");
  return true;
};

type Typed = { readonly text: string; readonly done?: "enter" | "interrupt" };

const csiFinal = /[\x40-\x7e]/;

export const applyKeystrokes = (typed: string, chunk: string): Typed => {
  let text = typed;
  for (let index = 0; index < chunk.length; index += 1) {
    const char = chunk[index] ?? "";
    if (char === "\r" || char === "\n") return { text, done: "enter" };
    if (char === "\u0003" || char === "\u0004") return { text, done: "interrupt" };
    if (char === "\u007f" || char === "\b") text = text.slice(0, -1);
    else if (char === "\u0015") text = "";
    else if (char === "\u001b" && chunk[index + 1] === "[") {
      index += 2;
      while (index < chunk.length && !csiFinal.test(chunk[index] ?? "")) index += 1;
    } else if (char > " " && char <= "~") text += char;
  }
  return { text };
};

export const promptHidden = (prompt: string) =>
  new Promise<string>((resolve, reject) => {
    const { stdin, stderr } = process;
    if (!stdin.isTTY || !stderr.isTTY) {
      reject(
        new Error(
          "run this in a terminal: the key is typed or pasted at a hidden prompt, never piped or passed as an argument",
        ),
      );
      return;
    }
    let typed = "";
    stderr.write(prompt);
    stdin.setRawMode(true);
    stdin.setEncoding("utf8");
    stdin.resume();
    const finish = (error?: Error) => {
      stdin.off("data", onData);
      stdin.setRawMode(false);
      stdin.pause();
      stderr.write("\n");
      if (error) reject(error);
      else resolve(typed);
      typed = "";
    };
    const onData = (chunk: string) => {
      const next = applyKeystrokes(typed, chunk);
      typed = next.text;
      if (next.done === "interrupt") finish(new Error("cancelled; nothing was stored"));
      else if (next.done === "enter") finish();
    };
    stdin.on("data", onData);
  });

export const readHandedKey = async () => {
  if (process.stdin.isTTY)
    throw new Error(
      "--key-stdin takes the key the desktop app hands over on a pipe; in a terminal, store it with key set instead",
    );
  const text = await Bun.stdin.text();
  if (text.length > keyFromStdinLimit)
    throw new Error("the desktop app handed over more than a key; nothing was started");
  return parseKeyFromChannel(text);
};
