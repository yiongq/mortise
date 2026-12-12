import { Writable } from "node:stream";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { createGovernance, type GovernanceOptions } from "../../packages/core/src/governance.js";
import { exportAudit } from "../../packages/core/src/audit-export.js";
import * as delivery from "../../packages/core/src/delivery.js";
import { lookupRecord, storeWrites } from "../../packages/core/src/idempotency.js";
import { withTenantTx } from "../../packages/core/src/tenant-tx.js";
import { createTestDatabase } from "../../packages/core/test/pglite.js";
import { now, principal, signer } from "./approvals-fixture.js";
import { call } from "./governance-fixture.js";
import {
  enqueueFixture,
  FAKE_SECRET,
  governanceReceipt,
  maskedGovernanceReceipt,
  outboxBusinessDdl,
  tenantRows,
} from "./outbox-fixture.js";

let db: Awaited<ReturnType<typeof createTestDatabase>>;
beforeAll(async () => {
  db = await createTestDatabase();
  await db.pool.query("RESET ROLE");
  await db.pool.query(outboxBusinessDdl);
  await db.pool.query("SET ROLE mortise_app");
});
afterAll(async () => {
  await db?.close();
});
function setup(tenant: string, options: Partial<GovernanceOptions> = {}) {
  const f = enqueueFixture();
  const app = createGovernance({
    pool: db.pool,
    systems: [f.binding],
    signer,
    approvalBaseUrl: "/approvals",
    now: () => now,
    ...options,
  });
  const p = principal(tenant);
  return { ...f, app, p, invoke: (c = call(), who = p) => app.invoke(f.connector, who, c) };
}
const rows = (tenant: string, table: Parameters<typeof tenantRows>[2]) =>
  tenantRows(db.pool, tenant, table);
const business = async (tenant: string) =>
  (
    await db.pool.query("SELECT * FROM public.gov_test_outbox_business WHERE tenant_id=$1", [
      tenant,
    ])
  ).rows;
const events = async (tenant: string) => (await rows(tenant, "audit_records")).map((r) => r.event);
const queued = (outboxId: string) => ({ outboxId, system: "outbox-test", status: "queued" });
async function empty(tenant: string) {
  expect(await rows(tenant, "outbox")).toEqual([]);
  expect(await rows(tenant, "idempotency_records")).toEqual([]);
  expect(await business(tenant)).toEqual([]);
}
async function admin(fn: () => Promise<void>) {
  await db.pool.query("RESET ROLE");
  try {
    await fn();
  } finally {
    await db.pool.query("SET ROLE mortise_app");
  }
}

test("01 验收 8: tx.enqueue 只认本连接器的 system 且连接器要有 deliver，载荷必须是 JSON，失败后整笔调用失败", async () => {
  const cases = [
    { system: "other", operation: "write", payload: {} },
    { system: "outbox-test", operation: "", payload: {} },
    { system: "outbox-test", operation: "  ", payload: {} },
    ...[new Date(now), undefined, 1n].map((payload) => ({
      system: "outbox-test",
      operation: "write",
      payload: { nested: payload },
    })),
  ];
  for (const [i, message] of cases.entries()) {
    for (const swallowed of [false, true]) {
      const tenant = `enqueue-invalid-${i}-${swallowed}`;
      const s = setup(tenant);
      s.state.messages = [message];
      s.state.catchEnqueue = swallowed;
      expect(await s.invoke()).toMatchObject({ kind: "error", message: "执行失败" });
      await empty(tenant);
      expect(s.deliver).not.toHaveBeenCalled();
    }
  }
  const missing = setup("enqueue-no-deliver");
  delete missing.connector.deliver;
  expect((await missing.invoke()).kind).toBe("error");
  await empty(missing.p.tenantId);
  const read = setup("enqueue-read");
  read.state.enqueueInRead = true;
  read.state.catchEnqueue = true;
  expect((await read.invoke(call("read"))).kind).toBe("error");
  await empty(read.p.tenantId);
});

