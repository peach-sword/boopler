import type { ServerWebSocket } from "bun";

import type { createVisitors } from "../program/visitors.ts";
import { createPage } from "./router.tsx";
import { livePath, routes } from "./routes.ts";
import type { Software } from "./software.ts";

export interface PageServerOptions {
  software: Software;
  port: number;
  visitors: (port: () => number) => ReturnType<typeof createVisitors>;
}

/** Changes whenever the program starts. An open page then loads itself again, because the program may be a newer one. */
const start = crypto.randomUUID();

const forbidden = () =>
  new Response("This page is only for the person whose computer this is.", { status: 403 });

/** The program's own page, only for this computer and this user. */
export function servePage({ port, software, visitors }: PageServerOptions) {
  let used = port;
  let visitor = visitors(() => used);
  let page = createPage(software);

  type Live = { stop?: () => void };
  const send = (socket: ServerWebSocket<Live>, message: unknown) =>
    void socket.sendText(JSON.stringify(message));

  const open = (hostname: string) =>
    Bun.serve<Live>({
      hostname,
      port: used,
      async fetch(request, server) {
        let { pathname } = new URL(request.url);
        if (!visitor.isOwnHost(request)) return forbidden();
        // Pictures and scripts are the same for everybody.
        if (!pathname.startsWith(routes.assets.href({ path: "" }))) {
          if (!(await visitor.isOwnUser(server.requestIP(request)))) return forbidden();
          // Bun hangs up after ten seconds. But somebody may have to open their keyring first, or a service is slow.
          server.timeout(request, 0);
        }
        if (pathname !== livePath && request.method === "GET") return page.fetch(request);
        if (!visitor.isOwnPage(request)) return forbidden();
        if (pathname !== livePath) return page.fetch(request);
        if (server.upgrade(request, { data: {} })) return undefined;
        return new Response("Upgrade Required", { status: 426 });
      },
      websocket: {
        open(socket) {
          send(socket, { start, state: software.state() });
          socket.data.stop = software.watch((change) => send(socket, { change }));
        },
        close: (socket) => socket.data.stop?.(),
        // The page only listens here.
        message: () => {},
        maxPayloadLength: 1_024,
      },
    });

  // `localhost` can mean either one. If the second one were free, another user of this computer could answer there.
  let servers = [open("127.0.0.1")];
  used = servers[0]!.port ?? port;
  try {
    servers.push(open("::1"));
  } catch {
    // This computer has no IPv6.
  }

  return {
    port: used,
    url: `http://localhost:${used}`,
    stop: () => Promise.all(servers.map((server) => server.stop(true))),
  };
}
