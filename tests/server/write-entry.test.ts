import { createHash } from "node:crypto";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { Client as LegacyClient } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport as LegacyTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { expect, test } from "vitest";
import { z } from "zod";
import {
  IdempotencyConflictError,
  type ApprovalDesk,
  type ApprovalView,
  type Connector,
  type Governance,
  type Principal,
  type ToolCall,
  type ToolResult,
  type ToolSpec,
} from "../../packages/core/src/index.js";
import type { LoadedRequestConfig } from "../../packages/server/src/config.js";
import { createHttpApp, createHttpServer } from "../../packages/server/src/http.js";
import {
  MCP_TOOL_RESULT_SCHEMA,
  TOOL_RESULT_SCHEMA,
} from "../../packages/server/src/tool-results.js";
import { compileToolInput } from "../../packages/server/src/tool-schema.js";

const credential = "synthetic-platform-credential-for-local-test";
const STATUS = "mortise_approval_status";
const KEY_NOTE =
  "idempotency_key（可选）：防重值，24 小时内有效。同一次请求重试时填同一个值；要再提交一条新的请求时换一个新值，比如新的 UUID。";

const W: ToolSpec = {
  name: "w",
  description: "写一条",
  input: z.strictObject({ note: z.string() }),
  output: z.unknown(),
  effect: "write",
};
const R: ToolSpec = {
  name: "r",
  description: "查一下",
  input: z.strictObject({ q: z.string().optional() }),
  output: z.unknown(),
  effect: "read",
};

type Options = {
  tools?: ToolSpec[];
  invoke?: (call: ToolCall) => Promise<ToolResult>;
  getApproval?: (principal: Principal, id: string) => Promise<ApprovalView | null>;
  now?: () => Date;
};

function parts(opts: Options = {}) {
  const tools = opts.tools ?? [W, R];
  const hosts: string[] = [];
  const connector: Connector = {
    system: "synthetic",
    tools: () => tools,
    execute: async () => ({ data: {} }),
  };
  const config: LoadedRequestConfig = {
    integrations: [
      {
        id: "synthetic-integration",
        credentialSha256: createHash("sha256").update(credential).digest("hex"),
        tenantIds: ["tenant-1"],
        tools: tools.map((tool) => tool.name),
        issuers: [],
        serviceAccount: { tenantId: "tenant-1", userId: "service-user", role: "reader" },
      },
    ],
    issuers: [],
    allowedHosts: hosts,
    allowedOrigins: [],
    approvalBaseUrl: "http://localhost/approvals",
  };
  const calls: { principal: Principal; call: ToolCall }[] = [];
  const gets: { principal: Principal; id: string }[] = [];
  const others: string[] = [];
  const governance: Governance = {
    allowedTools: () => tools,
    invoke: async (_connector, principal, call) => {
      calls.push({ principal, call });
      return opts.invoke?.(call) ?? { kind: "ok", data: { safe: true }, maskedFields: [] };
    },
  };
  const approvals: ApprovalDesk = {
    getApproval: async (principal, id) => {
      gets.push({ principal, id });
      return opts.getApproval?.(principal, id) ?? null;
    },
    listPending: async () => {
      others.push("listPending");
      return [];
    },
    decide: async () => {
      others.push("decide");
      return { kind: "refusal", reason: "not_approver" };
    },
  };
  const options = {
    config,
    connectors: [connector],
    governance,
    approvals,
    ready: async () => true,
    ...(opts.now ? { now: opts.now } : {}),
  };
  return { options, hosts, calls, gets, others };
}

type McpResult = {
  isError?: boolean;
  structuredContent?: Record<string, unknown>;
  content: { type: string; text?: string }[];
};

