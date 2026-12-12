import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { approvalGate, createApprovalDesk } from "../../packages/core/src/approvals.js";
import { createFailedDeliveryReader } from "../../packages/core/src/failed-delivery.js";
import { withTenantTx } from "../../packages/core/src/tenant-tx.js";
import { installForTest, Pool } from "../../packages/core/test/postgres.js";
import { gateInput, now, principal, signer, systems } from "./approvals-fixture.js";

let installed: Awaited<ReturnType<typeof installForTest>>;
beforeAll(async () => {
  installed = await installForTest();
});
afterAll(async () => {
  await installed?.cleanup();
});
const gate = (g: ReturnType<typeof gateInput>) =>
  withTenantTx(installed.pools.mortise_app, g.tenantId, (c) => approvalGate(c, g));
const desk = () =>
  createApprovalDesk({
    pool: installed.pools.mortise_app,
    systems: systems(),
    signer,
    now: () => now,
  });

describe("03 验收 9: 页面可见性与自批拒绝", () => {
  test("对应系统 approver 才可见，发起人旧 JSON 仍可见；自批、跨租户与未知 id 被拒", async () => {
    const g = gateInput("web-visibility");
    const crm = (await gate(g)).approval;
    const hr = (await gate({ ...g, system: "hr" })).approval;
    const unknown = (await gate({ ...g, system: "unknown" })).approval;
    const app = desk();
    const initiator = principal(g.tenantId);
    const multi = { ...principal(g.tenantId, "multi", "boss"), rolesBySystem: { crm: "member" } };
    const selfBoss = principal(g.tenantId, "initiator", "boss");
    const web = { approversOnly: true };
    expect(await app.getApproval(initiator, crm.id)).toEqual(crm);
    expect(await app.listPending(initiator)).toHaveLength(3);
    expect(await app.getApproval(initiator, crm.id, { approversOnly: false })).toEqual(crm);
    expect(await app.listPending(initiator, web)).toEqual([]);
    expect(await app.getApproval(initiator, crm.id, web)).toBeNull();
    expect(await app.listPending(multi, web)).toEqual([hr]);
    expect(await app.getApproval(multi, crm.id, web)).toBeNull();
    expect(await app.getApproval(multi, hr.id, web)).toEqual(hr);
    expect(await app.getApproval(selfBoss, crm.id, web)).toEqual(crm);
    expect(await app.getApproval(selfBoss, unknown.id, web)).toBeNull();
    expect(await app.decide(selfBoss, crm.id, "approved")).toEqual({
      kind: "refusal",
      reason: "self_approval",
    });
    const other = principal("other-tenant", "boss", "boss");
    expect(await app.listPending(other, web)).toEqual([]);
    expect(await app.getApproval(other, crm.id, web)).toBeNull();
    expect(await app.decide(other, crm.id, "approved")).toEqual({
      kind: "refusal",
      reason: "not_found",
    });
    for (const id of ["invalid", "' OR true --", randomUUID()])
      expect(await app.getApproval(multi, id, web)).toBeNull();
    for (const role of ["missing", "toString"])
      expect(await app.listPending(principal(g.tenantId, "outsider", role), web)).toEqual([]);
    expect(await app.getApproval(selfBoss, crm.id, web)).toEqual(crm);
    const bindings = systems();
    const liveDesk = createApprovalDesk({
      pool: installed.pools.mortise_app,
      systems: bindings,
      signer,
      now: () => now,
    });
    expect(await liveDesk.getApproval(multi, hr.id, web)).toEqual(hr);
    bindings[1]!.rbac.roles.boss!.approver = false;
    expect(await liveDesk.getApproval(multi, hr.id, web)).toBeNull();
    expect(await liveDesk.decide(multi, hr.id, "approved")).toEqual({
      kind: "refusal",
      reason: "not_found",
    });
  });
});

