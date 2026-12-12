import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import {
  approvalGate,
  consumeApproval,
  createApprovalDesk,
} from "../../packages/core/src/approvals.js";
import { withTenantTx } from "../../packages/core/src/tenant-tx.js";
import { installForTest, Pool, type PoolClient } from "../../packages/core/test/postgres.js";
import { gateInput, now, principal, signer, systems } from "./approvals-fixture.js";

let installed: Awaited<ReturnType<typeof installForTest>>;
let pool: Pool;
beforeAll(async () => {
  installed = await installForTest();
  pool = new Pool({ ...installed.configs.mortise_app, max: 10 });
});
afterAll(async () => {
  await pool?.end();
  await installed?.cleanup();
});
const desk = (at = now, selectedPool = pool) =>
  createApprovalDesk({ pool: selectedPool, systems: systems(), signer, now: () => at });
const gate = (g: ReturnType<typeof gateInput>) =>
  withTenantTx(pool, g.tenantId, (c) => approvalGate(c, g));

/** Hold each first matching SELECT after its real result, ensuring every racer sees the pre-write state. */
async function synchronizeReads(
  selectedPool: Pool,
  count: number,
  matches: (sql: string) => boolean,
) {
  const clients = await Promise.all(Array.from({ length: count }, () => selectedPool.connect()));
  let arrivals = 0;
  let unblock!: () => void;
  const ready = new Promise<void>((resolve) => {
    unblock = resolve;
  });
  const spies = clients.map((client) => {
    const query = client.query.bind(client);
    let intercepted = false;
    return vi.spyOn(client, "query").mockImplementation((async (
      sql: string,
      values?: unknown[],
    ) => {
      const result = await query(sql, values);
      if (!intercepted && matches(sql)) {
        intercepted = true;
        if (++arrivals === count) unblock();
        await ready;
      }
      return result;
    }) as typeof client.query);
  });
  clients.forEach((c) => c.release());
  return () => {
    unblock();
    spies.forEach((s) => s.mockRestore());
    expect(arrivals).toBe(count);
  };
}

test("01 验收 2: 同参同时首调十次只开一张待批单", async () => {
  const g = gateInput("ten-first");
  const restore = await synchronizeReads(
    pool,
    10,
    (sql) => sql.startsWith("SELECT * FROM mortise.approvals") && sql.includes("LIMIT 1"),
  );
  try {
    const results = await Promise.all(Array.from({ length: 10 }, () => gate(g)));
    expect(results.map((r) => r.kind)).toEqual(Array(10).fill("pending"));
    expect(new Set(results.map((r) => r.approval.id)).size).toBe(1);
    await withTenantTx(pool, g.tenantId, async (c) => {
      expect((await c.query("SELECT * FROM mortise.approvals")).rows).toHaveLength(1);
      expect((await c.query("SELECT * FROM mortise.idempotency_records")).rows).toEqual([]);
    });
  } finally {
    restore();
  }
});

test("01 验收 2: 过期待批变 expired 后开新单且不占幂等键", async () => {
  const g = gateInput("expire-gate");
  const first = await gate(g);
  const next = await gate({ ...g, now: new Date(now.getTime() + g.ttlMs) });
  expect(next.kind).toBe("pending");
  expect(next.approval.id).not.toBe(first.approval.id);
  await withTenantTx(pool, g.tenantId, async (c) => {
    expect(
      (await c.query("SELECT status FROM mortise.approvals WHERE id = $1", [first.approval.id]))
        .rows,
    ).toEqual([{ status: "expired" }]);
    expect((await c.query("SELECT * FROM mortise.idempotency_records")).rows).toEqual([]);
  });
});

