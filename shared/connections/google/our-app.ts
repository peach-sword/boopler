import { readFile, rm } from "node:fs/promises";

import type { FetchLike } from "@modelcontextprotocol/client";

import { keyringEntry, type Keyring } from "../keyring.ts";
import { googleAt } from "./google.ts";

/** Our own app at Google. People see its name there when they let him in. */
export type GoogleApp = { readonly id: string; readonly secret: string };

declare const BOOPLER_GOOGLE_APP: string | undefined;

/** What Google's file for a "Desktop app" says. */
const read = (text: string): GoogleApp | "not-an-app" | "for-a-website" => {
  try {
    const { installed, web } = JSON.parse(text) as Record<
      string,
      { readonly client_id?: string; readonly client_secret?: string } | undefined
    >;
    if (web) return "for-a-website";
    const { client_id: id, client_secret: secret } = installed ?? {};
    return id && secret ? { id, secret } : "not-an-app";
  } catch {
    return "not-an-app";
  }
};

// Google's terms forbid to put this into open source. So a finished package has it inside, and on our own
// computers it's in the keyring: https://developers.google.com/terms
const ownKeyring = keyringEntry("app at Google");

/** Without it, Google Calendar and Gmail have to wait. */
export const findGoogleApp = async (keyring = ownKeyring): Promise<GoogleApp | undefined> => {
  const text =
    typeof BOOPLER_GOOGLE_APP === "string"
      ? BOOPLER_GOOGLE_APP
      : await keyring.read().catch(() => undefined);
  const app = text === undefined ? undefined : read(text);
  return typeof app === "string" ? undefined : app;
};

/** Asks Google whether it knows this app. Nobody has to sign in for that. */
const problemWith = async ({ id, secret }: GoogleApp, at: string, fetch: FetchLike) => {
  const answer = await fetch(at, {
    method: "POST",
    body: new URLSearchParams({
      client_id: id,
      client_secret: secret,
      grant_type: "authorization_code",
      code: "check",
      redirect_uri: "http://127.0.0.1:9000/connected",
    }),
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
  }).catch(() => undefined);
  if (!answer) return "offline";
  const { error } = (await answer.json().catch(() => ({}))) as { readonly error?: string };
  // Google looks at the app first. Any other complaint is about the made-up code.
  return error === "invalid_client" ? "unknown" : undefined;
};

export type Taken =
  | "taken"
  | "no-file"
  | "not-an-app"
  | "for-a-website"
  | "offline"
  | "unknown"
  | "keyring";

/** Keeps the app from the first of these files. After that, neither this file nor a copy of it is left. */
export const takeGoogleApp = async (
  files: readonly string[],
  {
    at = googleAt.keys,
    fetch = globalThis.fetch,
    keyring = ownKeyring,
  }: { readonly at?: string; readonly fetch?: FetchLike; readonly keyring?: Keyring } = {},
): Promise<Taken> => {
  const [text, ...others] = await Promise.all(files.map((file) => readFile(file, "utf8")));
  if (text === undefined) return "no-file";
  const app = read(text);
  if (typeof app === "string") return app;
  const problem = await problemWith(app, at, fetch);
  if (problem) return problem;
  try {
    await keyring.write(text);
    if ((await keyring.read()) !== text) return "keyring";
  } catch {
    return "keyring";
  }
  const isCopy = (other: string) => {
    const its = read(other);
    return typeof its !== "string" && its.id === app.id;
  };
  await Promise.all(
    files.filter((_, n) => n === 0 || isCopy(others[n - 1]!)).map((file) => rm(file)),
  );
  return "taken";
};