async function withServer(
  opts: Options,
  body: (f: {
    base: string;
    client: Client;
    call: (name: string, args: unknown) => Promise<McpResult>;
    calls: { principal: Principal; call: ToolCall }[];
    gets: { principal: Principal; id: string }[];
    others: string[];
  }) => Promise<void>,
) {
  const p = parts(opts);
  const server = createHttpServer(p.options);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected TCP address");
  const base = `http://127.0.0.1:${address.port}`;
  p.hosts.push(`127.0.0.1:${address.port}`);
  const client = new Client(
    { name: "synthetic-test", version: "1" },
    { capabilities: {}, versionNegotiation: { mode: { pin: "2026-07-28" } } },
  );
  try {
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
        requestInit: { headers: { authorization: `Bearer ${credential}` } },
      }),
    );
    const call = async (name: string, args: unknown) => {
      const result = (await client.callTool({
        name,
        arguments: args as Record<string, unknown>,
      })) as McpResult;
      // 对所有验收都一样：文本就是结构化结果的 JSON。
      expect(result.content[0]!.text).toBe(JSON.stringify(result.structuredContent));
      return result;
    };
    await body({ base, client, call, calls: p.calls, gets: p.gets, others: p.others });
  } finally {
    await client.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

function expectError(result: McpResult, message: string, code?: string): string {
  expect(result.isError).toBe(true);
  const content = result.structuredContent!;
  expect(typeof content.traceId).toBe("string");
  expect(content.traceId).not.toBe("");
  expect(content).toEqual({
    kind: "error",
    message,
    traceId: content.traceId,
    ...(code === undefined ? {} : { code }),
  });
  return content.traceId as string;
}

test("write-entry 验收 1: 工具列表里的防重值和内置工具", async () => {
  await withServer({}, async ({ client }) => {
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name)).toEqual(["w", "r", STATUS]);
    const [w, r, status] = tools as [(typeof tools)[0], (typeof tools)[0], (typeof tools)[0]];

    // 除了 properties 多一项，其余（required、additionalProperties 等）和原来的格式一样。
    const base = compileToolInput(W.input).jsonSchema as { properties: Record<string, unknown> };
    expect(Object.keys(base.properties)).toEqual(["note"]);
    expect(w.inputSchema).toEqual({
      ...base,
      properties: {
        ...base.properties,
        idempotency_key: {
          type: "string",
          minLength: 1,
          maxLength: 128,
          pattern: "^[\\x21-\\x2b\\x2d-\\x7e]+$",
        },
      },
    });
    expect(w.inputSchema.required).toEqual(["note"]);
    expect(w.description).toBe(`写一条\n${KEY_NOTE}`);

    expect(r.description).toBe("查一下");
    expect(r.inputSchema).toEqual(compileToolInput(R.input).jsonSchema);
    expect(JSON.stringify(r.inputSchema)).not.toContain("idempotency_key");

    for (const tool of tools) expect(tool.outputSchema).toEqual(MCP_TOOL_RESULT_SCHEMA);
    type Variant = { properties: Record<string, unknown> & { kind: { const: string } } };
    const mcp = MCP_TOOL_RESULT_SCHEMA.oneOf as Variant[];
    const http = TOOL_RESULT_SCHEMA.oneOf as Variant[];
    expect(mcp).toHaveLength(5);
    for (const [index, variant] of mcp.entries()) {
      if (variant.properties.kind.const === "error") {
        // 只多一个可选的 code，其余（message 的取值、required）和 HTTP 的那一种一样。
        expect(variant).toEqual({
          ...http[index],
          properties: { ...http[index]!.properties, code: { const: "idempotency_conflict" } },
        });
        expect(Object.keys(variant.properties).sort()).toEqual([
          "code",
          "kind",
          "message",
          "traceId",
        ]);
        expect((variant as unknown as { required: string[] }).required).not.toContain("code");
      } else expect(variant).toEqual(http[index]);
    }

    expect(status.description).toBe(
      "查一张审批单的状态。只读，不会执行任何写入。写工具返回 pending 时给的 approvalId 填在这里。状态是 approved 且 consumed 为 false 时，由提交这条请求的人本人（不是审批人）用原来的参数和原来的 idempotency_key 再调一次那个写工具，才会执行；再调时如果得到 idempotency_conflict，换一个新的 idempotency_key 重新提交。状态是 expired 或 denied 时，要重新提交。",
    );
    expect(status.inputSchema).toEqual({
      type: "object",
      properties: { approval_id: { type: "string", minLength: 1, maxLength: 64 } },
      required: ["approval_id"],
      additionalProperties: false,
    });
  });
});

