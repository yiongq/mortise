import { createHash } from "node:crypto";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import {
  approvalGate,
  argsHash,
  consumeApproval,
  createApprovalDesk,
} from "../../packages/core/src/approvals.js";
import { withTenantTx } from "../../packages/core/src/tenant-tx.js";
import { createTestDatabase } from "../../packages/core/test/pglite.js";
import { gateInput, now, principal, signer, systems } from "./approvals-fixture.js";

let db: Awaited<ReturnType<typeof createTestDatabase>>;
beforeAll(async () => {
  db = await createTestDatabase();
});
afterAll(async () => {
  await db?.close();
});
function desk(at = now) {
  return createApprovalDesk({ pool: db.pool, systems: systems(), signer, now: () => at });
}
const gate = (g: ReturnType<typeof gateInput>) =>
  withTenantTx(db.pool, g.tenantId, (c) => approvalGate(c, g));
const consume = (tenantId: string, id: string, args: Record<string, unknown>, at = now) =>
  withTenantTx(db.pool, tenantId, (c) => consumeApproval(c, { tenantId, id, args, now: at }));

// This harness models only the gate-to-execute boundary; governance wiring belongs to step 6.
test("01 验收 4: 驳回的单消费后返回 approval_denied 且不执行", async () => {
  const g = gateInput("denied");
  const first = await gate(g);
  expect(
    await desk().decide(principal(g.tenantId, "boss", "boss"), first.approval.id, "denied"),
  ).toMatchObject({ kind: "decided" });
  const execute = vi.fn();
  const result = await gate(g);
  const outcome =
    result.kind === "denied" ? { kind: "refusal", reason: "approval_denied" } : await execute();
  expect(result.kind).toBe("denied");
  expect(outcome).toEqual({ kind: "refusal", reason: "approval_denied" });
  expect(execute).not.toHaveBeenCalled();
  expect(result.approval.consumedAt).toBe(now.toISOString());
  expect((await desk().getApproval(principal(g.tenantId), first.approval.id))?.consumedAt).toBe(
    now.toISOString(),
  );
  expect(
    await withTenantTx(
      db.pool,
      g.tenantId,
      async (c) => (await c.query("SELECT * FROM mortise.idempotency_records")).rows,
    ),
  ).toEqual([]);
  const again = await gate(g);
  expect(again.kind).toBe("pending");
  expect(again.approval.id).not.toBe(first.approval.id);
});

test("01 验收 2: 同参和键序不同的参数命中同单，不同参数分别开单", async () => {
  const g = gateInput("canonical", { b: { y: 2, x: 1 }, a: [1, 2] });
  expect(argsHash({})).toBe(createHash("sha256").update("{}").digest("hex"));
  expect(argsHash(g.args)).toMatch(/^[0-9a-f]{64}$/);
  const first = await gate(g);
  expect(first.approval).not.toHaveProperty("approverId");
  expect(first.approval).not.toHaveProperty("decidedAt");
  expect(first.approval).not.toHaveProperty("consumedAt");
  expect(await gate(g)).toEqual(first);
  const reordered = { a: [1, 2], b: { x: 1, y: 2 } };
  expect(argsHash(reordered)).toBe(argsHash(g.args));
  expect(await gate({ ...g, args: reordered })).toEqual(first);
  expect((await gate({ ...g, args: { other: 1 } })).approval.id).not.toBe(first.approval.id);
  await desk().decide(principal(g.tenantId, "boss", "boss"), first.approval.id, "approved");
  expect((await gate({ ...g, args: reordered })).kind).toBe("approved");
  expect(await consume(g.tenantId, first.approval.id, reordered)).toBe(true);
  expect(await consume(g.tenantId, first.approval.id, reordered)).toBe(false);
  expect(
    await desk().decide(principal(g.tenantId, "boss", "boss"), first.approval.id, "denied"),
  ).toEqual({ kind: "refusal", reason: "not_pending" });
  const next = await gate(g);
  expect(next.kind).toBe("pending");
  expect(next.approval.id).not.toBe(first.approval.id);
});

