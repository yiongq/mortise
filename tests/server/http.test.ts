import { createHash } from "node:crypto";
import { createServer as createNodeServer, request as nodeRequest } from "node:http";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { Client as LegacyClient } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport as LegacyTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type {
  ApprovalDesk,
  Connector,
  Governance,
  ToolCall,
  ToolResult,
  ToolSpec,
} from "../../packages/core/src/index.js";
import { z } from "zod";
import { expect, test, vi } from "vitest";
import { createHttpServer } from "../../packages/server/src/http.js";
import {
  createTelemetry,
  parseTraceparent,
  type Telemetry,
} from "../../packages/server/src/telemetry.js";
import type { LoadedRequestConfig } from "../../packages/server/src/config.js";

const credential = "synthetic-platform-credential-for-local-test";
const secret = "sensitive nested parameter marker";
const unknownField = "untrusted_field_marker";

const spec: ToolSpec = {
  name: "sample_read",
  description: "Synthetic read",
  input: z.strictObject({ item: z.strictObject({ name: z.string().min(1) }) }),
  output: z.unknown(),
  effect: "read",
};
const hidden: ToolSpec = { ...spec, name: "hidden_read" };
const connector: Connector = {
  system: "synthetic",
  tools: () => [spec, hidden],
  execute: async () => ({ data: {} }),
};