test("write-entry 验收 2: 防重值传给核心，不进参数", async () => {
  await withServer({}, async ({ call, calls }) => {
    const result = await call("w", { note: "a", idempotency_key: "k-1" });
    expect(result.structuredContent).toMatchObject({ kind: "ok" });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.call.args).toEqual({ note: "a" });
    expect(calls[0]!.call.idempotencyKey).toBe("k-1");
  });
});

test("write-entry 验收 3: 不带防重值时照旧", async () => {
  await withServer({}, async ({ call, calls }) => {
    await call("w", { note: "a" });
    expect(calls).toHaveLength(1);
    expect(Object.hasOwn(calls[0]!.call, "idempotencyKey")).toBe(false);
    expect(calls[0]!.call.args).toEqual({ note: "a" });
  });
});

test("write-entry 验收 4: 防重值格式不对按参数错误拒绝", async () => {
  await withServer({}, async ({ call, calls }) => {
    for (const key of ["k,1", "k 1", "", "a".repeat(129), "键", 1, null]) {
      const result = await call("w", { note: "a", idempotency_key: key });
      expectError(result, "参数错误");
      expect(result.content[0]!.text).not.toContain("note");
    }
    expect(calls).toHaveLength(0);
    for (const key of ["a".repeat(128), "!~", "a+b/c=", "-"]) {
      await call("w", { note: "a", idempotency_key: key });
      expect(calls.at(-1)!.call.idempotencyKey).toBe(key);
    }
    expect(calls).toHaveLength(4);
  });
});

test("write-entry 验收 5: 其余参数照旧校验", async () => {
  await withServer({}, async ({ call, calls }) => {
    expectError(await call("w", { note: 1, idempotency_key: "k-1" }), "参数错误");
    expect(calls).toHaveLength(0);
  });
});

test("write-entry 验收 6: 防重冲突能认出来", async () => {
  let failure: Error = new IdempotencyConflictError();
  await withServer(
    {
      invoke: async () => {
        throw failure;
      },
    },
    async ({ base, call, calls }) => {
      const args = { note: "a", idempotency_key: "k-1" };
      const modern = await call("w", args);
      expect(expectError(modern, "工具执行失败", "idempotency_conflict")).toBe(
        calls[0]!.call.traceId,
      );

      const legacy = new LegacyClient({ name: "synthetic-legacy", version: "1" }, {});
      try {
        await legacy.connect(
          new LegacyTransport(new URL(`${base}/mcp`), {
            requestInit: { headers: { authorization: `Bearer ${credential}` } },
          }),
        );
        // 旧客户端只有先列过工具，才会照 outputSchema 校验结构化结果。
        expect((await legacy.listTools()).tools.map((tool) => tool.name)).toContain("w");
        const old = (await legacy.callTool({ name: "w", arguments: args })) as McpResult;
        expectError(old, "工具执行失败", "idempotency_conflict");
        expect(old.content[0]!.text).toBe(JSON.stringify(old.structuredContent));
      } finally {
        await legacy.close();
      }

      failure = new Error("SENTINEL-internal");
      const other = await call("w", args);
      expectError(other, "工具执行失败");
      expect(Object.hasOwn(other.structuredContent!, "code")).toBe(false);
      expect(JSON.stringify(other)).not.toContain("SENTINEL");
    },
  );
});

