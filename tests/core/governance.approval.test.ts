import { createHash } from "node:crypto";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { argsHash } from "../../packages/core/src/approvals.js";
import {
  createGovernance,
  IdempotencyConflictError,
  type GovernanceOptions,
} from "../../packages/core/src/governance.js";
import { roleHasGradedRule } from "../../packages/core/src/rbac.js";
import { withTenantTx } from "../../packages/core/src/tenant-tx.js";
import type { Connector, ToolResult } from "../../packages/core/src/types.js";
import { createTestDatabase } from "../../packages/core/test/pglite.js";
import { now, principal, signer } from "./approvals-fixture.js";
import { approvalFixture, businessDdl, call } from "./governance-fixture.js";

let db: Awaited<ReturnType<typeof createTestDatabase>>;
beforeAll(async () => {
  db = await createTestDatabase();
  await db.pool.query("RESET ROLE");
  await db.pool.query(businessDdl);
  await db.pool
    .query(`CREATE TABLE public.gov_test_fail_approval_audit (tenant text, decision text);
    GRANT SELECT, INSERT, DELETE ON public.gov_test_fail_approval_audit TO mortise_app;
    CREATE FUNCTION public.gov_test_fail_approval_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
      IF EXISTS (SELECT 1 FROM public.gov_test_fail_approval_audit WHERE tenant=NEW.tenant_id AND decision=NEW.event->>'decision') THEN
        RAISE EXCEPTION 'synthetic-private-audit-error'; END IF; RETURN NEW; END $$;
    CREATE TRIGGER gov_test_fail_approval_audit BEFORE INSERT ON mortise.audit_records FOR EACH ROW EXECUTE FUNCTION public.gov_test_fail_approval_audit();`);
  await db.pool.query("SET ROLE mortise_app");
});
afterAll(async () => {
  await db?.close();
});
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
  const invoke = (args: Record<string, unknown> = {}, key = "key", role = p.role) =>
    app.invoke(f.connector, { ...p, role }, call("write", key, args));
  const decide = (id: string, decision: "approved" | "denied" = "approved") =>
    app.decide(principal(tenant, "reviewer", "reviewer"), id, decision);
  return { ...f, p, app, invoke, decide };
}
function pending(r: ToolResult) {
  expect(r.kind).toBe("pending");
  if (r.kind !== "pending") throw new Error("expected pending");
  return r;
}
const rows = (tenant: string, table: "approvals" | "idempotency_records" | "audit_records") =>
  withTenantTx(
    db.pool,
    tenant,
    async (c) =>
      (
        await c.query(
          `SELECT * FROM mortise.${table} ORDER BY ${table === "audit_records" ? "seq" : "created_at"}`,
        )
      ).rows,
  );
const err = (message = "执行失败") => ({ kind: "error", message, traceId: "synthetic-trace" });

