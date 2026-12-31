// A connection to the provider with the project's key. Bun's WebSocket takes headers. The browser's types say
// that it doesn't, and they win wherever both are loaded, as in the software with its own page.
export const authorizedSocket = (url: string, key: string) =>
  new WebSocket(url, { headers: { authorization: `Bearer ${key}` } } as never);
