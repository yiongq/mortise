import { afterAll, beforeAll, expect, test } from "vitest";
import { createGovernance, type GovernanceOptions } from "../../packages/core/src/governance.js";
import { createOutboxWorker } from "../../packages/core/src/outbox.js";
import { createAdminPool, installForTest, Pool } from "../../packages/core/test/postgres.js";
import type { Connector } from "../../packages/core/src/types.js";
import { now, principal, signer } from "./approvals-fixture.js";
import { call, deferred } from "./governance-fixture.js";
import {
  enqueueFixture,
  governanceReceipt,
  maskedGovernanceReceipt,
  outboxBusinessDdl,
} from "./outbox-fixture.js";

let installed: Awaited<ReturnType<typeof installForTest>>;
let admin: Pool;
let appPool: Pool;
let workerPool: Pool;
beforeAll(async () => {
  installed = await installForTest();
  admin = createAdminPool();
  appPool = new Pool({ ...installed.configs.mortise_app, max: 4 });
  workerPool = new Pool({ ...installed.configs.mortise_worker, max: 4 });
  await admin.query(outboxBusinessDdl);
});
afterAll(async () => {
  await appPool?.end();
  await workerPool?.end();
  if (admin) {
    await admin.query("DROP FUNCTION IF EXISTS public.gov_test_outbox_fail_allow() CASCADE");
    await admin.query("DROP TABLE IF EXISTS public.gov_test_outbox_business");
    await admin.end();
  }
  await installed?.cleanup();
});
function setup(
  tenant: string,
  behavior?: NonNullable<Connector["deliver"]>,
  options: Partial<GovernanceOptions> = {},
) {
  const f = enqueueFixture({ deliver: behavior });
  const app = createGovernance({
    pool: appPool,
    systems: [f.binding],
    signer,
    approvalBaseUrl: "/approvals",
    now: () => now,
    ...options,
  });
  const p = principal(tenant);
  return {
    ...f,
    app,
    p,
    invoke: () => app.invoke(f.connector, p, call()),
    worker: (at: Date) =>
      createOutboxWorker({ pool: workerPool, systems: [f.binding], signer, now: () => at }),
  };
}
const rows = async (
  tenant: string,
  table: "outbox" | "outbox_attempts" | "idempotency_records" | "audit_records",
) =>
  (
    await admin.query(
      `SELECT * FROM mortise.${table} WHERE tenant_id=$1${table === "audit_records" ? " ORDER BY seq" : ""}`,
      [tenant],
    )
  ).rows;
const counts = (delivered = 0) => ({ delivered, retried: 0, failed: 0 });
const queued = (outboxId: string) => ({ outboxId, system: "outbox-test", status: "queued" });

test("01 验收 8: 当场投递成功带回执，超时返回 queued 后台补投同一幂等键", async () => {
  const success = setup("pg-governance-delivered", async (m) => {
    expect(
      (
        await admin.query("SELECT * FROM public.gov_test_outbox_business WHERE tenant_id=$1", [
          m.tenantId,
        ])
      ).rows,
    ).toHaveLength(1);
    expect(await rows(m.tenantId, "outbox")).toHaveLength(1);
    return { kind: "delivered", response: governanceReceipt };
  });
  const first = await success.invoke();
  expect(first).toMatchObject({
    kind: "ok",
    writes: [{ status: "delivered", response: maskedGovernanceReceipt }],
  });
  expect((await rows(success.p.tenantId, "idempotency_records"))[0]!.writes).toEqual(
    first.kind === "ok" ? first.writes : null,
  );
  expect((await rows(success.p.tenantId, "outbox"))[0]).toMatchObject({
    status: "delivered",
    attempts: 1,
    lease_token: null,
    lease_until: null,
  });
  expect(await success.invoke()).toMatchObject({
    kind: "replayed",
    writes: first.kind === "ok" ? first.writes : [],
  });

  const timeout = setup(
    "pg-governance-timeout",
    async (m, { signal }) => {
      if (m.attempt === 1)
        await new Promise<void>((resolve) =>
          signal.addEventListener("abort", () => resolve(), { once: true }),
        );
      return { kind: "delivered", response: governanceReceipt };
    },
    { inlineDeliveryTimeoutMs: 50 },
  );
  const result = await timeout.invoke();
  const [outbox] = await rows(timeout.p.tenantId, "outbox");
  expect(result).toMatchObject({ kind: "ok", writes: [queued(outbox.id)] });
  expect(outbox.lease_until).toEqual(new Date(now.getTime() + 30_050));
  expect(await timeout.worker(new Date(now.getTime() + 10_000)).runOnce()).toEqual(counts());
  expect(timeout.received).toHaveLength(1);
  expect(await timeout.worker(new Date(now.getTime() + 31_000)).runOnce()).toEqual(counts(1));
  expect(
    timeout.received.map((r) => ({ key: r.message.idempotencyKey, attempt: r.message.attempt })),
  ).toEqual([
    { key: outbox.idempotency_key, attempt: 1 },
    { key: outbox.idempotency_key, attempt: 2 },
  ]);
  const attempts = await rows(timeout.p.tenantId, "outbox_attempts");
  expect(attempts.map((r) => [r.attempt, r.phase]).sort()).toEqual([
    [1, "sent"],
    [2, "result"],
    [2, "sent"],
  ]);
  expect(attempts.find((r) => r.phase === "result")!.response).toEqual(maskedGovernanceReceipt);
  expect(JSON.stringify(attempts)).not.toContain("synthetic-secret");
  expect(JSON.stringify(attempts)).not.toContain("synthetic-card");
  const audits = (await rows(timeout.p.tenantId, "audit_records")).map((r) => r.event);
  expect(audits[0]).toMatchObject({ decision: "ALLOW" });
  expect(audits[1]).toMatchObject({
    kind: "delivery",
    outcome: "unknown",
    attempt: 1,
    status_after: "pending",
    request_hash: attempts.find((r) => r.attempt === 1)!.request_hash,
  });
  expect(audits[2]).toMatchObject({ kind: "delivery", outcome: "delivered", attempt: 2 });
  expect((await rows(timeout.p.tenantId, "outbox"))[0]!.status).toBe("delivered");
  expect((await rows(timeout.p.tenantId, "idempotency_records"))[0]!.writes).toEqual([
    queued(outbox.id),
  ]);
  // The stored record keeps the inline snapshot; a replay reads the outbox row as it is now.
  expect(await timeout.invoke()).toMatchObject({
    kind: "replayed",
    writes: [
      {
        outboxId: outbox.id,
        system: "outbox-test",
        status: "delivered",
        response: maskedGovernanceReceipt,
      },
    ],
  });
  expect(timeout.received).toHaveLength(2);
});

