import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { createFeishuConnector } from "../../../packages/connectors/src/feishu.js";
import { createGovernance } from "../../../packages/core/src/governance.js";
import { withTenantTx } from "../../../packages/core/src/tenant-tx.js";
import type { Principal } from "../../../packages/core/src/types.js";
import { createTestDatabase } from "../../../packages/core/test/pglite.js";
import { parseRequestConfig } from "../../../packages/server/src/config.js";
import { createHttpApp } from "../../../packages/server/src/http.js";
import { builtinConnectorTypes, loadSystemsConfig } from "../../../packages/server/src/systems.js";
import { signer } from "../../core/approvals-fixture.js";
import { createFakeFeishu, createOk, json, searchOk, SECRET } from "../../support/fake-feishu.js";
import {
  factoryDir,
  feishuItems,
  mortiseOk,
  packDir,
  requestExampleFile,
  runScript,
  systemsExampleFile,
} from "./support.js";

// maintenance-workorder 验收 9、10：真核心（PGlite）加 MCP 入口，飞书连接器接假飞书；
// 配置用 examples/ 的样例，编号换成假的。查询应答从 demo-data/factory/ 生成。
vi.setConfig({ testTimeout: 30_000 });

const READS = ["site_profile", "assets", "downtime_events", "maintenance_work_orders", "pm_plans"];
const CREATE = "feishu_maintenance_work_orders_create";
const SIX = [...READS.map((table) => `feishu_${table}_search`), CREATE];
const users = {
  technician: { tenantId: "t1", userId: "tech-1", role: "technician" },
  supervisor: { tenantId: "t1", userId: "boss-1", role: "supervisor" },
};
type User = keyof typeof users;
type Content = Record<string, unknown>;
const sha = (text: string) => createHash("sha256").update(text).digest("hex");

/** 样例里的占位编号换成假的；租户换成调用者的 t1。 */
const systemsText = readFileSync(systemsExampleFile, "utf8")
  .replaceAll("REPLACEWITHAPPTOKEN", "bascnFakeApp0001")
  .replaceAll("tblREPLACE", "tblFakeTable")
  .replace("cli_replacewithyourappid", "cli_fake00000000")
  .replace('"tenantId": "factory-demo"', '"tenantId": "t1"');
const requestText = readFileSync(requestExampleFile, "utf8");
const tableNames = new Map(
  (
    JSON.parse(systemsText) as {
      systems: { settings: { tables: { name: string; tableId: string }[] } }[];
    }
  ).systems[0]!.settings.tables.map((table) => [table.tableId, table.name]),
);

const feishu = createFakeFeishu();
feishu.onApi((request) => {
  const table = tableNames.get(/\/tables\/(tbl[A-Za-z0-9]+)\/records/.exec(request.url)?.[1] ?? "");
  if (table && request.url.includes("/records/search"))
    // 晨报验收 8 的写法末尾多一条全空的记录；这里不带，行数才能直接和 CSV 比
    return searchOk(feishuItems(table).slice(0, -1));
  if (table === "maintenance_work_orders" && request.url.includes("/records?client_token="))
    return createOk("recNewOrder1");
  return json({ code: 1254004, msg: "x" });
});
const creates = () =>
  feishu.calls().filter((request) => request.url.includes("/records?client_token="));

let db: Awaited<ReturnType<typeof createTestDatabase>>;
let app: ReturnType<typeof createHttpApp>;
let governance: ReturnType<typeof createGovernance>;

beforeAll(async () => {
  db = await createTestDatabase();
  const types = builtinConnectorTypes.map((type) =>
    type.name === "feishu"
      ? {
          ...type,
          create: (options: Parameters<typeof type.create>[0]) =>
            createFeishuConnector({ ...options, fetch: feishu.fetch }),
        }
      : type,
  );
  const systems = loadSystemsConfig(systemsText, types, { FEISHU_APP_SECRET: SECRET });
  const integration = parseRequestConfig(requestText).integrations.find(
    (item) => item.id === "breakdown-diagnosis",
  )!;
  governance = createGovernance({
    pool: db.pool,
    systems,
    signer,
    approvalBaseUrl: "https://example.test/approvals",
    approvalTtlMs: 3_600_000,
  });
  // 样例的集成按调用者令牌认人；这里每个调用者一个带服务账号的集成，工具清单照样例
  app = createHttpApp({
    config: {
      integrations: Object.entries(users).map(([id, serviceAccount]) => ({
        id,
        credentialSha256: sha(`credential-${id}`),
        tenantIds: ["t1"],
        tools: [...integration.tools],
        issuers: [],
        serviceAccount,
      })),
      issuers: [],
      allowedHosts: ["example.test"],
      allowedOrigins: [],
      approvalBaseUrl: "https://example.test/approvals",
    },
    connectors: systems.map((binding) => binding.connector),
    governance,
    approvals: governance,
  });
});
afterAll(async () => {
  await db?.close();
});