test("01 验收 3: 自批、越权、跨租户、过期、重复批都被拒，并发批只生效一次", async () => {
  const g = gateInput("decision-cases");
  const first = await gate(g);
  const id = first.approval.id;
  const app = desk();
  const boss = principal(g.tenantId, "reviewer", "boss");
  async function refused(
    p: ReturnType<typeof principal>,
    reason: string,
    approvalId = id,
    at = now,
  ) {
    const before = await installed.pools.mortise_owner.query(
      "SELECT * FROM mortise.approvals WHERE tenant_id = $1 AND id = $2",
      [g.tenantId, id],
    );
    // mortise_owner is subject to FORCE RLS too; compare through the tenant transaction below.
    expect(before.rows).toEqual([]);
    const snapshot = await withTenantTx(
      pool,
      g.tenantId,
      async (c) => (await c.query("SELECT * FROM mortise.approvals WHERE id=$1", [id])).rows,
    );
    expect(await desk(at).decide(p, approvalId, "approved")).toEqual({ kind: "refusal", reason });
    expect(
      await withTenantTx(
        pool,
        g.tenantId,
        async (c) => (await c.query("SELECT * FROM mortise.approvals WHERE id=$1", [id])).rows,
      ),
    ).toEqual(snapshot);
  }
  await refused(principal(g.tenantId), "not_approver");
  await refused(principal(g.tenantId, "initiator", "boss"), "self_approval");
  await refused(principal(g.tenantId, "outsider"), "not_found");
  await refused(principal("other-tenant", "reviewer", "boss"), "not_found");
  await refused(boss, "not_found", randomUUID());
  await refused(boss, "expired", id, new Date(now.getTime() + g.ttlMs));
  expect(
    await withTenantTx(
      pool,
      g.tenantId,
      async (c) => (await c.query("SELECT * FROM mortise.audit_records")).rows,
    ),
  ).toEqual([]);
  const racePool = new Pool({ ...installed.configs.mortise_app, max: 2 });
  const restore = await synchronizeReads(racePool, 2, (sql) =>
    sql.startsWith("SELECT * FROM mortise.approvals WHERE tenant_id = $1 AND id = $2"),
  );
  try {
    const raceDesk = desk(now, racePool);
    const results = await Promise.all([
      raceDesk.decide(boss, id, "approved"),
      raceDesk.decide(principal(g.tenantId, "reviewer-2", "boss"), id, "denied"),
    ]);
    expect(results.filter((r) => r.kind === "decided")).toHaveLength(1);
    expect(results.filter((r) => r.kind === "refusal")).toEqual([
      { kind: "refusal", reason: "not_pending" },
    ]);
    const winner = results.find((r) => r.kind === "decided")!;
    expect(await app.getApproval(boss, id)).toEqual(winner.approval);
    await refused(boss, "not_pending");
    // Expiry has priority over already-decided, even for approved/denied rows.
    await refused(boss, "expired", id, new Date(now.getTime() + g.ttlMs));
    const events = await withTenantTx(
      pool,
      g.tenantId,
      async (c) => (await c.query("SELECT event FROM mortise.audit_records")).rows,
    );
    expect(events).toEqual([
      {
        event: {
          kind: "approval_decision",
          ts: now.toISOString(),
          system: g.system,
          tool: g.tool,
          approval_id: id,
          args_hash: expect.stringMatching(/^[0-9a-f]{64}$/),
          initiator_id: g.initiatorId,
          approver_id: winner.approval.approverId,
          decision: winner.approval.status,
          tenant_id: g.tenantId,
          v: 1,
        },
      },
    ]);
    expect(JSON.stringify(events)).not.toContain("synthetic-private-argument");
    expect(events[0].event).not.toHaveProperty("args");
  } finally {
    restore();
    await racePool.end();
  }
});

test("01 验收 3: 可见性按单子系统解角色，多帽子、未知系统和角色均守边界", async () => {
  const g = gateInput("visibility");
  const crm = await gate(g);
  const hr = await gate({ ...g, system: "hr" });
  const unknown = await gate({ ...g, system: "unknown" });
  const app = desk();
  const multi = {
    ...principal(g.tenantId, "multi", "boss"),
    rolesBySystem: { crm: "member", hr: "boss" },
  };
  const otherSystemBoss = { ...principal(g.tenantId, "other-boss"), rolesBySystem: { hr: "boss" } };
  for (const p of [
    principal(g.tenantId, "outsider"),
    principal("other-tenant", "boss", "boss"),
    multi,
    otherSystemBoss,
    principal(g.tenantId, "missing", "missing"),
    principal(g.tenantId, "prototype", "toString"),
  ]) {
    expect(await app.getApproval(p, crm.approval.id)).toBeNull();
    expect((await app.listPending(p)).some((a) => a.id === crm.approval.id)).toBe(false);
    expect(await app.decide(p, crm.approval.id, "approved")).toEqual({
      kind: "refusal",
      reason: "not_found",
    });
  }
  for (const p of [principal(g.tenantId), principal(g.tenantId, "boss", "boss")]) {
    expect((await app.getApproval(p, crm.approval.id))?.args).toEqual(g.args);
    expect((await app.listPending(p)).find((a) => a.id === crm.approval.id)?.args).toEqual(g.args);
  }
  expect(await app.getApproval(multi, hr.approval.id)).toEqual(hr.approval);
  expect(await app.decide(multi, hr.approval.id, "approved")).toMatchObject({ kind: "decided" });
  // A default non-approver can still approve in their explicitly assigned system.
  const overridden = { ...principal(g.tenantId, "explicit"), rolesBySystem: { crm: "boss" } };
  expect(await app.decide(overridden, crm.approval.id, "denied")).toMatchObject({
    kind: "decided",
  });
  expect(
    await app.getApproval(principal(g.tenantId, "boss", "boss"), unknown.approval.id),
  ).toBeNull();
  expect(
    await app.decide(principal(g.tenantId, "boss", "boss"), unknown.approval.id, "approved"),
  ).toEqual({ kind: "refusal", reason: "not_found" });
  expect(await app.getApproval(principal(g.tenantId), unknown.approval.id)).toEqual(
    unknown.approval,
  );
  expect(await app.decide(principal(g.tenantId), unknown.approval.id, "approved")).toEqual({
    kind: "refusal",
    reason: "not_approver",
  });
});