async function fixture(
  opts: {
    visible?: boolean;
    invoke?: (call: ToolCall) => Promise<ToolResult>;
    telemetry?: Telemetry;
  } = {},
) {
  const hosts: string[] = [];
  const config: LoadedRequestConfig = {
    integrations: [
      {
        id: "synthetic-integration",
        credentialSha256: createHash("sha256").update(credential).digest("hex"),
        tenantIds: ["tenant-1"],
        tools: ["sample_read", "hidden_read"],
        issuers: [],
        serviceAccount: { tenantId: "tenant-1", userId: "service-user", role: "reader" },
      },
    ],
    issuers: [],
    allowedHosts: hosts,
    allowedOrigins: ["http://trusted.example"],
    approvalBaseUrl: "http://localhost/approvals",
  };
  const calls: ToolCall[] = [];
  let gets = 0;
  let decisions = 0;
  const governance: Governance = {
    allowedTools: () => (opts.visible === false ? [] : [spec]),
    invoke: async (_connector, _principal, call) => {
      calls.push(call);
      return opts.invoke?.(call) ?? { kind: "ok", data: { safe: true }, maskedFields: [] };
    },
  };
  const approvals: ApprovalDesk = {
    getApproval: async () => {
      gets++;
      return null;
    },
    listPending: async () => [],
    decide: async () => {
      decisions++;
      return { kind: "refusal", reason: "not_approver" };
    },
  };
  const server = createHttpServer({
    config,
    connectors: [connector],
    governance,
    approvals,
    ready: async () => true,
    telemetry: opts.telemetry,
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected TCP address");
  const base = `http://127.0.0.1:${address.port}`;
  hosts.push(`127.0.0.1:${address.port}`);
  const close = async () => await new Promise<void>((resolve) => server.close(() => resolve()));
  return {
    base,
    calls,
    close,
    get gets() {
      return gets;
    },
    get decisions() {
      return decisions;
    },
  };
}

async function post(base: string, body: unknown, headers: Record<string, string> = {}) {
  return fetch(`${base}/mcp`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${credential}`,
      accept: "application/json, text/event-stream",
      "content-type": "application/json",
      ...headers,
    },
    body: JSON.stringify(body),
  });
}

function raw(
  base: string,
  path: string,
  headers: string[],
  body = "",
): Promise<{ status: number; text: string }> {
  const url = new URL(path, base);
  return new Promise((resolve, reject) => {
    const req = nodeRequest(
      {
        hostname: url.hostname,
        port: url.port,
        path: url.pathname,
        method: "POST",
        headers: ["Host", url.host, ...headers],
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () =>
          resolve({ status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString() }),
        );
      },
    );
    req.on("error", reject);
    req.end(body);
  });
}

test("02 验收 5、7: 固定新协议完成发现与调用，和旧协议规范化结果一致", async () => {
  const f = await fixture();
  const client = new Client(
    { name: "synthetic-test", version: "1" },
    { capabilities: {}, versionNegotiation: { mode: { pin: "2026-07-28" } } },
  );
  const legacy = new LegacyClient({ name: "synthetic-legacy", version: "1" }, { capabilities: {} });
  const requestInit = { headers: { authorization: `Bearer ${credential}` } };
  const transport = new StreamableHTTPClientTransport(new URL(`${f.base}/mcp`), { requestInit });
  const legacyTransport = new LegacyTransport(new URL(`${f.base}/mcp`), { requestInit });
  try {
    await client.connect(transport);
    expect(client.getProtocolEra()).toBe("modern");
    expect(client.getNegotiatedProtocolVersion()).toBe("2026-07-28");
    expect(client.getDiscoverResult()).toBeDefined();
    const tools = await client.listTools();
    expect(tools.tools.map((tool) => tool.name)).toEqual([
      "sample_read",
      "mortise_approval_status",
    ]);
    const args = { item: { name: "safe" } };
    const result = await client.callTool({ name: "sample_read", arguments: args });
    expect(result.isError).toBe(false);
    expect(result.structuredContent).toEqual({
      kind: "ok",
      data: { safe: true },
      maskedFields: [],
    });
    await legacy.connect(legacyTransport);
    const oldResult = await legacy.callTool({ name: "sample_read", arguments: args });
    expect(oldResult.structuredContent).toEqual(result.structuredContent);
    expect(
      f.calls.map(({ tool, args, idempotencyKey }) => ({ tool, args, idempotencyKey })),
    ).toEqual([
      { tool: "sample_read", args, idempotencyKey: undefined },
      { tool: "sample_read", args, idempotencyKey: undefined },
    ]);
  } finally {
    await client.close();
    await legacy.close();
    await f.close();
  }
});

test("02 验收 5: 旧 TS 客户端经同一入口握手、列工具和调用", async () => {
  const f = await fixture();
  const client = new LegacyClient({ name: "synthetic-legacy", version: "1" }, { capabilities: {} });
  const transport = new LegacyTransport(new URL(`${f.base}/mcp`), {
    requestInit: { headers: { authorization: `Bearer ${credential}` } },
  });
  try {
    await client.connect(transport);
    expect((await client.listTools()).tools.map((tool) => tool.name)).toEqual([
      "sample_read",
      "mortise_approval_status",
    ]);
    const result = await client.callTool({
      name: "sample_read",
      arguments: { item: { name: "legacy" } },
    });
    expect(result.isError).toBe(false);
    expect(result.structuredContent).toMatchObject({ kind: "ok" });
    expect(f.calls).toHaveLength(1);
  } finally {
    await client.close();
    await f.close();
  }
});

test("02 验收 5: 新协议坏声明不降级，旧会话头无权限作用，GET/DELETE 为 405", async () => {
  const f = await fixture();
  try {
    const version = "2026-07-28";
    const headers = { "mcp-protocol-version": version, "mcp-method": "tools/list" };
    const malformed = await post(
      f.base,
      {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/list",
        params: { _meta: { "io.modelcontextprotocol/protocolVersion": version } },
      },
      headers,
    );
    expect(malformed.status).toBe(400);
    const unknown = await post(
      f.base,
      {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/list",
        params: {
          _meta: {
            "io.modelcontextprotocol/protocolVersion": "2099-01-01",
            "io.modelcontextprotocol/clientCapabilities": {},
          },
        },
      },
      { "mcp-protocol-version": "2099-01-01", "mcp-method": "tools/list" },
    );
    expect(unknown.status).toBe(400);
    const stale = await post(
      f.base,
      { jsonrpc: "2.0", id: 3, method: "tools/list" },
      { "mcp-session-id": "untrusted-stale-session" },
    );
    expect(stale.status).toBe(200);
    expect(await stale.text()).toContain("sample_read");
    for (const method of ["GET", "DELETE"])
      expect(
        (
          await fetch(`${f.base}/mcp`, {
            method,
            headers: { authorization: `Bearer ${credential}` },
          })
        ).status,
      ).toBe(405);
  } finally {
    await f.close();
  }
});

test("02 验收 7: 猜隐藏工具、额外字段与核心异常均不泄露输入", async () => {
  const f = await fixture({
    invoke: async () => {
      throw new Error(secret);
    },
  });
  try {
    const hiddenResponse = await post(f.base, {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "hidden_read", arguments: { item: { name: secret } } },
    });
    const hiddenText = await hiddenResponse.text();
    expect(hiddenText).not.toContain(secret);
    expect(hiddenText).not.toContain("hidden_read");
    expect(f.calls).toHaveLength(0);
    const badResponse = await post(f.base, {
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: {
        name: "sample_read",
        arguments: { item: { name: secret, [unknownField]: secret } },
      },
    });
    const badText = await badResponse.text();
    expect(badText).not.toContain(unknownField);
    expect(badText).not.toContain(secret);
    expect(f.calls).toHaveLength(0);
    const errorResponse = await post(f.base, {
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "sample_read", arguments: { item: { name: secret } } },
    });
    const errorText = await errorResponse.text();
    expect(errorText).toContain("isError");
    expect(errorText).not.toContain(secret);
    expect(f.calls).toHaveLength(1);
    const unknownMethod = "synthetic_unknown_method_marker";
    const protocolResponse = await post(f.base, { jsonrpc: "2.0", id: 4, method: unknownMethod });
    expect(await protocolResponse.text()).not.toContain(unknownMethod);
    const malformed = await fetch(`${f.base}/mcp`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${credential}`,
        accept: "application/json, text/event-stream",
        "content-type": "application/json",
      },
      body: `{malformed-${secret}`,
    });
    expect(await malformed.text()).not.toContain(secret);
  } finally {
    await f.close();
  }
});