test("01 验收 4: 整条调用驳回后返回 approval_denied，execute 没被调用且幂等表无行", async () => {
  const s = setup("approval-denied");
  const first = pending(await s.invoke());
  expect((await s.decide(first.approvalId, "denied")).kind).toBe("decided");
  expect(await s.invoke()).toEqual({
    kind: "refusal",
    reason: "approval_denied",
    rule: `approval:${first.approvalId}`,
  });
  expect((await rows(s.p.tenantId, "approvals"))[0]).toMatchObject({
    status: "denied",
    consumed_at: now,
  });
  expect(await rows(s.p.tenantId, "idempotency_records")).toEqual([]);
  expect(s.connector.execute).not.toHaveBeenCalled();
  const again = pending(await s.invoke());
  expect(again.approvalId).not.toBe(first.approvalId);
});
test("01 验收 23: 参数摘要碰撞时不消费别人批的单", async () => {
  const s = setup("approval-collision");
  const first = pending(await s.invoke({ amount: 100 }));
  await s.decide(first.approvalId);
  await withTenantTx(db.pool, s.p.tenantId, (c) =>
    c.query("UPDATE mortise.approvals SET args_hash=$2 WHERE id=$1", [
      first.approvalId,
      argsHash({ amount: 200 }),
    ]),
  );
  const next = pending(await s.invoke({ amount: 200 }));
  expect(next.approvalId).not.toBe(first.approvalId);
  expect(
    (await rows(s.p.tenantId, "approvals")).find((r) => r.id === first.approvalId),
  ).toMatchObject({ consumed_at: null, status: "approved" });
  expect(s.connector.execute).not.toHaveBeenCalled();
});
test("01 验收 17: 整条调用先核前像，不存在与非本人均不开审批单", async () => {
  const s = setup("approval-preimage");
  const absent = await s.invoke({ id: "target" }, "key", "scoped");
  await db.pool.query("INSERT INTO public.gov_test_targets VALUES ($1,'target','someone-else')", [
    s.p.tenantId,
  ]);
  const forbidden = await s.invoke({ id: "target" }, "key", "scoped");
  expect(absent).toEqual(forbidden);
  expect(forbidden).toMatchObject({ kind: "refusal", reason: "row_denied" });
  expect(await rows(s.p.tenantId, "approvals")).toEqual([]);
  expect(await rows(s.p.tenantId, "idempotency_records")).toEqual([]);
  expect(s.connector.execute).not.toHaveBeenCalled();
  expect(s.connector.approvalSignals).not.toHaveBeenCalled();
});
test("01 验收 17: 整条调用按参数与信号分级，小额、免审角色及免审工具直通", async () => {
  const cases = [
    { name: "small", args: { amount: 100 }, role: "graded", count: 0, kind: "ok" },
    { name: "large", args: { amount: 600 }, role: "graded", count: 0, kind: "pending" },
    { name: "signal", args: { amount: 100 }, role: "graded", count: 1, kind: "pending" },
    { name: "missing", args: {}, role: "graded", count: 0, kind: "pending" },
    { name: "free-role", args: { amount: 600 }, role: "free", count: 0, kind: "ok" },
  ];
  for (const c of cases) {
    const s = setup(`graded-${c.name}`);
    s.connector.approvalSignals = vi.fn<NonNullable<Connector["approvalSignals"]>>(async () => ({
      priorCount: c.count,
    }));
    expect((await s.invoke(c.args, "key", c.role)).kind).toBe(c.kind);
    expect(s.connector.execute).toHaveBeenCalledTimes(c.kind === "ok" ? 1 : 0);
    if (c.kind === "pending") expect(await rows(s.p.tenantId, "idempotency_records")).toEqual([]);
    if (c.role === "free") expect(s.connector.approvalSignals).not.toHaveBeenCalled();
  }
  const s = setup("free-tool");
  expect((await s.app.invoke(s.connector, s.p, call("other"))).kind).toBe("ok");
  expect(s.connector.approvalSignals).not.toHaveBeenCalled();
  expect(roleHasGradedRule(s.rbac.roles.requester!, "write")).toBe(false);
  expect(roleHasGradedRule(s.rbac.roles.graded!, "write")).toBe(true);
  expect(roleHasGradedRule(s.rbac.roles.graded!, "other")).toBe(false);
});
test("01 验收 17: 整条调用缺失连接器信号时参数同名字段不能顶替", async () => {
  const s = setup("signal-source");
  s.connector.approvalSignals = vi.fn<NonNullable<Connector["approvalSignals"]>>(async () => ({}));
  expect((await s.invoke({ priorCount: 0 }, "key", "signalOnly")).kind).toBe("pending");
  expect(s.connector.execute).not.toHaveBeenCalled();
});
test("01 验收 17: 整条调用批准后消票，换新请求再开单，键序不影响同参去重", async () => {
  const s = setup("approval-resume");
  const first = pending(await s.invoke({ amount: 100, note: "synthetic" }));
  const duplicate = pending(await s.invoke({ note: "synthetic", amount: 100 }));
  expect(duplicate).toEqual(first);
  expect(first.approvalUrl).toBe(`/approve/${first.approvalId}`);
  expect(first.expiresAt).toBe(new Date(now.getTime() + 60_000).toISOString());
  expect(await s.app.listPending(s.p)).toHaveLength(1);
  expect((await s.app.getApproval(s.p, first.approvalId))?.status).toBe("pending");
  expect((await s.decide(first.approvalId)).kind).toBe("decided");
  expect((await s.invoke({ note: "synthetic", amount: 100 })).kind).toBe("ok");
  expect((await rows(s.p.tenantId, "approvals"))[0].consumed_at).toEqual(now);
  expect((await s.invoke({ amount: 100, note: "synthetic" })).kind).toBe("replayed");
  expect(
    pending(await s.invoke({ amount: 100, note: "synthetic" }, "new-key")).approvalId,
  ).not.toBe(first.approvalId);
  expect(s.connector.execute).toHaveBeenCalledTimes(1);
});
test("01 验收 17: 整条调用首次信号事务只读，执行事务重算信号可写", async () => {
  const s = setup("signals-tx");
  const seen: boolean[] = [];
  s.connector.approvalSignals = vi.fn<NonNullable<Connector["approvalSignals"]>>(
    async (_c, _p, tx) => {
      seen.push(tx.readOnly);
      const [{ mode }] = (
        await tx.query<{ mode: string }>(
          "SELECT current_setting('transaction_read_only') AS mode",
          [],
        )
      ).rows;
      expect(mode).toBe(tx.readOnly ? "on" : "off");
      return { priorCount: 0 };
    },
  );
  expect((await s.invoke({ amount: 100 }, "key", "graded")).kind).toBe("ok");
  expect(seen).toEqual([true, false]);
});
test("01 验收 22: 加锁重判需要审批时直接回闸门，不再重取只读信号", async () => {
  const s = setup("force-approval");
  const seen: boolean[] = [];
  s.connector.approvalSignals = vi.fn<NonNullable<Connector["approvalSignals"]>>(
    async (_c, _p, tx) => {
      seen.push(tx.readOnly);
      return { priorCount: tx.readOnly ? 0 : 1 };
    },
  );
  pending(await s.invoke({}, "key", "signalOnly"));
  expect(seen).toEqual([true, false]);
  expect(s.connector.execute).not.toHaveBeenCalled();
  expect(await rows(s.p.tenantId, "idempotency_records")).toEqual([]);
});
test("01 验收 17: 带批准单时重算已免审仍消费该单", async () => {
  const s = setup("consume-even-free");
  s.connector.approvalSignals = vi.fn<NonNullable<Connector["approvalSignals"]>>(
    async (_c, _p, tx) => ({ priorCount: tx.readOnly ? 1 : 0 }),
  );
  const first = pending(await s.invoke({}, "key", "signalOnly"));
  await s.decide(first.approvalId);
  expect((await s.invoke({}, "key", "signalOnly")).kind).toBe("ok");
  expect((await rows(s.p.tenantId, "approvals"))[0].consumed_at).toEqual(now);
});
test("01 验收 25: 待批、驳回消费和审批决定的审计里搜不到参数原文", async () => {
  const s = setup("approval-audit-private");
  const marker = "synthetic-approval-private-marker";
  const first = pending(await s.invoke({ note: marker }));
  await s.decide(first.approvalId, "denied");
  expect((await s.invoke({ note: marker })).kind).toBe("refusal");
  const events = (await rows(s.p.tenantId, "audit_records")).map((r) => r.event);
  expect(events.map((e) => e.decision)).toEqual(["PENDING", "denied", "DENY"]);
  expect(events[0]).toMatchObject({ approval_id: first.approvalId, reason: "approval_required" });
  expect(events[2]).toMatchObject({ approval_id: first.approvalId, reason: "approval_denied" });
  for (const e of events) {
    expect(e.v).toBe(1);
    expect(JSON.stringify(e)).not.toContain(marker);
  }
});
test("01 验收 7: 待批与驳回审计失败回滚开单或消费，信号异常返回固定错误", async () => {
  for (const decision of ["PENDING", "DENY"]) {
    const s = setup(`gate-failure-${decision}`);
    let id: string | undefined;
    if (decision === "DENY") {
      id = pending(await s.invoke()).approvalId;
      await s.decide(id, "denied");
    }
    await db.pool.query("INSERT INTO public.gov_test_fail_approval_audit VALUES ($1,$2)", [
      s.p.tenantId,
      decision,
    ]);
    expect(await s.invoke()).toEqual(err("审计写入失败"));
    const approvals = await rows(s.p.tenantId, "approvals");
    if (id) expect(approvals[0]).toMatchObject({ id, status: "denied", consumed_at: null });
    else expect(approvals).toEqual([]);
    expect(await rows(s.p.tenantId, "idempotency_records")).toEqual([]);
    expect(s.connector.execute).not.toHaveBeenCalled();
    expect((await rows(s.p.tenantId, "audit_records")).at(-1).event).toMatchObject({
      decision: "ERROR",
      error_category: "audit_failed",
    });
  }
  const s = setup("signal-exception");
  s.connector.approvalSignals = vi.fn(async () => {
    throw new Error("synthetic-private-exception");
  });
  expect(await s.invoke()).toEqual(err());
  expect((await rows(s.p.tenantId, "audit_records"))[0].event).toMatchObject({
    decision: "ERROR",
    error_category: "execution_failed",
  });
});
test("01 验收 23: 闸门之后参数原文被改时消费失败，回闸门开新单", async () => {
  const s = setup("consume-args-race");
  const args = { amount: 100 };
  const first = pending(await s.invoke(args));
  await s.decide(first.approvalId);
  const client = await db.pool.connect();
  const query = client.query.bind(client);
  let changed = false;
  const spy = vi.spyOn(client, "query").mockImplementation((async (
    sql: string,
    values?: unknown[],
  ) => {
    const result = await query(sql, values);
    if (
      !changed &&
      typeof sql === "string" &&
      sql.startsWith("SELECT * FROM mortise.approvals") &&
      result.rows[0]?.status === "approved"
    ) {
      changed = true;
      await query("UPDATE mortise.approvals SET args=$2::jsonb WHERE id=$1", [
        first.approvalId,
        JSON.stringify({ amount: 200 }),
      ]);
    }
    return result;
  }) as typeof client.query);
  client.release();
  try {
    const next = pending(await s.invoke(args));
    expect(next.approvalId).not.toBe(first.approvalId);
    expect(changed).toBe(true);
    expect(s.connector.execute).not.toHaveBeenCalled();
    expect(
      (await rows(s.p.tenantId, "approvals")).find((r) => r.id === first.approvalId).consumed_at,
    ).toBeNull();
  } finally {
    spy.mockRestore();
  }
});

