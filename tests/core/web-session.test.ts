import { createHash } from "node:crypto";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { createWebSessionStore } from "../../packages/core/src/web-session.js";
import { withTenantTx } from "../../packages/core/src/tenant-tx.js";
import { createTestDatabase } from "../../packages/core/test/pglite.js";
import type { WebSessionRecord } from "../../packages/core/src/web-session.js";

let db: Awaited<ReturnType<typeof createTestDatabase>>;
beforeAll(async () => {
  db = await createTestDatabase();
});
afterAll(async () => {
  await db?.close();
});

const at = new Date("2026-11-16T00:00:00.000Z");
const hash = (input: string) => createHash("sha256").update(input).digest("hex");
const session = (
  tenantId: string,
  sidHash = hash(tenantId),
): Omit<WebSessionRecord, "revokedAt"> => ({
  tenantId,
  sidHash,
  principal: { tenantId, userId: "actor:synthetic", role: "boss", via: "integration" },
  trustDigest: hash("configuration"),
  createdAt: at.toISOString(),
  actorExpiresAt: new Date(at.getTime() + 900_000).toISOString(),
  expiresAt: new Date(at.getTime() + 900_000).toISOString(),
});

test("03 验收 7: 会话只按租户和哈希查询，过期或撤销后失效", async () => {
  let clock = at;
  const store = createWebSessionStore({ pool: db.pool, now: () => clock });
  const a = session("session-a");
  const b = session("session-b", a.sidHash);
  await store.create(a);
  await store.create(b);
  expect(await store.find(a.tenantId, a.sidHash)).toMatchObject(a);
  expect(await store.find("session-other", a.sidHash)).toBeNull();
  await store.revoke(a.tenantId, a.sidHash);
  await store.revoke(a.tenantId, a.sidHash);
  expect(await store.find(a.tenantId, a.sidHash)).toBeNull();
  expect(await store.find(b.tenantId, b.sidHash)).toMatchObject(b);
  clock = new Date(at.getTime() + 900_000);
  expect(await store.find(b.tenantId, b.sidHash)).toBeNull();
  await expect(db.pool.query("SELECT * FROM mortise.web_sessions")).resolves.toBeDefined();
});

test("03 验收 7: 创建拒绝不完整身份和超期，数据库故障不伪装缺失", async () => {
  const store = createWebSessionStore({ pool: db.pool, now: () => at });
  const good = session("session-validation");
  await expect(
    store.create({ ...good, expiresAt: new Date(at.getTime() + 900_001).toISOString() }),
  ).rejects.toThrow();
  await expect(
    store.create({ ...good, principal: { ...good.principal, tenantId: "other" } }),
  ).rejects.toThrow();
  await expect(store.create({ ...good, sidHash: "plaintext-sid" })).rejects.toThrow();
  const unavailable = vi
    .spyOn(db.pool, "connect")
    .mockRejectedValue(new Error("database unavailable"));
  try {
    await expect(store.find(good.tenantId, good.sidHash)).rejects.toThrow("database unavailable");
    await expect(store.create(good)).rejects.toThrow("database unavailable");
    await expect(store.revoke(good.tenantId, good.sidHash)).rejects.toThrow("database unavailable");
  } finally {
    unavailable.mockRestore();
  }
});

test("03 验收 7: app 只能单向撤销，不能改身份、延期或删除", async () => {
  const store = createWebSessionStore({ pool: db.pool, now: () => at });
  const record = session("session-permission");
  await store.create(record);
  const sql = async (statement: string, params: unknown[] = []) =>
    withTenantTx(db.pool, record.tenantId, (client) => client.query(statement, params));
  await expect(sql("UPDATE mortise.web_sessions SET principal = '{}'::jsonb")).rejects.toThrow();
  await expect(
    sql("UPDATE mortise.web_sessions SET expires_at = expires_at + interval '1 minute'"),
  ).rejects.toThrow();
  await expect(sql("DELETE FROM mortise.web_sessions")).rejects.toThrow();
  await store.revoke(record.tenantId, record.sidHash);
  expect(await sql("UPDATE mortise.web_sessions SET revoked_at = NULL")).toMatchObject({
    rowCount: 0,
  });
  expect(await store.find(record.tenantId, record.sidHash)).toBeNull();
});

