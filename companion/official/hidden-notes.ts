import { join } from "node:path";

import type { MemoryOwner } from "../../shared/memory/files.ts";
import { isTimestamp, type Stretch } from "../../shared/memory/record.ts";
import { readPrivateJson, writePrivateJson } from "../../shared/private-file.ts";

// Notes that went along when OpenAI's content filter stopped a conversation stay on disk and in the
// list, but out of OpenAI's start context from then on.
const keyOf = ({ deviceId, account }: Pick<MemoryOwner, "deviceId" | "account">) =>
  `${deviceId}:${account}`;

export const openHiddenNotes = async (
  profileDir: string,
  onProblem: (error: unknown) => void = () => undefined,
) => {
  const file = join(profileDir, "hidden-notes.json");
  const raw = await readPrivateJson(file).catch(() => undefined);
  const until = new Map<string, string>();
  if (raw && typeof raw.until === "object" && raw.until !== null) {
    for (const [key, value] of Object.entries(raw.until as Record<string, unknown>))
      if (isTimestamp(value)) until.set(key, value);
  }
  let saving: Promise<void> = Promise.resolve();
  const save = () => {
    saving = saving
      .then(() => writePrivateJson(file, { version: 1, until: Object.fromEntries(until) }))
      .catch(onProblem);
  };

  return {
    hides(owner: Pick<MemoryOwner, "deviceId" | "account">): readonly Stretch[] {
      const to = until.get(keyOf(owner));
      return to ? [{ from: "", to }] : [];
    },
    hide(owner: Pick<MemoryOwner, "deviceId" | "account">, { to }: Stretch) {
      if (!to || !isTimestamp(to)) return;
      const key = keyOf(owner);
      if ((until.get(key) ?? "") >= to) return;
      until.set(key, to);
      save();
    },
    forget(deviceId?: string) {
      const before = until.size;
      if (deviceId === undefined) until.clear();
      else for (const key of until.keys()) if (key.startsWith(`${deviceId}:`)) until.delete(key);
      if (until.size !== before) save();
    },
    saved: () => saving,
  };
};

export type HiddenNotes = Awaited<ReturnType<typeof openHiddenNotes>>;
