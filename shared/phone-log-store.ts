import { mkdir, open, readFile, rename, rm, stat } from "node:fs/promises";
import { join } from "node:path";

import { sha256Hex } from "./desktop.ts";
import { checkBatch, maxBatchBytes, type Receipt } from "./phone-log.ts";

export type StoreResult =
  | { readonly ok: true; readonly receipt: Receipt; readonly replay: boolean }
  | { readonly ok: false; readonly status: 400 | 409 | 500; readonly code: string };

const exists = (path: string) =>
  stat(path).then(
    () => true,
    () => false,
  );

const writeDurably = async (path: string, data: Uint8Array | string) => {
  const handle = await open(path, "wx", 0o600);
  try {
    await handle.writeFile(data);
    await handle.sync();
  } finally {
    await handle.close();
  }
};

const appendDurably = async (path: string, line: string) => {
  const handle = await open(path, "a", 0o600);
  try {
    await handle.appendFile(line);
    await handle.sync();
  } finally {
    await handle.close();
  }
};

const syncDirectory = async (path: string) => {
  const handle = await open(path, "r");
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
};

const readText = (path: string) =>
  readFile(path, "utf8").catch((error: unknown) => {
    if ((error as { code?: string }).code === "ENOENT") return "";
    throw error;
  });

const holdsReceipt = (text: string, receipt: Receipt) =>
  text.split("\n").some((line) => {
    try {
      const recorded = JSON.parse(line) as Record<string, unknown>;
      return recorded.batchId === receipt.batchId && recorded.sha256 === receipt.sha256;
    } catch {
      return false;
    }
  });

export const createPhoneLogStore = (stateDir: string, receiverRevision: string) => {
  const directory = join(stateDir, "phone-logs");
  const receiptsPath = join(directory, "receipts.jsonl");
  let queue: Promise<unknown> = Promise.resolve();

  const ensureReceipt = async (receipt: Receipt, onRetry: boolean) => {
    const recorded = await readText(receiptsPath);
    if (holdsReceipt(recorded, receipt)) return;
    const separator = recorded.length > 0 && !recorded.endsWith("\n") ? "\n" : "";
    const line = JSON.stringify({
      ...receipt,
      receivedAt: new Date().toISOString(),
      receiverRevision,
      ...(onRetry ? { recordedOnRetry: true } : {}),
    });
    await appendDurably(receiptsPath, `${separator}${line}\n`);
  };

  const storeNow = async (body: Uint8Array): Promise<StoreResult> => {
    const text = new TextDecoder().decode(body);
    const check = checkBatch(text);
    if (!check.ok) return { ok: false, status: 400, code: check.code };
    const sha256 = sha256Hex(body);
    const receipt: Receipt = { batchId: check.batchId, entries: check.entries, sha256 };
    const path = join(directory, `batch-${check.batchId}.jsonl`);
    try {
      await mkdir(directory, { recursive: true, mode: 0o700 });
      const replay = await exists(path);
      if (replay) {
        const stored = sha256Hex(new Uint8Array(await readFile(path)));
        if (stored !== sha256) return { ok: false, status: 409, code: "batch-conflict" };
      } else {
        const partial = `${path}.partial-${crypto.randomUUID()}`;
        try {
          await writeDurably(partial, body);
          await rename(partial, path);
        } finally {
          await rm(partial, { force: true });
        }
      }
      await syncDirectory(directory);
      await ensureReceipt(receipt, replay);
      await syncDirectory(directory);
      return { ok: true, receipt, replay };
    } catch {
      return { ok: false, status: 500, code: "storage-failed" };
    }
  };

  const store = (body: Uint8Array) => {
    const next = queue.then(() => storeNow(body));
    queue = next.catch(() => undefined);
    return next;
  };

  return { directory, store, maxBodyBytes: maxBatchBytes };
};

export type PhoneLogStore = ReturnType<typeof createPhoneLogStore>;