test("write-entry 验收 7: 读工具不收防重值", async () => {
  await withServer({}, async ({ call, calls }) => {
    expectError(await call("r", { q: "x", idempotency_key: "k-1" }), "参数错误");
    expect(calls).toHaveLength(0);
    await call("r", { q: "x" });
    expect(calls).toHaveLength(1);
  });
});

test("write-entry 验收 9: 保留的名字被占时起不来", () => {
  const message = (tools: ToolSpec[]): string => {
    try {
      createHttpApp(parts({ tools }).options);
    } catch (error) {
      return (error as Error).message;
    }
    return "";
  };
  expect(message([W, { ...R, name: STATUS }])).toBe(`reserved_name ${STATUS}`);
  const keyed = z.strictObject({ note: z.string(), idempotency_key: z.string().optional() });
  expect(message([W, { ...W, name: "w2", input: keyed }])).toBe("reserved_name w2");
  expect(message([W, { ...R, input: keyed }])).toBe("");
  const nested = z.strictObject({ inner: z.strictObject({ idempotency_key: z.string() }) });
  expect(message([{ ...W, name: "w3", input: nested }])).toBe("");
});

const approval = (patch: Partial<ApprovalView> = {}): ApprovalView => ({
  id: "0b0d1a52-6f0e-4d5b-9d53-3f1f6f1c2a10",
  system: "synthetic",
  createdAt: "2031-01-05T00:00:00.000Z",
  status: "approved",
  tool: "w",
  expiresAt: "2031-01-06T00:00:00.000Z",
  decidedAt: "2031-01-05T01:00:00.000Z",
  consumedAt: "2031-01-05T02:00:00.000Z",
  args: { note: "SENTINEL-arg" },
  initiatorId: "SENTINEL-user",
  approverId: "SENTINEL-boss",
  ...patch,
});
const without = (view: ApprovalView, ...keys: (keyof ApprovalView)[]): ApprovalView => {
  const copy: Partial<ApprovalView> = { ...view };
  for (const key of keys) delete copy[key];
  return copy as ApprovalView;
};

test("write-entry 验收 10: 查到审批单的状态", async () => {
  let view = approval();
  await withServer(
    { getApproval: async () => view, now: () => new Date("2031-01-05T03:00:00.000Z") },
    async ({ call, gets }) => {
      const ask = async (next: ApprovalView) => {
        view = next;
        const result = await call(STATUS, { approval_id: "id-1" });
        expect(result.isError).not.toBe(true);
        expect(JSON.stringify(result)).not.toContain("SENTINEL");
        expect(result.structuredContent).toMatchObject({ kind: "ok", maskedFields: [] });
        return result.structuredContent!.data as Record<string, unknown>;
      };
      const full = await call(STATUS, { approval_id: "id-1" });
      expect(full.structuredContent).toEqual({
        kind: "ok",
        data: {
          status: "approved",
          tool: "w",
          expiresAt: "2031-01-06T00:00:00.000Z",
          decidedAt: "2031-01-05T01:00:00.000Z",
          consumed: true,
        },
        maskedFields: [],
      });
      expect(JSON.stringify(full)).not.toContain("SENTINEL");
      expect(gets).toHaveLength(1);

      expect(
        await ask(without(approval({ status: "pending" }), "decidedAt", "consumedAt")),
      ).toEqual({
        status: "pending",
        tool: "w",
        expiresAt: "2031-01-06T00:00:00.000Z",
        consumed: false,
      });

      const open = without(approval(), "consumedAt");
      expect(await ask(open)).toMatchObject({ status: "approved", consumed: false });
      for (const expiresAt of ["2031-01-05T03:00:00.000Z", "2031-01-05T02:59:59.999Z"])
        expect(await ask({ ...open, expiresAt })).toMatchObject({
          status: "expired",
          consumed: false,
          expiresAt,
        });
      expect(await ask(approval({ expiresAt: "2031-01-01T00:00:00.000Z" }))).toMatchObject({
        status: "approved",
        consumed: true,
      });
      expect(await ask(approval({ status: "denied" }))).toMatchObject({
        status: "denied",
        consumed: true,
      });
      for (const status of ["pending", "denied", "expired"] as const)
        expect(
          await ask(
            without(approval({ status, expiresAt: "2031-01-01T00:00:00.000Z" }), "consumedAt"),
          ),
        ).toMatchObject({ status, consumed: false });
    },
  );
});