describe("03 验收 10: 反向决定并发与审批状态", () => {
  test("屏障确保两人同时读取 pending，相反或重复决定仅有一个终态且不执行业务", async () => {
    for (const decisions of [
      ["approved", "denied"],
      ["approved", "approved"],
    ] as const) {
      const g = gateInput(`web-race-${decisions.join("-")}`);
      const ticket = (await gate(g)).approval;
      const pool = new Pool({ ...installed.configs.mortise_app, max: 2 });
      const clients = await Promise.all([pool.connect(), pool.connect()]);
      let count = 0;
      let release!: () => void;
      const barrier = new Promise<void>((resolve) => {
        release = resolve;
      });
      const spies = clients.map((c) => {
        const query = c.query.bind(c);
        let intercepted = false;
        return vi.spyOn(c, "query").mockImplementation((async (
          statement: string,
          values?: unknown[],
        ) => {
          const result = await query(statement, values);
          if (!intercepted && statement.startsWith("SELECT * FROM mortise.approvals")) {
            intercepted = true;
            expect(result.rows[0].status).toBe("pending");
            if (++count === 2) release();
            await barrier;
          }
          return result;
        }) as typeof c.query);
      });
      clients.forEach((c) => c.release());
      try {
        const app = createApprovalDesk({ pool, systems: systems(), signer, now: () => now });
        const results = await Promise.all(
          decisions.map((decision, i) =>
            app.decide(principal(g.tenantId, `reviewer-${i}`, "boss"), ticket.id, decision),
          ),
        );
        expect(count).toBe(2);
        expect(results.filter((r) => r.kind === "decided")).toHaveLength(1);
        expect(results.filter((r) => r.kind === "refusal")).toEqual([
          { kind: "refusal", reason: "not_pending" },
        ]);
        const winner = results.find((r) => r.kind === "decided")!;
        expect(await app.getApproval(principal(g.tenantId), ticket.id)).toEqual(winner.approval);
        expect(winner.approval.consumedAt).toBeUndefined();
        expect(
          await app.decide(principal(g.tenantId, "retry", "boss"), ticket.id, "approved"),
        ).toEqual({ kind: "refusal", reason: "not_pending" });
        await withTenantTx(pool, g.tenantId, async (c) => {
          expect((await c.query("SELECT event FROM mortise.audit_records")).rows).toEqual([
            {
              event: expect.objectContaining({
                kind: "approval_decision",
                decision: winner.approval.status,
              }),
            },
          ]);
          expect((await c.query("SELECT * FROM mortise.outbox")).rows).toEqual([]);
          expect((await c.query("SELECT * FROM mortise.idempotency_records")).rows).toEqual([]);
        });
      } finally {
        release();
        spies.forEach((s) => s.mockRestore());
        await pool.end();
      }
    }
  });

  test("过期闸门先赢后，陈旧 pending 读取不能覆盖 expired 终态", async () => {
    const g = gateInput("web-expiry-race");
    const ticket = (await gate(g)).approval;
    const pool = installed.pools.mortise_app;
    let intercepted = false;
    const client = await pool.connect();
    const query = client.query.bind(client);
    const spy = vi.spyOn(client, "query").mockImplementation((async (
      statement: string,
      values?: unknown[],
    ) => {
      const result = await query(statement, values);
      if (!intercepted && statement.startsWith("SELECT * FROM mortise.approvals")) {
        intercepted = true;
        const other = new Pool(installed.configs.mortise_app);
        try {
          await withTenantTx(other, g.tenantId, (c) =>
            approvalGate(c, { ...g, now: new Date(ticket.expiresAt) }),
          );
        } finally {
          await other.end();
        }
      }
      return result;
    }) as typeof client.query);
    client.release();
    try {
      const app = createApprovalDesk({ pool, systems: systems(), signer, now: () => now });
      expect(
        await app.decide(principal(g.tenantId, "boss", "boss"), ticket.id, "approved"),
      ).toEqual({ kind: "refusal", reason: "not_pending" });
    } finally {
      spy.mockRestore();
    }
    await withTenantTx(pool, g.tenantId, async (c) => {
      expect(
        (await c.query("SELECT status, decided_at FROM mortise.approvals WHERE id=$1", [ticket.id]))
          .rows,
      ).toEqual([{ status: "expired", decided_at: null }]);
      expect((await c.query("SELECT * FROM mortise.audit_records")).rows).toEqual([]);
    });
  });
});

