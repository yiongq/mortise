import { createHash } from "node:crypto";
import { request as nodeRequest } from "node:http";
import { connect } from "node:net";
import { describe, expect, test, vi } from "vitest";
import { z } from "zod";
import type {
  ApprovalDesk,
  Connector,
  Governance,
  ToolCall,
  ToolResult,
  ToolSpec,
} from "../../packages/core/src/index.js";
import { IdempotencyConflictError } from "../../packages/core/src/index.js";
import { createHttpApp, createHttpServer } from "../../packages/server/src/http.js";
import type { LoadedRequestConfig } from "../../packages/server/src/config.js";

import { loadJwks } from "../../packages/server/src/jwks.js";
import { TENANT_CLAIM } from "../../packages/server/src/token.js";
import { claims, ec, signed } from "./identity-fixture.js";

const platform = "synthetic-platform-http-credential";
const otherPlatform = "synthetic-other-platform-credential";
const marker = "synthetic-private-marker";
const read: ToolSpec = {
  name: "sample_read",
  description: "Read a sample",
  effect: "read",
  input: z.strictObject({ item: z.strictObject({ name: z.string().min(1).max(8) }) }),
  output: z.unknown(),
};
const write: ToolSpec = {
  name: "sample_write",
  description: "Write a sample",
  effect: "write",
  input: z.strictObject({ item: z.strictObject({ name: z.string().min(1).max(8) }) }),
  output: z.unknown(),
};
const hidden: ToolSpec = { ...read, name: "hidden_read" };
const connector: Connector = {
  system: "synthetic",
  tools: () => [read, write, hidden],
  execute: async () => ({ data: {} }),
};

async function fixture(invoke?: (call: ToolCall) => Promise<ToolResult>) {
  const hosts = ["trusted.example"];
  const config: LoadedRequestConfig = {
    integrations: [
      {
        id: "one",
        credentialSha256: createHash("sha256").update(platform).digest("hex"),
        tenantIds: ["tenant"],
        tools: [read.name, write.name, hidden.name],
        issuers: ["issuer-a"],
        serviceAccount: { tenantId: "tenant", userId: "service", role: "reader" },
      },
      {
        id: "two",
        credentialSha256: createHash("sha256").update(otherPlatform).digest("hex"),
        tenantIds: ["tenant"],
        tools: [read.name],
        issuers: ["issuer-a"],
      },
    ],
    issuers: [
      {
        issuer: "issuer-a",
        audience: "mortise",
        jwksFile: "unused",
        jwks: loadJwks(
          JSON.stringify({
            keys: [{ ...ec.publicKey.export({ format: "jwk" }), kid: "ES256", alg: "ES256" }],
          }),
        ),
      },
    ],
    allowedHosts: hosts,
    allowedOrigins: ["http://trusted.example"],
    approvalBaseUrl: "https://service.example/approvals",
  };
  const calls: ToolCall[] = [];
  const governance: Governance = {
    allowedTools: (_connector, principal) => (principal.via === "one" ? [read, write] : [read]),
    invoke: async (_connector, _principal, call) => {
      calls.push(call);
      return invoke?.(call) ?? { kind: "ok", data: { safe: true }, maskedFields: [] };
    },
  };
  const approvals: ApprovalDesk = {
    getApproval: async () => null,
    listPending: async () => [],
    decide: async () => ({ kind: "refusal", reason: "not_approver" }),
  };
  const options = { config, connectors: [connector], governance, approvals };
  const app = createHttpApp(options);
  const request = (path: string, init?: RequestInit) =>
    app.request(`http://trusted.example${path}`, {
      ...init,
      headers: { host: "trusted.example", ...Object.fromEntries(new Headers(init?.headers)) },
    });
  return { request, calls, options, hosts };
}

function post(
  f: Awaited<ReturnType<typeof fixture>>,
  tool: string,
  value: unknown,
  extras: Record<string, string> = {},
  bearer = platform,
) {
  return f.request(`/api/v1/tools/${tool}`, {
    method: "POST",
    headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json", ...extras },
    body: JSON.stringify(value),
  });
}

