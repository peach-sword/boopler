import type { LocalRange } from "./calendar.ts";
import { readPrivateJson, writePrivateJson } from "./private-file.ts";

// The record of a bound-calendar change whose result isn't known. It reaches
// the disk before the change is sent and leaves once a read settles it, so a
// crash or a restart of the companion can't lose it.

export type EventDetails = {
  readonly id: string;
  readonly title: string;
} & LocalRange;

export type PendingChange =
  | {
      readonly kind: "create";
      // Only this operation's event carries the marker.
      readonly marker: string;
      readonly request: { readonly title: string } & LocalRange;
    }
  | { readonly kind: "update"; readonly before: EventDetails; readonly after: EventDetails }
  | { readonly kind: "delete"; readonly event: EventDetails };

export type PendingWrite = {
  readonly change: PendingChange;
  // Google replied to the call, so nothing of it can still be on its way.
  readonly answered: boolean;
};

type Owner = { readonly account: string; readonly calendarId: string };

export type PendingStore = {
  readonly initial: PendingWrite | undefined;
  readonly unreadable: boolean;
  readonly save: (pending: PendingWrite | undefined) => Promise<void>;
};

const recordOf = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

const hasTexts = (value: unknown, keys: readonly string[]) => {
  const record = recordOf(value);
  return record !== undefined && keys.every((key) => typeof record[key] === "string");
};
const rangeKeys = ["title", "start", "end", "timeZone"];
const eventKeys = ["id", ...rangeKeys];

const isChange = (value: unknown): value is PendingChange => {
  const change = recordOf(value);
  if (change?.kind === "create")
    return hasTexts(change, ["marker"]) && hasTexts(change.request, rangeKeys);
  if (change?.kind === "update")
    return hasTexts(change.before, eventKeys) && hasTexts(change.after, eventKeys);
  return change?.kind === "delete" && hasTexts(change.event, eventKeys);
};

const isEntry = (value: unknown): value is PendingWrite & Owner => {
  const entry = recordOf(value);
  return (
    entry !== undefined &&
    hasTexts(entry, ["account", "calendarId"]) &&
    typeof entry.answered === "boolean" &&
    isChange(entry.change)
  );
};

const memoryStore: PendingStore = {
  initial: undefined,
  unreadable: false,
  save: async () => {},
};

// A file that can't be read may hold an unsettled change, so it blocks writes.
export const openPendingStore = async (
  path: string | undefined,
  owner: Owner,
): Promise<PendingStore> => {
  if (path === undefined) return memoryStore;
  const ours = (entry: Owner) =>
    entry.account === owner.account && entry.calendarId === owner.calendarId;
  const read = await readPrivateJson(path).then(
    (file) => (file === undefined ? [] : file.pending),
    () => undefined,
  );
  if (!Array.isArray(read) || !read.every(isEntry))
    return {
      initial: undefined,
      unreadable: true,
      save: async () => {
        throw new Error("The record of unsettled calendar changes can't be read");
      },
    };
  const others = read.filter((entry) => !ours(entry));
  const own = read.find(ours);
  let last: Promise<void> = Promise.resolve();
  return {
    initial: own && { change: own.change, answered: own.answered },
    unreadable: false,
    save: (pending) => {
      const write = () =>
        writePrivateJson(path, {
          pending: [...others, ...(pending ? [{ ...owner, ...pending }] : [])],
        });
      last = last.then(write, write);
      return last;
    },
  };
};
