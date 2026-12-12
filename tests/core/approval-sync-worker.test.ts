import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { createGovernance } from "../../packages/core/src/governance.js";
import { createOutboxWorker, type OperationDeliver } from "../../packages/core/src/outbox.js";
import { withTenantTx } from "../../packages/core/src/tenant-tx.js";
import type { ApprovalSync, Connector, ToolResult } from "../../packages/core/src/types.js";
import { createTestDatabase } from "../../packages/core/test/pglite.js";
import { principal, signer } from "./approvals-fixture.js";
import { approvalFixture, businessDdl, call } from "./governance-fixture.js";

let db: Awaited<ReturnType<typeof createTestDatabase>>;
beforeAll(async () => {
  db = await createTestDatabase();
  await db.pool.query("RESET ROLE");
  await db.pool.query(businessDdl);
  await db.pool.query("SET ROLE mortise_app");
});
afterAll(async () => {
  await db?.close();
});

const sync: ApprovalSync = {
  onPending: (_t, a) => [
    {
      operation: "approval_sync.open",
      key: "open",
      payload: { kind: "open" },
      onlyIfUndecided: true,
    },
    {
      operation: "approval_sync.notify",
      key: "notify:u1",
      payload: { kind: "notify" },
      onlyIfUndecided: true,
    },
    {
      operation: "approval_sync.expire",
      key: "expire",
      payload: { kind: "expire" },
      notBefore: new Date(Date.parse(a.expiresAt) + 60_000),
      onlyIfUndecided: true,
    },
  ],
  onDecided: (_t, a) => [
    { operation: "approval_sync.result", key: "result", payload: { kind: a.status } },
  ],
};

function setup(tenant: string) {
  const f = approvalFixture();
  const connectorDeliver = vi.fn<NonNullable<Connector["deliver"]>>(async () => ({
    kind: "delivered",
    response: null,
  }));
  const binding = { connector: { ...f.connector, deliver: connectorDeliver }, rbac: f.rbac };
  const app = createGovernance({
    pool: db.pool,
    systems: [binding],
    signer,
    approvalBaseUrl: "/approve",
    approvalTtlMs: 60_000,
    approvalSync: sync,
  });
  const p = principal(tenant, "initiator", "requester");
  const sent: { operation: string; payload: unknown }[] = [];
  const op: OperationDeliver = async (m) => {
    if (m.tenantId === tenant) sent.push({ operation: m.operation, payload: m.payload });
    return { kind: "delivered", response: { ok: true } };
  };
  const operations = {
    "approval_sync.open": op,
    "approval_sync.notify": op,
    "approval_sync.result": op,
    "approval_sync.expire": op,
  };
  async function runWorker(
    ops: Record<string, OperationDeliver> = operations,
    at: Date = new Date(Date.now() + 3_600_000 * 48),
  ) {
    await db.pool.query("SET ROLE mortise_worker");
    try {
      return await createOutboxWorker({
        pool: db.pool,
        systems: [binding],
        signer,
        now: () => at,
        operations: ops,
      }).runOnce();
    } finally {
      await db.pool.query("SET ROLE mortise_app");
    }
  }
  const invoke = async () => {
    const r: ToolResult = await app.invoke(binding.connector, p, call("write", "key", { a: 1 }));
    if (r.kind !== "pending") throw new Error(`expected pending, got ${r.kind}`);
    return r.approvalId;
  };
  const decide = (id: string, decision: "approved" | "denied" = "approved") =>
    app.decide(principal(tenant, "reviewer", "reviewer"), id, decision);
  const outbox = () =>
    withTenantTx(
      db.pool,
      tenant,
      async (c) =>
        (
          await c.query(
            "SELECT id, operation, status, attempts, next_at FROM mortise.outbox ORDER BY idempotency_key",
          )
        ).rows,
    );
  const responses = () =>
    withTenantTx(
      db.pool,
      tenant,
      async (c) =>
        (
          await c.query(
            `SELECT o.operation, a.response FROM mortise.outbox_attempts a JOIN mortise.outbox o
           ON o.tenant_id = a.tenant_id AND o.id = a.outbox_id WHERE a.phase = 'result' ORDER BY o.idempotency_key`,
          )
        ).rows,
    );
  const setExpiry = (id: string, secondsFromDbNow: number) =>
    withTenantTx(db.pool, tenant, (c) =>
      c.query(
        "UPDATE mortise.approvals SET expires_at = now() + make_interval(secs => $2) WHERE id = $1",
        [id, secondsFromDbNow],
      ),
    );
  return {
    tenant,
    binding,
    connectorDeliver,
    sent,
    operations,
    runWorker,
    invoke,
    decide,
    outbox,
    responses,
    setExpiry,
  };
}