function raw(
  base: string,
  headers: string[],
  body: string,
  tool = "sample_write",
): Promise<{ status: number; text: string }> {
  const url = new URL(`/api/v1/tools/${tool}`, base);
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

test("03 验收 1: HTTP 身份与权限交集", async () => {
  const f = await fixture();
  {
    const args = { item: { name: "safe" } };
    expect((await post(f, "sample_read", args)).status).toBe(200);
    const hiddenResponse = await post(f, "hidden_read", args);
    const unknownResponse = await post(f, "unknown_read", args);
    expect(hiddenResponse.status).toBe(404);
    expect(unknownResponse.status).toBe(404);
    for (const response of [hiddenResponse, unknownResponse]) {
      const body = await response.json();
      expect(body).toEqual({
        code: "not_found",
        message: "Request failed",
        traceId: expect.stringMatching(/^[a-f0-9]{32}$/),
      });
      expect(body.traceId).toBe(response.headers.get("x-trace-id"));
    }
    expect((await post(f, "sample_read", args, {}, "bad")).status).toBe(401);
    expect((await post(f, "sample_read", args, { "x-actor-token": "invalid" })).status).toBe(401);
    expect((await post(f, "sample_read", args, {}, otherPlatform)).status).toBe(401);
    expect(
      (await post(f, "sample_read", args, { cookie: "__Host-mortise-session=forged" }, "bad"))
        .status,
    ).toBe(401);
    expect(f.calls).toHaveLength(1);
  }
});

test("03 验收 1: 核心允许但集成禁止的工具固定 404 且不调用核心", async () => {
  const f = await fixture();
  f.options.governance.allowedTools = () => [read, write];
  const now = Math.floor(Date.now() / 1000);
  const headers = {
    "x-actor-token": signed(
      claims({ client_id: "two", [TENANT_CLAIM]: "tenant", iat: now, exp: now + 300 }),
    ),
  };
  const args = { item: { name: "safe" } };
  expect((await post(f, read.name, args, headers, otherPlatform)).status).toBe(200);
  f.calls.length = 0;
  for (const tool of [write.name, "unknown_write"]) {
    const response = await post(f, tool, args, headers, otherPlatform);
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({
      code: "not_found",
      message: "Request failed",
      traceId: expect.stringMatching(/^[a-f0-9]{32}$/),
    });
    expect(f.calls).toHaveLength(0);
  }
});

test("03 验收 2: 参数一致及入口拒绝", async () => {
  const f = await fixture();
  {
    const args = { item: { name: "okay" } };
    expect((await post(f, "sample_read", args)).status).toBe(200);
    expect(f.calls[0]?.args).toEqual(args);
    for (const value of [
      null,
      [],
      { item: { name: "" } },
      { item: { name: "safe", extra: marker } },
      { ...args, extra: marker },
    ])
      expect((await post(f, "sample_read", value)).status).toBe(400);
    expect(
      (
        await f.request(`/api/v1/tools/sample_read`, {
          method: "POST",
          headers: { authorization: `Bearer ${platform}`, "content-type": "application/json" },
          body: `{${marker}`,
        })
      ).status,
    ).toBe(400);
    expect((await post(f, "sample_read", args, { "content-type": "text/plain" })).status).toBe(415);
    expect((await post(f, "sample_read", { item: { name: "x".repeat(1024 * 1024) } })).status).toBe(
      413,
    );
    expect(f.calls).toHaveLength(1);
  }
});

test("03 验收 3: HTTP 幂等冲突与安全结果", async () => {
  const seen = new Map<string, string>();
  const f = await fixture(async (call) => {
    if (call.tool === "sample_read") return { kind: "ok", data: { safe: true }, maskedFields: [] };
    const key = call.idempotencyKey ?? "derived";
    const previous = seen.get(key);
    const value = JSON.stringify(call.args);
    if (previous && previous !== value) throw new IdempotencyConflictError();
    if (previous) return { kind: "replayed", data: { safe: true }, firstSeenAt: "2026-01-01" };
    seen.set(key, value);
    return {
      kind: "pending",
      reason: "approval_required",
      approvalId: "a",
      approvalUrl: "https://example.invalid/a",
      expiresAt: "2026-01-01",
    };
  });
  {
    const args = { item: { name: "safe" } };
    expect((await post(f, "sample_write", args, { "idempotency-key": "  key  " })).status).toBe(
      200,
    );
    const replay = await post(f, "sample_write", args, { "idempotency-key": "key" });
    expect(replay.status).toBe(200);
    expect((await replay.json()).kind).toBe("replayed");
    const conflict = await post(
      f,
      "sample_write",
      { item: { name: "other" } },
      { "idempotency-key": "key" },
    );
    expect(conflict.status).toBe(409);
    expect((await conflict.json()).code).toBe("idempotency_conflict");
    expect((await post(f, "sample_write", args, { "idempotency-key": " " })).status).toBe(200);
    expect(f.calls.at(-1)?.idempotencyKey).toBeUndefined();
    for (const bad of ["a,b", "x".repeat(129), "é"])
      expect((await post(f, "sample_write", args, { "idempotency-key": bad })).status).toBe(400);
    expect((await post(f, "sample_read", args, { "idempotency-key": "ignored" })).status).toBe(200);
    expect(f.calls.at(-1)?.idempotencyKey).toBeUndefined();
  }
  const errorFixture = await fixture(async () => ({
    kind: "ok",
    data: { value: 1n },
    maskedFields: [],
  }));
  {
    const response = await post(errorFixture, "sample_write", { item: { name: "safe" } });
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({
      kind: "error",
      message: "工具执行失败",
      traceId: response.headers.get("x-trace-id"),
    });
  }
});

async function mcp(
  f: Awaited<ReturnType<typeof fixture>>,
  tool: string,
  args: unknown,
  extras: Record<string, string> = {},
  bearer = platform,
) {
  const response = await f.request("/mcp", {
    method: "POST",
    headers: {
      authorization: `Bearer ${bearer}`,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...extras,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: tool, arguments: args },
    }),
  });
  const text = await response.text();
  const body = JSON.parse(
    text.startsWith("event:")
      ? text
          .split("\n")
          .find((line) => line.startsWith("data: "))!
          .slice(6)
      : text,
  );
  return { response, body };
}