test("03 验收 7: 复现数据库 CHECK 不得放过缺失或 null 的 tenantId", async () => {
  for (const principal of [{}, { tenantId: null }]) {
    await expect(
      withTenantTx(db.pool, "check-tenant", (client) =>
        client.query(
          `INSERT INTO mortise.web_sessions
           (tenant_id, sid_hash, principal, trust_digest, created_at, actor_expires_at, expires_at)
           VALUES ($1, $2, $3, $4, $5, $6, $6)`,
          [
            "check-tenant",
            hash(JSON.stringify(principal)),
            principal,
            hash("trust"),
            at,
            new Date(at.getTime() + 60_000),
          ],
        ),
      ),
    ).rejects.toMatchObject({ code: "23514" });
  }
});

test("03 验收 7: 复现会话在插入后到期必须回滚，不能成功提交", async () => {
  const record = session("expires-before-commit");
  let clock = at;
  const client = await db.pool.connect();
  const query = client.query.bind(client);
  const spy = vi.spyOn(client, "query").mockImplementation((async (
    sql: string,
    values?: unknown[],
  ) => {
    const result = await query(sql, values);
    if (sql.includes("INSERT INTO mortise.web_sessions")) clock = new Date(record.expiresAt);
    return result;
  }) as typeof client.query);
  client.release();
  const store = createWebSessionStore({ pool: db.pool, now: () => clock });
  try {
    await expect(store.create(record)).rejects.toThrow("invalid session expiry");
  } finally {
    spy.mockRestore();
  }
  expect(
    await withTenantTx(
      db.pool,
      record.tenantId,
      async (c) => (await c.query("SELECT * FROM mortise.web_sessions")).rows,
    ),
  ).toEqual([]);
});

test("03 验收 7: Principal 严格字段、大小和时间边界，特殊租户值只作为参数", async () => {
  const store = createWebSessionStore({ pool: db.pool, now: () => at });
  const good = session("strict-session");
  const invalid = [
    { ...good, actorToken: "synthetic-token-must-not-be-stored" },
    { ...good, revokedAt: at.toISOString() },
    { ...good, tenantId: "x".repeat(129) },
    { ...good, tenantId: "\ud800" },
    { ...good, trustDigest: "A".repeat(64) },
    { ...good, createdAt: "2026-02-30T00:00:00.000Z" },
    { ...good, expiresAt: at.toISOString() },
    { ...good, actorExpiresAt: at.toISOString() },
    {
      ...good,
      expiresAt: new Date(at.getTime() + 900_001).toISOString(),
      actorExpiresAt: new Date(at.getTime() + 3_600_000).toISOString(),
    },
    ...[
      { ...good.principal, approver: true },
      { ...good.principal, userId: "" },
      { ...good.principal, via: "x\0y" },
      { ...good.principal, role: "x".repeat(513) },
      { ...good.principal, rolesBySystem: { crm: 123 } },
      { ...good.principal, rolesBySystem: { constructor: "boss" } },
      {
        ...good.principal,
        rolesBySystem: Object.fromEntries(
          Array.from({ length: 20 }, (_, i) => [`system-${i}`, "r".repeat(512)]),
        ),
      },
    ].map((p) => ({ ...good, principal: p })),
  ];
  const connect = vi.spyOn(db.pool, "connect");
  try {
    for (const value of invalid)
      await expect(store.create(value as typeof good)).rejects.toThrow(TypeError);
    expect(connect).not.toHaveBeenCalled();
  } finally {
    connect.mockRestore();
  }
  expect(await store.find(good.tenantId, good.sidHash)).toBeNull();
  const boundary = { ...good, actorExpiresAt: new Date(at.getTime() + 3_600_000).toISOString() };
  await store.create(boundary);
  expect(await store.find(boundary.tenantId, boundary.sidHash)).toEqual(boundary);
  const special = session("synthetic'; SELECT 1; --");
  special.principal.rolesBySystem = { crm: "boss", hr: "member" };
  await store.create(special);
  expect(await store.find(special.tenantId, special.sidHash)).toEqual(special);
  await store.revoke(special.tenantId, special.sidHash);
  expect(await store.find(special.tenantId, special.sidHash)).toBeNull();
});
