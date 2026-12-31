import * as Clipboard from "expo-clipboard";
import * as SecureStore from "expo-secure-store";
import { Linking } from "react-native";

import type { PhoneAround } from "../../boopler/phone/bridge.ts";
import type { KeyProblem } from "../../boopler/phone/state.ts";
import { find, play } from "./air.ts";

// Everything that the page needs from the phone around it.
const place = "boopler";
// There's a key in it, so it never leaves this phone, not even with a backup.
const onlyHere = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };

// Only in a build for trying it with a computer that plays him, see the README. The computer has a key of its own, so nobody needs one on the phone.
const madeUpKey = process.env.EXPO_PUBLIC_PRACTICE
  ? "sk-made-up-0123456789abcdef0123456789"
  : undefined;

// Asking for the models costs nothing.
const checkKey = async (key: string): Promise<KeyProblem | undefined> => {
  if (key === madeUpKey) return undefined;
  const limit = new AbortController();
  const tooLong = setTimeout(() => limit.abort(), 10_000);
  const answer = await fetch("https://api.openai.com/v1/models", {
    headers: { authorization: `Bearer ${key}` },
    signal: limit.signal,
  }).catch(() => undefined);
  clearTimeout(tooLong);
  if (!answer) return "offline";
  if (answer.ok) return undefined;
  if (answer.status === 401 || answer.status === 403) return "refused";
  const body = (await answer.json().catch(() => undefined)) as
    | { readonly error?: { readonly code?: string } }
    | undefined;
  return body?.error?.code === "insufficient_quota" ? "no-credit" : "failed";
};

export const phone: PhoneAround = {
  timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  find,
  play,
  load: async () => (await SecureStore.getItemAsync(place, onlyHere)) ?? undefined,
  save: (kept) => SecureStore.setItemAsync(place, kept, onlyHere),
  checkKey,
  paste: async () => madeUpKey ?? ((await Clipboard.getStringAsync()).trim() || undefined),
  open: (address) => void Linking.openURL(address),
};