test("02 验收 8: 非 JSON 核心结果转成错误，日志种类与实际响应一致", async () => {
  const lines: string[] = [];
  const spy = vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
    lines.push(String(chunk));
    return true;
  });
  const f = await fixture({
    invoke: async () => ({ kind: "ok", data: { value: 1n }, maskedFields: [] }),
  });
  try {
    const response = await post(f.base, {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "sample_read", arguments: { item: { name: "safe" } } },
    });
    const text = await response.text();
    expect(text).toContain('"isError":true');
    expect(text).toContain(response.headers.get("x-trace-id"));
    expect(lines.join("")).toContain('"resultKind":"error"');
  } finally {
    await f.close();
    spy.mockRestore();
  }
});

test("02 验收 3、4: 原始重复身份头、坏来源和实际超限 body 在核心前拒绝", async () => {
  const f = await fixture();
  try {
    const duplicate = await raw(f.base, "/mcp", [
      "authorization",
      `Bearer ${credential}`,
      "Authorization",
      `Bearer ${credential}`,
      "content-type",
      "application/json",
    ]);
    expect(duplicate.status).toBe(401);
    const origin = await post(
      f.base,
      { jsonrpc: "2.0", id: 1, method: "tools/list" },
      { origin: "http://evil.example" },
    );
    expect(origin.status).toBe(403);
    const over = await post(f.base, {
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "sample_read", arguments: { item: { name: "x".repeat(1024 * 1024) } } },
    });
    expect(over.status).toBe(413);
    expect(f.calls).toHaveLength(0);
  } finally {
    await f.close();
  }
});

test("02 验收 9: 审批路由只委托核心且拒绝伪造审批人", async () => {
  const f = await fixture();
  const headers = { authorization: `Bearer ${credential}`, "content-type": "application/json" };
  try {
    const get = await fetch(`${f.base}/api/v1/approvals/synthetic-id`, { headers });
    expect(get.status).toBe(404);
    // approval-decision-channel: the REST decision route is gone, so nothing reaches the core.
    for (const body of [{ decision: "approved", approverId: "forged" }, { decision: "approved" }]) {
      const decide = await fetch(`${f.base}/api/v1/approvals/synthetic-id/decision`, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
      });
      expect(decide.status).toBe(404);
      expect(((await decide.json()) as { code: string }).code).toBe("not_found");
    }
    expect(f.gets).toBe(1);
    expect(f.decisions).toBe(0);
    expect(f.calls).toHaveLength(0);
  } finally {
    await f.close();
  }
});

