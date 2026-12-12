import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { createWebSessionStore } from "../../packages/core/src/web-session.js";
import { withTenantTx } from "../../packages/core/src/tenant-tx.js";
import { installForTest, Pool } from "../../packages/core/test/postgres.js";

let installed: Awaited<ReturnType<typeof installForTest>>;
beforeAll(async () => {
  installed = await installForTest();
});
afterAll(async () => {
  await installed?.cleanup();
});

const hash = (input: string) => createHash("sha256").update(input).digest("hex");
const at = new Date(Date.now() - 60_000);
const record = (tenantId: string, sid: string, expiresAt = new Date(at.getTime() + 900_000)) => ({
  tenantId,
  sidHash: hash(sid),
  principal: { tenantId, userId: "actor:synthetic", role: "boss", via: "integration" },
  trustDigest: hash("trust"),
  createdAt: at.toISOString(),
  actorExpiresAt: new Date(at.getTime() + 900_000).toISOString(),
  expiresAt: expiresAt.toISOString(),
});
const sql = (pool: Pool, tenant: string, statement: string, values: unknown[] = []) =>
  withTenantTx(pool, tenant, (client) => client.query(statement, values));
const insert = (
  pool: Pool,
  tenant: string,
  r: ReturnType<typeof record>,
  principal: unknown = r.principal,
  revoked: Date | null = null,
) =>
  sql(
    pool,
    tenant,
    `INSERT INTO mortise.web_sessions
    (tenant_id, sid_hash, principal, trust_digest, created_at, actor_expires_at, expires_at, revoked_at)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [
      r.tenantId,
      r.sidHash,
      principal,
      r.trustDigest,
      r.createdAt,
      r.actorExpiresAt,
      r.expiresAt,
      revoked,
    ],
  );

describe("03 验收 7: 会话生命周期与伪造拒绝", () => {
  test("app 不能改身份、延期、删除或恢复，worker 无任何会话权限", async () => {
    const { mortise_app: app, mortise_worker: worker } = installed.pools;
    const store = createWebSessionStore({ pool: app, now: () => at });
    const r = record("permissions", "live");
    await store.create(r);
    for (const statement of [
      "UPDATE mortise.web_sessions SET principal = '{}'::jsonb",
      "UPDATE mortise.web_sessions SET tenant_id = 'other'",
      "UPDATE mortise.web_sessions SET sid_hash = repeat('a', 64)",
      "UPDATE mortise.web_sessions SET trust_digest = repeat('a', 64)",
      "UPDATE mortise.web_sessions SET created_at = created_at - interval '1 second'",
      "UPDATE mortise.web_sessions SET expires_at = expires_at + interval '1 minute'",
      "UPDATE mortise.web_sessions SET actor_expires_at = actor_expires_at + interval '1 minute'",
      "DELETE FROM mortise.web_sessions",
      "TRUNCATE mortise.web_sessions",
      "ALTER TABLE mortise.web_sessions ADD COLUMN forbidden text",
    ])
      await expect(sql(app, r.tenantId, statement)).rejects.toMatchObject({ code: "42501" });
    await expect(
      sql(app, r.tenantId, "UPDATE mortise.web_sessions SET revoked_at = NULL"),
    ).rejects.toMatchObject({ code: "42501" });
    await expect(
      insert(app, r.tenantId, record(r.tenantId, "pre-revoked"), r.principal, at),
    ).rejects.toMatchObject({ code: "42501" });
    for (const statement of [
      "SELECT * FROM mortise.web_sessions",
      "INSERT INTO mortise.web_sessions (tenant_id) VALUES ('A')",
      "UPDATE mortise.web_sessions SET revoked_at = now()",
      "DELETE FROM mortise.web_sessions",
      "TRUNCATE mortise.web_sessions",
    ])
      await expect(sql(worker, r.tenantId, statement)).rejects.toMatchObject({ code: "42501" });
    await store.revoke(r.tenantId, r.sidHash);
    const snapshot = (await sql(app, r.tenantId, "SELECT * FROM mortise.web_sessions")).rows;
    await store.revoke(r.tenantId, r.sidHash);
    await store.revoke(r.tenantId, hash("missing"));
    for (const value of [null, new Date(at.getTime() + 1)])
      expect(
        await sql(app, r.tenantId, "UPDATE mortise.web_sessions SET revoked_at = $1", [value]),
      ).toMatchObject({ rowCount: 0 });
    expect((await sql(app, r.tenantId, "SELECT * FROM mortise.web_sessions")).rows).toEqual(
      snapshot,
    );
    expect(await store.find(r.tenantId, r.sidHash)).toBeNull();
  });

  test("CHECK、复合键及租户 RLS 拒绝伪造，缺少租户 GUC 看不到数据", async () => {
    const app = installed.pools.mortise_app;
    const store = createWebSessionStore({ pool: app, now: () => at });
    const r = record("isolation-a", "shared");
    const b = record("isolation-b", "shared");
    await store.create(r);
    await store.create(b);
    await expect(store.create(r)).rejects.toMatchObject({ code: "23505" });
    for (const p of [{}, { tenantId: null }, { tenantId: "other" }, []])
      await expect(
        insert(app, r.tenantId, record(r.tenantId, JSON.stringify(p)), p),
      ).rejects.toMatchObject({ code: "23514" });
    for (const bad of [
      { ...r, sidHash: "plaintext" },
      { ...r, sidHash: "A".repeat(64) },
      { ...r, trustDigest: "B".repeat(64) },
      { ...r, expiresAt: r.createdAt },
      { ...r, expiresAt: new Date(at.getTime() + 900_001).toISOString() },
      {
        ...r,
        expiresAt: new Date(at.getTime() + 900_001).toISOString(),
        actorExpiresAt: new Date(at.getTime() + 3_600_000).toISOString(),
      },
      { ...r, actorExpiresAt: r.createdAt },
    ])
      await expect(insert(app, r.tenantId, bad)).rejects.toMatchObject({ code: "23514" });
    await expect(insert(app, r.tenantId, record(b.tenantId, "cross-write"))).rejects.toMatchObject({
      code: "42501",
    });
    expect((await sql(app, r.tenantId, "SELECT tenant_id FROM mortise.web_sessions")).rows).toEqual(
      [{ tenant_id: r.tenantId }],
    );
    expect(
      await sql(
        app,
        r.tenantId,
        "UPDATE mortise.web_sessions SET revoked_at = now() WHERE tenant_id = $1",
        [b.tenantId],
      ),
    ).toMatchObject({ rowCount: 0 });
    expect((await app.query("SELECT * FROM mortise.web_sessions")).rows).toEqual([]);
    expect(await store.find("isolation-other", r.sidHash)).toBeNull();
    await store.revoke(r.tenantId, r.sidHash);
    expect(await store.find(b.tenantId, b.sidHash)).toEqual(b);
    const expiredStore = createWebSessionStore({ pool: app, now: () => new Date(b.expiresAt) });
    expect(await expiredStore.find(b.tenantId, b.sidHash)).toBeNull();
    const boundary = {
      ...record("boundary", "exactly-fifteen-minutes"),
      actorExpiresAt: new Date(at.getTime() + 3_600_000).toISOString(),
    };
    await insert(app, boundary.tenantId, boundary);
    expect(await store.find(boundary.tenantId, boundary.sidHash)).toEqual(boundary);
  });

  test("同租户多个会话精确按哈希读取和撤销，错误哈希不得选中任一身份", async () => {
    const app = installed.pools.mortise_app;
    const store = createWebSessionStore({ pool: app, now: () => at });
    const a = record("same-tenant", "alice");
    const b = record("same-tenant", "bob");
    b.principal.userId = "actor:bob";
    await store.create(a);
    await store.create(b);
    expect(await store.find(a.tenantId, hash("unknown"))).toBeNull();
    expect(await store.find(a.tenantId, a.sidHash)).toEqual(a);
    expect(await store.find(b.tenantId, b.sidHash)).toEqual(b);
    await store.revoke(a.tenantId, hash("unknown"));
    expect(await store.find(a.tenantId, a.sidHash)).toEqual(a);
    expect(await store.find(b.tenantId, b.sidHash)).toEqual(b);
    await store.revoke(a.tenantId, a.sidHash);
    expect(await store.find(a.tenantId, a.sidHash)).toBeNull();
    expect(await store.find(b.tenantId, b.sidHash)).toEqual(b);
  });

  test("只读查询与撤销提交屏障：此前已读身份可完成，此后读取失败", async () => {
    const app = installed.pools.mortise_app;
    const second = new Pool(installed.configs.mortise_app);
    const firstStore = createWebSessionStore({ pool: app, now: () => at });
    const secondStore = createWebSessionStore({ pool: second, now: () => at });
    const r = record("logout-barrier", "session");
    await firstStore.create(r);
    const client = await app.connect();
    const query = client.query.bind(client);
    let reached!: () => void;
    let resume!: () => void;
    const readDone = new Promise<void>((resolve) => {
      reached = resolve;
    });
    const proceed = new Promise<void>((resolve) => {
      resume = resolve;
    });
    const spy = vi.spyOn(client, "query").mockImplementation((async (
      statement: string,
      values?: unknown[],
    ) => {
      const result = await query(statement, values);
      if (statement.includes("FROM mortise.web_sessions")) {
        expect((await query("SHOW transaction_read_only")).rows[0].transaction_read_only).toBe(
          "on",
        );
        reached();
        await proceed;
      }
      return result;
    }) as typeof client.query);
    client.release();
    const inFlight = firstStore.find(r.tenantId, r.sidHash);
    try {
      await Promise.race([
        readDone,
        inFlight.then(() => {
          throw new Error("query barrier not reached");
        }),
      ]);
      await secondStore.revoke(r.tenantId, r.sidHash);
      expect(await secondStore.find(r.tenantId, r.sidHash)).toBeNull();
    } finally {
      resume();
      try {
        expect(await inFlight).toEqual(r);
      } finally {
        spy.mockRestore();
        await second.end();
      }
    }
    expect(await firstStore.find(r.tenantId, r.sidHash)).toBeNull();
    expect(
      (await app.query("SELECT current_setting('app.tenant_id', true) AS tenant")).rows,
    ).toEqual([{ tenant: "" }]);
  });

  test("真库查询失败向上传播，不伪装成未登录且连接恢复可用", async () => {
    const app = installed.pools.mortise_app;
    const owner = installed.pools.mortise_owner;
    const store = createWebSessionStore({ pool: app, now: () => at });
    const r = record("database-failure", "session");
    await store.create(r);
    await owner.query("REVOKE SELECT ON mortise.web_sessions FROM mortise_app");
    try {
      await expect(store.find(r.tenantId, r.sidHash)).rejects.toMatchObject({ code: "42501" });
    } finally {
      await owner.query("GRANT SELECT ON mortise.web_sessions TO mortise_app");
    }
    expect(await store.find(r.tenantId, r.sidHash)).toEqual(r);
  });
});

describe("03 验收 13: 迁移回退兼容与浏览器门禁（核心数据库部分）", () => {
  test("FORCE RLS 下 owner 只能清本租户到期行、单向撤销；策略和索引范围明确", async () => {
    const { mortise_app: app, mortise_owner: owner } = installed.pools;
    const store = createWebSessionStore({ pool: app, now: () => at });
    const expired = record("cleanup-a", "expired", new Date(at.getTime() + 1000));
    const live = record("cleanup-a", "live");
    const other = record("cleanup-b", "expired", new Date(at.getTime() + 1000));
    for (const r of [expired, live, other]) await store.create(r);
    expect((await owner.query("SELECT * FROM mortise.web_sessions")).rows).toEqual([]);
    expect(
      (await sql(owner, live.tenantId, "SELECT tenant_id FROM mortise.web_sessions")).rows,
    ).toEqual([{ tenant_id: live.tenantId }, { tenant_id: live.tenantId }]);
    expect(await sql(owner, live.tenantId, "DELETE FROM mortise.web_sessions")).toMatchObject({
      rowCount: 1,
    });
    expect(
      (await sql(owner, live.tenantId, "SELECT sid_hash FROM mortise.web_sessions")).rows,
    ).toEqual([{ sid_hash: live.sidHash }]);
    expect(
      (await sql(owner, other.tenantId, "SELECT sid_hash FROM mortise.web_sessions")).rows,
    ).toEqual([{ sid_hash: other.sidHash }]);
    expect(await sql(owner, live.tenantId, "DELETE FROM mortise.web_sessions")).toMatchObject({
      rowCount: 0,
    });
    await expect(
      sql(owner, live.tenantId, "UPDATE mortise.web_sessions SET revoked_at = NULL"),
    ).rejects.toMatchObject({ code: "42501" });
    expect(
      await sql(owner, live.tenantId, "UPDATE mortise.web_sessions SET revoked_at = now()"),
    ).toMatchObject({ rowCount: 1 });
    expect(
      await sql(owner, live.tenantId, "UPDATE mortise.web_sessions SET revoked_at = NULL"),
    ).toMatchObject({ rowCount: 0 });
    expect(
      await sql(owner, live.tenantId, "UPDATE mortise.web_sessions SET revoked_at = now()"),
    ).toMatchObject({ rowCount: 0 });
    expect(await store.find(live.tenantId, live.sidHash)).toBeNull();
    expect(await sql(owner, other.tenantId, "DELETE FROM mortise.web_sessions")).toMatchObject({
      rowCount: 1,
    });
    expect(
      (
        await owner.query(`SELECT relrowsecurity, relforcerowsecurity, pg_get_userbyid(relowner) AS owner
      FROM pg_class WHERE oid = 'mortise.web_sessions'::regclass`)
      ).rows,
    ).toEqual([{ relrowsecurity: true, relforcerowsecurity: true, owner: "mortise_owner" }]);
    const policies = (
      await owner.query(
        "SELECT roles, cmd FROM pg_policies WHERE schemaname='mortise' AND tablename='web_sessions'",
      )
    ).rows;
    expect(policies).toHaveLength(6);
    expect(
      policies.every(
        (p) =>
          ["{mortise_app}", "{mortise_owner}"].includes(String(p.roles)) ||
          (Array.isArray(p.roles) &&
            p.roles.length === 1 &&
            ["mortise_app", "mortise_owner"].includes(p.roles[0])),
      ),
    ).toBe(true);
    expect(policies.some((p) => p.cmd === "ALL")).toBe(false);
    expect(
      (
        await owner.query(
          "SELECT indexname FROM pg_indexes WHERE schemaname='mortise' AND tablename='web_sessions' ORDER BY indexname",
        )
      ).rows,
    ).toEqual([{ indexname: "web_sessions_expiry" }, { indexname: "web_sessions_pkey" }]);
  });
});