test("01 验收 9: 当场投递在途时后台领不走", async () => {
  const entered = deferred();
  const resume = deferred();
  const s = setup("pg-governance-in-flight", async () => {
    entered.resolve();
    await resume.promise;
    return { kind: "delivered", response: governanceReceipt };
  });
  const running = s.invoke();
  try {
    await entered.promise;
    const [row] = await rows(s.p.tenantId, "outbox");
    expect(row).toMatchObject({
      status: "pending",
      attempts: 1,
      lease_until: new Date(now.getTime() + 40_000),
    });
    expect(row.lease_token).not.toBeNull();
    expect((await rows(s.p.tenantId, "idempotency_records"))[0]!.writes).toEqual([queued(row.id)]);
    expect(await s.worker(new Date(now.getTime() + 1000)).runOnce()).toEqual(counts());
    expect(s.deliver).toHaveBeenCalledTimes(1);
  } finally {
    resume.resolve();
    await running;
  }
  expect(await running).toMatchObject({ kind: "ok", writes: [{ status: "delivered" }] });
  expect(
    (await rows(s.p.tenantId, "outbox_attempts")).filter((r) => r.phase === "result"),
  ).toHaveLength(1);
});

test("01 验收 7: 入队后三种出错都不留下发件箱消息", async () => {
  for (const mode of ["connector", "audit", "disconnect"] as const) {
    const s = setup(`pg-governance-rollback-${mode}`);
    s.state.afterEnqueue = async (tx) => {
      if (mode === "connector") throw new Error("synthetic-private-failure");
      if (mode === "disconnect") {
        const [{ pid }] = (await tx.query<{ pid: number }>("SELECT pg_backend_pid() AS pid", []))
          .rows;
        await admin.query("SELECT pg_terminate_backend($1)", [pid]);
        await tx.query("SELECT 1", []);
      }
    };
    if (mode === "audit")
      await admin.query(`CREATE FUNCTION public.gov_test_outbox_fail_allow() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
      IF NEW.event->>'decision' = 'ALLOW' THEN RAISE EXCEPTION 'synthetic-private-audit-failure'; END IF; RETURN NEW; END $$;
      CREATE TRIGGER gov_test_outbox_fail_allow BEFORE INSERT ON mortise.audit_records FOR EACH ROW EXECUTE FUNCTION public.gov_test_outbox_fail_allow()`);
    try {
      expect(await s.invoke()).toMatchObject({
        kind: "error",
        message: mode === "audit" ? "审计写入失败" : "执行失败",
      });
      for (const table of ["outbox", "idempotency_records", "outbox_attempts"] as const)
        expect(await rows(s.p.tenantId, table)).toEqual([]);
      expect(
        (
          await admin.query("SELECT * FROM public.gov_test_outbox_business WHERE tenant_id=$1", [
            s.p.tenantId,
          ])
        ).rows,
      ).toEqual([]);
      expect(s.deliver).not.toHaveBeenCalled();
      const audits = await rows(s.p.tenantId, "audit_records");
      expect(audits).toHaveLength(1);
      expect(audits[0]!.event).toMatchObject({ decision: "ERROR" });
    } finally {
      if (mode === "audit")
        await admin.query("DROP FUNCTION public.gov_test_outbox_fail_allow() CASCADE");
    }
    s.state.afterEnqueue = undefined;
    expect(await s.invoke()).toMatchObject({ kind: "ok", writes: [{ status: "delivered" }] });
    expect(await rows(s.p.tenantId, "outbox")).toHaveLength(1);
    expect(
      (
        await admin.query("SELECT * FROM public.gov_test_outbox_business WHERE tenant_id=$1", [
          s.p.tenantId,
        ])
      ).rows,
    ).toHaveLength(1);
  }
});

