import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { createGovernance, type GovernanceOptions } from "../../packages/core/src/governance.js";
import type { Connector, ToolCall, ToolResult } from "../../packages/core/src/types.js";
import { createAdminPool, installForTest, Pool } from "../../packages/core/test/postgres.js";
import { now, principal, signer } from "./approvals-fixture.js";
import { approvalFixture, businessDdl, call, deferred } from "./governance-fixture.js";

let installed: Awaited<ReturnType<typeof installForTest>>;
let pool: Pool;
let admin: Pool;
beforeAll(async () => {
  installed = await installForTest();
  pool = new Pool({ ...installed.configs.mortise_app, max: 12 });
  admin = createAdminPool();
  await admin.query(businessDdl);
});
afterAll(async () => {
  await pool?.end();
  if (admin) {
    await admin.query(
      "DROP TABLE IF EXISTS public.gov_test_business, public.gov_test_targets CASCADE",
    );
    await admin.end();
  }
  await installed?.cleanup();
});
function setup(tenant: string, options: Partial<GovernanceOptions> = {}) {
  const f = approvalFixture();
  const p = principal(tenant, "initiator", "requester");
  const app = createGovernance({
    pool,
    systems: [f.binding],
    signer,
    approvalBaseUrl: "/approve",
    approvalTtlMs: 60_000,
    now: () => now,
    ...options,
  });
  const invoke = (c = call(), role = p.role) => app.invoke(f.connector, { ...p, role }, c);
  const decide = (id: string) =>
    app.decide(principal(tenant, "reviewer", "reviewer"), id, "approved");
  return { ...f, app, p, invoke, decide };
}
function pending(result: ToolResult) {
  expect(result.kind).toBe("pending");
  if (result.kind !== "pending") throw new Error("expected pending");
  return result;
}
const rows = async (tenant: string, table: "approvals" | "idempotency_records" | "audit_records") =>
  (await admin.query(`SELECT * FROM mortise.${table} WHERE tenant_id=$1`, [tenant])).rows;
const business = async (tenant: string) =>
  (await admin.query("SELECT * FROM public.gov_test_business WHERE tenant_id=$1", [tenant])).rows;
const noKey = (args: Record<string, unknown> = {}): ToolCall => ({
  tool: "write",
  args,
  traceId: "synthetic-trace",
});
async function lockWait(sql: string) {
  const deadline = performance.now() + 1500;
  while (performance.now() < deadline) {
    if (
      (
        await admin.query(
          "SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE $1",
          [`%${sql}%`],
        )
      ).rowCount
    )
      return;
  }
  throw new Error("expected database lock wait");
}
/** Force both gate reads to return the same approved ticket before either can consume. */
async function synchronizeApprovedGateReads() {
  const clients = await Promise.all([pool.connect(), pool.connect()]);
  const both = deferred();
  let count = 0;
  const spies = clients.map((client) => {
    const query = client.query.bind(client);
    let held = false;
    return vi.spyOn(client, "query").mockImplementation((async (
      sql: string,
      values?: unknown[],
    ) => {
      const result = await query(sql, values);
      if (
        !held &&
        typeof sql === "string" &&
        sql.startsWith("SELECT * FROM mortise.approvals") &&
        result.rows[0]?.status === "approved"
      ) {
        held = true;
        if (++count === 2) both.resolve();
        await both.promise;
      }
      return result;
    }) as typeof client.query);
  });
  clients.forEach((c) => c.release());
  return () => {
    both.resolve();
    spies.forEach((s) => s.mockRestore());
    expect(count).toBe(2);
  };
}

