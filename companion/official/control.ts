import { chmod, rm, stat } from "node:fs/promises";

import type { ProfilePaths } from "./profile.ts";

export type ReloadReceipt = { readonly devices: number; readonly cancelled: number };

export type ControlAnswer =
  | { readonly running: false }
  | { readonly running: true; readonly receipt: ReloadReceipt };

const reloadPath = "/reload";

const askRunning = async (socket: string, method: "GET" | "POST") => {
  const exists = await stat(socket).catch(() => undefined);
  if (!exists) return undefined;
  try {
    return await fetch(`http://companion${reloadPath}`, {
      method,
      unix: socket,
      signal: AbortSignal.timeout(5_000),
    });
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (code === "ECONNREFUSED" || code === "ENOENT" || code === "FailedToOpenSocket")
      return undefined;
    throw new Error(
      `the running companion didn't confirm through ${socket}: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
};

export const companionRuns = async (paths: ProfilePaths) =>
  (await askRunning(paths.control, "GET")) !== undefined;

export const notifyCompanion = async (paths: ProfilePaths): Promise<ControlAnswer> => {
  const response = await askRunning(paths.control, "POST");
  if (!response) return { running: false };
  if (response.status !== 200)
    throw new Error(`the running companion answered the reload with HTTP ${response.status}`);
  return { running: true, receipt: (await response.json()) as ReloadReceipt };
};

export const openControl = async (paths: ProfilePaths, reload: () => Promise<ReloadReceipt>) => {
  if (await askRunning(paths.control, "GET"))
    throw new Error(`a companion already runs with this profile (${paths.control} answers)`);
  await rm(paths.control, { force: true });
  const server = Bun.serve({
    unix: paths.control,
    fetch: async (request) => {
      if (new URL(request.url).pathname !== reloadPath) return new Response(null, { status: 404 });
      if (request.method === "GET") return new Response(null, { status: 204 });
      if (request.method !== "POST") return new Response(null, { status: 405 });
      try {
        return Response.json(await reload());
      } catch {
        return Response.json({ error: "reload-failed" }, { status: 500 });
      }
    },
  });
  await chmod(paths.control, 0o600);
  return {
    close: async () => {
      await server.stop(true);
      await rm(paths.control, { force: true });
    },
  };
};