test("01 验收 23: 闸门与消费都核对参数原文，碰撞不借用批准", async () => {
  const g = gateInput("collision", { amount: 1 });
  const first = await gate(g);
  await desk().decide(principal(g.tenantId, "boss", "boss"), first.approval.id, "approved");
  const different = { amount: 100000 };
  await withTenantTx(db.pool, g.tenantId, (c) =>
    c.query("UPDATE mortise.approvals SET args_hash = $1 WHERE id = $2", [
      argsHash(different),
      first.approval.id,
    ]),
  );
  const next = await gate({ ...g, args: different });
  expect(next.kind).toBe("pending");
  expect(next.approval.id).not.toBe(first.approval.id);
  expect(await consume(g.tenantId, first.approval.id, different)).toBe(false);
  expect(
    (await desk().getApproval(principal(g.tenantId), first.approval.id))?.consumedAt,
  ).toBeUndefined();
  expect(await consume(g.tenantId, first.approval.id, g.args)).toBe(true);
});

test("01 验收 2: 已决优先于较新的待批单，同类选择较新的未消费单", async () => {
  const g = gateInput("priority");
  const older = await gate(g);
  await desk().decide(principal(g.tenantId, "boss", "boss"), older.approval.id, "approved");
  const ids = await withTenantTx(db.pool, g.tenantId, async (c) => {
    const insert = (status: string, offset: number) =>
      c.query(
        "INSERT INTO mortise.approvals (tenant_id,system,tool,args,args_hash,initiator_id,status,created_at,expires_at) SELECT tenant_id,system,tool,args,args_hash,initiator_id,$2,$3,expires_at FROM mortise.approvals WHERE id=$1 RETURNING id",
        [older.approval.id, status, new Date(now.getTime() + offset)],
      );
    return [(await insert("denied", 1)).rows[0].id, (await insert("pending", 2)).rows[0].id];
  });
  const denied = await gate(g);
  expect(denied.kind).toBe("denied");
  expect(denied.approval.id).toBe(ids[0]);
  const approved = await gate(g);
  expect(approved.kind).toBe("approved");
  expect(approved.approval.id).toBe(older.approval.id);
  expect(approved.approval.consumedAt).toBeUndefined();
  await consume(g.tenantId, older.approval.id, g.args);
  expect((await gate(g)).approval.id).toBe(ids[1]);
});

test("01 验收 3: 过期待批只显示 expired，不改库且列表不列；过期已决不能消费", async () => {
  const g = gateInput("expiry");
  const first = await gate(g);
  const at = new Date(now.getTime() + g.ttlMs);
  expect((await desk(at).getApproval(principal(g.tenantId), first.approval.id))?.status).toBe(
    "expired",
  );
  expect(await desk(at).listPending(principal(g.tenantId))).toEqual([]);
  expect(
    await withTenantTx(
      db.pool,
      g.tenantId,
      async (c) => (await c.query("SELECT status FROM mortise.approvals")).rows,
    ),
  ).toEqual([{ status: "pending" }]);
  expect(await consume(g.tenantId, first.approval.id, g.args)).toBe(false);
  await desk().decide(principal(g.tenantId, "boss", "boss"), first.approval.id, "approved");
  expect(await consume(g.tenantId, first.approval.id, g.args, at)).toBe(false);
  expect(
    await desk(at).decide(principal(g.tenantId, "boss", "boss"), first.approval.id, "denied"),
  ).toEqual({ kind: "refusal", reason: "expired" });
  const next = await gate({ ...g, now: at });
  expect(next.kind).toBe("pending");
  expect(next.approval.id).not.toBe(first.approval.id);
});