test("01 验收 7: 消费后前像重核拒绝仍回滚审批单，修复目标后可重试", async () => {
  const s = setup("approved-preimage-rollback");
  await db.pool.query("INSERT INTO public.gov_test_targets VALUES ($1,'target',$2)", [
    s.p.tenantId,
    s.p.userId,
  ]);
  const first = pending(await s.invoke({ id: "target" }, "key", "scoped"));
  await s.decide(first.approvalId);
  const preimage = s.connector.preimage!;
  s.connector.preimage = vi.fn<NonNullable<Connector["preimage"]>>(async (...args) =>
    args[2].readOnly ? preimage(...args) : null,
  );
  expect(await s.invoke({ id: "target" }, "key", "scoped")).toMatchObject({
    kind: "refusal",
    reason: "row_denied",
  });
  expect((await rows(s.p.tenantId, "approvals"))[0]).toMatchObject({
    status: "approved",
    consumed_at: null,
  });
  expect(await rows(s.p.tenantId, "idempotency_records")).toEqual([]);
  expect(s.connector.execute).not.toHaveBeenCalled();
  s.connector.preimage = preimage;
  expect((await s.invoke({ id: "target" }, "key", "scoped")).kind).toBe("ok");
});
test("01 验收 1: 连续两次消费竞争失败后停止回闸门并返回固定错误", async () => {
  const s = setup("consume-race-limit");
  const first = pending(await s.invoke());
  await s.decide(first.approvalId);
  const client = await db.pool.connect();
  const query = client.query.bind(client);
  let attempts = 0;
  const spy = vi.spyOn(client, "query").mockImplementation((async (
    sql: string,
    values?: unknown[],
  ) => {
    if (typeof sql === "string" && sql.startsWith("UPDATE mortise.approvals SET consumed_at")) {
      attempts++;
      return query(sql + " AND false", values);
    }
    return query(sql, values);
  }) as typeof client.query);
  client.release();
  try {
    expect(await s.invoke()).toEqual(err());
    expect(attempts).toBe(2);
    expect(s.connector.execute).not.toHaveBeenCalled();
    expect(await rows(s.p.tenantId, "idempotency_records")).toEqual([]);
    expect((await rows(s.p.tenantId, "approvals"))[0].consumed_at).toBeNull();
  } finally {
    spy.mockRestore();
  }
});

