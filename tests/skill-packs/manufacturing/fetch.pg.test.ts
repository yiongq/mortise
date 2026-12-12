import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, test } from "vitest";
import { createFeishuConnector } from "../../../packages/connectors/src/feishu.js";
import { createGovernance } from "../../../packages/core/src/governance.js";
import {
  createAdminPool,
  installForTest,
  type Pool,
} from "../../../packages/core/test/postgres.js";
import { loadRequestConfig } from "../../../packages/server/src/config.js";
import { compileToolRegistry, createHttpServer } from "../../../packages/server/src/http.js";
import { actorUserId } from "../../../packages/server/src/identity.js";
import { generateCredential } from "../../../packages/server/src/principal.js";
import {
  builtinConnectorTypes,
  createRuntimeSystems,
} from "../../../packages/server/src/systems.js";
import { ROLE_CLAIM, TENANT_CLAIM } from "../../../packages/server/src/token.js";
import { claims, ec, signed } from "../../server/identity-fixture.js";
import { createFakeFeishu, json, searchOk } from "../../support/fake-feishu.js";
import {
  PULSE_TABLES,
  factoryCsv,
  factoryDir,
  feishuItems,
  filesIn,
  leaked,
  parseCsv,
  readReport,
  requestExampleFile,
  runScript,
  systemsExampleFile,
} from "./support.js";

// morning-brief 验收 8、9、10、14：真的服务入口和核心加数据库，飞书连接器接假的飞书应答
// （应答从 demo-data/factory/ 生成，日期和时刻列是飞书日期列的毫秒数），配置用 examples/ 里的样例。
const FEISHU_SECRET = "SENTINEL-feishu-app-secret-31c8";
const search = (table: string): string => `feishu_${table}_search`;

const systemsText = readFileSync(systemsExampleFile);
const example = JSON.parse(readFileSync(requestExampleFile, "utf8")) as {
  integrations: Record<string, unknown>[];
  issuers: { issuer: string; audience: string; jwksFile: string }[];
  [key: string]: unknown;
};
const integration = example.integrations.find((item) => item.id === "morning-plant-pulse") as {
  id: string;
  tenantIds: string[];
  tools: string[];
};
const issuer = example.issuers[0]!;
const tableIds = new Map(
  (
    JSON.parse(systemsText.toString("utf8")) as {
      systems: { settings: { tables: { name: string; tableId: string }[] } }[];
    }
  ).systems[0]!.settings.tables.map((table) => [table.tableId, table.name]),
);

const credential = generateCredential();
const scratch = mkdtempSync(join(tmpdir(), "mortise-fetch-pg-"));
const feishu = createFakeFeishu();
feishu.onApi((request) => {
  const match = /\/tables\/(tbl[A-Za-z0-9]+)\/records\/search\?page_size=(\d+)$/.exec(request.url);
  const table = match && tableIds.get(match[1]!);
  if (!table || request.method !== "POST") return json({ code: 1254004, msg: "x" });
  return searchOk(feishuItems(table));
});

let installed: Awaited<ReturnType<typeof installForTest>>;
let admin: Pool;
let server: Server;
let base: string;
let counter = 0;

beforeAll(async () => {
  installed = await installForTest();
  admin = createAdminPool();
  const types = builtinConnectorTypes.map((type) =>
    type.name === "feishu"
      ? {
          ...type,
          create: (options: Parameters<typeof type.create>[0]) =>
            createFeishuConnector({ ...options, fetch: feishu.fetch }),
        }
      : type,
  );
  const systems = createRuntimeSystems({
    demoEnabled: false,
    systemsConfig: systemsText,
    // 示例配置带 feishuApproval，加载器要飞书审批的三把值；这里只给占位值，取数不碰审批。
    env: {
      FEISHU_APP_SECRET: FEISHU_SECRET,
      FEISHU_APPROVAL_CALLBACK_TOKEN: "placeholder-callback-token-not-a-secret-0",
      FEISHU_APPROVAL_CALLBACK_KEY: "placeholder-callback-key-not-a-secret-000",
      FEISHU_APPROVAL_CONTEXT_KEY: "placeholder-context-key-not-a-secret-0000",
    },
    types,
  });
  const connectors = systems.map((binding) => binding.connector);
  writeFileSync(
    join(scratch, issuer.jwksFile),
    JSON.stringify({
      keys: [{ ...ec.publicKey.export({ format: "jwk" }), kid: "ES256", alg: "ES256" }],
    }),
  );
  const raw = {
    ...example,
    integrations: example.integrations.map((item) =>
      item.id === integration.id
        ? { ...item, credentialSha256: credential.credentialSha256 }
        : item,
    ),
  };
  const config = {
    ...loadRequestConfig(JSON.stringify(raw), {
      registeredTools: [...compileToolRegistry(connectors).keys()],
      systems: connectors.map((connector) => connector.system),
      baseDirectory: scratch,
    }),
    allowedHosts: [] as string[],
  };
  const governance = createGovernance({
    pool: installed.pools.mortise_app,
    systems,
    signer: {
      keyId: "synthetic-morning-brief-audit-key",
      privateKey: generateKeyPairSync("ed25519").privateKey,
    },
    approvalBaseUrl: config.approvalBaseUrl,
  });
  server = createHttpServer({ config, connectors, governance, approvals: governance });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected local address");
  base = `http://127.0.0.1:${address.port}`;
  config.allowedHosts.push(`127.0.0.1:${address.port}`);
});