describe("03 验收 2: 参数一致及入口拒绝", () => {
  test("HTTP/MCP 正反参数同义，核心收到严格解析后的对象", async () => {
    const f = await fixture();
    const good = { item: { name: "😀" } };
    expect(await (await post(f, read.name, good)).json()).toEqual(
      (await mcp(f, read.name, good)).body.result.structuredContent,
    );
    expect(f.calls.map((c) => c.args)).toEqual([good, good]);
    for (const bad of [
      null,
      [],
      { item: { name: "" } },
      { item: { name: "safe", extra: marker } },
      { ...good, extra: marker },
    ]) {
      expect((await post(f, read.name, bad)).status).toBe(400);
      const rejected = (await mcp(f, read.name, bad)).body;
      if (bad === null || Array.isArray(bad)) {
        expect(rejected.error).toEqual({ code: -32602, message: "Protocol error" });
      } else {
        expect(rejected.result).toMatchObject({
          isError: true,
          structuredContent: { kind: "error", message: "参数错误" },
        });
      }
    }
    expect(f.calls).toHaveLength(2);
  });

  test("身份和目录检查先于参数/幂等检查；Host/Origin 和正文真实大小受限", async () => {
    const f = await fixture();
    expect(
      (await post(f, read.name, null, { "idempotency-key": "bad,key" }, "invalid")).status,
    ).toBe(401);
    for (const name of [hidden.name, "unregistered"]) {
      expect(
        (await post(f, name, null, { "content-type": "text/plain", "idempotency-key": "bad,key" }))
          .status,
      ).toBe(404);
    }
    for (const headers of [
      { host: "evil.example" },
      { origin: "http://evil.example" },
      { origin: "null" },
    ] as Record<string, string>[])
      expect((await post(f, read.name, {}, headers)).status).toBe(403);
    expect(f.calls).toHaveLength(0);
  });

  test("真实 Node 入口拒重复敏感头；读工具忽略重复幂等头，写工具空重复也拒绝", async () => {
    const f = await fixture();
    const server = createHttpServer(f.options);
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    try {
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("Expected TCP address");
      f.hosts.push(`127.0.0.1:${address.port}`);
      const base = `http://127.0.0.1:${address.port}`;
      const args = JSON.stringify({ item: { name: "safe" } });
      const headers = ["authorization", `Bearer ${platform}`, "content-type", "application/json"];
      for (const values of [
        ["a", "b"],
        ["", ""],
      ]) {
        expect(
          (
            await raw(
              base,
              [...headers, "Idempotency-Key", values[0], "idempotency-key", values[1]],
              args,
            )
          ).status,
        ).toBe(400);
        expect(
          (
            await raw(
              base,
              [...headers, "Idempotency-Key", values[0], "idempotency-key", values[1]],
              args,
              read.name,
            )
          ).status,
        ).toBe(200);
      }
      for (const [name, value, status] of [
        ["Authorization", `Bearer ${platform}`, 401],
        ["x-actor-token", "invalid", 401],
        ["Origin", "http://trusted.example", 403],
        ["Host", `127.0.0.1:${address.port}`, 403],
      ] as const) {
        const duplicate =
          name === "Authorization" || name === "Host" ? [name, value] : [name, value, name, value];
        const response = await raw(base, [...headers, ...duplicate], args);
        expect(response.status).toBe(status);
        expect(JSON.parse(response.text)).toMatchObject({
          code: status === 401 ? "authentication_failed" : "access_denied",
          message: "Request failed",
          traceId: expect.stringMatching(/^[a-f0-9]{32}$/),
        });
      }
      const malformed = await new Promise<string>((resolve, reject) => {
        const socket = connect(address.port, "127.0.0.1");
        const chunks: Buffer[] = [];
        socket.on("connect", () =>
          socket.write(
            `POST /api/v1/tools/sample_write HTTP/1.1\r\nHost: 127.0.0.1:${address.port}\r\nIdempotency-Key: bad\x01key\r\nContent-Length: 0\r\n\r\n`,
          ),
        );
        socket.on("data", (chunk: Buffer) => chunks.push(chunk));
        socket.on("end", () => resolve(Buffer.concat(chunks).toString()));
        socket.on("error", reject);
      });
      expect(malformed).toMatch(/^HTTP\/1\.1 400 /);
      expect(JSON.parse(malformed.split("\r\n\r\n")[1])).toEqual({
        code: "invalid_request",
        message: "Request failed",
        traceId: expect.stringMatching(/^[a-f0-9]{32}$/),
      });
      expect(f.calls).toHaveLength(2);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

describe("03 验收 3: HTTP 幂等冲突与安全结果", () => {
  test("四种正常结果 200，核心 error/抛异常/不可编码数据 500，与 MCP 安全结果一致", async () => {
    const cycle: Record<string, unknown> = {};
    cycle.self = cycle;
    const results: ToolResult[] = [
      { kind: "ok", data: [null, true, "scalar", 2], maskedFields: ["secret"] },
      { kind: "refusal", reason: "row_denied", rule: "scope" },
      {
        kind: "pending",
        reason: "approval_required",
        approvalId: "a",
        approvalUrl: "https://example.invalid/a",
        expiresAt: "2026-01-01",
      },
      {
        kind: "replayed",
        data: false,
        firstSeenAt: "2026-01-01",
        writes: [{ outboxId: "a", system: "synthetic", status: "failed" }],
      },
      { kind: "error", message: marker, traceId: marker },
      { kind: "ok", data: cycle, maskedFields: [] },
      { kind: "ok", data: NaN, maskedFields: [] },
      {
        kind: "ok",
        data: null,
        maskedFields: [],
        writes: [{ outboxId: "a", system: "synthetic", status: "failed", response: marker }],
      },
    ];
    const trace = "11111111111111111111111111111111";
    const headers = { traceparent: `00-${trace}-2222222222222222-01` };
    for (const [i, result] of results.entries()) {
      const f = await fixture(async () => result);
      const response = await post(f, write.name, { item: { name: "safe" } }, headers);
      expect(response.status).toBe(i < 4 ? 200 : 500);
      const body = await response.json();
      expect(body).toEqual(
        (await mcp(f, write.name, { item: { name: "safe" } }, headers)).body.result
          .structuredContent,
      );
      expect(JSON.stringify(body)).not.toContain(marker);
      if (i >= 4) expect(body).toEqual({ kind: "error", message: "工具执行失败", traceId: trace });
    }
    const f = await fixture(async () => {
      throw new Error(marker);
    });
    const response = await post(f, write.name, { item: { name: "safe" } });
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({
      kind: "error",
      message: "工具执行失败",
      traceId: response.headers.get("x-trace-id"),
    });
  });

  test("幂等头去首尾 HTTP 空白且只在写工具传核心，拒绝内部空格/逗号/控制字符", async () => {
    const f = await fixture();
    const args = { item: { name: "safe" } };
    for (const value of ["", " \t ", " \tkey\t ", "x".repeat(128)]) {
      expect((await post(f, write.name, args, { "idempotency-key": value })).status).toBe(200);
      expect(f.calls.at(-1)?.idempotencyKey).toBe(value.trim() || undefined);
    }
    for (const value of ["a b", "a\tb", "a,b", "é", "\x7f", "x".repeat(129)]) {
      expect((await post(f, write.name, args, { "idempotency-key": value })).status).toBe(400);
      expect((await post(f, read.name, args, { "idempotency-key": value })).status).toBe(200);
      expect(f.calls.at(-1)?.idempotencyKey).toBeUndefined();
    }
  });

  test("日志只记路由模板及固定字段，不含工具猜测、头、正文、异常", async () => {
    const f = await fixture(async () => {
      throw new Error(marker);
    });
    const lines: string[] = [];
    const spy = vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
      lines.push(String(chunk));
      return true;
    });
    try {
      await post(f, marker, { item: { name: marker } });
      await post(
        f,
        write.name,
        { item: { name: "safe" } },
        { "idempotency-key": marker, cookie: marker },
      );
      await post(f, read.name, {}, {}, marker);
      expect(lines.join("")).not.toContain(marker);
      for (const line of lines) {
        const entry = JSON.parse(line);
        expect(entry.route).toBe("/api/v1/tools/{tool}");
        expect(
          Object.keys(entry).every((key) =>
            [
              "time",
              "method",
              "route",
              "status",
              "durationMs",
              "traceId",
              "integrationId",
              "resultKind",
            ].includes(key),
          ),
        ).toBe(true);
      }
      expect(lines).toHaveLength(3);
    } finally {
      spy.mockRestore();
    }
  });
});

describe("03 验收 1: HTTP 身份与权限交集", () => {
  test("两入口拒绝跨租户/跨集成/坏签名/过期令牌，Cookie 不能提供身份", async () => {
    const f = await fixture();
    const now = Math.floor(Date.now() / 1000);
    const actor = (overrides = {}) =>
      signed(
        claims({
          client_id: "one",
          [TENANT_CLAIM]: "tenant",
          iat: now,
          exp: now + 300,
          ...overrides,
        }),
      );
    const good = { item: { name: "safe" } };
    for (const token of [
      actor({ [TENANT_CLAIM]: "foreign" }),
      actor({ client_id: "two" }),
      actor({ exp: now - 1, iat: now - 100 }),
      "bad.signature.token",
    ]) {
      const h = await post(f, read.name, good, { "x-actor-token": token });
      const m = await mcp(f, read.name, good, { "x-actor-token": token });
      expect([401, 403]).toContain(h.status);
      expect(m.response.status).toBe(h.status);
    }
    expect((await post(f, read.name, good, { "x-actor-token": actor() })).status).toBe(200);
    expect((await mcp(f, read.name, good, { "x-actor-token": actor() })).response.status).toBe(200);
    // Integration two has no service account and exposes only read.
    const two = { "x-actor-token": actor({ client_id: "two" }) };
    expect((await post(f, write.name, good, two, otherPlatform)).status).toBe(404);
    expect((await mcp(f, write.name, good, two, otherPlatform)).body.error).toBeDefined();
    for (const path of ["/api/v1/tools/sample_read", "/api/v1/approvals/a", "/mcp"]) {
      expect(
        (
          await f.request(path, {
            method: path.includes("approvals") ? "GET" : "POST",
            headers: {
              cookie: "__Host-mortise-session=forged",
              "content-type": "application/json",
            },
            body: path.includes("approvals") ? undefined : "{}",
          })
        ).status,
      ).toBe(401);
    }
    expect(f.calls).toHaveLength(2);
  });
});

describe("03 验收 2: 参数一致及入口拒绝", () => {
  test("Fetch 边界拒绝的响应与日志共用追踪标识", async () => {
    const f = await fixture();
    const lines: string[] = [];
    const spy = vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
      lines.push(String(chunk));
      return true;
    });
    try {
      for (const headers of [
        { host: "evil.example" },
        { origin: "null" },
        { "x-actor-token": "x".repeat(8193) },
      ] as Record<string, string>[]) {
        const response = await post(f, read.name, {}, headers);
        const body = await response.json();
        expect([401, 403]).toContain(response.status);
        expect(body.traceId).toBe(response.headers.get("x-trace-id"));
        expect(JSON.parse(lines.at(-1)!).traceId).toBe(body.traceId);
      }
    } finally {
      spy.mockRestore();
    }
  });
});
