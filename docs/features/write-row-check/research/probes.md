# write-row-check · 探针和评审用的测试源码

跑法：把一段代码存成文中写的测试文件路径，跑 `pnpm exec vitest run --project unit <文件> --silent=false`，跑完删掉；tests/ 下不留。

## 起草时的探针 P1 到 P5（存成 tests/connectors/zz-probe.test.ts）

```ts
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createFeishuConnector } from "../../packages/connectors/src/feishu.js";
import { createGovernance } from "../../packages/core/src/governance.js";
import { loadRbacConfig } from "../../packages/core/src/rbac.js";
import type { Principal, ToolResult } from "../../packages/core/src/types.js";
import { createTestDatabase } from "../../packages/core/test/pglite.js";
import { createRuntimeSystems, loadSystemsConfig } from "../../packages/server/src/systems.js";
import { now, signer } from "../core/approvals-fixture.js";
import { createFakeFeishu, createOk, searchOk, SECRET } from "../support/fake-feishu.js";

const settings = {
  appId: "cli_a1b2c3d4e5f6",
  tenantId: "t1",
  tables: [
    {
      name: "downtime",
      appToken: "bascnAAAA1111",
      tableId: "tblAAAA1111",
      fields: [
        { name: "asset_id", column: "设备编号", type: "text", filterable: true },
        { name: "minutes", column: "停机分钟", type: "number", filterable: true },
        { name: "reason", column: "原因", type: "select", options: ["设备故障", "换型", "待料"] },
        { name: "started_at", column: "开始时间", type: "date", filterable: true },
      ],
    },
    {
      name: "work_orders",
      appToken: "bascnBBBB2222",
      tableId: "tblBBBB2222",
      writable: true,
      fields: [
        { name: "asset_id", column: "设备编号", type: "text", required: true },
        { name: "summary", column: "工单内容", type: "text", required: true },
        { name: "due", column: "计划日期", type: "date" },
      ],
    },
  ],
};
const who = (userId: string, role: string): Principal => ({
  tenantId: "t1",
  userId,
  role,
  via: "test",
});
const creates = (feishu: ReturnType<typeof createFakeFeishu>) =>
  feishu.calls().filter((request) => request.url.includes("/records?client_token="));

let db: Awaited<ReturnType<typeof createTestDatabase>>;
beforeAll(async () => {
  db = await createTestDatabase();
});
afterAll(async () => {
  await db?.close();
});

function governed(roles: Record<string, unknown>) {
  const feishu = createFakeFeishu();
  const connector = createFeishuConnector({
    settings,
    env: { FEISHU_APP_SECRET: SECRET },
    fetch: feishu.fetch,
  });
  const app = createGovernance({
    pool: db.pool,
    systems: [{ connector, rbac: loadRbacConfig({ roles }) }],
    signer,
    approvalBaseUrl: "/approvals",
    approvalTtlMs: 60_000,
    now: () => now,
  });
  return { feishu, connector, app };
}


const order = (asset: string, key: string) => ({
  tool: "feishu_work_orders_create",
  args: { asset_id: asset, summary: "probe" },
  idempotencyKey: key,
  traceId: "probe",
});
describe("PROBE", () => {
  test("P1 无审批：别人车间的单", async () => {
    const { feishu, connector, app } = governed({
      a: { tools: ["feishu_work_orders_create"], rows: [{ field: "asset_id", equals: "BG-01" }] },
    });
    feishu.onApi(() => createOk("recX", "L1"));
    const bad = await app.invoke(connector, who("u1", "a"), order("DA-02", "k1"));
    console.log("P1 bad", JSON.stringify(bad), "creates", creates(feishu).length);
    const good = await app.invoke(connector, who("u1", "a"), order("BG-01", "k2"));
    console.log("P1 good", JSON.stringify(good).slice(0, 200), "creates", creates(feishu).length);
  });
  test("P2 有审批：别人车间的单", async () => {
    const { feishu, connector, app } = governed({
      a: {
        tools: ["feishu_work_orders_create"],
        rows: [{ field: "asset_id", equals: "BG-01" }],
        approval: ["feishu_work_orders_create"],
      },
      boss: { tools: [], approver: true },
    });
    feishu.onApi(() => createOk("recX", "L1"));
    const first = await app.invoke(connector, who("u1", "a"), order("DA-02", "k3"));
    console.log("P2 first", JSON.stringify(first));
    if (first.kind === "pending") {
      const d = await app.decide(who("b", "boss"), first.approvalId, "approved");
      console.log("P2 decide", d.kind);
      const again = await app.invoke(connector, who("u1", "a"), order("DA-02", "k3"));
      console.log("P2 again", JSON.stringify(again), "creates", creates(feishu).length);
    }
  });
  test("P3 行规则字段表里没有", async () => {
    const { feishu, connector, app } = governed({
      a: { tools: ["feishu_work_orders_create"], rows: [{ field: "workshop", equals: "A" }] },
    });
    feishu.onApi(() => createOk("recX", "L1"));
    const r = await app.invoke(connector, who("u1", "a"), order("BG-01", "k4"));
    console.log("P3", JSON.stringify(r), "creates", creates(feishu).length);
  });
  test("P4 写结果是数组", async () => {
    const { feishu, connector, app } = governed({
      a: { tools: ["feishu_work_orders_create"], rows: [{ field: "asset_id", equals: "BG-01" }] },
    });
    const original = connector.execute.bind(connector);
    connector.execute = async (c, p, tx) => {
      const r = await original(c, p, tx);
      return { data: [r.data] };
    };
    feishu.onApi(() => createOk("recX", "L1"));
    const r = await app.invoke(connector, who("u1", "a"), order("DA-02", "k5"));
    console.log("P4", JSON.stringify(r).slice(0, 300), "creates", creates(feishu).length);
  });
  test("P5 输入不合法且越权", async () => {
    const { feishu, connector, app } = governed({
      a: { tools: ["feishu_work_orders_create"], rows: [{ field: "asset_id", equals: "BG-01" }] },
    });
    feishu.onApi(() => createOk("recX", "L1"));
    const r = await app.invoke(connector, who("u1", "a"), {
      tool: "feishu_work_orders_create", args: { asset_id: "DA-02" }, idempotencyKey: "k6", traceId: "probe",
    });
    console.log("P5", JSON.stringify(r), "requests", feishu.requests.length);
  });
});
```