test("01 验收 8: 当场投递成功时 writes 是 delivered 加回执，幂等记录存下同样的 writes，重放原样带回", async () => {
  const tenant = "inline-delivered";
  const s = setup(tenant);
  const payload = { b: 2, a: { nested: "synthetic-original" } };
  s.state.messages[0]!.payload = payload;
  s.state.afterEnqueue = async () => {
    payload.a.nested = "changed-after-enqueue";
  };
  s.deliver.mockImplementation(async (m) => {
    // A separate acquisition from the one-connection pool proves the execution transaction finished.
    const client = await db.pool.connect();
    try {
      await client.query("RESET ROLE");
      expect(
        (
          await client.query("SELECT * FROM public.gov_test_outbox_business WHERE tenant_id=$1", [
            tenant,
          ])
        ).rows,
      ).toHaveLength(1);
      expect(
        (await client.query("SELECT * FROM mortise.outbox WHERE tenant_id=$1", [tenant])).rows,
      ).toHaveLength(1);
    } finally {
      await client.query("SET ROLE mortise_app");
      client.release();
    }
    expect(m.payload).toEqual({ a: { nested: "synthetic-original" }, b: 2 });
    return { kind: "delivered", response: governanceReceipt };
  });
  const first = await s.invoke();
  expect(first).toMatchObject({
    kind: "ok",
    writes: [{ status: "delivered", response: maskedGovernanceReceipt }],
  });
  if (first.kind !== "ok") throw new Error("expected ok");
  expect(first.writes).toHaveLength(1);
  const [row] = await rows(tenant, "outbox");
  expect(row).toMatchObject({
    status: "delivered",
    attempts: 1,
    lease_token: null,
    lease_until: null,
    payload: { a: { nested: "synthetic-original" }, b: 2 },
  });
  expect(first.writes![0]!.outboxId).toBe(row.id);
  expect((await rows(tenant, "idempotency_records"))[0]!.writes).toEqual(first.writes);
  expect(await s.invoke()).toMatchObject({ kind: "replayed", writes: first.writes });
  expect(s.deliver).toHaveBeenCalledTimes(1);
  expect((await rows(tenant, "outbox_attempts")).map((r) => r.phase).sort()).toEqual([
    "result",
    "sent",
  ]);
});

test("01 验收 8: 当场投递超时返回 queued 且仍是 ok，租约在入队时就写好", async () => {
  const s = setup("inline-timeout", { inlineDeliveryTimeoutMs: 50 });
  let captured: Parameters<NonNullable<typeof s.connector.deliver>> | undefined;
  s.deliver.mockImplementation(async (...args) => {
    captured = args;
    await new Promise<void>((resolve) =>
      args[1].signal.addEventListener("abort", () => resolve(), { once: true }),
    );
    return { kind: "delivered", response: governanceReceipt };
  });
  const first = await s.invoke();
  const [row] = await rows(s.p.tenantId, "outbox");
  expect(first).toMatchObject({ kind: "ok", writes: [queued(row.id)] });
  expect(row).toMatchObject({
    status: "pending",
    attempts: 1,
    next_at: now,
    created_at: now,
    lease_until: new Date(now.getTime() + 30_050),
  });
  expect(row.lease_token).toMatch(/^[0-9a-f-]{36}$/);
  expect(captured![0]).toMatchObject({ attempt: 1, idempotencyKey: row.idempotency_key });
  expect(captured![1].deadline).toEqual(new Date(now.getTime() + 50));
  expect(captured![1].deadline.getTime()).toBeLessThan(row.lease_until.getTime());
  expect((await rows(s.p.tenantId, "outbox_attempts")).map((r) => r.phase)).toEqual(["sent"]);
  expect(await s.invoke()).toMatchObject({ kind: "replayed", writes: [queued(row.id)] });
});

test("01 验收 8: 当场可重试返回 queued、不可重试返回 failed，消息分别重排和标 failed", async () => {
  for (const kind of ["retryable", "rejected"] as const) {
    const s = setup(`inline-${kind}`);
    s.deliver.mockResolvedValue({ kind, message: FAKE_SECRET, response: governanceReceipt });
    const result = await s.invoke();
    const [row] = await rows(s.p.tenantId, "outbox");
    expect(result).toMatchObject({
      kind: "ok",
      writes: [{ ...queued(row.id), status: kind === "retryable" ? "queued" : "failed" }],
    });
    expect(row).toMatchObject({
      status: kind === "retryable" ? "pending" : "failed",
      attempts: 1,
      lease_token: null,
      lease_until: null,
    });
    if (kind === "retryable") expect(row.next_at).toEqual(new Date(now.getTime() + 60_000));
    expect(await s.invoke()).toMatchObject({
      kind: "replayed",
      writes: [{ ...queued(row.id), status: kind === "retryable" ? "queued" : "failed" }],
    });
  }
});