test("01 验收 1: 两条连接同时用同一张已批准的单只执行一次", async () => {
  const s = setup("approved-same-key");
  const c = noKey();
  const first = pending(await s.invoke(c));
  await s.decide(first.approvalId);
  const restore = await synchronizeApprovedGateReads();
  try {
    const results = await Promise.all([s.invoke(c), s.invoke(c)]);
    expect(results.map((r) => r.kind).sort()).toEqual(["ok", "replayed"]);
    const data = results.map((r) =>
      r.kind === "ok" || r.kind === "replayed" ? r.data : undefined,
    );
    expect(data[0]).toEqual(data[1]);
    expect(s.connector.execute).toHaveBeenCalledTimes(1);
    expect(await business(s.p.tenantId)).toHaveLength(1);
    expect(await rows(s.p.tenantId, "idempotency_records")).toHaveLength(1);
    expect((await rows(s.p.tenantId, "approvals"))[0]).toMatchObject({
      id: first.approvalId,
      status: "approved",
      consumed_at: now,
    });
  } finally {
    restore();
  }
});
test("01 验收 1: 不同幂等键争同一张批准单，输家重新待批", async () => {
  const s = setup("approved-different-key");
  const first = pending(await s.invoke());
  await s.decide(first.approvalId);
  const restore = await synchronizeApprovedGateReads();
  const entered = deferred();
  const release = deferred();
  const execute = s.connector.execute;
  s.connector.execute = vi.fn<Connector["execute"]>(async (...args) => {
    const result = await execute(...args);
    entered.resolve();
    await release.promise;
    return result;
  });
  const left = s.invoke(call("write", "left"));
  const right = s.invoke(call("write", "right"));
  try {
    await Promise.race([
      entered.promise,
      Promise.all([left, right]).then(() => {
        throw new Error("execution never entered");
      }),
    ]);
    try {
      await lockWait("UPDATE mortise.approvals SET consumed_at");
    } finally {
      release.resolve();
    }
    const results = await Promise.all([left, right]);
    expect(results.map((r) => r.kind).sort()).toEqual(["ok", "pending"]);
    const next = pending(results.find((r) => r.kind === "pending")!);
    expect(next.approvalId).not.toBe(first.approvalId);
    expect(await business(s.p.tenantId)).toHaveLength(1);
    expect(s.connector.execute).toHaveBeenCalledTimes(1);
    expect(await rows(s.p.tenantId, "idempotency_records")).toHaveLength(1);
    const tickets = await rows(s.p.tenantId, "approvals");
    expect(tickets).toHaveLength(2);
    expect(tickets.filter((r) => r.consumed_at !== null)).toHaveLength(1);
  } finally {
    release.resolve();
    restore();
    await Promise.allSettled([left, right]);
  }
});
test("01 验收 22: 两笔并发的免审调用最多一笔直接执行", async () => {
  const s = setup("graded-concurrent");
  const bothInitial = deferred();
  const lockedRead = deferred();
  const release = deferred();
  let initial = 0;
  let readUnderLock = 0;
  s.connector.approvalSignals = vi.fn<NonNullable<Connector["approvalSignals"]>>(
    async (_c, p, tx) => {
      const [{ count }] = (
        await tx.query<{ count: string }>(
          "SELECT count(*)::text AS count FROM public.gov_test_business WHERE tenant_id=$1",
          [p.tenantId],
        )
      ).rows;
      if (tx.readOnly) {
        expect(count).toBe("0");
        if (++initial === 2) bothInitial.resolve();
        await bothInitial.promise;
      } else if (++readUnderLock === 1) {
        lockedRead.resolve();
        await release.promise;
      }
      return { priorCount: Number(count) };
    },
  );
  const left = s.invoke(noKey({ value: "left" }), "signalOnly");
  const right = s.invoke(noKey({ value: "right" }), "signalOnly");
  try {
    await Promise.race([
      lockedRead.promise,
      Promise.all([left, right]).then(() => {
        throw new Error("missing locked signal recheck");
      }),
    ]);
    try {
      await lockWait("SELECT pg_advisory_xact_lock");
    } finally {
      release.resolve();
    }
    const results = await Promise.all([left, right]);
    expect(results.map((r) => r.kind).sort()).toEqual(["ok", "pending"]);
    expect(initial).toBe(2);
    expect(readUnderLock).toBe(2);
    expect(await business(s.p.tenantId)).toHaveLength(1);
    expect(await rows(s.p.tenantId, "approvals")).toHaveLength(1);
    expect(await rows(s.p.tenantId, "idempotency_records")).toHaveLength(1);
    expect(s.connector.execute).toHaveBeenCalledTimes(1);
  } finally {
    bothInitial.resolve();
    release.resolve();
    await Promise.allSettled([left, right]);
  }
});
test("01 验收 2: 整条调用同参同时首调十次只开一张待批单且不占幂等键", async () => {
  // Ten calls of one principal at once: the in-flight limit (default three per principal, see
  // governance.in-flight.test.ts) is raised so that all ten race on the approval gate.
  const s = setup("ten-approval-calls", { inFlight: { global: 10, perPrincipal: 10 } });
  const results = await Promise.all(Array.from({ length: 10 }, () => s.invoke()));
  expect(new Set(results.map((r) => pending(r).approvalId)).size).toBe(1);
  expect(await rows(s.p.tenantId, "approvals")).toHaveLength(1);
  expect(await rows(s.p.tenantId, "idempotency_records")).toEqual([]);
  expect(s.connector.execute).not.toHaveBeenCalled();
  expect((await rows(s.p.tenantId, "audit_records")).map((r) => r.event.decision)).toEqual(
    Array(10).fill("PENDING"),
  );
});
test("01 验收 2: 过期待批单变 expired，新调用开新单且不占幂等键", async () => {
  let clock = now;
  const s = setup("expired-approval-call", { now: () => clock });
  const first = pending(await s.invoke());
  clock = new Date(now.getTime() + 60_000);
  const next = pending(await s.invoke());
  expect(next.approvalId).not.toBe(first.approvalId);
  expect(
    (await rows(s.p.tenantId, "approvals")).find((r) => r.id === first.approvalId).status,
  ).toBe("expired");
  expect(await rows(s.p.tenantId, "idempotency_records")).toEqual([]);
  expect(s.connector.execute).not.toHaveBeenCalled();
});
test("01 验收 7: 执行出错后已批准的单仍未消费且重试可执行", async () => {
  const s = setup("approved-rollback");
  const first = pending(await s.invoke());
  await s.decide(first.approvalId);
  const execute = s.connector.execute;
  s.connector.execute = vi.fn<Connector["execute"]>(async (...args) => {
    await execute(...args);
    throw new Error("synthetic-private-execution-error");
  });
  expect(await s.invoke()).toEqual({
    kind: "error",
    message: "执行失败",
    traceId: "synthetic-trace",
  });
  expect((await rows(s.p.tenantId, "approvals"))[0]).toMatchObject({
    status: "approved",
    consumed_at: null,
  });
  expect(await business(s.p.tenantId)).toEqual([]);
  expect(await rows(s.p.tenantId, "idempotency_records")).toEqual([]);
  expect(
    (await rows(s.p.tenantId, "audit_records")).filter((r) => r.event.decision === "ERROR"),
  ).toHaveLength(1);
  s.connector.execute = vi.fn(execute);
  expect((await s.invoke()).kind).toBe("ok");
  expect((await rows(s.p.tenantId, "approvals"))[0].consumed_at).toEqual(now);
});
test("01 验收 22: 分级事务等锁受 lockTimeoutMs 限制", async () => {
  const s = setup("graded-lock-timeout", { lockTimeoutMs: 100 });
  const entered = deferred();
  const release = deferred();
  const execute = s.connector.execute;
  s.connector.execute = vi.fn<Connector["execute"]>(async (...args) => {
    const result = await execute(...args);
    entered.resolve();
    await release.promise;
    return result;
  });
  const first = s.invoke(noKey({ value: "first" }), "signalOnly");
  await entered.promise;
  let second: ToolResult;
  try {
    second = await s.invoke(noKey({ value: "second" }), "signalOnly");
  } finally {
    release.resolve();
  }
  expect(second).toEqual({ kind: "error", message: "等锁超时", traceId: "synthetic-trace" });
  expect((await first).kind).toBe("ok");
  expect(s.connector.execute).toHaveBeenCalledTimes(1);
  expect(
    (await rows(s.p.tenantId, "audit_records")).find((r) => r.event.decision === "ERROR").event,
  ).toMatchObject({ sqlstate: "55P03", error_category: "lock_timeout" });
});

test("01 验收 22: 分级锁隔离租户与发起人，同工具的其他身份不被阻塞", async () => {
  for (const scope of ["tenant", "caller"]) {
    const s = setup(`lock-scope-${scope}`, { lockTimeoutMs: 100 });
    const entered = deferred();
    const release = deferred();
    const execute = s.connector.execute;
    s.connector.execute = vi.fn<Connector["execute"]>(async (...a) => {
      const result = await execute(...a);
      if (a[0].args.value === "holder") {
        entered.resolve();
        await release.promise;
      }
      return result;
    });
    const holder = s.invoke(noKey({ value: "holder" }), "signalOnly");
    await entered.promise;
    const other =
      scope === "tenant"
        ? principal(`${s.p.tenantId}-other`, s.p.userId, "signalOnly")
        : principal(s.p.tenantId, "another-initiator", "signalOnly");
    try {
      const result = await s.app.invoke(s.connector, other, noKey({ value: "independent" }));
      expect(result.kind).toBe("ok");
    } finally {
      release.resolve();
    }
    expect((await holder).kind).toBe("ok");
    expect(s.connector.execute).toHaveBeenCalledTimes(2);
  }
});