afterAll(async () => {
  if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  await admin?.end();
  await installed?.cleanup();
  rmSync(scratch, { recursive: true, force: true });
});

/** 一个调用者本人的令牌：iss、aud、client_id、租户都取自样例配置，角色和 sub 由调用方定。 */
function actorToken(sub: string, role: string): string {
  const now = Math.floor(Date.now() / 1000);
  return signed(
    claims({
      iss: issuer.issuer,
      aud: issuer.audience,
      sub,
      iat: now,
      exp: now + 900,
      jti: `morning-brief-${sub}-${counter++}`,
      client_id: integration.id,
      [TENANT_CLAIM]: integration.tenantIds[0]!,
      [ROLE_CLAIM]: role,
    }),
  );
}

async function fetchAs(sub: string, role: string, tables: readonly string[] = PULSE_TABLES) {
  const out = join(scratch, `out-${counter++}`);
  const token = actorToken(sub, role);
  const result = await runScript(["--out", out, "--tables", tables.join(",")], {
    MORTISE_URL: base,
    MORTISE_PLATFORM_TOKEN: credential.credential,
    MORTISE_ACTOR_TOKEN: token,
  });
  const secrets = {
    平台凭证: credential.credential,
    调用者令牌: token,
    飞书应用密钥: FEISHU_SECRET,
  };
  return { out, result, secrets };
}

const manifest = JSON.parse(readFileSync(join(factoryDir, "manifest.json"), "utf8")) as {
  tables: Record<string, number>;
};

test("morning-brief 验收 8: 主管取回的数据和演示数据一致", async () => {
  const { out, result, secrets } = await fetchAs("supervisor-user", "supervisor");
  expect(result.code, result.stderr).toBe(0);
  const files = filesIn(out);
  for (const table of PULSE_TABLES)
    expect(
      files.get(`${table}.csv`)?.equals(factoryCsv(table)),
      `${table}.csv 和演示数据逐字节相同`,
    ).toBe(true);
  const { tables } = readReport(out);
  for (const table of PULSE_TABLES) {
    expect(tables[table], table).toEqual({
      status: "ok",
      rows: manifest.tables[table],
      trace_id: expect.stringMatching(/^[0-9a-f]{32}$/),
    });
  }
  expect([...files.keys()].sort()).toEqual(
    [...PULSE_TABLES.map((table) => `${table}.csv`), "fetch_report.json"].sort(),
  );
  // 凭据不进文件、标准输出、标准错误（验收 11 对第 8 条运行的要求）
  expect(leaked(result, out, secrets)).toEqual([]);
});