## 挑刺评审 · 核心那一侧，验收 1 到 5 和 9（存成 tests/core/zz-critique-wrc.test.ts）

```ts
// Critique probe for write-row-check spec (205a38e2). Runs the spec's acceptance 1-5, 9 against
// the current core to see which are red (should be: 1, 2) and which already pass.
import { afterAll, beforeAll, expect, test } from "vitest";
import { z } from "zod";
import { createGovernance } from "../../packages/core/src/governance.js";
import { loadRbacConfig } from "../../packages/core/src/rbac.js";
import { withTenantTx } from "../../packages/core/src/tenant-tx.js";
import type { Connector, ToolSpec } from "../../packages/core/src/types.js";
import { createTestDatabase } from "../../packages/core/test/pglite.js";
import { now, principal, signer } from "./approvals-fixture.js";
import { businessDdl } from "./governance-fixture.js";

let db: Awaited<ReturnType<typeof createTestDatabase>>;
beforeAll(async () => {
  db = await createTestDatabase();
  await db.pool.query("RESET ROLE");
  await db.pool.query(businessDdl);
  await db.pool.query("SET ROLE biz_app");
});
afterAll(async () => {
  await db?.close();
});

const RULE = { field: "owner", equals: "$self.userId" };
function setup(tenant: string, data: unknown, opts: { rows?: boolean; preimage?: unknown } = {}) {
  const connector: Connector = {
    system: "t",
    tools: () =>
      ["read", "write"].map(
        (name): ToolSpec => ({
          name,
          effect: name === "read" ? "read" : "write",
          description: name,
          input: z.object({}),
          output: z.unknown(),
        }),
      ),
    async execute(c, p, tx) {
      if (c.tool === "read") return { data };
      await tx.query("INSERT INTO public.gov_test_business (tenant_id, value) VALUES ($1, $2)", [
        p.tenantId,
        String(c.idempotencyKey),
      ]);
      await tx.enqueue({ system: "t", operation: "w", payload: {} });
      return { data };
    },
    async deliver() {
      return { kind: "delivered", response: null };
    },
  };
  if ("preimage" in opts) connector.preimage = async () => opts.preimage;
  const rbac = loadRbacConfig({
    roles: { member: { tools: "*", ...(opts.rows === false ? {} : { rows: [RULE] }) } },
  });
  const app = createGovernance({
    pool: db.pool,
    systems: [{ connector, rbac }],
    signer,
    approvalBaseUrl: "/a",
    now: () => now,
  });
  const p = principal(tenant);
  const invoke = (tool: string, key: string) =>
    app.invoke(connector, p, { tool, args: {}, idempotencyKey: key, traceId: "tr" });
  const count = async (table: string) =>
    withTenantTx(
      db.pool,
      tenant,
      async (c) => (await c.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n,
    );
  const state = async () => ({
    business: (
      await db.pool.query(
        "SELECT count(*)::int AS n FROM public.gov_test_business WHERE tenant_id=$1",
        [tenant],
      )
    ).rows[0].n,
    outbox: await count("biz.outbox"),
    idem: await count("biz.idempotency_records"),
  });
  return { p, invoke, state };
}
const denied = { kind: "refusal", reason: "row_denied", rule: "owner==$self.userId" };

test("acc1 list mismatching row (expected red on current code)", async () => {
  const s = setup("a1", [{ owner: "someone-else" }]);
  const r = await s.invoke("write", "k1");
  console.log("acc1", JSON.stringify(r), JSON.stringify(await s.state()));
  expect(r).toEqual(denied);
  expect(await s.state()).toEqual({ business: 0, outbox: 0, idem: 0 });
});
test("acc2a list all matching (expected red)", async () => {
  const s = setup("a2a", [{ owner: "initiator" }]);
  const r = await s.invoke("write", "k2a");
  console.log("acc2a", JSON.stringify(r), JSON.stringify(await s.state()));
  expect(r).toEqual(denied);
});
test("acc2b empty list (expected red)", async () => {
  const s = setup("a2b", []);
  const r = await s.invoke("write", "k2b");
  console.log("acc2b", JSON.stringify(r), JSON.stringify(await s.state()));
  expect(r).toEqual(denied);
});
test("acc3 object mismatch / null (already green)", async () => {
  for (const [i, data] of [{ owner: "someone-else" }, null].entries()) {
    const s = setup(`a3-${i}`, data);
    const r = await s.invoke("write", `k3-${i}`);
    console.log("acc3", i, JSON.stringify(r), JSON.stringify(await s.state()));
    expect(r).toEqual(denied);
    expect(await s.state()).toEqual({ business: 0, outbox: 0, idem: 0 });
  }
});
test("acc4 object match (already green)", async () => {
  const s = setup("a4", { owner: "initiator", value: "v" });
  const r = await s.invoke("write", "k4");
  expect(r).toMatchObject({ kind: "ok", data: { owner: "initiator", value: "v" } });
  expect(await s.state()).toMatchObject({ business: 1, outbox: 1 });
});
test("acc5 no rules / preimage verified (already green)", async () => {
  const a = setup("a5a", [{ owner: "someone-else" }], { rows: false });
  expect(await a.invoke("write", "k5a")).toMatchObject({
    kind: "ok",
    data: [{ owner: "someone-else" }],
  });
  const b = setup("a5b", [{ owner: "someone-else" }], { preimage: { owner: "initiator" } });
  expect(await b.invoke("write", "k5b")).toMatchObject({
    kind: "ok",
    data: [{ owner: "someone-else" }],
  });
});
test("acc9 reads unchanged (already green)", async () => {
  const a = setup("a9a", [{ owner: "initiator" }, { owner: "someone-else" }]);
  expect(await a.invoke("read", "x")).toMatchObject({ kind: "ok", data: [{ owner: "initiator" }] });
  const b = setup("a9b", { owner: "someone-else" });
  expect(await b.invoke("read", "y")).toEqual(denied);
});
```