test("01 验收 8: 同一次调用入队多条时按入队顺序依次投，共用一个截止时间，没轮到的记 queued", async () => {
  let clock = now;
  const s = setup("inline-multiple", { now: () => clock, inlineDeliveryTimeoutMs: 50 });
  s.state.messages = [1, 2, 3].map((n) => ({
    system: "outbox-test",
    operation: `write-${n}`,
    payload: { n },
  }));
  const calls: Array<{ operation: string; deadline: number }> = [];
  s.deliver.mockImplementation(async (m, { deadline }) => {
    calls.push({ operation: m.operation, deadline: deadline.getTime() });
    if (m.operation === "write-2") clock = deadline;
    return { kind: "delivered", response: null };
  });
  const result = await s.invoke();
  expect(result).toMatchObject({
    kind: "ok",
    writes: [{ status: "delivered" }, { status: "delivered" }, { status: "queued" }],
  });
  if (result.kind !== "ok") throw new Error("expected ok");
  expect(result.writes!.slice(0, 2).every((w) => !Object.hasOwn(w, "response"))).toBe(true);
  expect(calls).toEqual([
    { operation: "write-1", deadline: now.getTime() + 50 },
    { operation: "write-2", deadline: now.getTime() + 50 },
  ]);
  const outbox = await rows(s.p.tenantId, "outbox");
  expect(new Set(outbox.map((r) => r.idempotency_key)).size).toBe(3);
  expect(result.writes!.map((w) => outbox.find((r) => r.id === w.outboxId)!.operation)).toEqual([
    "write-1",
    "write-2",
    "write-3",
  ]);
  expect(outbox.find((r) => r.operation === "write-3")).toMatchObject({
    attempts: 1,
    status: "pending",
  });
  // No message delivered: all messages retain the same original lease token.
  const t = setup("inline-common-lease");
  t.state.messages = s.state.messages;
  const spy = vi
    .spyOn(delivery, "attemptDelivery")
    .mockRejectedValue(new Error("synthetic-engine-failure"));
  try {
    expect((await t.invoke()).kind).toBe("ok");
    expect(new Set((await rows(t.p.tenantId, "outbox")).map((r) => r.lease_token)).size).toBe(1);
  } finally {
    spy.mockRestore();
  }
});

test("01 验收 8: 提交之后的投递出任何错都不改变 ok，重放照发件箱现在的状态回答", async () => {
  for (const mode of ["throw", "attempt-insert", "writes-update"] as const) {
    const tenant = `inline-postcommit-${mode}`;
    const s = setup(tenant);
    if (mode === "throw") s.deliver.mockRejectedValue(new Error(FAKE_SECRET));
    if (mode !== "throw")
      await admin(async () => {
        await db.pool.query(
          mode === "attempt-insert"
            ? `CREATE FUNCTION public.gov_test_postcommit_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
        IF NEW.tenant_id = '${tenant}' THEN RAISE EXCEPTION 'synthetic-attempt-failure'; END IF; RETURN NEW; END $$;
        CREATE TRIGGER gov_test_postcommit_fail BEFORE INSERT ON mortise.outbox_attempts FOR EACH ROW EXECUTE FUNCTION public.gov_test_postcommit_fail();`
            : `CREATE FUNCTION public.gov_test_postcommit_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
        IF NEW.tenant_id = '${tenant}' AND NEW.writes @> '[{"status":"delivered"}]'::jsonb THEN RAISE EXCEPTION 'synthetic-writes-failure'; END IF; RETURN NEW; END $$;
        CREATE TRIGGER gov_test_postcommit_fail BEFORE UPDATE ON mortise.idempotency_records FOR EACH ROW EXECUTE FUNCTION public.gov_test_postcommit_fail();`,
        );
      });
    try {
      const result = await s.invoke();
      expect(result).toMatchObject({
        kind: "ok",
        writes: [{ status: "queued" }],
      });
      const [row] = await rows(tenant, "outbox");
      expect(await business(tenant)).toHaveLength(1);
      if (result.kind !== "ok") throw new Error("expected ok");
      expect(result.writes).toEqual([queued(row.id)]);
      const replay = await s.invoke();
      expect(replay).toMatchObject({ kind: "replayed" });
      if (replay.kind !== "replayed") throw new Error("expected replayed");
      // fix-replay-delivery-status: a replay answers from the outbox row, not the stored snapshot.
      if (mode === "writes-update") {
        expect(row.status).toBe("delivered");
        expect(replay.writes).toEqual([
          { ...queued(row.id), status: "delivered", response: maskedGovernanceReceipt },
        ]);
      } else expect(replay.writes).toEqual(result.writes);
      expect((await events(tenant)).some((e) => e.decision === "ERROR")).toBe(false);
    } finally {
      if (mode !== "throw")
        await admin(async () => {
          await db.pool.query("DROP FUNCTION public.gov_test_postcommit_fail() CASCADE");
        });
    }
  }
});

