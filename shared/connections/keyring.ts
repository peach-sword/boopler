import { secrets } from "bun";

/** Where the keys are, all in one entry. Without any keys, there's no entry. */
export type Keyring = {
  readonly read: () => Promise<string | undefined>;
  readonly write: (all: string | undefined) => Promise<void>;
};

/** One entry in the Mac's keychain or the Linux desktop's keyring. */
export const keyringEntry = (name: string): Keyring => {
  const entry = { service: "Boopler", name };
  return {
    read: async () => (await secrets.get(entry)) ?? undefined,
    write: async (value) => {
      if (value === undefined) await secrets.delete(entry);
      else await secrets.set({ ...entry, value });
    },
  };
};

/** Each profile folder has an entry of its own. */
export const openKeyring = (folder: string) => keyringEntry(`connections (${folder})`);