test("01 验收 8: 同键过期后再次执行，旧调用的投递回写不覆盖新消息的 writes", async () => {
  let clock = now;
  const entered = deferred();
  const resume = deferred();
  let delivery = 0;
  const s = setup(
    "pg-governance-generation",
    async () => {
      if (++delivery === 1) {
        entered.resolve();
        await resume.promise;
      }
      return { kind: "delivered", response: governanceReceipt };
    },
    { now: () => clock, idempotencyTtlMs: 10 },
  );
  const old = s.invoke();
  try {
    await entered.promise;
    clock = new Date(now.getTime() + 11);
    const current = await s.invoke();
    expect(current).toMatchObject({ kind: "ok", writes: [{ status: "delivered" }] });
    if (current.kind !== "ok") throw new Error("expected ok");
    resume.resolve();
    const previous = await old;
    expect(previous).toMatchObject({ kind: "ok", writes: [{ status: "queued" }] });
    if (previous.kind !== "ok") throw new Error("expected ok");
    expect(previous.writes).toEqual([queued(previous.writes![0]!.outboxId)]);
    expect(previous.writes![0]!.outboxId).not.toBe(current.writes![0]!.outboxId);
    expect((await rows(s.p.tenantId, "idempotency_records"))[0]!.writes).toEqual(current.writes);
    expect(await s.invoke()).toMatchObject({ kind: "replayed", writes: current.writes });
  } finally {
    resume.resolve();
    await old;
  }
});

test("01 验收 8: 当场拒绝返回 failed 无回执，持久化和重放相同且后台不再投", async () => {
  const s = setup("pg-inline-rejected-status", async () => ({
    kind: "rejected",
    message: "synthetic-rejection",
    response: governanceReceipt,
  }));
  const first = await s.invoke();
  expect(first.kind).toBe("ok");
  if (first.kind !== "ok") throw new Error("expected ok");
  const [message] = await rows(s.p.tenantId, "outbox");
  expect(first.writes).toEqual([{ outboxId: message.id, system: "outbox-test", status: "failed" }]);
  expect(first.writes![0]).not.toHaveProperty("response");
  expect(message).toMatchObject({
    status: "failed",
    attempts: 1,
    lease_token: null,
    lease_until: null,
  });
  expect((await rows(s.p.tenantId, "idempotency_records"))[0]!.writes).toEqual(first.writes);
  expect(await s.invoke()).toMatchObject({ kind: "replayed", writes: first.writes });
  expect(s.deliver).toHaveBeenCalledTimes(1);
  expect(await s.worker(new Date(now.getTime() + 120_000)).runOnce()).toEqual(counts());
  expect(s.deliver).toHaveBeenCalledTimes(1);
  const attempts = await rows(s.p.tenantId, "outbox_attempts");
  expect(attempts.map((r) => r.phase).sort()).toEqual(["result", "sent"]);
  const sent = attempts.find((r) => r.phase === "sent")!;
  const result = attempts.find((r) => r.phase === "result")!;
  expect(result).toMatchObject({ outcome: "rejected", response: maskedGovernanceReceipt });
  const audits = (await rows(s.p.tenantId, "audit_records")).map((r) => r.event);
  expect(audits.filter((e) => e.kind === "delivery")).toEqual([
    expect.objectContaining({
      v: 1,
      kind: "delivery",
      outbox_id: message.id,
      attempt: 1,
      via: "inline",
      outcome: "rejected",
      status_after: "failed",
      request_hash: sent.request_hash,
      response_hash: result.response_hash,
    }),
  ]);
});

test("01 验收 8: 同次两条消息一条投成一条被拒时分别返回 delivered 和 failed", async () => {
  const s = setup("pg-inline-mixed-status", async (m) =>
    m.operation === "accept"
      ? { kind: "delivered", response: governanceReceipt }
      : { kind: "rejected", message: "synthetic-rejection", response: governanceReceipt },
  );
  s.state.messages = ["accept", "reject"].map((operation) => ({
    system: "outbox-test",
    operation,
    payload: { operation },
  }));
  const first = await s.invoke();
  expect(first.kind).toBe("ok");
  if (first.kind !== "ok") throw new Error("expected ok");
  const messages = await rows(s.p.tenantId, "outbox");
  expect(first.writes).toEqual([
    {
      outboxId: messages.find((m) => m.operation === "accept")!.id,
      system: "outbox-test",
      status: "delivered",
      response: maskedGovernanceReceipt,
    },
    {
      outboxId: messages.find((m) => m.operation === "reject")!.id,
      system: "outbox-test",
      status: "failed",
    },
  ]);
  expect((await rows(s.p.tenantId, "idempotency_records"))[0]!.writes).toEqual(first.writes);
  expect(await s.invoke()).toMatchObject({ kind: "replayed", writes: first.writes });
  expect(s.deliver).toHaveBeenCalledTimes(2);
});