test("01 验收 8: failed 写回失败时首次返回已存的 queued，重放照发件箱回答 failed", async () => {
  const tenant = "inline-failed-writes-update";
  const s = setup(tenant);
  s.deliver.mockResolvedValue({
    kind: "rejected",
    message: "synthetic-rejection",
    response: governanceReceipt,
  });
  await admin(async () => {
    await db.pool
      .query(`CREATE FUNCTION public.gov_test_failed_writes_update() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
      IF NEW.tenant_id = 'inline-failed-writes-update' AND NEW.writes @> '[{"status":"failed"}]'::jsonb THEN
        RAISE EXCEPTION 'synthetic-failed-writes-failure';
      END IF; RETURN NEW; END $$;
      CREATE TRIGGER gov_test_failed_writes_update BEFORE UPDATE ON mortise.idempotency_records
      FOR EACH ROW EXECUTE FUNCTION public.gov_test_failed_writes_update();`);
  });
  try {
    const first = await s.invoke();
    expect(first.kind).toBe("ok");
    if (first.kind !== "ok") throw new Error("expected ok");
    const [message] = await rows(tenant, "outbox");
    expect(message).toMatchObject({ status: "failed", attempts: 1 });
    expect(first.writes).toEqual([queued(message.id)]);
    expect((await rows(tenant, "idempotency_records"))[0]!.writes).toEqual(first.writes);
    // fix-replay-delivery-status: a replay answers from the outbox row, not the stored snapshot.
    const replay = await s.invoke();
    if (replay.kind !== "replayed") throw new Error("expected replayed");
    expect(replay.writes).toEqual([{ ...queued(message.id), status: "failed" }]);
    expect(s.deliver).toHaveBeenCalledTimes(1);
    expect(await business(tenant)).toHaveLength(1);
  } finally {
    await admin(async () => {
      await db.pool.query("DROP FUNCTION public.gov_test_failed_writes_update() CASCADE");
    });
  }
});

test("01 验收 21: writes[].response 脱敏后才存和返回，首次、幂等记录、重放和 outbox_attempts 里都没有", async () => {
  const s = setup("inline-mask");
  const first = await s.invoke();
  expect(first.kind).toBe("ok");
  if (first.kind !== "ok") throw new Error("expected ok");
  expect(first.writes![0]!.response).toEqual(maskedGovernanceReceipt);
  expect((await rows(s.p.tenantId, "idempotency_records"))[0]!.writes[0].response).toEqual(
    maskedGovernanceReceipt,
  );
  expect(
    (await rows(s.p.tenantId, "outbox_attempts")).find((r) => r.phase === "result")!.response,
  ).toEqual(maskedGovernanceReceipt);
  const unrestricted = await s.invoke(call(), { ...s.p, role: "unrestricted" });
  expect(unrestricted.kind).toBe("replayed");
  if (unrestricted.kind !== "replayed") throw new Error("expected replayed");
  expect(unrestricted.writes![0]!.response).toEqual(maskedGovernanceReceipt);
  // Current policy can become stricter after a successful call.
  s.rbac.roles.member!.mask.push("accepted");
  const stricter = await s.invoke();
  expect(stricter.kind).toBe("replayed");
  if (stricter.kind !== "replayed") throw new Error("expected replayed");
  expect(stricter.writes![0]!.response).toEqual({ nested: [{ visible: 1 }] });
  const raw = setup("inline-mask-boundary");
  const spy = vi
    .spyOn(delivery, "attemptDelivery")
    .mockResolvedValue({ kind: "delivered", response: governanceReceipt });
  try {
    const boundary = await raw.invoke();
    expect(boundary.kind).toBe("ok");
    if (boundary.kind !== "ok") throw new Error("expected ok");
    expect(boundary.writes![0]!.response).toEqual(maskedGovernanceReceipt);
    expect((await rows(raw.p.tenantId, "idempotency_records"))[0]!.writes[0].response).toEqual(
      maskedGovernanceReceipt,
    );
  } finally {
    spy.mockRestore();
  }
});