test("01 验收 1: 占键竞争与消费竞争各回一次，两类重试互不挤占", async () => {
  const s = setup("independent-retries");
  const first = pending(await s.invoke());
  await s.decide(first.approvalId);
  const client = await db.pool.connect();
  const query = client.query.bind(client);
  let claims = 0;
  let consumptions = 0;
  let lookups = 0;
  const spy = vi.spyOn(client, "query").mockImplementation((async (
    sql: string,
    values?: unknown[],
  ) => {
    if (typeof sql === "string" && sql.startsWith("SELECT request_hash")) lookups++;
    if (
      typeof sql === "string" &&
      sql.startsWith("INSERT INTO mortise.idempotency_records") &&
      ++claims === 1
    ) {
      // Arrange a genuine unique-key loser. The transaction rollback removes
      // this stand-in winner so the following lookup can proceed to the gate.
      await query(
        "INSERT INTO mortise.idempotency_records (tenant_id,caller_id,key,tool,request_hash,created_at) VALUES ($1,$2,$3,$4,$5,$6)",
        values?.slice(0, 6),
      );
    }
    if (
      typeof sql === "string" &&
      sql.startsWith("UPDATE mortise.approvals SET consumed_at") &&
      ++consumptions === 1
    )
      return query(sql + " AND false", values);
    return query(sql, values);
  }) as typeof client.query);
  client.release();
  try {
    expect((await s.invoke()).kind).toBe("ok");
    expect(lookups).toBe(2);
    expect(claims).toBe(3);
    expect(consumptions).toBe(2);
    expect(s.connector.execute).toHaveBeenCalledTimes(1);
    expect((await rows(s.p.tenantId, "approvals"))[0].consumed_at).toEqual(now);
    expect(await rows(s.p.tenantId, "idempotency_records")).toHaveLength(1);
  } finally {
    spy.mockRestore();
  }
});

test("01 验收 17: 无行规则的写调用也拒绝不存在的前像且不开审批单", async () => {
  for (const role of ["free", "requester"]) {
    const s = setup(`missing-unscoped-${role}`);
    s.connector.preimage = vi.fn(async () => null);
    expect(await s.invoke({ id: "missing" }, "key", role)).toEqual({
      kind: "refusal",
      reason: "row_denied",
      rule: "",
    });
    expect(s.connector.preimage).toHaveBeenCalledTimes(1);
    expect(s.connector.execute).not.toHaveBeenCalled();
    expect(await rows(s.p.tenantId, "approvals")).toEqual([]);
    expect(await rows(s.p.tenantId, "idempotency_records")).toEqual([]);
    expect((await rows(s.p.tenantId, "audit_records"))[0].event).toMatchObject({
      decision: "DENY",
      reason: "row_denied",
    });
  }
});
test("01 验收 28: 无行规则角色也重核前像，目标被删时回滚", async () => {
  for (const removed of [false, true]) {
    const s = setup(`unscoped-recheck-${removed}`);
    s.connector.preimage = vi.fn<NonNullable<Connector["preimage"]>>(async (_c, _p, tx) =>
      removed && !tx.readOnly ? null : { owner: "another-user" },
    );
    const result = await s.invoke({ id: "existing" }, "key", "free");
    expect(result.kind).toBe(removed ? "refusal" : "ok");
    expect(s.connector.preimage).toHaveBeenCalledTimes(2);
    expect(s.connector.execute).toHaveBeenCalledTimes(removed ? 0 : 1);
    if (removed) {
      expect(result).toEqual({ kind: "refusal", reason: "row_denied", rule: "" });
      expect(await rows(s.p.tenantId, "idempotency_records")).toEqual([]);
    }
  }
});