test("write-entry 验收 11: 查不到和参数错", async () => {
  let fail = false;
  await withServer(
    {
      getApproval: async () => {
        if (fail) throw new Error("SENTINEL-internal");
        return null;
      },
    },
    async ({ call, gets, calls }) => {
      const missing = await call(STATUS, { approval_id: "nope" });
      expect(missing.isError).not.toBe(true);
      expect(missing.structuredContent).toEqual({
        kind: "ok",
        data: { status: "not_found" },
        maskedFields: [],
      });
      expect(gets).toHaveLength(1);
      for (const args of [
        {},
        { approval_id: "" },
        { approval_id: 1 },
        { approval_id: "x", extra: 1 },
        { approval_id: "a".repeat(65) },
      ])
        expectError(await call(STATUS, args), "参数错误");
      expect(gets).toHaveLength(1);
      await call(STATUS, { approval_id: "a".repeat(64) });
      expect(gets).toHaveLength(2);

      fail = true;
      const failed = await call(STATUS, { approval_id: "nope" });
      expectError(failed, "工具执行失败");
      expect(JSON.stringify(failed)).not.toContain("SENTINEL");
      expect(calls).toHaveLength(0);
    },
  );
});

test("write-entry 验收 12: 查状态只调查询", async () => {
  await withServer({}, async ({ call, calls, gets, others }) => {
    await call(STATUS, { approval_id: " id-9 " });
    expect(calls).toHaveLength(0);
    expect(gets).toHaveLength(1);
    expect(others).toEqual([]);
    expect(gets[0]!.id).toBe(" id-9 ");
    await call("w", { note: "a" });
    expect(gets[0]!.principal).toEqual(calls[0]!.principal);
    expect(gets).toHaveLength(1);
  });
});

test("write-entry 验收 8: HTTP 接口和文档不变", async () => {
  const p = parts();
  p.hosts.push("example.test");
  const app = createHttpApp(p.options);
  const headers = { host: "example.test", authorization: `Bearer ${credential}` };
  const post = (body: unknown, extra: Record<string, string> = {}) =>
    app.request("https://example.test/api/v1/tools/w", {
      method: "POST",
      headers: { ...headers, "content-type": "application/json", ...extra },
      body: JSON.stringify(body),
    });
  const rejected = await post({ note: "a", idempotency_key: "k-1" });
  expect(rejected.status).toBe(400);
  expect((await rejected.json()).code).toBe("invalid_request");
  expect(p.calls).toHaveLength(0);
  expect((await post({ note: "a" }, { "idempotency-key": "k-1" })).status).toBe(200);
  expect(p.calls[0]!.call.idempotencyKey).toBe("k-1");
  expect(p.calls[0]!.call.args).toEqual({ note: "a" });

  for (const path of ["/api/openapi-3.1.json", "/api/openapi-3.0.json"]) {
    const response = await app.request(`https://example.test${path}`, { headers });
    expect(response.status).toBe(200);
    const text = await response.text();
    for (const word of ["idempotency_key", STATUS]) expect(text).not.toContain(word);
    // 文档里 HTTP 的 409 响应一直有 idempotency_conflict 这个词；要守的是结果格式里没有多出它。
    const schemas = JSON.parse(text).components.schemas;
    expect(JSON.stringify(schemas)).not.toContain("idempotency_conflict");
    const error = schemas.ToolResultError;
    expect(Object.keys(error.properties).sort()).toEqual(["kind", "message", "traceId"]);
  }
});