test("01 验收 3: 审计写失败回滚决定和链头，拒绝不写审计", async () => {
  const g = gateInput("audit-rollback");
  const first = await gate(g);
  const invalidSigner = { ...signer, keyId: "" };
  const brokenDesk = createApprovalDesk({
    pool: db.pool,
    systems: systems(),
    signer: invalidSigner,
    now: () => now,
  });
  await expect(
    brokenDesk.decide(principal(g.tenantId, "boss", "boss"), first.approval.id, "approved"),
  ).rejects.toThrow();
  expect(await desk().getApproval(principal(g.tenantId), first.approval.id)).toEqual(
    first.approval,
  );
  expect(await desk().decide(principal(g.tenantId), first.approval.id, "approved")).toEqual({
    kind: "refusal",
    reason: "not_approver",
  });
  await withTenantTx(db.pool, g.tenantId, async (c) => {
    expect((await c.query("SELECT * FROM mortise.audit_records")).rows).toEqual([]);
    expect((await c.query("SELECT * FROM mortise.audit_heads")).rows).toEqual([]);
  });
});

test("01 验收 3: 审计插入失败撤销决定和已创建的链头", async () => {
  const g = gateInput("audit-insert-failure");
  const first = await gate(g);
  const client = await db.pool.connect();
  const query = client.query.bind(client);
  const spy = vi.spyOn(client, "query").mockImplementation((async (
    sql: string,
    params?: unknown[],
  ) => {
    if (sql.startsWith("INSERT INTO mortise.audit_records")) {
      await query(sql, params);
      throw new Error("synthetic audit failure");
    }
    return query(sql, params);
  }) as typeof client.query);
  client.release();
  try {
    await expect(
      desk().decide(principal(g.tenantId, "boss", "boss"), first.approval.id, "approved"),
    ).rejects.toThrow("synthetic audit failure");
  } finally {
    spy.mockRestore();
  }
  expect(await desk().getApproval(principal(g.tenantId), first.approval.id)).toEqual(
    first.approval,
  );
  await withTenantTx(db.pool, g.tenantId, async (c) => {
    expect((await c.query("SELECT * FROM mortise.audit_records")).rows).toEqual([]);
    expect((await c.query("SELECT * FROM mortise.audit_heads")).rows).toEqual([]);
  });
  expect(
    await desk().decide(principal(g.tenantId, "boss", "boss"), first.approval.id, "approved"),
  ).toMatchObject({ kind: "decided" });
});

test("01 验收 26: 租户事务清除会话设置、保持角色、回滚失败写入并支持只读", async () => {
  const g = gateInput("tx-clean");
  await withTenantTx(db.pool, g.tenantId, async (c) => {
    expect((await c.query("SHOW lock_timeout")).rows[0].lock_timeout).toBe("5s");
    await c.query(
      "SELECT set_config('app.tenant_id', 'session-poison', false), set_config('application_name', 'poison', false)",
    );
  });
  expect(
    (
      await db.pool.query(
        "SELECT current_setting('app.tenant_id', true) AS tenant, current_user AS role, current_setting('application_name') AS app",
      )
    ).rows,
  ).toEqual([{ tenant: "", role: "mortise_app", app: "" }]);
  await expect(
    withTenantTx(db.pool, g.tenantId, async (c) => {
      await approvalGate(c, g);
      throw new Error("abort");
    }),
  ).rejects.toThrow("abort");
  expect(await desk().listPending(principal(g.tenantId))).toEqual([]);
  expect(
    (await db.pool.query("SELECT current_setting('app.tenant_id', true) AS tenant")).rows,
  ).toEqual([{ tenant: "" }]);
  await withTenantTx(
    db.pool,
    g.tenantId,
    async (c) => {
      expect((await c.query("SHOW transaction_isolation")).rows[0].transaction_isolation).toBe(
        "read committed",
      );
      expect((await c.query("SHOW transaction_read_only")).rows[0].transaction_read_only).toBe(
        "on",
      );
      expect((await c.query("SHOW lock_timeout")).rows[0].lock_timeout).toBe("17ms");
    },
    { readOnly: true, lockTimeoutMs: 17 },
  );
  await expect(
    withTenantTx(db.pool, g.tenantId, (c) => approvalGate(c, g), { readOnly: true }),
  ).rejects.toMatchObject({ code: "25006" });
});

