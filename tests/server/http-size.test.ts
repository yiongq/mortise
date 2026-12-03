import { request as nodeRequest } from "node:http";
import { connect } from "node:net";
import type { ApprovalDesk, Governance } from "../../packages/core/src/index.js";
import { expect, test, vi } from "vitest";
import type { LoadedRequestConfig } from "../../packages/server/src/config.js";
import { createHttpServer } from "../../packages/server/src/http.js";

async function fixture() {
  const hosts: string[] = [];
  const config: LoadedRequestConfig = {
    integrations: [],
    issuers: [],
    allowedHosts: hosts,
    allowedOrigins: [],
    approvalBaseUrl: "http://localhost/approvals",
  };
  const governance: Governance = {
    allowedTools: () => [],
    invoke: async () => ({ kind: "error", message: "unused", traceId: "unused" }),
  };
  const approvals: ApprovalDesk = {
    getApproval: async () => null,
    listPending: async () => [],
    decide: async () => ({ kind: "refusal", reason: "not_found" }),
  };
  const server = createHttpServer({ config, connectors: [], governance, approvals });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected TCP address");
  hosts.push(`127.0.0.1:${address.port}`);
  return {
    port: address.port,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

function requestWithBody(
  port: number,
  method: "GET" | "HEAD",
  bytes: number,
): Promise<{
  status: number;
  headers: Record<string, string | string[] | undefined>;
  text: string;
}> {
  return new Promise((resolve, reject) => {
    const req = nodeRequest(
      {
        hostname: "127.0.0.1",
        port,
        path: "/health/live",
        method,
        headers: { "content-length": String(bytes) },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () =>
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            text: Buffer.concat(chunks).toString(),
          }),
        );
      },
    );
    req.on("error", reject);
    req.end(Buffer.alloc(bytes, 120));
  });
}

function expectParserSecurityHeaders(response: string) {
  const headers = Object.fromEntries(
    response
      .split("\r\n\r\n", 1)[0]
      .split("\r\n")
      .slice(1)
      .map((line) => {
        const colon = line.indexOf(":");
        return [line.slice(0, colon).toLowerCase(), line.slice(colon + 1).trim()];
      }),
  );
  expect(headers).toMatchObject({
    "content-security-policy":
      "default-src 'none'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'; style-src 'self'",
    "cache-control": "no-store",
    "referrer-policy": "same-origin",
    "x-content-type-options": "nosniff",
  });
}

test("02 验收 4: GET 和 HEAD 实际请求体超过 1MiB 必须在 Hono 前拒绝", async () => {
  const f = await fixture();
  const lines: string[] = [];
  const spy = vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
    lines.push(String(chunk));
    return true;
  });
  try {
    for (const method of ["GET", "HEAD"] as const) {
      const response = await requestWithBody(f.port, method, 1024 * 1024 + 1);
      expect(response.status, method).toBe(413);
      const traceId = response.headers["x-trace-id"];
      expect(traceId).toMatch(/^[0-9a-f]{32}$/);
      expect(lines.join(""), method).toContain(`"traceId":"${traceId}"`);
      expect(response.text).not.toContain("x".repeat(64));
    }
  } finally {
    spy.mockRestore();
    await f.close();
  }
});

test("02 验收 4: GET 限内请求正常处理，chunked 超限同样拒绝", async () => {
  const f = await fixture();
  try {
    expect((await requestWithBody(f.port, "GET", 1024 * 1024)).status).toBe(200);
    const chunked = await new Promise<number>((resolve, reject) => {
      const req = nodeRequest(
        {
          hostname: "127.0.0.1",
          port: f.port,
          path: "/health/live",
          method: "GET",
          headers: { "transfer-encoding": "chunked" },
        },
        (res) => {
          res.resume();
          res.on("end", () => resolve(res.statusCode ?? 0));
        },
      );
      req.on("error", reject);
      req.write(Buffer.alloc(1024 * 1024, 120));
      req.end(Buffer.from("x"));
    });
    expect(chunked).toBe(413);
  } finally {
    await f.close();
  }
});

test("02 验收 4: Node 解析头超过 16KiB 返回 431 且不回显", async () => {
  const f = await fixture();
  const lines: string[] = [];
  const spy = vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
    lines.push(String(chunk));
    return true;
  });
  try {
    const text = await new Promise<string>((resolve, reject) => {
      const socket = connect(f.port, "127.0.0.1");
      const chunks: Buffer[] = [];
      socket.on("connect", () =>
        socket.write(
          `GET /login HTTP/1.1\r\nHost: 127.0.0.1:${f.port}\r\nX-Synthetic: synthetic-overflow-marker${"x".repeat(17 * 1024)}\r\n\r\n`,
        ),
      );
      socket.on("data", (chunk: Buffer) => chunks.push(chunk));
      socket.on("end", () => resolve(Buffer.concat(chunks).toString()));
      socket.on("error", reject);
    });
    expect(text).toMatch(/^HTTP\/1\.1 431 /);
    expectParserSecurityHeaders(text);
    const traceId = /X-Trace-Id: ([0-9a-f]{32})/i.exec(text)?.[1];
    expect(traceId).toBeDefined();
    expect(lines.join("")).toContain('"status":431');
    expect(lines.join("")).toContain(`"traceId":"${traceId}"`);
    expect(text + lines.join("")).not.toContain("synthetic-overflow-marker");
  } finally {
    spy.mockRestore();
    await f.close();
  }
});

test("02 验收 11: Node 解析畸形头返回固定 400 和可关联追踪", async () => {
  const f = await fixture();
  const lines: string[] = [];
  const spy = vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
    lines.push(String(chunk));
    return true;
  });
  try {
    const text = await new Promise<string>((resolve, reject) => {
      const socket = connect(f.port, "127.0.0.1");
      const chunks: Buffer[] = [];
      socket.on("connect", () =>
        socket.write(
          `GET /health/live HTTP/1.1\r\nHost: 127.0.0.1:${f.port}\r\nmalformed-header-marker\r\n\r\n`,
        ),
      );
      socket.on("data", (chunk: Buffer) => chunks.push(chunk));
      socket.on("end", () => resolve(Buffer.concat(chunks).toString()));
      socket.on("error", reject);
    });
    expect(text).toMatch(/^HTTP\/1\.1 400 /);
    expectParserSecurityHeaders(text);
    const traceId = /X-Trace-Id: ([0-9a-f]{32})/i.exec(text)?.[1];
    expect(traceId).toBeDefined();
    expect(lines.join("")).toContain(`"traceId":"${traceId}"`);
    expect(text + lines.join("")).not.toContain("malformed-header-marker");
  } finally {
    spy.mockRestore();
    await f.close();
  }
});
