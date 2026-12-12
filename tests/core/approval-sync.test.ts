import { afterAll, beforeAll, expect, test } from "vitest";
import type { ApprovalView } from "../../packages/core/src/approvals.js";
import { createGovernance, type GovernanceOptions } from "../../packages/core/src/governance.js";
import { withTenantTx } from "../../packages/core/src/tenant-tx.js";
import type { ApprovalSync, ToolResult } from "../../packages/core/src/types.js";
import { createTestDatabase } from "../../packages/core/test/pglite.js";
import { now, principal, signer } from "./approvals-fixture.js";
import { approvalFixture, businessDdl, call } from "./governance-fixture.js";
import { enqueueFixture, outboxBusinessDdl } from "./outbox-fixture.js";

let db: Awaited<ReturnType<typeof createTestDatabase>>;
beforeAll(async () => {
  db = await createTestDatabase();
  await db.pool.query("RESET ROLE");
  await db.pool.query(businessDdl);
  await db.pool.query(outboxBusinessDdl);
  // Fails the transaction at COMMIT, after the sync rows were inserted, for flagged operations.
  await db.pool.query(`
    CREATE TABLE public.sync_fail (tenant text, operation text);
    GRANT SELECT, INSERT ON public.sync_fail TO mortise_app;
    CREATE FUNCTION public.sync_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
      IF EXISTS (SELECT 1 FROM public.sync_fail WHERE tenant = NEW.tenant_id AND operation = NEW.operation) THEN
        RAISE EXCEPTION 'synthetic-commit-failure'; END IF; RETURN NULL; END $$;
    CREATE CONSTRAINT TRIGGER sync_fail AFTER INSERT ON mortise.outbox DEFERRABLE INITIALLY DEFERRED
      FOR EACH ROW EXECUTE FUNCTION public.sync_fail();`);
  await db.pool.query("SET ROLE mortise_app");
});
afterAll(async () => {
  await db?.close();
});

/** Records what the core hands over and answers like the server would, without Feishu. */
function recordingSync(o: { pending?: boolean; decided?: boolean } = {}) {
  const seen = { pending: [] as ApprovalView[], decided: [] as ApprovalView[] };
  const sync: ApprovalSync = {
    onPending(tenantId, a) {
      seen.pending.push(a);
      if (o.pending === false) return [];
      return [
        {
          operation: "approval_sync.open",
          key: "open",
          payload: { t: tenantId },
          onlyIfUndecided: true,
        },
        {
          operation: "approval_sync.notify",
          key: "notify:u1",
          payload: { to: "u1" },
          onlyIfUndecided: true,
        },
        {
          operation: "approval_sync.expire",
          key: "expire",
          payload: {},
          notBefore: new Date(Date.parse(a.expiresAt) + 60_000),
          onlyIfUndecided: true,
        },
      ];
    },
    onDecided(_tenantId, a) {
      seen.decided.push(a);
      if (o.decided === false) return [];
      return [{ operation: "approval_sync.result", key: "result", payload: { status: a.status } }];
    },
  };
  return { sync, seen };
}

function setup(tenant: string, options: Partial<GovernanceOptions> = {}) {
  const f = approvalFixture();
  const p = principal(tenant, "initiator", "requester");
  const app = createGovernance({
    pool: db.pool,
    systems: [f.binding],
    signer,
    approvalBaseUrl: "/approve",
    approvalTtlMs: 60_000,
    now: () => now,
    ...options,
  });
  const invoke = (args: Record<string, unknown> = { a: 1 }, role = p.role) =>
    app.invoke(f.connector, { ...p, role }, call("write", "key", args));
  const decide = (id: string, decision: "approved" | "denied" = "approved") =>
    app.decide(principal(tenant, "reviewer", "reviewer"), id, decision);
  return { ...f, p, app, invoke, decide };
}
const outbox = (tenant: string) =>
  withTenantTx(
    db.pool,
    tenant,
    async (c) =>
      (
        await c.query(
          "SELECT system, operation, payload, idempotency_key, status, attempts, next_at, lease_token, lease_until FROM mortise.outbox ORDER BY idempotency_key",
        )
      ).rows,
  );
const approvals = (tenant: string) =>
  withTenantTx(
    db.pool,
    tenant,
    async (c) => (await c.query("SELECT * FROM mortise.approvals")).rows,
  );
function pending(r: ToolResult) {
  if (r.kind !== "pending") throw new Error(`expected pending, got ${r.kind}`);
  return r;
}

test("feishu-approval 验收 1: 待批单在建单事务里写入同步行，不当场投", async () => {
  const { sync, seen } = recordingSync();
  const s = setup("sync-open", { approvalSync: sync });
  const r = pending(await s.invoke());
  expect(seen.pending).toHaveLength(1);
  expect(seen.pending[0]).toMatchObject({
    id: r.approvalId,
    system: "test",
    tool: "write",
    status: "pending",
  });
  const expiresAt = new Date(now.getTime() + 60_000);
  expect(await outbox(s.p.tenantId)).toEqual([
    {
      system: "test",
      operation: "approval_sync.expire",
      payload: { approval_id: r.approvalId, only_if_undecided: true, data: {} },
      idempotency_key: `approval_sync:${r.approvalId}:expire`,
      status: "pending",
      attempts: 0,
      next_at: new Date(expiresAt.getTime() + 60_000),
      lease_token: null,
      lease_until: null,
    },
    {
      system: "test",
      operation: "approval_sync.notify",
      payload: { approval_id: r.approvalId, only_if_undecided: true, data: { to: "u1" } },
      idempotency_key: `approval_sync:${r.approvalId}:notify:u1`,
      status: "pending",
      attempts: 0,
      next_at: now,
      lease_token: null,
      lease_until: null,
    },
    {
      system: "test",
      operation: "approval_sync.open",
      payload: { approval_id: r.approvalId, only_if_undecided: true, data: { t: s.p.tenantId } },
      idempotency_key: `approval_sync:${r.approvalId}:open`,
      status: "pending",
      attempts: 0,
      next_at: now,
      lease_token: null,
      lease_until: null,
    },
  ]);
});