test("01 验收 7: 执行事务开始前批准单已过期时重新待批而不执行", async () => {
  for (const expire of [false, true]) {
    let clock = now;
    const s = setup(`approval-tx-expiry-${expire}`, { approvalTtlMs: 100, now: () => clock });
    s.connector.approvalSignals = vi.fn<NonNullable<Connector["approvalSignals"]>>(async () => ({
      priorCount: 1,
    }));
    const first = pending(await s.invoke({}, "key", "signalOnly"));
    await s.decide(first.approvalId);
    const client = await db.pool.connect();
    const query = client.query.bind(client);
    let approvedRead = false;
    let advanced = false;
    const spy = vi.spyOn(client, "query").mockImplementation((async (
      sql: string,
      values?: unknown[],
    ) => {
      const result = await query(sql, values);
      if (
        typeof sql === "string" &&
        sql.startsWith("SELECT * FROM mortise.approvals") &&
        result.rows[0]?.status === "approved"
      )
        approvedRead = true;
      if (expire && approvedRead && !advanced && sql === "COMMIT") {
        clock = new Date(now.getTime() + 101);
        advanced = true;
      }
      return result;
    }) as typeof client.query);
    client.release();
    try {
      const result = await s.invoke({}, "key", "signalOnly");
      expect(result.kind).toBe(expire ? "pending" : "ok");
      expect(s.connector.execute).toHaveBeenCalledTimes(expire ? 0 : 1);
      const original = (await rows(s.p.tenantId, "approvals")).find(
        (r) => r.id === first.approvalId,
      );
      expect(original.consumed_at).toEqual(expire ? null : now);
      if (expire) {
        expect(pending(result).approvalId).not.toBe(first.approvalId);
        expect(await rows(s.p.tenantId, "idempotency_records")).toEqual([]);
        const events = (await rows(s.p.tenantId, "audit_records")).map((r) => r.event);
        expect(events.at(-1)).toMatchObject({ decision: "PENDING", ts: clock.toISOString() });
      }
    } finally {
      spy.mockRestore();
    }
  }
});

test("01 验收 7: 执行事务内信号重算期间批准单到期时重新待批而不执行", async () => {
  for (const elapsed of [101, 99, 0]) {
    let clock = now;
    const s = setup(`approval-consume-expiry-${elapsed}`, {
      approvalTtlMs: 100,
      now: () => clock,
    });
    s.connector.approvalSignals = vi.fn<NonNullable<Connector["approvalSignals"]>>(
      async (_c, _p, tx) => {
        if (!tx.readOnly) clock = new Date(now.getTime() + elapsed);
        return { priorCount: 1 };
      },
    );
    const first = pending(await s.invoke({}, "key", "signalOnly"));
    await s.decide(first.approvalId);
    const result = await s.invoke({}, "key", "signalOnly");
    const expired = elapsed >= 100;
    expect(result.kind).toBe(expired ? "pending" : "ok");
    expect(s.connector.execute).toHaveBeenCalledTimes(expired ? 0 : 1);
    const original = (await rows(s.p.tenantId, "approvals")).find((r) => r.id === first.approvalId);
    expect(original.consumed_at).toEqual(expired ? null : clock);
    const records = await rows(s.p.tenantId, "idempotency_records");
    const events = (await rows(s.p.tenantId, "audit_records")).map((r) => r.event);
    if (expired) {
      expect(pending(result).approvalId).not.toBe(first.approvalId);
      expect(original.expires_at.getTime()).toBeLessThan(clock.getTime());
      expect(records).toEqual([]);
      expect(events.at(-1)).toMatchObject({ decision: "PENDING", ts: clock.toISOString() });
      expect(events.some((event) => event.decision === "ALLOW")).toBe(false);
    } else {
      expect(records).toHaveLength(1);
      expect(records[0].created_at).toEqual(now);
      expect(events.at(-1)).toMatchObject({ decision: "ALLOW", ts: now.toISOString() });
    }
    expect(
      (
        await db.pool.query("SELECT * FROM public.gov_test_business WHERE tenant_id=$1", [
          s.p.tenantId,
        ])
      ).rows,
    ).toHaveLength(expired ? 0 : 1);
  }
});

test.each(["execute", "preimage", "approvalSignals", "lockedSignals"])(
  "01 验收 25: %s 入口拒绝伪造核心冲突标记及公开冲突子类并审计",
  async (stage) => {
    class PublicConflictSubclass extends IdempotencyConflictError {}
    const errors = [
      Object.assign(new Error("synthetic-forged-conflict"), {
        name: "CoreIdempotencyConflict",
        conflict: new IdempotencyConflictError(),
      }),
      new PublicConflictSubclass(),
    ];
    for (const [i, error] of errors.entries()) {
      const s = setup(`forged-conflict-${stage}-${i}`);
      const thrown = () => {
        throw error;
      };
      if (stage === "execute")
        s.connector.execute = vi.fn<Connector["execute"]>(async (_c, p, tx) => {
          await tx.query(
            "INSERT INTO public.gov_test_business (tenant_id,value) VALUES ($1,'before-error')",
            [p.tenantId],
          );
          return thrown();
        });
      if (stage === "preimage") s.connector.preimage = vi.fn(async () => thrown());
      if (stage === "approvalSignals") s.connector.approvalSignals = vi.fn(async () => thrown());
      if (stage === "lockedSignals")
        s.connector.approvalSignals = vi.fn<NonNullable<Connector["approvalSignals"]>>(
          async (_c, _p, tx) => (tx.readOnly ? { priorCount: 0 } : thrown()),
        );
      expect(
        await s.invoke(
          {},
          "key",
          stage === "execute" ? "free" : stage === "lockedSignals" ? "signalOnly" : "requester",
        ),
      ).toEqual(err());
      expect(await rows(s.p.tenantId, "idempotency_records")).toEqual([]);
      expect(await rows(s.p.tenantId, "approvals")).toEqual([]);
      expect(
        (
          await db.pool.query("SELECT * FROM public.gov_test_business WHERE tenant_id=$1", [
            s.p.tenantId,
          ])
        ).rows,
      ).toEqual([]);
      expect((await rows(s.p.tenantId, "audit_records")).map((r) => r.event)).toEqual([
        expect.objectContaining({ decision: "ERROR", error_category: "execution_failed" }),
      ]);
    }
  },
);