async function call(user: User, name: string, args: unknown): Promise<Content> {
  const response = await app.request("https://example.test/mcp", {
    method: "POST",
    headers: {
      host: "example.test",
      authorization: `Bearer credential-${user}`,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: args },
    }),
  });
  const text = await response.text();
  const line = text.split("\n").find((item) => item.startsWith("data: "));
  const reply = JSON.parse(line ? line.slice(6) : text) as {
    result?: { structuredContent: Content };
    error?: Content;
  };
  // 角色里没有的工具，MCP 入口按协议报错（不是工具结果）
  return reply.result ? reply.result.structuredContent : { kind: "jsonrpc_error", ...reply.error };
}

const approvals = async (): Promise<number> =>
  await withTenantTx(
    db.pool,
    "t1",
    async (tx) => (await tx.query("SELECT 1 FROM mortise.approvals")).rows.length,
  );

describe("breakdown-diagnosis 经 Mortise 读写", () => {
  test("maintenance-workorder 验收 9: 样例配置、六个工具、技术员能查、主管不能写", async () => {
    const systems = loadSystemsConfig(systemsText, builtinConnectorTypes, {
      FEISHU_APP_SECRET: SECRET,
    });
    const tools = systems.flatMap((binding) => binding.connector.tools().map((spec) => spec.name));
    for (const tool of SIX) expect(tools, tool).toContain(tool);
    const integration = parseRequestConfig(requestText).integrations.find(
      (item) => item.id === "breakdown-diagnosis",
    );
    expect([...integration!.tools].sort()).toEqual([...SIX].sort());

    for (const table of READS) {
      const result = await call("technician", `feishu_${table}_search`, {});
      expect(result.kind, table).toBe("ok");
      // 逐行比内容（列设置名等于 CSV 列名、列映射对）：连接器把日期转成 UTC 时刻、数字转成数
      const expected = (mortiseOk(table) as { data: Record<string, unknown>[] }).data.slice(0, -1);
      const strip = (rows: Record<string, unknown>[]) =>
        rows.map(({ record_id: _id, ...row }) => row as Record<string, unknown>);
      expect(strip(result.data as Record<string, unknown>[]), table).toEqual(strip(expected));
    }

    const before = creates().length;
    const result = await call("supervisor", CREATE, {
      site: "演示封测厂",
      asset_id: "WB-03",
      type: "计划保养",
      description: "主管自己写",
      opened_date: "2026-12-05T16:00:00.000Z",
      status: "待处理",
      source_ref: "mortise/supervisor",
      idempotency_key: "5f0c1d2e-3a4b-4c5d-8e6f-7a8b9c0d1e2f",
    });
    expect(result.kind).not.toBe("ok");
    expect(result.kind).not.toBe("pending");
    expect(creates().length).toBe(before);
    expect(await approvals()).toBe(0);
  });

  test("maintenance-workorder 验收 10: 待批、批准后正好写一次、同值再调不再写", async () => {
    const drafted = await runScript(
      ["--exports", factoryDir, "--now", "2026-12-05T17:00:00.000Z"],
      {},
      { script: join(packDir, "skills/breakdown-diagnosis/scripts/draft.py") },
    );
    expect(drafted.code, drafted.stderr).toBe(0);
    const draft = JSON.parse(drafted.stdout) as {
      idempotency_key: string;
      opened_date: string;
      source_ref: string;
    };
    const args = {
      site: "演示封测厂",
      asset_id: "WB-03",
      type: "计划保养",
      description: "更换劈刀周期从 14 天改成 7 天；排查线夹和打火杆",
      opened_date: draft.opened_date,
      status: "待处理",
      source_ref: draft.source_ref,
    };
    const keyed = { ...args, idempotency_key: draft.idempotency_key };
    const before = creates().length;

    const pending = await call("technician", CREATE, keyed);
    expect(pending.kind).toBe("pending");
    expect(creates().length).toBe(before);

    const decided = await governance.decide(
      { ...users.supervisor, via: "test" } as Principal,
      pending.approvalId as string,
      "approved",
    );
    expect(decided.kind).toBe("decided");

    const done = await call("technician", CREATE, keyed);
    expect(done.kind).toBe("ok");
    expect(creates().length).toBe(before + 1);
    expect(JSON.parse(creates().at(-1)!.body)).toEqual({
      fields: { ...args, opened_date: Date.parse(draft.opened_date) },
    });

    for (let round = 0; round < 2; round++)
      expect((await call("technician", CREATE, keyed)).kind).not.toBe("pending");
    expect(creates().length).toBe(before + 1);
  });
});
