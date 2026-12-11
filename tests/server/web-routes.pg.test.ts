import { generateKeyPairSync, randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createAdminPool, installForTest, Pool } from "../../packages/core/test/postgres.js";
import { withTenantTx } from "../../packages/core/src/tenant-tx.js";
import { assertWebSessionStorage } from "../../packages/server/src/database-role.js";
import { startServe } from "../../packages/server/src/cli/serve.js";
import { companyWebFixture, formFields, origin, webFixture } from "./web-route-fixture.js";

let installed: Awaited<ReturnType<typeof installForTest>>;
let admin: Pool;
let f: ReturnType<typeof webFixture>;
// Deciding takes a company login (approval-decision-channel); token sessions only read.
let c: Awaited<ReturnType<typeof companyWebFixture>>;
beforeAll(async () => {
  installed = await installForTest();
  admin = createAdminPool();
  f = webFixture(installed.pools.mortise_app);
  c = await companyWebFixture(installed.pools.mortise_app);
});
afterAll(async () => {
  await c?.close();
  await f?.close();
  await admin?.end();
  await installed?.cleanup();
});

test("03 验收 11: 真库非空失败列表呈现五字段和上限提示，隔离系统与租户", async () => {
  const rows = [
    { tenant: "tenant-a", system: "demo", operation: "visible-synthetic-write", id: randomUUID() },
    {
      tenant: "tenant-a",
      system: "other-system",
      operation: "hidden-system-write",
      id: randomUUID(),
    },
    { tenant: "tenant-b", system: "demo", operation: "hidden-tenant-write", id: randomUUID() },
  ];
  const createdAt = "2026-11-15T01:02:03.000Z";
  for (const row of rows)
    await withTenantTx(installed.pools.mortise_app, row.tenant, (client) =>
      client.query(
        `INSERT INTO mortise.outbox
      (tenant_id, id, system, operation, payload, idempotency_key, status, attempts, next_at, created_at)
      VALUES ($1,$2,$3,$4,'{"secret":"private-payload-marker"}',$5,'failed',7,$6,$6)`,
        [row.tenant, row.id, row.system, row.operation, `private-key-${row.id}`, createdAt],
      ),
    );
  try {
    const user = await f.login();
    const response = await f.request("/deliveries/failed", { headers: { cookie: user.cookie } });
    expect(response.status).toBe(200);
    const html = await response.text();
    for (const value of [
      rows[0].id,
      rows[0].system,
      rows[0].operation,
      "<dd>7</dd>",
      `datetime="${createdAt}"`,
      "2026-11-15 01:02:03 UTC",
      "仅显示最近 100 条",
    ])
      expect(html).toContain(value);
    for (const row of rows.slice(1)) {
      expect(html).not.toContain(row.id);
      expect(html).not.toContain(row.operation);
    }
    expect(html).not.toContain("other-system");
    expect(html).not.toContain("private-payload-marker");
    expect(html).not.toContain("private-key-");
  } finally {
    await admin.query("DELETE FROM mortise.outbox WHERE id = ANY($1)", [rows.map((row) => row.id)]);
  }
});

describe("03 验收 9: 真库网页登录与审批重读", () => {
  test("登录→列表→详情→批准→重读，批准没有执行业务", async () => {
    const approval = await c.seed("requester", "tenant-casdoor-a");
    const user = await c.companyLogin();
    const list = await c.request("/approvals", { headers: { cookie: user.cookie } });
    expect(list.status).toBe(200);
    expect(await list.text()).toContain(approval.id);
    const path = `/approvals/${approval.id}`;
    const detail = await c.request(path, { headers: { cookie: user.cookie } });
    const fields = formFields(await detail.text(), `${path}/decision`, "approved");
    const decision = await c.post(`${path}/decision`, fields, user.cookie);
    expect(decision.status).toBe(303);
    expect(decision.headers.get("location")).toBe(path);
    const final = await c.request(path, { headers: { cookie: user.cookie } });
    const html = await final.text();
    expect(html).toContain("已批准，等待原发起人重试");
    expect(html).not.toContain(`action="${path}/decision"`);
    const row = (
      await admin.query("SELECT status, consumed_at FROM mortise.approvals WHERE id=$1", [
        approval.id,
      ])
    ).rows[0];
    expect(row).toEqual({ status: "approved", consumed_at: null });
    expect((await admin.query("SELECT count(*)::int AS n FROM mortise.outbox")).rows[0].n).toBe(0);
  });
});