test.each(["RESET ALL", "ROLLBACK"])(
  "01 验收 26: %s 失败销毁连接并保留业务结果或原始异常",
  async (failure) => {
    const client = await db.pool.connect();
    const query = client.query.bind(client);
    const originalError = new Error("original");
    const spy = vi.spyOn(client, "query").mockImplementation((async (
      sql: string,
      params?: unknown[],
    ) => {
      // Execute rollback first so the shared PGlite fixture remains usable; simulate lost acknowledgement.
      if (sql === failure) {
        if (sql === "ROLLBACK") await query(sql);
        throw new Error("connection failed");
      }
      return query(sql, params);
    }) as typeof client.query);
    const release = vi.spyOn(client, "release").mockImplementation(() => {});
    const connect = vi
      .spyOn(db.pool, "connect")
      .mockImplementation((async () => client) as typeof db.pool.connect);
    try {
      const result = withTenantTx(db.pool, "cleanup-failure", async () => {
        if (failure === "ROLLBACK") throw originalError;
        return 42;
      });
      if (failure === "ROLLBACK") await expect(result).rejects.toBe(originalError);
      else expect(await result).toBe(42);
      expect(release).toHaveBeenCalledWith(true);
    } finally {
      connect.mockRestore();
      release.mockRestore();
      spy.mockRestore();
      client.release(true);
    }
  },
);

test.each([
  ["发起人", "initiatorId", "another-initiator"],
  ["工具", "tool", "another-tool"],
  ["系统", "system", "hr"],
] as const)("01 验收 2: 只换%s另开待批单，不借用原键的批准", async (_label, field, value) => {
  const g = gateInput(`key-isolation-${field}`);
  const first = await gate(g);
  expect(
    await desk().decide(principal(g.tenantId, "boss", "boss"), first.approval.id, "approved"),
  ).toMatchObject({ kind: "decided" });
  const changed = { ...g, [field]: value };
  const next = await gate(changed);
  expect(next.kind).toBe("pending");
  expect(next.approval.id).not.toBe(first.approval.id);
  expect(next.approval).toMatchObject({
    initiatorId: changed.initiatorId,
    system: changed.system,
    tool: changed.tool,
    args: g.args,
  });
  expect(await gate(changed)).toEqual(next);
  const original = await gate(g);
  expect(original.kind).toBe("approved");
  expect(original.approval.id).toBe(first.approval.id);
  expect(original.approval.consumedAt).toBeUndefined();
});

test.each(["approved", "denied"] as const)(
  "01 验收 3: listPending 对发起人和审批人都不列 %s 单",
  async (decision) => {
    const g = gateInput(`pending-list-${decision}`);
    const first = await gate(g);
    const remaining = await gate({ ...g, args: { note: "still-pending" } });
    const initiator = principal(g.tenantId);
    const approver = principal(g.tenantId, "boss", "boss");
    expect(await desk().decide(approver, first.approval.id, decision)).toMatchObject({
      kind: "decided",
    });
    for (const p of [initiator, approver]) {
      expect(await desk().listPending(p)).toEqual([remaining.approval]);
      expect((await desk().getApproval(p, first.approval.id))?.status).toBe(decision);
    }
  },
);

test.each(["approved", "denied"] as const)(
  "01 验收 3: %s 单过期后视图和闸门均保留原决定",
  async (decision) => {
    const g = gateInput(`decided-expiry-${decision}`);
    const first = await gate(g);
    expect(
      await desk().decide(principal(g.tenantId, "boss", "boss"), first.approval.id, decision),
    ).toMatchObject({ kind: "decided" });
    const at = new Date(now.getTime() + g.ttlMs + 1);
    expect((await desk(at).getApproval(principal(g.tenantId), first.approval.id))?.status).toBe(
      decision,
    );
    const next = await gate({ ...g, now: at });
    expect(next.kind).toBe("pending");
    expect(next.approval.id).not.toBe(first.approval.id);
    // Check persistence independently of view's display conversion (acceptance 2).
    expect(
      await withTenantTx(
        db.pool,
        g.tenantId,
        async (c) =>
          (await c.query("SELECT status FROM mortise.approvals WHERE id = $1", [first.approval.id]))
            .rows,
      ),
    ).toEqual([{ status: decision }]);
    expect((await desk(at).getApproval(principal(g.tenantId), first.approval.id))?.status).toBe(
      decision,
    );
  },
);

