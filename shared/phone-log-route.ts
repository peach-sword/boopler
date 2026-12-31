import { readBoundedBody } from "./listener.ts";
import { revisionHeader } from "./phone-log.ts";
import type { PhoneLogStore } from "./phone-log-store.ts";

type LogHandlerOptions = {
  readonly authorize: (authorization: string | null) => boolean | Promise<boolean>;
  readonly store?: PhoneLogStore;
  readonly log: (event: string, fields: Record<string, unknown>) => void;
  readonly revision?: string;
  readonly now: () => number;
};

const json = (
  status: number,
  body: Record<string, unknown>,
  headers: Record<string, string> = {},
) => Response.json(body, { status, headers });

export const createLogHandler = ({
  authorize,
  store,
  log,
  revision = "unknown",
  now,
}: LogHandlerOptions) => {
  const known = { [revisionHeader]: revision };
  return async (request: Request): Promise<Response> => {
    const started = now();
    if (request.method !== "POST") return json(405, { error: "use POST" }, { allow: "POST" });
    if (!(await authorize(request.headers.get("authorization")))) {
      log("phone-log-rejected", { status: 401, code: "unauthorized" });
      return json(401, { error: "unauthorized" });
    }
    if (!store) {
      log("phone-log-rejected", { status: 503, code: "logs-disabled" });
      return json(503, { error: "logs-disabled" }, known);
    }
    const declared = Number(request.headers.get("content-length") ?? "0");
    if (declared > store.maxBodyBytes) {
      log("phone-log-rejected", { status: 413, code: "batch-too-large" });
      return json(413, { error: "batch-too-large" }, known);
    }
    let body: Uint8Array;
    try {
      body = (await readBoundedBody(request, AbortSignal.timeout(15_000), now, store.maxBodyBytes))
        .bytes;
    } catch {
      log("phone-log-rejected", { status: 400, code: "body-incomplete" });
      return json(400, { error: "body-incomplete" }, known);
    }
    const result = await store.store(body);
    const totalMs = Math.round(now() - started);
    if (!result.ok) {
      log("phone-log-rejected", { status: result.status, code: result.code, totalMs });
      return json(result.status, { error: result.code }, known);
    }
    log("phone-log-stored", { ...result.receipt, replay: result.replay, totalMs });
    return json(200, { ...result.receipt }, known);
  };
};