test("01 验收 25: 连接器各入口抛公开幂等冲突类仍返回执行失败并审计", async () => {
  for (const stage of ["execute", "preimage", "approvalSignals", "lockedSignals"]) {
    const s = setup(`connector-conflict-${stage}`);
    const thrown = () => {
      throw new IdempotencyConflictError();
    };
    if (stage === "execute")
      s.connector.execute = vi.fn<Connector["execute"]>(async (_c, p, tx) => {
        await tx.query(
          "INSERT INTO public.gov_test_business (tenant_id,value) VALUES ($1,'before-error')",
          [p.tenantId],
        );
        return thrown();
      });
    if (stage === "preimage") s.connector.preimage = vi.fn(async () => thrown());
    if (stage === "approvalSignals") s.connector.approvalSignals = vi.fn(async () => thrown());
    if (stage === "lockedSignals")
      s.connector.approvalSignals = vi.fn<NonNullable<Connector["approvalSignals"]>>(
        async (_c, _p, tx) => (tx.readOnly ? { priorCount: 0 } : thrown()),
      );
    expect(
      await s.invoke(
        {},
        "key",
        stage === "execute" ? "free" : stage === "lockedSignals" ? "signalOnly" : "requester",
      ),
    ).toEqual(err());
    expect(await rows(s.p.tenantId, "idempotency_records")).toEqual([]);
    expect(
      (
        await db.pool.query("SELECT * FROM public.gov_test_business WHERE tenant_id=$1", [
          s.p.tenantId,
        ])
      ).rows,
    ).toEqual([]);
    expect((await rows(s.p.tenantId, "audit_records")).map((r) => r.event)).toEqual([
      expect.objectContaining({ decision: "ERROR", error_category: "execution_failed" }),
    ]);
  }
});

test("01 验收 2: 审批单默认有效期为24小时且自定义有效期生效", async () => {
  for (const ttl of [undefined, 1234]) {
    const s = setup(`approval-ttl-${ttl}`, { approvalTtlMs: ttl });
    const result = pending(await s.invoke());
    expect(result.expiresAt).toBe(
      new Date(now.getTime() + (ttl === undefined ? 86_400_000 : ttl)).toISOString(),
    );
    expect((await rows(s.p.tenantId, "approvals"))[0].expires_at.toISOString()).toBe(
      result.expiresAt,
    );
  }
});
test("01 验收 23: 执行事务信号改变当前调用参数时不得消费旧参数批准单", async () => {
  const s = setup("current-call-args");
  const args = { amount: 100 };
  s.connector.approvalSignals = vi.fn<NonNullable<Connector["approvalSignals"]>>(
    async (c, _p, tx) => {
      if (!tx.readOnly) c.args.amount = 200;
      return { priorCount: 1 };
    },
  );
  const first = pending(await s.invoke(args, "key", "signalOnly"));
  await s.decide(first.approvalId);
  const next = pending(await s.invoke(args, "key", "signalOnly"));
  expect(args.amount).toBe(200);
  expect(next.approvalId).not.toBe(first.approvalId);
  expect(
    (await rows(s.p.tenantId, "approvals")).find((r) => r.id === first.approvalId).consumed_at,
  ).toBeNull();
  expect(s.connector.execute).not.toHaveBeenCalled();
  expect(await rows(s.p.tenantId, "idempotency_records")).toEqual([]);
});
test("01 验收 22: 执行事务重算信号非有限数值时回到待批且不执行", async () => {
  for (const [i, value] of [NaN, Infinity, -Infinity].entries()) {
    const s = setup(`nonfinite-signals-${i}`);
    s.connector.approvalSignals = vi.fn<NonNullable<Connector["approvalSignals"]>>(
      async (_c, _p, tx) => ({ priorCount: tx.readOnly ? 0 : value }),
    );
    pending(await s.invoke({}, "key", "signalOnly"));
    expect(s.connector.execute).not.toHaveBeenCalled();
    expect(await rows(s.p.tenantId, "idempotency_records")).toEqual([]);
  }
});
test("01 验收 26: 自定义lockTimeoutMs用于读工具、预检、闸门和执行事务", async () => {
  const s = setup("custom-lock-timeout", { lockTimeoutMs: 100 });
  await db.pool.query("INSERT INTO public.gov_test_targets VALUES ($1,'target',$2)", [
    s.p.tenantId,
    s.p.userId,
  ]);
  const seen: Array<{ stage: string; timeout: string }> = [];
  const preimage = s.connector.preimage!;
  const execute = s.connector.execute;
  s.connector.preimage = vi.fn<NonNullable<Connector["preimage"]>>(async (...a) => {
    const [setting] = (
      await a[2].query<{ timeout: string }>("SELECT current_setting('lock_timeout') AS timeout", [])
    ).rows;
    seen.push({ stage: a[2].readOnly ? "preflight" : "recheck", timeout: setting!.timeout });
    return preimage(...a);
  });
  s.connector.execute = vi.fn<Connector["execute"]>(async (...a) => {
    const [setting] = (
      await a[2].query<{ timeout: string }>("SELECT current_setting('lock_timeout') AS timeout", [])
    ).rows;
    seen.push({ stage: a[0].tool === "read" ? "read" : "execution", timeout: setting!.timeout });
    return execute(...a);
  });
  const client = await db.pool.connect();
  const query = client.query.bind(client);
  const spy = vi.spyOn(client, "query").mockImplementation((async (
    sql: string,
    values?: unknown[],
  ) => {
    if (
      typeof sql === "string" &&
      sql.startsWith("UPDATE mortise.approvals SET status = 'expired'")
    ) {
      const {
        rows: [setting],
      } = await query("SELECT current_setting('lock_timeout') AS timeout");
      seen.push({ stage: "gate", timeout: setting.timeout });
    }
    return query(sql, values);
  }) as typeof client.query);
  client.release();
  try {
    expect((await s.app.invoke(s.connector, { ...s.p, role: "scoped" }, call("read"))).kind).toBe(
      "ok",
    );
    const first = pending(await s.invoke({ id: "target" }, "key", "scoped"));
    await s.decide(first.approvalId);
    expect((await s.invoke({ id: "target" }, "key", "scoped")).kind).toBe("ok");
    expect(new Set(seen.map((x) => x.stage))).toEqual(
      new Set(["read", "preflight", "gate", "recheck", "execution"]),
    );
    for (const setting of seen) expect(setting.timeout).toBe("100ms");
  } finally {
    spy.mockRestore();
  }
});