## 挑刺评审 · 飞书那一侧，验收 6 到 8（存成 tests/connectors/zz-critique-wrc-feishu.test.ts）

```ts
// Critique probe for write-row-check spec (205a38e2): acceptance 6-8 on current code, then the same
// with a preimage wrapped on per the spec's feishu addendum (core untouched).
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { createFeishuConnector } from "../../packages/connectors/src/feishu.js";
import { createGovernance } from "../../packages/core/src/governance.js";
import { loadRbacConfig } from "../../packages/core/src/rbac.js";
import type { ApprovalSync, Connector, Principal } from "../../packages/core/src/types.js";
import { createTestDatabase } from "../../packages/core/test/pglite.js";
import { now, signer } from "../core/approvals-fixture.js";
import { createFakeFeishu, createOk, SECRET } from "../support/fake-feishu.js";

const fields = [
  { name: "asset_id", column: "设备编号", type: "text", required: true },
  { name: "summary", column: "工单内容", type: "text", required: true },
  { name: "due", column: "计划日期", type: "date" },
] as const;
const settings = {
  appId: "cli_a1b2c3d4e5f6",
  tenantId: "t1",
  tables: [
    {
      name: "work_orders",
      appToken: "bascnBBBB2222",
      tableId: "tblBBBB2222",
      writable: true,
      fields,
    },
  ],
};
const who = (userId: string, role: string): Principal => ({
  tenantId: "t1",
  userId,
  role,
  via: "test",
});

let db: Awaited<ReturnType<typeof createTestDatabase>>;
beforeAll(async () => {
  db = await createTestDatabase();
});
afterAll(async () => {
  await db?.close();
});

/** Spec addendum: create tool + right tenant + valid input -> the row; else undefined. */
function withSpecPreimage(c: Connector): Connector {
  return {
    ...c,
    async preimage(call, p) {
      if (call.tool !== "feishu_work_orders_create" || p.tenantId !== "t1") return undefined;
      const a = call.args;
      const keys = Object.keys(a);
      if (!keys.length || keys.some((k) => !fields.some((f) => f.name === k))) return undefined;
      if (fields.some((f) => "required" in f && f.required && !Object.hasOwn(a, f.name)))
        return undefined;
      return Object.fromEntries(
        fields.map((f) => [f.name, Object.hasOwn(a, f.name) ? a[f.name] : null]),
      );
    },
  };
}

function governed(approval: boolean, patched: boolean) {
  const feishu = createFakeFeishu();
  feishu.onApi(() => createOk("recXYZ", "L1"));
  const raw = createFeishuConnector({ settings, env: { FEISHU_APP_SECRET: SECRET }, fetch: feishu.fetch });
  const connector = patched ? withSpecPreimage(raw) : raw;
  const onPending = vi.fn<ApprovalSync["onPending"]>(() => []);
  const approvalSync: ApprovalSync = { onPending, onDecided: () => [] };
  const app = createGovernance({
    pool: db.pool,
    systems: [
      {
        connector,
        rbac: loadRbacConfig({
          roles: {
            requester: {
              tools: ["feishu_work_orders_create"],
              ...(approval ? { approval: ["feishu_work_orders_create"] } : {}),
              rows: [{ field: "asset_id", equals: "BG-01" }],
            },
            reviewer: { tools: [], approver: true },
          },
        }),
      },
    ],
    signer,
    approvalBaseUrl: "/approvals",
    approvalTtlMs: 60_000,
    now: () => now,
    approvalSync,
  });
  return { feishu, connector, app, onPending };
}
const order = (args: Record<string, unknown>, key: string) => ({
  tool: "feishu_work_orders_create",
  args,
  idempotencyKey: key,
  traceId: "tr",
});

for (const patched of [false, true]) {
  test(`acc6 (patched=${patched}) out-of-scope create`, async () => {
    const g = governed(true, patched);
    const r = await g.app.invoke(g.connector, who("u1", "requester"), order({ asset_id: "DA-02", summary: "更换劈刀" }, `k6-${patched}`));
    const pending = await g.app.listPending(who("boss", "reviewer"));
    console.log("acc6", patched, JSON.stringify(r), "pending", pending.length, "onPending", g.onPending.mock.calls.length, "feishu", g.feishu.calls().length);
    expect(r).toEqual({ kind: "refusal", reason: "row_denied", rule: "asset_id==BG-01" });
  });
  test(`acc7 (patched=${patched}) in-scope create`, async () => {
    const g = governed(true, patched);
    const args = { asset_id: "BG-01", summary: "更换劈刀" };
    const first = await g.app.invoke(g.connector, who("u1", "requester"), order(args, `k7-${patched}`));
    expect(first.kind).toBe("pending");
    if (first.kind !== "pending") return;
    expect((await g.app.decide(who("boss", "reviewer"), first.approvalId, "approved")).kind).toBe("decided");
    const r = await g.app.invoke(g.connector, who("u1", "requester"), order(args, `k7-${patched}`));
    console.log("acc7", patched, JSON.stringify(r));
    expect(r).toMatchObject({ kind: "ok", data: { asset_id: "BG-01", summary: "更换劈刀", due: null } });
    const creates = g.feishu.calls().filter((q) => q.url.includes("/records?client_token="));
    expect(creates).toHaveLength(1);
    expect(JSON.parse(creates[0]!.body)).toEqual({ fields: { 设备编号: "BG-01", 工单内容: "更换劈刀" } });
  });
  test(`acc8 (patched=${patched}) invalid input, no approval`, async () => {
    const g = governed(false, patched);
    const r = await g.app.invoke(g.connector, who("u1", "requester"), order({ asset_id: "DA-02" }, `k8-${patched}`));
    console.log("acc8", patched, JSON.stringify(r));
    expect(r.kind).toBe("error");
    expect(g.feishu.calls()).toHaveLength(0);
  });
  test(`gap (patched=${patched}) invalid input + approval: out-of-scope order reaches approver`, async () => {
    const g = governed(true, patched);
    const r = await g.app.invoke(
      g.connector,
      who("u1", "requester"),
      order({ asset_id: "DA-02", summary: "x", due: "2026-02-30T00:00:00.000Z" }, `kg-${patched}`),
    );
    console.log("gap", patched, JSON.stringify(r.kind), "onPending", g.onPending.mock.calls.length);
  });
}
```
