// 探针 P1：出错结果的 structuredContent 多一个 `code` 字段时，两个官方客户端库收不收。
// 跑法（仓库根目录）：node --import tsx docs/features/write-entry/research/p1-error-code.ts
// 不连外网，不用密钥；只在本机回环地址上起一个临时服务。
import { createServer } from "node:http";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { Client as LegacyClient } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport as LegacyTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

// 服务端库只装在 packages/server 下，从那里找。
const serverLib = createRequire(new URL("../../../../packages/server/package.json", import.meta.url)).resolve("@modelcontextprotocol/server");
const { createMcpHandler, Server } = (await import(pathToFileURL(serverLib).href)) as typeof import("../../../../packages/server/node_modules/@modelcontextprotocol/server");

const error = (withCode: boolean) => ({
  type: "object",
  properties: {
    kind: { const: "error" },
    message: { enum: ["工具执行失败", "参数错误"] },
    traceId: { type: "string" },
    ...(withCode ? { code: { const: "idempotency_conflict" } } : {}),
  },
  required: ["kind", "message", "traceId"],
  additionalProperties: false,
});
const ok = {
  type: "object",
  properties: { kind: { const: "ok" }, data: {} },
  required: ["kind", "data"],
  additionalProperties: false,
};
const result = { kind: "error", message: "工具执行失败", traceId: "t", code: "idempotency_conflict" };
const tools = [
  { name: "declared", outputSchema: { type: "object", oneOf: [ok, error(true)] } },
  { name: "undeclared", outputSchema: { type: "object", oneOf: [ok, error(false)] } },
].map((tool) => ({ ...tool, description: "", inputSchema: { type: "object" } }));

const http = createServer(async (req, res) => {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const handler = createMcpHandler(
    () => {
      const server = new Server({ name: "probe", version: "0" }, { capabilities: { tools: {} } });
      server.setRequestHandler("tools/list", async () => ({ tools }) as never);
      server.setRequestHandler("tools/call", async (request) => {
        const tool = tools.find((item) => item.name === request.params.name)!;
        const mapped = { structuredContent: result, content: [{ type: "text", text: JSON.stringify(result) }], isError: true };
        try {
          return server.projectCallToolResult(mapped as never, tool.outputSchema as never);
        } catch (thrown) {
          console.log(`  [服务端] ${tool.name}: projectCallToolResult 抛错 ${(thrown as Error).message}`);
          throw thrown;
        }
      });
      return server;
    },
    { legacy: "stateless", onerror: () => undefined },
  );
  const response = await handler.fetch(
    new Request(`http://127.0.0.1${req.url}`, {
      method: req.method,
      headers: req.headers as never,
      body: req.method === "POST" ? Buffer.concat(chunks) : undefined,
    }),
  );
  res.writeHead(response.status, Object.fromEntries(response.headers));
  res.end(Buffer.from(await response.arrayBuffer()));
  await handler.close().catch(() => undefined);
});
await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
const url = new URL(`http://127.0.0.1:${(http.address() as { port: number }).port}/mcp`);

const clients = [
  ["@modelcontextprotocol/client 2.4.0（2026-07-28）", new Client({ name: "p", version: "1" }, { capabilities: {}, versionNegotiation: { mode: { pin: "2026-07-28" } } }), new StreamableHTTPClientTransport(url)],
  ["@modelcontextprotocol/sdk 1.32.2（旧协议）", new LegacyClient({ name: "p", version: "1" }, { capabilities: {} }), new LegacyTransport(url)],
] as const;
for (const [label, client, transport] of clients) {
  console.log(label);
  await (client as Client).connect(transport as never);
  await (client as Client).listTools();
  for (const tool of tools) {
    try {
      const got = await (client as Client).callTool({ name: tool.name, arguments: {} });
      console.log(`  ${tool.name}: 收到 isError=${got.isError} structuredContent=${JSON.stringify(got.structuredContent)}`);
    } catch (thrown) {
      console.log(`  ${tool.name}: 客户端抛错 ${(thrown as Error).message.slice(0, 200)}`);
    }
  }
  await (client as Client).close();
}
http.close();