describe("03 验收 10: 真库两人相反决定经过网页路由", () => {
  test("两次并发 POST 都回详情，最终状态与唯一决定审计一致", async () => {
    const approval = await c.seed("requester", "tenant-casdoor-a");
    const path = `/approvals/${approval.id}`;
    const users = await Promise.all([c.companyLogin("first"), c.companyLogin("second")]);
    const forms = await Promise.all(
      users.map(async (user, i) => {
        const page = await c.request(path, { headers: { cookie: user.cookie } });
        return formFields(await page.text(), `${path}/decision`, i === 0 ? "approved" : "denied");
      }),
    );
    // Separate authenticated connections can contend at the core's conditional UPDATE.
    const concurrentPool = new Pool({ ...installed.configs.mortise_app, max: 4 });
    const concurrent = await companyWebFixture(concurrentPool);
    // Trust keys/config are identical only within a fixture, so use its own two sessions.
    try {
      const actors = await Promise.all([
        concurrent.companyLogin("first"),
        concurrent.companyLogin("second"),
      ]);
      const competingForms = await Promise.all(
        actors.map(async (user, i) => {
          const page = await concurrent.request(path, { headers: { cookie: user.cookie } });
          return formFields(await page.text(), `${path}/decision`, i === 0 ? "approved" : "denied");
        }),
      );
      const results = await Promise.all(
        actors.map((user, i) =>
          concurrent.post(`${path}/decision`, competingForms[i], user.cookie),
        ),
      );
      expect(results.map((r) => r.status)).toEqual([303, 303]);
      const state = (
        await admin.query("SELECT status FROM mortise.approvals WHERE id=$1", [approval.id])
      ).rows[0].status;
      expect(["approved", "denied"]).toContain(state);
      for (const user of actors) {
        const final = await concurrent.request(path, { headers: { cookie: user.cookie } });
        expect(await final.text()).toContain(
          state === "approved" ? "已批准，等待原发起人重试" : "已拒绝",
        );
      }
      const audit = await admin.query(
        "SELECT event FROM mortise.audit_records WHERE event->>'approval_id'=$1 AND event->>'kind'='approval_decision'",
        [approval.id],
      );
      expect(audit.rows).toHaveLength(1);
      expect(audit.rows[0].event.decision).toBe(state);
      // Earlier independently rendered forms cannot change the winning state either.
      expect((await c.post(`${path}/decision`, forms[0], users[0].cookie)).status).toBe(303);
      expect(
        (await admin.query("SELECT status FROM mortise.approvals WHERE id=$1", [approval.id]))
          .rows[0].status,
      ).toBe(state);
    } finally {
      await concurrent.close();
      await concurrentPool.end();
    }
  });
});

describe("03 验收 13: 启用网页的启动存储预检", () => {
  async function start(webEnabled = true) {
    const dir = f.identity.dir;
    await writeFile(join(dir, "csrf.key"), Buffer.alloc(32, 21), { mode: 0o600 });
    await writeFile(
      join(dir, "audit.pem"),
      generateKeyPairSync("ed25519").privateKey.export({ type: "pkcs8", format: "pem" }),
      { mode: 0o600 },
    );
    const raw = {
      ...f.identity.raw,
      integrations: [],
      issuers: [],
      allowedHosts: [new URL(origin).host],
      allowedOrigins: [origin],
      approvalBaseUrl: `${origin}/approvals`,
      ...(webEnabled ? { web: { origin, csrfKeyFile: "csrf.key" } } : {}),
    };
    await writeFile(join(dir, "request.json"), JSON.stringify(raw));
    return startServe({
      SERVER_CONFIG_FILE: join(dir, "request.json"),
      SERVER_PORT: "0",
      DATABASE_URL: installed.configs.mortise_app.connectionString,
      AUDIT_SIGNING_KEY_FILE: join(dir, "audit.pem"),
      AUDIT_SIGNING_KEY_ID: "synthetic-web-startup",
    });
  }
  test("完整迁移可启动；缺表和缺权限拒绝启动；旧配置仍可启动", async () => {
    await expect(assertWebSessionStorage(installed.pools.mortise_app)).resolves.toBeUndefined();
    const healthy = await start();
    expect(await healthy.ready()).toBe(true);
    await healthy.stop();
    for (const [breakSql, restoreSql] of [
      [
        "REVOKE USAGE ON SCHEMA mortise FROM mortise_app",
        "GRANT USAGE ON SCHEMA mortise TO mortise_app",
      ],
      [
        "ALTER TABLE mortise.web_sessions RENAME TO web_sessions_missing",
        "ALTER TABLE mortise.web_sessions_missing RENAME TO web_sessions",
      ],
      [
        "REVOKE SELECT ON mortise.web_sessions FROM mortise_app",
        "GRANT SELECT ON mortise.web_sessions TO mortise_app",
      ],
      [
        "REVOKE UPDATE(revoked_at) ON mortise.web_sessions FROM mortise_app",
        "GRANT UPDATE(revoked_at) ON mortise.web_sessions TO mortise_app",
      ],
      [
        "GRANT UPDATE(principal) ON mortise.web_sessions TO mortise_app",
        "REVOKE UPDATE(principal) ON mortise.web_sessions FROM mortise_app",
      ],
      [
        "GRANT SELECT ON mortise.web_sessions TO mortise_worker",
        "REVOKE SELECT ON mortise.web_sessions FROM mortise_worker",
      ],
      [
        "ALTER TABLE mortise.web_sessions NO FORCE ROW LEVEL SECURITY",
        "ALTER TABLE mortise.web_sessions FORCE ROW LEVEL SECURITY",
      ],
      [
        "CREATE POLICY unsafe_web_update ON mortise.web_sessions FOR UPDATE TO mortise_app USING (true) WITH CHECK (true)",
        "DROP POLICY unsafe_web_update ON mortise.web_sessions",
      ],
    ]) {
      await admin.query(breakSql);
      try {
        await expect(start()).rejects.toThrow("web session storage rejected");
        const legacy = await start(false);
        expect(await legacy.ready()).toBe(true);
        await legacy.stop();
      } finally {
        await admin.query(restoreSql);
      }
    }
    await expect(assertWebSessionStorage(installed.pools.mortise_app)).resolves.toBeUndefined();
  });
});