test("01 验收 25: 经治理入口的投递（投成、可重试、不可重试）审计里搜不到载荷和连接器 message 里的标记串", async () => {
  for (const kind of ["delivered", "retryable", "rejected"] as const) {
    const s = setup(`inline-audit-${kind}`);
    s.deliver.mockResolvedValue(
      kind === "delivered"
        ? { kind, response: governanceReceipt }
        : { kind, response: governanceReceipt, message: FAKE_SECRET },
    );
    expect((await s.invoke()).kind).toBe("ok");
    const logged = await events(s.p.tenantId);
    expect(logged).toHaveLength(2);
    expect(logged.filter((e) => e.decision === "ALLOW")).toHaveLength(1);
    expect(logged.filter((e) => e.kind === "delivery")).toHaveLength(1);
    expect(logged.every((e) => e.v === 1)).toBe(true);
    let exported = "";
    await exportAudit(
      db.pool,
      s.p.tenantId,
      new Writable({
        write(chunk, _encoding, done) {
          exported += chunk.toString();
          done();
        },
      }),
    );
    expect(exported).not.toContain("synthetic-private-payload");
    expect(exported).not.toContain(FAKE_SECRET);
    expect(JSON.stringify(logged)).not.toContain("synthetic-private-payload");
  }
  const s = setup("inline-audit-error");
  s.state.afterEnqueue = async () => {
    throw new Error(FAKE_SECRET);
  };
  expect(JSON.stringify(await s.invoke())).not.toContain(FAKE_SECRET);
  expect(JSON.stringify(await events(s.p.tenantId))).not.toContain(FAKE_SECRET);
});

test("01 验收 7: 入队后执行中途出错，库里没有这条消息", async () => {
  const s = setup("inline-rollback");
  s.state.afterEnqueue = async () => {
    throw new Error("synthetic-execution-failure");
  };
  expect((await s.invoke()).kind).toBe("error");
  await empty(s.p.tenantId);
  expect(s.deliver).not.toHaveBeenCalled();
});

test("01 验收 8: 无入队不带 writes，过期后同键执行生成新消息和新外部幂等键", async () => {
  let clock = now;
  const s = setup("inline-expiration", { now: () => clock });
  await s.invoke();
  clock = new Date(now.getTime() + 86_400_001);
  expect((await s.invoke()).kind).toBe("ok");
  const outbox = await rows(s.p.tenantId, "outbox");
  expect(outbox).toHaveLength(2);
  expect(new Set(outbox.map((r) => r.idempotency_key)).size).toBe(2);
  const t = setup("inline-no-enqueue");
  t.state.messages = [];
  const first = await t.invoke();
  expect(first.kind).toBe("ok");
  expect(first).not.toHaveProperty("writes");
  expect(await t.invoke()).not.toHaveProperty("writes");
  expect((await rows(t.p.tenantId, "idempotency_records"))[0]!.writes).toBeNull();
  const record = await withTenantTx(db.pool, t.p.tenantId, (client) =>
    lookupRecord(client, {
      tenantId: t.p.tenantId,
      callerId: t.p.userId,
      key: "key",
      notBefore: now,
    }),
  );
  expect(record).toBeUndefined();
  await withTenantTx(db.pool, t.p.tenantId, async (client) => {
    const found = await lookupRecord(client, {
      tenantId: t.p.tenantId,
      callerId: t.p.userId,
      key: "key",
      notBefore: new Date(now.getTime() - 1),
    });
    expect(found!.writes).toBeUndefined();
    await expect(
      storeWrites(client, {
        tenantId: t.p.tenantId,
        callerId: t.p.userId,
        key: "missing",
        writes: [],
      }),
    ).rejects.toThrow("外部写入结果保存失败");
  });
});