test("01 验收 3: 无效 uuid 不取连接，非法 decision 抛 TypeError，列表稳定排序", async () => {
  const p = principal("invalid");
  const app = desk();
  const connect = vi.spyOn(pool, "connect");
  try {
    for (const id of ["not-uuid", "", "' OR true --"]) {
      expect(await app.getApproval(p, id)).toBeNull();
      expect(await app.decide(p, id, "approved")).toEqual({ kind: "refusal", reason: "not_found" });
    }
    await expect(app.decide(p, "bad", "invalid" as "approved")).rejects.toBeInstanceOf(TypeError);
    expect(connect).not.toHaveBeenCalled();
  } finally {
    connect.mockRestore();
  }
  const g = gateInput(p.tenantId);
  const later = await gate({ ...g, args: { n: 1 }, now: new Date(now.getTime() + 1) });
  const earlierA = await gate({ ...g, args: { n: 2 } });
  const earlierB = await gate({ ...g, args: { n: 3 } });
  const ordered = [earlierA.approval.id, earlierB.approval.id].sort();
  expect((await app.listPending(p)).map((v) => v.id)).toEqual([...ordered, later.approval.id]);
});

test("01 验收 3: 并发消费已批准单只有一个成功，租户隔离且回滚可重试", async () => {
  const g = gateInput("consume-race");
  const first = await gate(g);
  const id = first.approval.id;
  await desk().decide(principal(g.tenantId, "boss", "boss"), id, "approved");
  const run = (tenantId = g.tenantId) =>
    withTenantTx(pool, tenantId, (c) => consumeApproval(c, { tenantId, id, args: g.args, now }));
  expect(await run("other-tenant")).toBe(false);
  await expect(
    withTenantTx(pool, g.tenantId, async (c) => {
      expect(await consumeApproval(c, { tenantId: g.tenantId, id, args: g.args, now })).toBe(true);
      throw new Error("execution abort");
    }),
  ).rejects.toThrow("execution abort");
  expect((await desk().getApproval(principal(g.tenantId), id))?.consumedAt).toBeUndefined();
  expect((await Promise.all([run(), run()])).sort()).toEqual([false, true]);
});

test("01 验收 4: 并发重试驳回单只拒一次，输家重查开新单", async () => {
  const g = gateInput("denied-race");
  const first = await gate(g);
  await desk().decide(principal(g.tenantId, "boss", "boss"), first.approval.id, "denied");
  const racePool = new Pool({ ...installed.configs.mortise_app, max: 2 });
  const restore = await synchronizeReads(
    racePool,
    2,
    (sql) => sql.startsWith("SELECT * FROM mortise.approvals") && sql.includes("LIMIT 1"),
  );
  try {
    const results = await Promise.all(
      Array.from({ length: 2 }, () =>
        withTenantTx(racePool, g.tenantId, (c) => approvalGate(c, g)),
      ),
    );
    expect(results.map((r) => r.kind).sort()).toEqual(["denied", "pending"]);
    expect(results.find((r) => r.kind === "denied")?.approval.id).toBe(first.approval.id);
  } finally {
    restore();
    await racePool.end();
  }
});

test("01 验收 26: 真库事务显式隔离级别、清理租户，超时回滚且连接可重用", async () => {
  const single = new Pool({ ...installed.configs.mortise_app, max: 1 });
  let locker: PoolClient | undefined;
  try {
    await single.query("SET default_transaction_isolation = 'serializable'");
    await withTenantTx(single, "tx-pg", async (c) => {
      expect((await c.query("SHOW transaction_isolation")).rows[0].transaction_isolation).toBe(
        "read committed",
      );
      await c.query("SELECT set_config('app.tenant_id', 'poison', false)");
    });
    expect(
      (await single.query("SELECT current_setting('app.tenant_id', true) AS tenant")).rows,
    ).toEqual([{ tenant: "" }]);
    const g = gateInput("tx-pg");
    const first = await gate(g);
    await single.query("BEGIN");
    expect((await single.query("SELECT * FROM mortise.approvals")).rows).toEqual([]);
    await single.query("ROLLBACK");
    locker = await pool.connect();
    await locker.query("BEGIN");
    await locker.query("SELECT set_config('app.tenant_id', $1, true)", [g.tenantId]);
    await locker.query("SELECT * FROM mortise.approvals WHERE id=$1 FOR UPDATE", [
      first.approval.id,
    ]);
    const timedDesk = createApprovalDesk({
      pool: single,
      systems: systems(),
      signer,
      now: () => now,
      lockTimeoutMs: 20,
    });
    await expect(
      timedDesk.decide(principal(g.tenantId, "boss", "boss"), first.approval.id, "approved"),
    ).rejects.toMatchObject({ code: "55P03" });
    expect(await desk().getApproval(principal(g.tenantId), first.approval.id)).toEqual(
      first.approval,
    );
    expect(
      (await single.query("SELECT current_setting('app.tenant_id', true) AS tenant")).rows,
    ).toEqual([{ tenant: "" }]);
  } finally {
    if (locker) {
      await locker.query("ROLLBACK");
      locker.release();
    }
    await single.end();
  }
});
