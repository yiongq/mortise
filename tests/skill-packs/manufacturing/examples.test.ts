import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, test } from "vitest";
import { loadRequestConfig } from "../../../packages/server/src/config.js";
import { compileToolRegistry } from "../../../packages/server/src/http.js";
import { createRuntimeSystems } from "../../../packages/server/src/systems.js";
import { ec } from "../../server/identity-fixture.js";
import { PULSE_TABLES, requestExampleFile, systemsExampleFile } from "./support.js";

// morning-brief spec「接口」第 1 节规则 6 和「一直要成立的规矩」：演示配置样例。
const scratch = mkdtempSync(join(tmpdir(), "mortise-examples-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const systemsFile = JSON.parse(readFileSync(systemsExampleFile, "utf8")) as {
  systems: {
    connector: string;
    settings: {
      appId: string;
      tables: {
        name: string;
        writable?: boolean;
        fields: { name: string; type: string; options?: string[]; required?: boolean }[];
      }[];
    };
    rbac: {
      roles: Record<
        string,
        { tools: string[]; mask?: string[]; approver?: boolean; approval?: string[] }
      >;
    };
  }[];
};
const requestFile = JSON.parse(readFileSync(requestExampleFile, "utf8")) as {
  integrations: {
    id: string;
    credentialSha256: string;
    tenantIds: string[];
    issuers: string[];
    tools: string[];
    serviceAccount?: unknown;
  }[];
  issuers: { jwksFile: string }[];
};
const search = (table: string): string => `feishu_${table}_search`;

test("演示配置能被仓库真正的加载器读入", async () => {
  // 系统配置：照 `serve` 的做法，带上 requiredEnv 里的变量名，连接器按文件里的设置建出来
  const systems = createRuntimeSystems({
    demoEnabled: false,
    systemsConfig: readFileSync(systemsExampleFile),
    env: {
      FEISHU_APP_SECRET: "placeholder-not-a-secret",
      FEISHU_APPROVAL_CALLBACK_TOKEN: "placeholder-callback-token-not-a-secret-0",
      FEISHU_APPROVAL_CALLBACK_KEY: "placeholder-callback-key-not-a-secret-000",
      FEISHU_APPROVAL_CONTEXT_KEY: "placeholder-context-key-not-a-secret-0000",
    },
  });
  const connectors = systems.map((binding) => binding.connector);
  // 每个工具都有中文名，写入工具的每个参数也有：样例就是上线时照着抄的那份（page-polish「接口」第 1 节）
  // 名字这部分是新接口，不带类型载入：CI 会把这条测试放到旧代码上跑。
  type Label = { tool: string; fields: ReadonlyMap<string, string>; summary?: string[] };
  const named = (systems as { labels?: ReadonlyMap<string, Label[]> }).labels;
  expect(named?.has("feishu")).toBe(true);
  const labels = named!.get("feishu")!;
  const { argumentNames } = await import(
    new URL("../../../packages/server/src/tool-labels.ts", import.meta.url).href
  );
  const tools = connectors[0]!.tools();
  expect(labels.map((label) => label.tool).sort()).toEqual(tools.map((tool) => tool.name).sort());
  for (const tool of tools.filter((item) => item.effect === "write")) {
    const label = labels.find((item) => item.tool === tool.name)!;
    expect([...label.fields.keys()].sort()).toEqual(argumentNames(tool).sort());
    expect(label.summary).toBeDefined();
  }
  const registry = compileToolRegistry(connectors);

  // 请求配置：照 `serve` 的做法，用已注册的工具名和配置文件所在的目录；jwks 文件由使用者自己用 keygen 生成
  writeFileSync(
    join(scratch, requestFile.issuers[0]!.jwksFile),
    JSON.stringify({
      keys: [{ ...ec.publicKey.export({ format: "jwk" }), kid: "k1", alg: "ES256" }],
    }),
  );
  const loaded = loadRequestConfig(readFileSync(requestExampleFile), {
    registeredTools: [...registry.keys()],
    systems: connectors.map((connector) => connector.system),
    baseDirectory: scratch,
  });

  const pulse = loaded.integrations.find((integration) => integration.id === "morning-plant-pulse");
  expect(pulse).toBeDefined();
  // 晨报的集成只开 8 个查询工具，没有写工具
  expect([...pulse!.tools].sort()).toEqual(PULSE_TABLES.map(search).sort());
  for (const tool of pulse!.tools) expect(registry.get(tool)?.spec.effect, tool).toBe("read");
});

test("演示配置里的八张表、两个角色和占位符", () => {
  const feishu = systemsFile.systems.find((entry) => entry.connector === "feishu")!;
  const tables = feishu.settings.tables.map((table) => table.name);
  // 表别名等于表名；每张表的列设置名等于演示数据的列名（由取数脚本的测试逐字节比对）
  for (const table of PULSE_TABLES) expect(tables, table).toContain(table);
  const columns = (name: string): string[] =>
    feishu.settings.tables.find((table) => table.name === name)!.fields.map((field) => field.name);
  expect(columns("parts")).toEqual([
    "site",
    "part_number",
    "description",
    "uom",
    "std_cost",
    "currency",
    "source_ref",
  ]);

  const { supervisor, shift_lead: shiftLead } = feishu.rbac.roles;
  expect(supervisor?.approver).toBe(true);
  expect(PULSE_TABLES.map(search).every((tool) => supervisor?.tools.includes(tool))).toBe(true);
  expect(shiftLead?.tools).not.toContain(search("maintenance_work_orders"));
  for (const table of PULSE_TABLES.filter((t) => t !== "maintenance_work_orders"))
    expect(shiftLead?.tools, table).toContain(search(table));
  expect(shiftLead?.mask).toEqual(["std_cost"]);
  expect(shiftLead?.approver).not.toBe(true);

  // 密钥位都是占位符：真的凭据不进仓库
  expect(feishu.settings.appId).toMatch(/replace/i);
  // 加载器要求各集成的凭证摘要互不相同，所以占位符是同一个数字重复 64 位
  for (const integration of requestFile.integrations)
    expect(integration.credentialSha256, integration.id).toMatch(/^([0-9a-f])\1{63}$/);
});

test("演示配置里的集成都没配服务账号", () => {
  // 只带平台凭证、不带调用者令牌的请求才会一律 401（packages/server/src/principal.ts → authenticateRequest）
  for (const integration of requestFile.integrations)
    expect(Object.keys(integration), integration.id).not.toContain("serviceAccount");
});

test("maintenance-workorder 验收 9: 样例里工单表的写入设置、technician 角色和集成", () => {
  // maintenance-workorder spec「接口」第 2 节
  const feishu = systemsFile.systems.find((entry) => entry.connector === "feishu")!;
  const orders = feishu.settings.tables.find((table) => table.name === "maintenance_work_orders")!;
  expect(orders.writable).toBe(true);
  expect(
    orders.fields
      .filter((field) => field.required)
      .map((field) => field.name)
      .sort(),
  ).toEqual(
    ["site", "asset_id", "type", "description", "opened_date", "status", "source_ref"].sort(),
  );
  const field = (name: string) => orders.fields.find((item) => item.name === name)!;
  expect(field("type")).toMatchObject({ type: "select", options: ["故障维修", "计划保养"] });
  expect(field("status")).toMatchObject({
    type: "select",
    options: ["待处理", "处理中", "已完成"],
  });
  expect(field("opened_date").type).toBe("date");

  const tools = [
    "feishu_site_profile_search",
    "feishu_assets_search",
    "feishu_downtime_events_search",
    "feishu_maintenance_work_orders_search",
    "feishu_pm_plans_search",
    "feishu_maintenance_work_orders_create",
  ];
  const technician = feishu.rbac.roles.technician!;
  expect([...technician.tools].sort()).toEqual([...tools].sort());
  expect(technician.approval).toEqual(["feishu_maintenance_work_orders_create"]);
  expect(technician.approver).not.toBe(true);

  // 和晨报的集成同一个租户、同一个签发方
  const pulse = requestFile.integrations.find((item) => item.id === "morning-plant-pulse")!;
  const diagnosis = requestFile.integrations.find((item) => item.id === "breakdown-diagnosis")!;
  expect(diagnosis.tenantIds).toEqual(pulse.tenantIds);
  expect(diagnosis.issuers).toEqual(pulse.issuers);
});

// approval-decision-channel：调用者令牌租户只能在飞书里批，演示配置要带飞书审批，名单里有主管，
// 建工单的工具不进 pageOnly（进了没处批，serve 起不来）。
test("approval-decision-channel: 演示配置带飞书审批，主管在名单里，建工单不进 pageOnly", () => {
  const example = JSON.parse(readFileSync(systemsExampleFile, "utf8")) as {
    systems: {
      connector: string;
      settings: { tenantId: string };
      rbac: { roles: Record<string, { approver?: boolean }> };
    }[];
    feishuApproval?: {
      approvers: { tenant: string; roles: Record<string, string> }[];
      pageOnly?: { tool: string }[];
    };
  };
  const approval = example.feishuApproval;
  expect(approval).toBeDefined();
  const feishu = example.systems.find(
    (s) => s.connector === "feishu" && s.settings.tenantId === "factory-demo",
  )!;
  expect(
    approval!.approvers.some(
      (a) => a.tenant === "factory-demo" && feishu.rbac.roles[a.roles.feishu!]?.approver === true,
    ),
  ).toBe(true);
  expect((approval!.pageOnly ?? []).map((entry) => entry.tool)).not.toContain(
    "feishu_maintenance_work_orders_create",
  );
});