test("01 验收 2: 时钟回拨也不复用已标记 expired 的单", async () => {
  const g = gateInput("clock-reversal");
  const first = await gate(g);
  const later = new Date(now.getTime() + g.ttlMs + 1);
  const second = await gate({ ...g, now: later });
  expect(second.kind).toBe("pending");
  expect(second.approval.id).not.toBe(first.approval.id);
  expect(
    await withTenantTx(
      db.pool,
      g.tenantId,
      async (c) =>
        (await c.query("SELECT status FROM mortise.approvals WHERE id = $1", [first.approval.id]))
          .rows,
    ),
  ).toEqual([{ status: "expired" }]);
  expect(
    await desk(later).decide(principal(g.tenantId, "boss", "boss"), second.approval.id, "denied"),
  ).toMatchObject({ kind: "decided" });
  const denied = await gate({ ...g, now: later });
  expect(denied.kind).toBe("denied");
  expect(denied.approval.id).toBe(second.approval.id);
  expect(denied.approval.consumedAt).toBe(later.toISOString());
  const third = await gate(g);
  expect(third.kind).toBe("pending");
  expect([first.approval.id, second.approval.id]).not.toContain(third.approval.id);
  expect(await gate(g)).toEqual(third);
});

test.each(["approved", "denied"] as const)(
  "01 验收 3: %s 审计绑定原文摘要和本次审批的具体身份",
  async (decision) => {
    const g = gateInput(`audit-binding-${decision}`, {
      note: "synthetic-audit-argument",
      details: { tags: ["synthetic", "refund"], currency: "CNY" },
      amount: 100,
    });
    // Independent canonical bytes for this fixture; do not reuse argsHash/canonicalJson as the oracle.
    const canonicalArgs =
      '{"amount":100,"details":{"currency":"CNY","tags":["synthetic","refund"]},"note":"synthetic-audit-argument"}';
    const expectedHash = createHash("sha256").update(canonicalArgs).digest("hex");
    const first = await gate(g);
    const approver = principal(g.tenantId, "audit-reviewer", "boss");
    expect(await desk().decide(approver, first.approval.id, decision)).toMatchObject({
      kind: "decided",
    });
    const events = await withTenantTx(
      db.pool,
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
          approval_id: first.approval.id,
          args_hash: expectedHash,
          initiator_id: g.initiatorId,
          approver_id: approver.userId,
          decision,
          tenant_id: g.tenantId,
          v: 1,
        },
      },
    ]);
  },
);

test("01 验收 26: COMMIT 后 RESET ALL 前租户设置已经清空", async () => {
  const tenantId = "transaction-local-tenant";
  const client = await db.pool.connect();
  const query = client.query.bind(client);
  let committed = false;
  const observations: Array<{ committed: boolean; tenant: string }> = [];
  const spy = vi.spyOn(client, "query").mockImplementation((async (
    sql: string,
    params?: unknown[],
  ) => {
    if (sql === "RESET ALL") {
      const {
        rows: [row],
      } = await query("SELECT current_setting('app.tenant_id', true) AS tenant");
      observations.push({ committed, tenant: row.tenant });
    }
    const result = await query(sql, params);
    if (sql === "COMMIT") committed = true;
    return result;
  }) as typeof client.query);
  client.release();
  try {
    await withTenantTx(db.pool, tenantId, async (c) => {
      expect(c).toBe(client);
      expect(
        (await c.query("SELECT current_setting('app.tenant_id', true) AS tenant")).rows,
      ).toEqual([{ tenant: tenantId }]);
    });
    // Assert outside the reset hook: withTenantTx deliberately catches cleanup failures.
    expect(observations).toEqual([{ committed: true, tenant: "" }]);
  } finally {
    spy.mockRestore();
  }
});
