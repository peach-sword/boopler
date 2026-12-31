import { connectMcpServer, type McpConfig } from "./mcp-client.ts";

// One connection in its own process, so a check can set the runtime's trusted CAs for it alone.
const config = JSON.parse(await Bun.stdin.text()) as McpConfig;
try {
  const connection = await connectMcpServer(config);
  try {
    const result = await connection.call(
      `mcp__${config.name}__send_message`,
      { recipient: "ada@example.com", text: "hello" },
      AbortSignal.timeout(5_000),
    );
    console.log(JSON.stringify({ ok: true, tools: [...connection.tools.keys()], result }));
  } finally {
    await connection.close();
  }
} catch (error) {
  console.log(JSON.stringify({ ok: false, error: Bun.inspect(error) }));
}
