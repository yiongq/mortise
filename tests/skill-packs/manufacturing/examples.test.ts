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
    settings: { appId: string; tables: { name: string; fields: { name: string }[] }[] };
    rbac: { roles: Record<string, { tools: string[]; mask?: string[]; approver?: boolean }> };
  }[];
};
const requestFile = JSON.parse(readFileSync(requestExampleFile, "utf8")) as {
  integrations: {
    id: string;
    credentialSha256: string;
    tools: string[];
    serviceAccount?: unknown;
  }[];
  issuers: { jwksFile: string }[];
};
const search = (table: string): string => `feishu_${table}_search`;

test("演示配置能被仓库真正的加载器读入", () => {
  // 系统配置：照 `serve` 的做法，带上 requiredEnv 里的变量名，连接器按文件里的设置建出来
  const systems = createRuntimeSystems({
    demoEnabled: false,
    systemsConfig: readFileSync(systemsExampleFile),
    env: { FEISHU_APP_SECRET: "placeholder-not-a-secret" },
  });
  const connectors = systems.map((binding) => binding.connector);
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