test("01 验收 8: 当场截止时间受原租约限制，取时钟失败仍返回已提交的 ok", async () => {
  for (const mode of ["capped", "expired", "clock-error"] as const) {
    let clock = now;
    let clockFailed = false;
    const s = setup(`inline-clock-${mode}`, {
      now: () => {
        if (clockFailed) throw new Error("synthetic-clock-failure");
        return clock;
      },
    });
    s.state.afterEnqueue = async () => {
      clock = new Date(now.getTime() + (mode === "expired" ? 40_000 : 39_000));
      clockFailed = mode === "clock-error";
    };
    s.deliver.mockImplementation(async (_m, { deadline }) => {
      expect(deadline).toEqual(new Date(now.getTime() + 39_999));
      return { kind: "delivered", response: null };
    });
    const result = await s.invoke();
    expect(result).toMatchObject({
      kind: "ok",
      writes: [{ status: mode === "capped" ? "delivered" : "queued" }],
    });
    expect(s.deliver).toHaveBeenCalledTimes(mode === "capped" ? 1 : 0);
    expect((await rows(s.p.tenantId, "outbox"))[0]!.created_at).toEqual(now);
    expect((await events(s.p.tenantId)).some((e) => e.decision === "ERROR")).toBe(false);
  }
});

test("01 验收 9: 当场投递在途时租约过期且无人接手，返回 queued", async () => {
  let clock = now;
  const s = setup("inline-expired-clock", { now: () => clock });
  s.deliver.mockImplementation(async () => {
    clock = new Date(now.getTime() + 40_001);
    return { kind: "delivered", response: governanceReceipt };
  });
  const first = await s.invoke();
  const [message] = await rows(s.p.tenantId, "outbox");
  expect(first).toMatchObject({ kind: "ok" });
  if (first.kind !== "ok") throw new Error("expected ok");
  expect(first.writes).toEqual([queued(message.id)]);
  expect(message).toMatchObject({ status: "pending", attempts: 1 });
  expect(message.lease_token).not.toBeNull();
  expect((await rows(s.p.tenantId, "outbox_attempts")).map((r) => r.phase)).toEqual(["sent"]);
  expect((await events(s.p.tenantId)).map((e) => e.decision)).toEqual(["ALLOW"]);
});

test("01 验收 10: 当场投递使用十次上限和一小时封顶的默认重试策略", async () => {
  const s = setup("inline-default-retry");
  s.deliver.mockResolvedValue({ kind: "retryable", message: "synthetic" });
  const spy = vi.spyOn(delivery, "attemptDelivery");
  try {
    const result = await s.invoke();
    const [message] = await rows(s.p.tenantId, "outbox");
    expect(result).toMatchObject({ kind: "ok", writes: [queued(message.id)] });
    expect(message).toMatchObject({
      status: "pending",
      attempts: 1,
      next_at: new Date(now.getTime() + 60_000),
    });
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0]![0].retry).toEqual({
      firstDelayMs: 60_000,
      maxDelayMs: 3_600_000,
      maxAttempts: 10,
    });
  } finally {
    spy.mockRestore();
  }
});

test.each(["retryable", "throw"])(
  "01 验收 8: 当场%s耗尽重试上限时返回并持久化 failed",
  async (mode) => {
    const s = setup(`inline-exhausted-${mode}`);
    if (mode === "throw") s.deliver.mockRejectedValue(new Error("synthetic-delivery-error"));
    else
      s.deliver.mockResolvedValue({
        kind: "retryable",
        message: "synthetic-retry",
        response: governanceReceipt,
      });
    const attemptDelivery = delivery.attemptDelivery;
    // Exercise the real engine's other terminal failure cause without changing the public default policy.
    const spy = vi
      .spyOn(delivery, "attemptDelivery")
      .mockImplementation((o) => attemptDelivery({ ...o, retry: { ...o.retry, maxAttempts: 1 } }));
    try {
      const first = await s.invoke();
      expect(first.kind).toBe("ok");
      if (first.kind !== "ok") throw new Error("expected ok");
      const [message] = await rows(s.p.tenantId, "outbox");
      expect(first.writes).toEqual([
        { outboxId: message.id, system: "outbox-test", status: "failed" },
      ]);
      expect(message).toMatchObject({ status: "failed", attempts: 1 });
      expect((await rows(s.p.tenantId, "idempotency_records"))[0]!.writes).toEqual(first.writes);
      expect(await s.invoke()).toMatchObject({ kind: "replayed", writes: first.writes });
      expect(await events(s.p.tenantId)).toContainEqual(
        expect.objectContaining({
          kind: "delivery",
          outcome: "retryable",
          reason: "max_attempts",
          status_after: "failed",
        }),
      );
    } finally {
      spy.mockRestore();
    }
  },
);
