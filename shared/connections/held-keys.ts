import type { FetchLike } from "@modelcontextprotocol/client";

import { renew, type Keys } from "./sign-in.ts";

// Keys that end within this time are renewed before they're used.
const soonMs = 30_000;

/** Somebody's keys for one service. They're renewed when they end, also with several requests at once. */
export const holdKeys = (
  keys: Keys | undefined,
  {
    keep,
    fetch,
  }: {
    // Called with fresh keys at once, because many services take the old ones only once.
    readonly keep: (keys: Keys) => Promise<void>;
    readonly fetch: FetchLike;
  },
) => {
  let renewing: Promise<void> | undefined;
  const renewed = (old: Keys) =>
    (renewing ??= renew(old, fetch)
      .then((fresh) => {
        keys = fresh;
        return keep(fresh);
      })
      .finally(() => {
        renewing = undefined;
      }));
  return {
    keys: () => keys,
    use: (given: Keys) => {
      keys = given;
    },
    /** What goes into the next request. */
    access: async () => {
      if (keys?.refresh && keys.until !== undefined && keys.until - Date.now() < soonMs)
        await renewed(keys);
      return keys?.access;
    },
    /** After the service refused them. False if there are none. */
    renewed: async () => {
      if (!keys) return false;
      await renewed(keys);
      return true;
    },
  };
};
