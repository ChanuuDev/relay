import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js";
import { executable, refuse } from "./inventory-scan";

/** Use only the approved server definition. The CLI accepts tool arguments, never a transport or command. */
export async function runMcp(server: Record<string, unknown>, tool: string | undefined, args: Record<string, unknown>, cursor?: string) {
  const client = new Client({ name: "relay-inventory", version: "1" });
  function transportFor() {
    if (typeof server.url === "string") {
      const url = new URL(server.url);
      return server.type === "sse" ? new SSEClientTransport(url) : new StreamableHTTPClientTransport(url);
    }
    const command = typeof server.command === "string" && executable(server.command);
    if (!command || /(?:^|[\\/])(?:npx|bunx|uvx)(?:\.exe|\.cmd)?$/i.test(command)) refuse("설치된 MCP 실행 파일을 확인하세요.");
    return new StdioClientTransport({ command, args: server.args as string[], stderr: "ignore" });
  }
  const transport = transportFor();
  const timeout = setTimeout(() => void client.close().catch(() => {}), 60_000);
  try {
    await client.connect(transport, { timeout: 15_000 });
    return tool ? await client.callTool({ name: tool, arguments: args }) : await client.listTools({ cursor });
  } catch {
    refuse("MCP 연결 또는 호출에 실패했습니다. 저장한 설정과 실행 환경을 확인하세요.");
  } finally {
    clearTimeout(timeout);
    await client.close().catch(() => {});
  }
}
