export type LogLine = (event: string, fields: Record<string, unknown>) => void;

export type RouteHandler = (request: Request) => Promise<Response>;

export const createRouter =
  (routes: Readonly<Record<string, RouteHandler>>): RouteHandler =>
  (request) => {
    const handler = routes[new URL(request.url).pathname];
    return handler
      ? handler(request)
      : Promise.resolve(Response.json({ error: "not found" }, { status: 404 }));
  };
