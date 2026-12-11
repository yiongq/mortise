import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { createFeishuConnector } from "../../packages/connectors/src/feishu.js";
import { createGovernance } from "../../packages/core/src/governance.js";
import { loadRbacConfig } from "../../packages/core/src/rbac.js";
import type { ApprovalSync, Principal, ToolResult } from "../../packages/core/src/types.js";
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

describe("feishu-connector 验收 3: 接进系统配置文件", () => {
  const file = (tools: string[]) =>
    JSON.stringify({
      systems: [{ connector: "feishu", settings, rbac: { roles: { r: { tools } } } }],
    });

  test("内置清单认识 feishu，工具名按设置来", () => {
    const [binding] = loadSystemsConfig(file(["feishu_downtime_search"]));
    expect(binding!.connector.system).toBe("feishu");
    expect(() => loadSystemsConfig(file(["feishu_nosuch_search"]))).toThrow(/unknown_tool/);
  });

  test("设置写错时报到 settings 下面的位置，不带写的值", () => {
    const broken = JSON.stringify({
      systems: [
        {
          connector: "feishu",
          settings: { ...settings, appId: "SENTINEL-value", appSecret: "SENTINEL-value" },
          rbac: { roles: { r: { tools: [] } } },
        },
      ],
    });
    let message = "";
    try {
      loadSystemsConfig(broken);
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain("systems.0.settings.appId: invalid_shape");
    expect(message).toContain("systems.0.settings: unknown_key appSecret");
    expect(message).not.toContain("SENTINEL-value");
  });

  test("没设密钥环境变量：服务起不来，说出缺哪个", () => {
    const options = { demoEnabled: false, systemsConfig: file(["feishu_downtime_search"]) };
    expect(() => createRuntimeSystems({ ...options, env: {} })).toThrow(
      /missing_env FEISHU_APP_SECRET/,
    );
    expect(() => createRuntimeSystems({ ...options, env: { FEISHU_APP_SECRET: "" } })).toThrow(
      /missing_env FEISHU_APP_SECRET/,
    );
    expect(createRuntimeSystems({ ...options, env: { FEISHU_APP_SECRET: SECRET } })).toHaveLength(
      1,
    );
  });
});

describe("feishu-connector 验收 8: 行规则和抹字段生效", () => {
  test("只返回行规则放行的行，被抹的列不在结果里，也不能拿来当条件", async () => {
    const { feishu, connector, app } = governed({
      r: {
        tools: ["feishu_downtime_search"],
        rows: [{ field: "asset_id", equals: "BG-01" }],
        mask: ["reason"],
      },
    });
    const row = (id: string, asset: string) => ({
      record_id: id,
      fields: { 设备编号: [{ text: asset, type: "text" }], 停机分钟: 30, 原因: "换型" },
    });
    feishu.onApi(() =>
      searchOk([row("rec1", "BG-01"), row("rec2", "DA-02"), row("rec3", "BG-01")]),
    );
    const result = await app.invoke(connector, who("u1", "r"), {
      tool: "feishu_downtime_search",
      args: {},
      traceId: "trace-8a",
    });
    expect(result.kind).toBe("ok");
    const data = (result as Extract<ToolResult, { kind: "ok" }>).data as Record<string, unknown>[];
    expect(data.map((item) => item.asset_id)).toEqual(["BG-01", "BG-01"]);
    expect(data.map((item) => item.record_id)).toEqual(["rec1", "rec3"]);
    for (const item of data) expect(Object.hasOwn(item, "reason")).toBe(false);

    const sent = feishu.calls().length;
    const filtered = await app.invoke(connector, who("u1", "r"), {
      tool: "feishu_downtime_search",
      args: { where: [{ field: "reason", equals: "设备故障" }] },
      traceId: "trace-8b",
    });
    expect(filtered.kind).not.toBe("ok");
    expect(feishu.calls()).toHaveLength(sent);
  });
});

describe("feishu-connector 验收 18: 审批通过才写", () => {
  const roles = {
    requester: {
      tools: ["feishu_work_orders_create"],
      approval: ["feishu_work_orders_create"],
    },
    reviewer: { tools: [], approver: true },
  };
  const requester = who("u1", "requester");
  const reviewer = who("boss", "reviewer");
  const order = (summary: string, key: string) => ({
    tool: "feishu_work_orders_create",
    args: { asset_id: "BG-01", summary },
    idempotencyKey: key,
    traceId: "trace-18",
  });
  const pendingId = (result: ToolResult): string => {
    expect(result.kind).toBe("pending");
    if (result.kind !== "pending") throw new Error("expected pending");
    return result.approvalId;
  };

  test("批准前不写；自己不能批；批准后再调才写，正好一次", async () => {
    const { feishu, connector, app } = governed(roles);
    feishu.onApi(() => createOk("recXYZ", "L1"));
    const id = pendingId(await app.invoke(connector, requester, order("更换劈刀", "k-approve")));
    expect(feishu.requests).toHaveLength(0);

    expect((await app.decide(requester, id, "approved")).kind).not.toBe("decided");
    expect((await app.decide(reviewer, id, "approved")).kind).toBe("decided");
    expect(feishu.requests).toHaveLength(0);

    const result = await app.invoke(connector, requester, order("更换劈刀", "k-approve"));
    expect(result.kind).toBe("ok");
    const writes = (result as Extract<ToolResult, { kind: "ok" }>).writes!;
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatchObject({
      system: "feishu",
      status: "delivered",
      response: { record_id: "recXYZ", log_id: "L1" },
    });
    expect(creates(feishu)).toHaveLength(1);
    expect(JSON.parse(creates(feishu)[0]!.body)).toEqual({
      fields: { 设备编号: "BG-01", 工单内容: "更换劈刀" },
    });
  });

  test("拒绝的那一单：再调是 approval_denied，始终不写", async () => {
    const { feishu, connector, app } = governed(roles);
    const id = pendingId(await app.invoke(connector, requester, order("更换吸嘴", "k-deny")));
    expect((await app.decide(reviewer, id, "denied")).kind).toBe("decided");
    const result = await app.invoke(connector, requester, order("更换吸嘴", "k-deny"));
    expect(result).toMatchObject({ kind: "refusal", reason: "approval_denied" });
    expect(feishu.requests).toHaveLength(0);
  });
});

describe("write-row-check 验收 6 到 8: 飞书新建在审批前比行规则", () => {
  function governedWithSync(approval: boolean) {
    const feishu = createFakeFeishu();
    feishu.onApi(() => createOk("recXYZ", "L1"));
    const connector = createFeishuConnector({
      settings,
      env: { FEISHU_APP_SECRET: SECRET },
      fetch: feishu.fetch,
    });
    const sync = {
      onPending: vi.fn<ApprovalSync["onPending"]>(() => []),
      onDecided: vi.fn<ApprovalSync["onDecided"]>(() => []),
    };
    const roles = {
      requester: {
        tools: ["feishu_work_orders_create"],
        rows: [{ field: "asset_id", equals: "BG-01" }],
        ...(approval ? { approval: ["feishu_work_orders_create"] } : {}),
      },
      reviewer: { tools: [], approver: true },
    };
    const app = createGovernance({
      pool: db.pool,
      systems: [{ connector, rbac: loadRbacConfig({ roles }) }],
      signer,
      approvalBaseUrl: "/approvals",
      approvalTtlMs: 60_000,
      approvalSync: sync,
      now: () => now,
    });
    return { feishu, connector, app, sync };
  }
  const requester = who("u1", "requester");
  const reviewer = who("boss", "reviewer");
  const order = (args: Record<string, unknown>, key: string) => ({
    tool: "feishu_work_orders_create",
    args,
    idempotencyKey: key,
    traceId: "trace-wrc",
  });

  test("write-row-check 验收 6: 飞书越权新建第一次就拒且不建审批单", async () => {
    const { feishu, connector, app, sync } = governedWithSync(true);
    const before = (await app.listPending(reviewer)).length;
    const result = await app.invoke(
      connector,
      requester,
      order({ asset_id: "DA-02", summary: "更换劈刀" }, "wrc-6"),
    );
    expect(result).toEqual({ kind: "refusal", reason: "row_denied", rule: "asset_id==BG-01" });
    expect(await app.listPending(reviewer)).toHaveLength(before);
    expect(sync.onPending).not.toHaveBeenCalled();
    expect(feishu.requests).toHaveLength(0);
  });

  test("write-row-check 验收 7: 飞书本人范围新建照常审批写入", async () => {
    const { feishu, connector, app } = governedWithSync(true);
    const args = { asset_id: "BG-01", summary: "更换劈刀" };
    const first = await app.invoke(connector, requester, order(args, "wrc-7"));
    expect(first.kind).toBe("pending");
    if (first.kind !== "pending") throw new Error("expected pending");
    expect((await app.decide(reviewer, first.approvalId, "approved")).kind).toBe("decided");
    const result = await app.invoke(connector, requester, order(args, "wrc-7"));
    expect(result).toMatchObject({ kind: "ok" });
    if (result.kind !== "ok") throw new Error("expected ok");
    expect(result.data).toEqual({ asset_id: "BG-01", summary: "更换劈刀", due: null });
    expect(creates(feishu)).toHaveLength(1);
    expect(JSON.parse(creates(feishu)[0]!.body)).toEqual({
      fields: { 设备编号: "BG-01", 工单内容: "更换劈刀" },
    });
  });

  test("write-row-check 验收 8: 飞书输入不合法时报输入错不报越权", async () => {
    const { feishu, connector, app } = governedWithSync(false);
    const bad = [
      { asset_id: "DA-02" },
      { asset_id: "DA-02", summary: "更换劈刀", due: "2026-13-45T00:00:00.000Z" },
    ];
    for (const [i, args] of bad.entries()) {
      const result = await app.invoke(connector, requester, order(args, `wrc-8-${i}`));
      expect(result.kind).toBe("error");
    }
    expect(feishu.requests).toHaveLength(0);
  });
});