test("02 验收 10、11: _meta 父上下文优先、HTTP 冲突成 link，OTLP 不含输入或 argv", async () => {
  const packets: Buffer[] = [];
  const collector = createNodeServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      packets.push(Buffer.concat(chunks));
      res.writeHead(200);
      res.end();
    });
  });
  await new Promise<void>((resolve) => collector.listen(0, "127.0.0.1", resolve));
  const address = collector.address();
  if (!address || typeof address === "string") throw new Error("Expected TCP address");
  const argvMarker = "synthetic-argv-marker";
  process.argv.push(argvMarker);
  const telemetry = createTelemetry({ otlpEndpoint: `http://127.0.0.1:${address.port}/v1/traces` });
  const f = await fixture({ telemetry });
  const metaTrace = "11111111111111111111111111111111";
  const httpTrace = "22222222222222222222222222222222";
  const httpSpan = "3333333333333333";
  try {
    const response = await post(
      f.base,
      {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "sample_read",
          arguments: { item: { name: secret } },
          _meta: { traceparent: `00-${metaTrace}-4444444444444444-01` },
        },
      },
      { traceparent: `00-${httpTrace}-${httpSpan}-01` },
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("x-trace-id")).toBe(metaTrace);
    expect(f.calls[0].traceId).toBe(metaTrace);
    expect(await response.text()).not.toContain(secret);
  } finally {
    await f.close();
    await telemetry.shutdown();
    await new Promise<void>((resolve) => collector.close(() => resolve()));
    process.argv.pop();
  }
  const payload = Buffer.concat(packets);
  expect(payload.length).toBeGreaterThan(0);
  expect(payload.includes(Buffer.from(httpSpan, "hex"))).toBe(true);
  expect(payload.toString()).not.toContain(secret);
  expect(payload.toString()).not.toContain(argvMarker);
});

test("02 验收 10: 不合法追踪上下文不继承任意来路字符串", () => {
  expect(
    parseTraceparent("00-00000000000000000000000000000000-1111111111111111-01"),
  ).toBeUndefined();
  expect(
    parseTraceparent("ff-11111111111111111111111111111111-2222222222222222-01"),
  ).toBeUndefined();
  expect(parseTraceparent("00-11111111111111111111111111111111-2222222222222222-01")).toMatchObject(
    { traceId: "11111111111111111111111111111111" },
  );
});

test("02 验收 11: 成功、认证失败和解析失败的请求日志只记路由模板", async () => {
  const f = await fixture();
  const queryKey = "synthetic_private_query_key_marker";
  const queryValue = "synthetic_private_query_value_marker";
  const rejectedBearer = "synthetic_rejected_bearer_marker";
  const malformedBody = "synthetic_malformed_body_marker";
  const captured: string[] = [];
  const stdout = vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
    captured.push(String(chunk));
    return true;
  });
  const stderr = vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
    captured.push(String(chunk));
    return true;
  });
  try {
    const query = `?${queryKey}=${queryValue}`;
    expect((await fetch(`${f.base}/health/live${query}`)).status).toBe(200);
    const mcpHeaders = {
      accept: "application/json, text/event-stream",
      "content-type": "application/json",
    };
    const denied = await fetch(`${f.base}/mcp${query}`, {
      method: "POST",
      headers: { ...mcpHeaders, authorization: `Bearer ${rejectedBearer}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(denied.status).toBe(401);
    await denied.text();
    const malformed = await fetch(`${f.base}/mcp${query}`, {
      method: "POST",
      headers: { ...mcpHeaders, authorization: `Bearer ${credential}` },
      body: `{${malformedBody}`,
    });
    expect(malformed.status).toBe(400);
    await malformed.text();
    const records = captured
      .flatMap((line) => line.split("\n"))
      .filter((line) => line.startsWith('{"time":'))
      .map((line) => JSON.parse(line) as { route: string; status: number });
    expect(records.map(({ route, status }) => ({ route, status }))).toEqual([
      { route: "/health/live", status: 200 },
      { route: "/mcp", status: 401 },
      { route: "/mcp", status: 400 },
    ]);
    const output = captured.join("");
    for (const marker of [queryKey, queryValue, rejectedBearer, malformedBody, credential])
      expect(output).not.toContain(marker);
  } finally {
    stdout.mockRestore();
    stderr.mockRestore();
    await f.close();
  }
});