test("01 验收 25: 各类调用审计逐字段记录真实身份、工具和独立计算的摘要", async () => {
  const s = setup("audit-exact-fields");
  const args = { note: "synthetic-audit-args", amount: 100 };
  const key = "synthetic-key-to-hash";
  const p = { ...s.p, role: "free", rolesBySystem: { test: "requester" } };
  const invoke = (tool = "write", who = p) => s.app.invoke(s.connector, who, call(tool, key, args));
  const first = pending(await invoke());
  await s.decide(first.approvalId);
  expect((await invoke()).kind).toBe("ok");
  expect((await invoke()).kind).toBe("replayed");
  await expect(invoke("other")).rejects.toBeInstanceOf(IdempotencyConflictError);
  expect((await invoke("write", { ...p, rolesBySystem: { test: "ghost" } })).kind).toBe("refusal");
  expect((await invoke("read")).kind).toBe("ok");
  s.connector.execute = vi.fn(async () => {
    throw new Error("synthetic-private-error");
  });
  expect((await invoke("read")).kind).toBe("error");
  const expectedArgsHash = createHash("sha256")
    .update(JSON.stringify({ amount: 100, note: "synthetic-audit-args" }))
    .digest("hex");
  const expectedKeyHash = createHash("sha256").update(key).digest("hex");
  const expected = [
    ["PENDING", "write", "write", "requester"],
    ["ALLOW", "write", "write", "requester"],
    ["REPLAYED", "write", "write", "requester"],
    ["CONFLICT", "other", "write", "requester"],
    ["DENY", "write", "write", "ghost"],
    ["ALLOW", "read", "read", "requester"],
    ["ERROR", "read", "read", "requester"],
  ];
  const events = (await rows(s.p.tenantId, "audit_records"))
    .map((r) => r.event)
    .filter((e) => e.kind === "tool_call");
  expect(events).toHaveLength(expected.length);
  for (const [i, [decision, tool, effect, role]] of expected.entries()) {
    expect(events[i]).toMatchObject({
      kind: "tool_call",
      v: 1,
      tenant_id: "audit-exact-fields",
      ts: now.toISOString(),
      trace_id: "synthetic-trace",
      user_id: "initiator",
      role,
      via: "test",
      system: "test",
      tool,
      effect,
      decision,
      args_hash: expectedArgsHash,
    });
    if (effect === "write") expect(events[i].idempotency_key_hash).toBe(expectedKeyHash);
    else expect(events[i]).not.toHaveProperty("idempotency_key_hash");
    expect(JSON.stringify(events[i])).not.toContain("synthetic-audit-args");
  }
});

test.each(["requester", "free"])(
  "01 验收 23: %s 消费后前像改参数时不执行并回滚整笔写事务",
  async (role) => {
    const s = setup(`post-consume-mutation-${role}`);
    const first = role === "requester" ? pending(await s.invoke({ value: "A" })) : undefined;
    if (first) await s.decide(first.approvalId);
    s.connector.preimage = vi.fn(async (c, _p, tx) => {
      if (!tx.readOnly) c.args.value = "B";
      return undefined;
    });
    expect(await s.invoke({ value: "A" }, "key", role)).toEqual(err());
    expect(s.connector.execute).not.toHaveBeenCalled();
    expect(
      (
        await db.pool.query("SELECT value FROM public.gov_test_business WHERE tenant_id=$1", [
          s.p.tenantId,
        ])
      ).rows,
    ).toEqual([]);
    expect(await rows(s.p.tenantId, "idempotency_records")).toEqual([]);
    if (first)
      expect((await rows(s.p.tenantId, "approvals"))[0]).toMatchObject({
        id: first.approvalId,
        status: "approved",
        consumed_at: null,
      });
  },
);