test("feishu-approval 验收 22: 未知同步操作名不被领", async () => {
  const s = setup("worker-unknown-op");
  await s.invoke();
  const { "approval_sync.notify": _skip, ...partial } = s.operations;
  await s.runWorker(partial, new Date(Date.now() + 5000));
  const notify = (await s.outbox()).find((m) => m.operation === "approval_sync.notify");
  expect(notify).toMatchObject({ status: "pending", attempts: 0 });
  expect(s.connectorDeliver).not.toHaveBeenCalled();
  expect(s.sent.map((m) => m.operation)).toEqual(["approval_sync.open"]);
  expect(s.sent[0]!.payload).toEqual({ kind: "open" });
  expect(() =>
    createOutboxWorker({
      pool: db.pool,
      systems: [s.binding],
      signer,
      operations: { write: async () => ({ kind: "delivered", response: null }) },
    }),
  ).toThrow(TypeError);
});

test("feishu-approval 验收 10: 决定后同步结果，open、notify、expire 记成跳过", async () => {
  const s = setup("worker-decided");
  const id = await s.invoke();
  expect((await s.decide(id)).kind).toBe("decided");
  await s.setExpiry(id, -120);
  await s.runWorker();
  expect(s.sent).toEqual([{ operation: "approval_sync.result", payload: { kind: "approved" } }]);
  expect((await s.outbox()).map((m) => m.status)).toEqual([
    "delivered",
    "delivered",
    "delivered",
    "delivered",
  ]);
  expect(await s.responses()).toEqual([
    { operation: "approval_sync.expire", response: { skipped: true } },
    { operation: "approval_sync.notify", response: { skipped: true } },
    { operation: "approval_sync.open", response: { skipped: true } },
    { operation: "approval_sync.result", response: { ok: true } },
  ]);
  expect(s.connectorDeliver).not.toHaveBeenCalled();
});

test("feishu-approval 验收 11: 过期加 60 秒前不发终止，之后才发", async () => {
  const s = setup("worker-expire");
  const id = await s.invoke();
  await s.runWorker(s.operations, new Date(Date.now() + 5000)); // open and notify only
  s.sent.length = 0;
  await s.setExpiry(id, -30);
  await s.runWorker();
  expect(s.sent).toEqual([]);
  const expire = (await s.outbox()).find((m) => m.operation === "approval_sync.expire")!;
  expect(expire).toMatchObject({ status: "pending", attempts: 0 });
  const dbNow = (await db.pool.query("SELECT now() AS t")).rows[0].t as Date;
  expect(Math.abs(expire.next_at.getTime() - (dbNow.getTime() + 30_000))).toBeLessThan(5_000);
  await s.setExpiry(id, -61);
  await s.runWorker();
  expect(s.sent).toEqual([{ operation: "approval_sync.expire", payload: { kind: "expire" } }]);
});

test("feishu-approval 验收 25: 压线批准不被同步成已终止", async () => {
  const s = setup("worker-race");
  const id = await s.invoke();
  await s.runWorker(s.operations, new Date(Date.now() + 5000));
  s.sent.length = 0;
  // The decision committed after expiry, inside the grace period.
  await s.setExpiry(id, -10);
  await withTenantTx(db.pool, s.tenant, (c) =>
    c.query(
      "UPDATE mortise.approvals SET status = 'approved', approver_id = 'reviewer', decided_at = now() WHERE id = $1",
      [id],
    ),
  );
  await s.runWorker();
  expect(s.sent).toEqual([]);
  await s.setExpiry(id, -61);
  await s.runWorker();
  expect(s.sent.map((m) => m.operation)).not.toContain("approval_sync.expire");
});

test("feishu-approval 验收 24: 后台进程只读审批单四列", async () => {
  const s = setup("worker-columns");
  const id = await s.invoke();
  await db.pool.query("SET ROLE mortise_worker");
  try {
    const read = (sql: string, tenant = s.tenant) =>
      withTenantTx(db.pool, tenant, async (c) => (await c.query(sql)).rows, { readOnly: true });
    expect(await read("SELECT tenant_id, id, status, expires_at FROM mortise.approvals")).toEqual([
      expect.objectContaining({ id, status: "pending" }),
    ]);
    for (const column of ["args", "initiator_id", "tool", "approver_id"])
      await expect(read(`SELECT ${column} FROM mortise.approvals`)).rejects.toThrow(
        /permission denied/,
      );
    expect(await read("SELECT id FROM mortise.approvals", "someone-else")).toEqual([]);
  } finally {
    await db.pool.query("SET ROLE mortise_app");
  }
});