test("morning-brief 验收 9: 班组长看不到的表和列照实记", async () => {
  const before = feishu.calls().length;
  const { out, result, secrets } = await fetchAs("shift-lead-user", "shift_lead");
  expect(result.code, result.stderr).toBe(0);
  const files = filesIn(out);
  const { tables } = readReport(out);

  // 维修工单：没有这个工具，Mortise 回 404，记 not_visible，没有 CSV，飞书那边也没人去读
  expect(tables.maintenance_work_orders).toMatchObject({ status: "not_visible" });
  expect(tables.maintenance_work_orders).not.toHaveProperty("rows");
  expect(files.has("maintenance_work_orders.csv")).toBe(false);
  const maintenanceId = [...tableIds].find(([, name]) => name === "maintenance_work_orders")![0];
  expect(
    feishu
      .calls()
      .slice(before)
      .some((call) => call.url.includes(maintenanceId)),
  ).toBe(false);

  // 物料表：std_cost 列被抹掉，其余列和演示数据一样
  const parts = parseCsv(factoryCsv("parts").toString("utf8"));
  const cost = parts[0]!.indexOf("std_cost");
  expect(cost).toBeGreaterThan(-1);
  const withoutCost =
    parts.map((line) => line.filter((_, i) => i !== cost).join(",")).join("\n") + "\n";
  expect(files.get("parts.csv")?.toString("utf8")).toBe(withoutCost);
  expect(files.get("parts.csv")?.toString("utf8")).not.toContain("std_cost");

  // 报告：只在 parts 下记了 std_cost 被抹掉，别的表没有 masked
  expect(tables.parts).toEqual({
    status: "ok",
    rows: manifest.tables.parts,
    masked: ["std_cost"],
    trace_id: expect.stringMatching(/^[0-9a-f]{32}$/),
  });
  for (const table of PULSE_TABLES.filter((name) => name !== "parts"))
    expect(tables[table], table).not.toHaveProperty("masked");

  // 其余六张表和演示数据逐字节相同
  for (const table of PULSE_TABLES.filter(
    (name) => name !== "parts" && name !== "maintenance_work_orders",
  )) {
    expect(files.get(`${table}.csv`)?.equals(factoryCsv(table)), table).toBe(true);
    expect(tables[table], table).toEqual({
      status: "ok",
      rows: manifest.tables[table],
      trace_id: expect.stringMatching(/^[0-9a-f]{32}$/),
    });
  }
  expect(leaked(result, out, secrets)).toEqual([]);
});

test("morning-brief 验收 10: 每张表的读取记在发起人名下", async () => {
  const sub = "supervisor-audit-user";
  const tenant = integration.tenantIds[0]!;
  const seq = async (): Promise<number> =>
    (
      await admin.query(
        "SELECT coalesce(max(seq), 0)::int AS seq FROM mortise.audit_records WHERE tenant_id = $1",
        [tenant],
      )
    ).rows[0].seq as number;
  const before = await seq();

  const { result } = await fetchAs(sub, "supervisor");
  expect(result.code, result.stderr).toBe(0);

  const { rows } = await admin.query(
    "SELECT event FROM mortise.audit_records WHERE tenant_id = $1 AND seq > $2 ORDER BY seq",
    [tenant, before],
  );
  const events = rows.map((row) => row.event as Record<string, unknown>);
  // 正好多了 8 条，每张表一条
  expect(events).toHaveLength(8);
  expect(events.map((event) => event.tool).sort()).toEqual(PULSE_TABLES.map(search).sort());
  for (const event of events) {
    expect(event.kind).toBe("tool_call");
    expect(event.decision).toBe("ALLOW");
    expect(event.effect).toBe("read");
    expect(event.system).toBe("feishu");
    expect(event.role).toBe("supervisor");
    // 调用者是主管令牌对应的用户编号，不是服务账号
    expect(event.user_id).toBe(actorUserId(issuer.issuer, sub));
    expect(String(event.user_id).startsWith("service:")).toBe(false);
    expect(event.via).toBe(integration.id);
  }
});

test("morning-brief 验收 14: 演示集成不认只带平台凭证的请求", async () => {
  // 集成里没有 serviceAccount，所以没有调用者令牌就没有身份
  for (const item of example.integrations)
    expect(Object.keys(item)).not.toContain("serviceAccount");
  expect([...integration.tools].sort()).toEqual(PULSE_TABLES.map(search).sort());

  const calls = feishu.calls().length;
  const url = `${base}/api/v1/tools/${search("site_profile")}`;
  const post = (headers: Record<string, string>, path = url, body: unknown = {}) =>
    fetch(path, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    });
  const platform = { authorization: `Bearer ${credential.credential}` };

  expect((await post(platform)).status).toBe(401);
  expect((await post({ ...platform, "x-actor-token": "" })).status).toBe(401);
  expect((await post({ ...platform, "x-actor-token": "not-a-token" })).status).toBe(401);
  // MCP 入口同样不认
  const mcp = await fetch(`${base}/mcp`, {
    method: "POST",
    headers: {
      ...platform,
      accept: "application/json, text/event-stream",
      "content-type": "application/json",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: search("site_profile"), arguments: {} },
    }),
  });
  expect(mcp.status).toBe(401);
  // 一个飞书请求都没发出去
  expect(feishu.calls()).toHaveLength(calls);

  // 对照：同样的请求带上调用者令牌就取得到数据，说明上面的 401 是因为没有令牌
  const withToken = await post({
    ...platform,
    "x-actor-token": actorToken("someone", "supervisor"),
  });
  expect(withToken.status).toBe(200);
  expect(((await withToken.json()) as { kind: string }).kind).toBe("ok");
  expect(feishu.calls().length).toBe(calls + 1);
});