test("feishu-approval 验收 4: 同一张单再调不多插同步行", async () => {
  const { sync, seen } = recordingSync();
  const s = setup("sync-once", { approvalSync: sync });
  const first = pending(await s.invoke());
  const second = pending(await s.invoke());
  expect(second.approvalId).toBe(first.approvalId);
  expect(seen.pending).toHaveLength(2);
  expect(await outbox(s.p.tenantId)).toHaveLength(3);
});

test("feishu-approval 验收 5: 不该同步的情形不入队", async () => {
  // No approvalSync at all.
  const plain = setup("sync-none");
  pending(await plain.invoke());
  expect(await outbox(plain.p.tenantId)).toEqual([]);
  // The server answers with nothing (tenant not listed, no approver besides the initiator).
  const { sync, seen } = recordingSync({ pending: false });
  const empty = setup("sync-empty", { approvalSync: sync });
  pending(await empty.invoke());
  expect(seen.pending).toHaveLength(1);
  expect(await outbox(empty.p.tenantId)).toEqual([]);
  // A write that needs no approval and a refused call never reach onPending.
  const other = recordingSync();
  const free = setup("sync-free", { approvalSync: other.sync });
  expect((await free.invoke({ a: 1 }, "free")).kind).toBe("ok");
  expect((await free.invoke({ a: 2 }, "nosuchrole")).kind).toBe("refusal");
  expect(other.seen.pending).toEqual([]);
  expect(await outbox(free.p.tenantId)).toEqual([]);
});

test("feishu-approval 验收 10: 决定事务里写入结果同步行", async () => {
  const { sync, seen } = recordingSync();
  const s = setup("sync-decided", { approvalSync: sync });
  const r = pending(await s.invoke());
  expect((await s.decide(r.approvalId, "denied")).kind).toBe("decided");
  expect(seen.decided).toHaveLength(1);
  expect(seen.decided[0]).toMatchObject({
    id: r.approvalId,
    status: "denied",
    approverId: "reviewer",
  });
  const result = (await outbox(s.p.tenantId)).find((m) => m.operation === "approval_sync.result");
  expect(result).toMatchObject({
    payload: { approval_id: r.approvalId, only_if_undecided: false, data: { status: "denied" } },
    idempotency_key: `approval_sync:${r.approvalId}:result`,
    next_at: now,
    attempts: 0,
  });
  // A refused decision writes nothing more.
  expect((await s.decide(r.approvalId)).kind).toBe("refusal");
  expect(seen.decided).toHaveLength(1);
  expect(await outbox(s.p.tenantId)).toHaveLength(4);
});

test("feishu-approval 验收 21: 连接器不能入队审批同步操作", async () => {
  for (const [operation, allowed] of [
    ["approval_sync.open", false],
    ["approval_sync.x", false],
    ["approval_syncx", true],
    ["approval_sync", true],
  ] as const) {
    const tenant = `sync-forge-${operation}`;
    const f = enqueueFixture({ messages: [{ system: "outbox-test", operation, payload: {} }] });
    const app = createGovernance({
      pool: db.pool,
      systems: [f.binding],
      signer,
      approvalBaseUrl: "/approvals",
      now: () => now,
    });
    const r = await app.invoke(f.connector, principal(tenant), call());
    const rows = await withTenantTx(
      db.pool,
      tenant,
      async (c) => (await c.query("SELECT operation FROM mortise.outbox")).rows,
    );
    if (allowed) expect(rows).toEqual([{ operation }]);
    else {
      expect(r.kind).toBe("error");
      expect(rows).toEqual([]);
    }
  }
});

test("feishu-approval 验收 23: 事务回滚没有同步行", async () => {
  const { sync } = recordingSync();
  const s = setup("sync-rollback", { approvalSync: sync });
  await db.pool.query("INSERT INTO public.sync_fail VALUES ($1, 'approval_sync.open')", [
    s.p.tenantId,
  ]);
  expect((await s.invoke()).kind).toBe("error");
  expect(await approvals(s.p.tenantId)).toEqual([]);
  expect(await outbox(s.p.tenantId)).toEqual([]);

  const d = setup("sync-rollback-decide", { approvalSync: sync });
  const r = pending(await d.invoke());
  await db.pool.query("INSERT INTO public.sync_fail VALUES ($1, 'approval_sync.result')", [
    d.p.tenantId,
  ]);
  await expect(d.decide(r.approvalId)).rejects.toThrow();
  expect((await approvals(d.p.tenantId))[0]).toMatchObject({
    status: "pending",
    approver_id: null,
  });
  expect((await outbox(d.p.tenantId)).map((m) => m.operation)).not.toContain(
    "approval_sync.result",
  );
});
