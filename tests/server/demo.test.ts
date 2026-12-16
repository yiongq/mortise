import { expect, test } from "vitest";
import { createDemoConnector } from "../../packages/connectors/src/demo.js";
import type { ToolCall, Tx } from "../../packages/core/src/types.js";
import { compileToolInput } from "../../packages/server/src/tool-schema.js";
import { createRuntimeSystems } from "../../packages/server/src/systems.js";

const principal = {
  tenantId: "synthetic-tenant",
  userId: "actor:synthetic-user",
  role: "requester",
  via: "synthetic-integration",
};

test("02 验收 17: 演示系统只在显式启用后注册，schema 全部严格可导出", () => {
  const original = process.env.NODE_ENV;
  process.env.NODE_ENV = "test";
  try {
    expect(createRuntimeSystems({ demoEnabled: false })).toEqual([]);
  } finally {
    if (original === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = original;
  }
  const [binding] = createRuntimeSystems({ demoEnabled: true });
  expect(binding?.connector.system).toBe("demo");
  expect(binding?.connector.tools().map((tool) => tool.name)).toEqual(["demo_read", "demo_write"]);
  for (const tool of binding!.connector.tools()) {
    const compiled = compileToolInput(tool.input);
    expect(compiled.jsonSchema).toMatchObject({ type: "object", additionalProperties: false });
    expect(() => compiled.parse({ id: "row", unknown: "secret" })).toThrow("参数错误");
  }
  expect(binding?.rbac.roles.requester?.approval).toEqual(["demo_write"]);
  expect(binding?.rbac.roles.reviewer?.approver).toBe(true);
  expect(binding?.rbac.roles.readOnly?.tools).toEqual(["demo_read"]);
  expect(binding?.rbac.roles.requester?.mask).toContain("secret");
});

test("02 验收 17: 演示写入在核心事务接口内绑定租户和主体并入队", async () => {
  const connector = createDemoConnector();
  const sql: Array<{ text: string; params: readonly unknown[] }> = [];
  const queued: unknown[] = [];
  const tx: Tx = {
    tenantId: principal.tenantId,
    readOnly: false,
    async query(text, params) {
      sql.push({ text, params });
      return {
        rows: [
          {
            id: "row-1",
            owner: principal.userId,
            value: "synthetic-value",
            secret: "synthetic-demo-secret",
          },
        ] as never,
        rowCount: 1,
      };
    },
    async enqueue(message) {
      queued.push(message);
      return { outboxId: "synthetic-outbox" };
    },
  };
  const call: ToolCall = {
    tool: "demo_write",
    args: { id: "row-1", value: "synthetic-value" },
    traceId: "trace",
  };
  const result = await connector.execute(call, principal, tx);
  expect(sql[0]?.params).toEqual([
    principal.tenantId,
    "row-1",
    principal.userId,
    "synthetic-value",
    "synthetic-demo-secret",
  ]);
  expect(queued).toEqual([{ system: "demo", operation: "demo_written", payload: { id: "row-1" } }]);
  expect(result.data).toMatchObject({ owner: principal.userId });
  expect(
    await connector.deliver!(
      {
        outboxId: "synthetic-outbox",
        tenantId: principal.tenantId,
        system: "demo",
        operation: "demo_written",
        payload: { id: "row-1" },
        idempotencyKey: "synthetic-key",
        attempt: 1,
      },
      { deadline: new Date(), signal: new AbortController().signal },
    ),
  ).toEqual({
    kind: "delivered",
    response: { synthetic: true, outboxId: "synthetic-outbox" },
  });
});

test("fix-rbac-rows 验收 5: 演示系统的配置照常加载", () => {
  expect(() => createRuntimeSystems({ demoEnabled: true })).not.toThrow();
});

test("interactive-demo 验收 14: 自动演示报告只接受核实过的字段", async () => {
  const { renderReport } = await import(
    new URL("../../packages/server/demo/report.mjs", import.meta.url).href
  );
  const input = {
    id: "demo-1797402676158",
    first: "ok",
    retry: "replayed",
    rows: 1,
    verifiedThrough: "12345678901234567",
  };
  const html = renderReport(input);
  expect(
    renderReport({
      ...input,
      raw: { data: "<script>private-response</script>" },
      owner: "private-user",
      secret: "private-secret",
      hash: "private-hash",
      path: "/private/example",
      args: { value: "private-value" },
      event: "private-audit",
    }),
  ).toBe(html);
  for (const text of [input.id, "ok", "replayed", input.verifiedThrough, "自动演示"])
    expect(html).toContain(text);
  expect(html).not.toMatch(
    /<(?:script|form|iframe)\b|\son\w+=|@import\b|url\s*\(|\s(?:src|href)\s*=/i,
  );
  for (const [field, values] of Object.entries({
    id: ["WO-1001", "demo-", "demo-123<script>", [input.id]],
    first: ["replayed", "pending", ["ok"]],
    retry: ["ok", "failed", ["replayed"]],
    rows: [0, 2, "1", true],
    verifiedThrough: [0, 1, "0", "-1", "1.5", "1e3", "42<script>", ["42"]],
  })) {
    for (const value of [undefined, ...values]) {
      expect(() => renderReport({ ...input, [field]: value }), field).toThrow();
    }
  }
});
