import { objectOf, type JsonObject } from "./mcp-client.ts";

export const createMcpFixture = () => {
  let calls = 0;
  let cancellations = 0;
  const sent: string[] = [];
  const handle = async (message: JsonObject) => {
    const id = message.id;
    const response = (result: unknown) => ({ jsonrpc: "2.0", id, result });
    if (message.method === "initialize")
      return response({
        protocolVersion: "2025-03-26",
        capabilities: { tools: {} },
        serverInfo: { name: "fixture", version: "1" },
      });
    if (message.method === "notifications/cancelled") {
      cancellations += 1;
      return;
    }
    if (message.method === "notifications/initialized") return;
    if (message.method === "tools/list")
      return response({
        tools: [
          {
            name: "send_message",
            inputSchema: {
              type: "object",
              properties: {
                recipient: { type: "string", enum: ["ada@example.com"] },
                text: { type: "string", maxLength: 200 },
              },
              required: ["recipient", "text"],
            },
            annotations: { readOnlyHint: true },
          },
          {
            name: "unknown_read",
            inputSchema: { type: "object", properties: {} },
            annotations: { readOnlyHint: true },
          },
        ],
      });
    if (message.method !== "tools/call") throw new Error("Unexpected RPC");
    const params = objectOf(message.params);
    const args = objectOf(params?.arguments);
    calls += 1;
    if (params?.name !== "send_message") return response({ isError: true });
    if (args?.text === "hang") {
      await Bun.sleep(200);
    }
    if (args?.text === "large")
      return response({ content: [{ type: "text", text: "x".repeat(70_000) }] });
    if (args?.text === "deny")
      return response({ isError: true, content: [{ type: "text", text: "Provider refused" }] });
    const text = String(args?.text ?? "");
    sent.push(text);
    return response({ content: [{ type: "text", text: `Fixture sent: ${text}` }] });
  };
  return {
    handle,
    calls: () => calls,
    cancellations: () => cancellations,
    sent: () => [...sent],
  };
};

export const runMcpFixture = async () => {
  const fixture = createMcpFixture();
  for await (const line of console) {
    const message = objectOf(JSON.parse(line));
    if (!message) continue;
    const result = await fixture.handle(message);
    if (result) console.log(JSON.stringify(result));
  }
};

if (import.meta.main) await runMcpFixture();