test("01 验收 23: 预检改参数时不开审批单也不执行", async () => {
  const s = setup("preflight-args-mutation");
  s.connector.preimage = vi.fn(async (c) => {
    c.args.value = "B";
    return undefined;
  });
  expect(await s.invoke({ value: "A" })).toEqual(err());
  expect(s.connector.execute).not.toHaveBeenCalled();
  expect(await rows(s.p.tenantId, "approvals")).toEqual([]);
  expect(await rows(s.p.tenantId, "idempotency_records")).toEqual([]);
});

test("01 验收 23: execute 改参数时业务写入和发件箱随审批消费一起回滚", async () => {
  const s = setup("execute-args-mutation");
  const first = pending(await s.invoke({ value: "A" }));
  await s.decide(first.approvalId);
  s.connector.deliver = vi.fn<NonNullable<Connector["deliver"]>>(async () => ({
    kind: "delivered",
    response: {},
  }));
  const execute = s.connector.execute;
  s.connector.execute = vi.fn(async (c, p, tx) => {
    c.args.value = "B";
    const result = await execute(c, p, tx);
    await tx.enqueue({ system: "test", operation: "write", payload: { value: c.args.value } });
    return result;
  });
  expect(await s.invoke({ value: "A" })).toEqual(err());
  expect((await rows(s.p.tenantId, "approvals"))[0]).toMatchObject({
    status: "approved",
    consumed_at: null,
  });
  expect(await rows(s.p.tenantId, "idempotency_records")).toEqual([]);
  expect(
    (
      await db.pool.query("SELECT value FROM public.gov_test_business WHERE tenant_id=$1", [
        s.p.tenantId,
      ])
    ).rows,
  ).toEqual([]);
  expect(
    await withTenantTx(
      db.pool,
      s.p.tenantId,
      async (c) => (await c.query("SELECT * FROM mortise.outbox")).rows,
    ),
  ).toEqual([]);
  expect(s.connector.deliver).not.toHaveBeenCalled();
  const events = (await rows(s.p.tenantId, "audit_records")).map((r) => r.event);
  expect(events.some((e) => e.decision === "ALLOW")).toBe(false);
  expect(events.at(-1)).toMatchObject({ decision: "ERROR", args_hash: argsHash({ value: "A" }) });
});

test("01 验收 23: 读 execute 改参数时不给过滤后数据且审计保留原参数摘要", async () => {
  const s = setup("read-args-mutation");
  s.connector.execute = vi.fn(async (c, p) => {
    c.args.value = "B";
    return { data: [{ owner: p.userId, visible: "B" }] };
  });
  expect(
    await s.app.invoke(
      s.connector,
      { ...s.p, role: "scoped" },
      call("read", "key", { value: "A" }),
    ),
  ).toEqual(err());
  expect(s.connector.preimage).not.toHaveBeenCalled();
  expect((await rows(s.p.tenantId, "audit_records")).map((r) => r.event)).toEqual([
    expect.objectContaining({ decision: "ERROR", args_hash: argsHash({ value: "A" }) }),
  ]);
});

test("01 验收 23: 闸门信号改参数时不开新单且审计保留原参数摘要", async () => {
  const s = setup("gate-signal-args-mutation");
  s.connector.approvalSignals = vi.fn(async (c) => {
    c.args.amount = 100;
    return { priorCount: 0 };
  });
  expect(await s.invoke({ amount: 600 }, "key", "graded")).toEqual(err());
  expect(s.connector.execute).not.toHaveBeenCalled();
  expect(await rows(s.p.tenantId, "approvals")).toEqual([]);
  expect(await rows(s.p.tenantId, "idempotency_records")).toEqual([]);
  expect((await rows(s.p.tenantId, "audit_records"))[0].event).toMatchObject({
    decision: "ERROR",
    args_hash: argsHash({ amount: 600 }),
  });
});

test("01 验收 23: 执行信号改参数且仍免审时不得按旧请求摘要执行", async () => {
  const s = setup("free-signal-args-mutation");
  s.connector.approvalSignals = vi.fn(async (c, _p, tx) => {
    if (!tx.readOnly) c.args.amount = 200;
    return { priorCount: 0 };
  });
  expect(await s.invoke({ amount: 100 }, "key", "graded")).toEqual(err());
  expect(s.connector.execute).not.toHaveBeenCalled();
  expect(await rows(s.p.tenantId, "idempotency_records")).toEqual([]);
});

test.each([
  ["目标不存在", null],
  ["归属不符", { owner: "someone-else" }],
])("01 验收 23: 消费后前像改参数并报告%s时仍按原调用报错审计", async (label, image) => {
  const s = setup(`mutated-refusal-${label}`);
  s.connector.preimage = vi.fn(async (c, _p, tx) => {
    if (tx.readOnly) return undefined;
    c.args.value = "B";
    return image;
  });
  const first = pending(await s.invoke({ value: "A" }, "key", "scoped"));
  await s.decide(first.approvalId);
  expect(await s.invoke({ value: "A" }, "key", "scoped")).toEqual(err());
  expect(s.connector.execute).not.toHaveBeenCalled();
  expect((await rows(s.p.tenantId, "approvals"))[0]).toMatchObject({
    status: "approved",
    consumed_at: null,
  });
  expect(await rows(s.p.tenantId, "idempotency_records")).toEqual([]);
  expect((await rows(s.p.tenantId, "audit_records")).at(-1).event).toMatchObject({
    decision: "ERROR",
    args_hash: argsHash({ value: "A" }),
  });
});