describe("03 验收 11: 失败列表 RLS 与只读白名单", () => {
  test("权限过滤先于100条上限，时间和id降序，读取不改变发件箱、重试或审计", async () => {
    const pool = installed.pools.mortise_app;
    const tenant = "web-failed";
    for (const t of [tenant, "other-failed"])
      await withTenantTx(pool, t, async (c) => {
        for (let i = 0; i < 110; i++)
          await c.query(
            `INSERT INTO mortise.outbox
        (tenant_id, id, system, operation, payload, idempotency_key, status, attempts, next_at, created_at)
        VALUES ($1,$2,$3,'synthetic-write','{"secret":"hidden"}', $4, $5,3,$6,$6)`,
            [
              t,
              `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
              i >= 105 ? "hr" : "crm",
              `key-${i}`,
              i === 104 ? "pending" : i === 103 ? "delivered" : "failed",
              new Date(now.getTime() + Math.floor(i / 2)),
            ],
          );
        await c.query(`INSERT INTO mortise.outbox_attempts (tenant_id, outbox_id, attempt, phase, request, created_at)
        SELECT tenant_id,id,1,'sent','{"request":"hidden"}',created_at FROM mortise.outbox`);
      });
    const snapshot = () =>
      withTenantTx(pool, tenant, async (c) => ({
        outbox: (await c.query("SELECT * FROM mortise.outbox ORDER BY id")).rows,
        attempts: (await c.query("SELECT * FROM mortise.outbox_attempts ORDER BY outbox_id")).rows,
        audit: (await c.query("SELECT * FROM mortise.audit_records ORDER BY seq")).rows,
        heads: (await c.query("SELECT * FROM mortise.audit_heads")).rows,
      }));
    const before = await snapshot();
    const reader = createFailedDeliveryReader({ pool, systems: systems() });
    const p = { ...principal(tenant, "reviewer", "boss"), rolesBySystem: { hr: "member" } };
    const client = await pool.connect();
    const query = client.query.bind(client);
    let reads = 0;
    const spy = vi.spyOn(client, "query").mockImplementation((async (
      statement: string,
      values?: unknown[],
    ) => {
      if (statement.includes("FROM mortise.outbox")) {
        reads++;
        expect((await query("SHOW transaction_read_only")).rows[0].transaction_read_only).toBe(
          "on",
        );
        expect((await query("SELECT current_user AS role")).rows[0].role).toBe("mortise_app");
      }
      return query(statement, values);
    }) as typeof client.query);
    client.release();
    try {
      const rows = await reader.listFailed(p);
      expect(reads).toBe(1);
      const expected = before.outbox
        .filter((r) => r.status === "failed" && r.system === "crm")
        .sort((a, b) => b.created_at.getTime() - a.created_at.getTime() || b.id.localeCompare(a.id))
        .slice(0, 100)
        .map((r) => ({
          outboxId: r.id,
          system: r.system,
          operation: r.operation,
          attempts: r.attempts,
          createdAt: r.created_at.toISOString(),
        }));
      expect(rows).toEqual(expected);
      expect(rows).toHaveLength(100);
    } finally {
      spy.mockRestore();
    }
    for (const role of ["member", "missing", "toString"])
      expect(await reader.listFailed(principal(tenant, "outsider", role))).toEqual([]);
    const hrOnly = { ...principal(tenant), rolesBySystem: { hr: "boss" } };
    expect((await reader.listFailed(hrOnly)).map((r) => r.system)).toEqual(Array(5).fill("hr"));
    expect(await reader.listFailed(principal("empty-tenant", "boss", "boss"))).toEqual([]);
    expect(await snapshot()).toEqual(before);
    expect((await pool.query("SELECT * FROM mortise.outbox")).rows).toEqual([]);
  });
});
