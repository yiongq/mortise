import { createPublicKey, randomUUID, verify } from "node:crypto";
import { afterAll, beforeAll, expect, test } from "vitest";
import {
  attemptDelivery,
  deliveryRequest,
  digest,
  DEFAULT_RETRY,
  failExhausted,
} from "../../packages/core/src/delivery.js";
import { auditHash } from "../../packages/core/src/audit-chain.js";
import { createOutboxWorker } from "../../packages/core/src/outbox.js";
import { createAdminPool, installForTest, Pool } from "../../packages/core/test/postgres.js";
import { now, signer } from "./approvals-fixture.js";
import { deferred } from "./governance-fixture.js";
import {
  FAKE_SECRET,
  maskedReceipt,
  outboxFixture,
  receipt,
  retryable,
  rejected,
  seedOutbox,
} from "./outbox-fixture.js";
import type { Connector } from "../../packages/core/src/types.js";

let installed: Awaited<ReturnType<typeof installForTest>>;
let admin: Pool;
let workerPool: Pool;
let appPool: Pool;
beforeAll(async () => {
  installed = await installForTest();
  admin = createAdminPool();
  workerPool = new Pool({ ...installed.configs.mortise_worker, max: 4 });
  appPool = new Pool({ ...installed.configs.mortise_app, max: 2 });
});
afterAll(async () => {
  await workerPool?.end();
  await appPool?.end();
  if (admin) {
    await admin.query("DROP FUNCTION IF EXISTS public.outbox_test_fail_result() CASCADE");
    await admin.end();
  }
  await installed?.cleanup();
});
function setup(name: string, behavior?: NonNullable<Connector["deliver"]>) {
  const f = outboxFixture(behavior);
  f.connector.system = name;
  const seed = (options: Parameters<typeof seedOutbox>[2] = {}, tenant = name) =>
    seedOutbox(admin, tenant, {
      attempts: 0,
      leaseToken: null,
      leaseUntil: null,
      ...options,
      system: options.system ?? name,
    });
  const worker = (options: Partial<Parameters<typeof createOutboxWorker>[0]> = {}) =>
    createOutboxWorker({
      pool: workerPool,
      systems: [f.binding],
      signer,
      now: () => now,
      ...options,
    });
  return { ...f, seed, worker };
}
const rows = async (tenant: string, table: "outbox" | "outbox_attempts" | "audit_records") =>
  (
    await admin.query(
      `SELECT * FROM mortise.${table} WHERE tenant_id=$1${table === "audit_records" ? " ORDER BY seq" : ""}`,
      [tenant],
    )
  ).rows;
const counts = (delivered = 0, retried = 0, failed = 0) => ({ delivered, retried, failed });
async function lockWait(fragment: string) {
  const deadline = performance.now() + 1500;
  while (performance.now() < deadline) {
    const result = await admin.query(
      "SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE $1",
      [`%${fragment}%`],
    );
    if (result.rowCount) return;
  }
  throw new Error("expected lock wait");
}

// This title is the acceptance-matrix contract; the three stages exercise its different races.
test("01 验收 9: 不会两方同时投，过期租约的记账作废，崩溃后重投同键", async () => {
  const inlineIds = new Set<string>();
  const inlineEntered = deferred();
  const release = deferred();
  const inFlight = new Map<string, number>();
  let inlineCount = 0;
  let overlap = false;
  const s = setup("pg-race", async (m) => {
    const active = (inFlight.get(m.idempotencyKey) ?? 0) + 1;
    inFlight.set(m.idempotencyKey, active);
    if (active > 1) overlap = true;
    try {
      if (inlineIds.has(m.outboxId)) {
        if (++inlineCount === 2) inlineEntered.resolve();
        await release.promise;
      }
      return { kind: "delivered", response: receipt };
    } finally {
      inFlight.set(m.idempotencyKey, active - 1);
    }
  });
  const ready = await Promise.all(
    Array.from({ length: 6 }, (_, i) => s.seed({}, `pg-race-tenant-${i % 2}`)),
  );
  const inline = await Promise.all([
    s.seed({ attempts: 1, leaseToken: randomUUID(), leaseUntil: new Date(now.getTime() + 60_000) }),
    s.seed({ attempts: 1, leaseToken: randomUUID(), leaseUntil: new Date(now.getTime() + 60_000) }),
  ]);
  inline.forEach((m) => inlineIds.add(m.message.id));
  const inlineRuns = inline.map((message) =>
    attemptDelivery({
      ...message,
      pool: appPool,
      role: "mortise_app",
      binding: s.binding,
      signer,
      via: "inline",
      deadline: new Date(now.getTime() + 30_000),
      retry: DEFAULT_RETRY,
      now: () => now,
    }),
  );
  const secondPool = new Pool({ ...installed.configs.mortise_worker, max: 2 });
  try {
    await inlineEntered.promise;
    async function drain(pool: Pool) {
      const worker = s.worker({ pool, batchSize: 2 });
      let total = 0;
      for (let i = 0; i < 10; i++) {
        const result = await worker.runOnce();
        total += result.delivered;
        if (result.delivered === 0) return total;
      }
      throw new Error("worker did not drain");
    }
    expect(
      (await Promise.all([drain(workerPool), drain(secondPool)])).reduce((a, b) => a + b, 0),
    ).toBe(6);
    expect(overlap).toBe(false);
    for (const message of ready)
      expect(s.received.filter((r) => r.message.outboxId === message.message.id)).toHaveLength(1);
    for (const message of inline) {
      expect(s.received.filter((r) => r.message.outboxId === message.message.id)).toHaveLength(1);
      expect(
        (await rows("pg-race", "outbox")).find((r) => r.id === message.message.id),
      ).toMatchObject({ status: "pending", attempts: 1, lease_token: message.leaseToken });
    }
  } finally {
    release.resolve();
    await Promise.allSettled(inlineRuns);
    await secondPool.end();
  }
  expect(await Promise.all(inlineRuns)).toEqual([
    { kind: "delivered", response: maskedReceipt },
    { kind: "delivered", response: maskedReceipt },
  ]);

  // An old sender returns after a new lease holder has delivered. Both possible old results are inert.
  for (const oldResult of ["delivered", "retryable", "crashed"] as const) {
    const name = `pg-takeover-${oldResult}`;
    const entered = deferred();
    const resume = deferred();
    const t = setup(name, async (m) => {
      if (m.attempt === 1) {
        entered.resolve();
        await resume.promise;
      }
      return m.attempt === 1 && oldResult === "retryable"
        ? retryable()
        : { kind: "delivered", response: receipt };
    });
    const seeded = await t.seed();
    const first = t.worker().runOnce();
    try {
      await entered.promise;
      const [leased] = await rows(name, "outbox");
      expect(leased).toMatchObject({ attempts: 1, lease_until: new Date(now.getTime() + 60_000) });
      expect(t.received[0]!.deadline).toEqual(new Date(now.getTime() + 30_000));
      expect(Object.keys(t.received[0]!.message).sort()).toEqual(
        [
          "outboxId",
          "tenantId",
          "system",
          "operation",
          "payload",
          "idempotencyKey",
          "attempt",
        ].sort(),
      );
      expect(await t.worker({ now: () => new Date(now.getTime() + 120_000) }).runOnce()).toEqual(
        counts(1),
      );
      const beforeOldResult = await rows(name, "outbox");
      const attempts = await rows(name, "outbox_attempts");
      expect(attempts.filter((r) => r.attempt === 1).map((r) => r.phase)).toEqual(["sent"]);
      expect(
        attempts
          .filter((r) => r.attempt === 2)
          .map((r) => r.phase)
          .sort(),
      ).toEqual(["result", "sent"]);
      expect(t.received.map((r) => r.message.idempotencyKey)).toEqual([
        seeded.message.idempotencyKey,
        seeded.message.idempotencyKey,
      ]);
      const events = (await rows(name, "audit_records")).map((r) => r.event);
      expect(events).toHaveLength(2);
      expect(events[0]).toMatchObject({
        outcome: "unknown",
        attempt: 1,
        status_after: "pending",
        request_hash: attempts.find((r) => r.attempt === 1)!.request_hash,
      });
      resume.resolve();
      expect(await first).toEqual(counts());
      expect(await rows(name, "outbox")).toEqual(beforeOldResult);
      expect(await rows(name, "outbox_attempts")).toEqual(attempts);
      expect((await rows(name, "audit_records")).map((r) => r.event)).toEqual(events);
    } finally {
      resume.resolve();
      await first;
    }
  }
});

test("01 验收 10: 退避重排、超次数标 failed，sent 和 result 两行可查，假密钥查不到", async () => {
  let clock = now;
  const s = setup("pg-retries", async (m) => {
    if (m.operation === "throw") throw new Error(FAKE_SECRET);
    return m.operation === "reject" ? rejected() : retryable();
  });
  const main = await s.seed();
  const denied = await s.seed();
  const thrown = await s.seed();
  await admin.query("UPDATE mortise.outbox SET operation='reject' WHERE tenant_id=$1 AND id=$2", [
    "pg-retries",
    denied.message.id,
  ]);
  await admin.query("UPDATE mortise.outbox SET operation='throw' WHERE tenant_id=$1 AND id=$2", [
    "pg-retries",
    thrown.message.id,
  ]);
  const retry = { firstDelayMs: 1000, maxDelayMs: 4000, maxAttempts: 4 };
  const worker = s.worker({ retry, now: () => clock });
  for (let attempt = 1; attempt <= 4; attempt++) {
    const at = clock;
    expect(await worker.runOnce()).toEqual(
      attempt === 1 ? counts(0, 2, 1) : attempt === 4 ? counts(0, 0, 2) : counts(0, 2),
    );
    const outbox = await rows("pg-retries", "outbox");
    const row = outbox.find((r) => r.id === main.message.id)!;
    expect(row).toMatchObject({
      attempts: attempt,
      status: attempt === 4 ? "failed" : "pending",
      lease_token: null,
      lease_until: null,
    });
    expect(outbox.find((r) => r.id === denied.message.id)).toMatchObject({
      attempts: 1,
      status: "failed",
    });
    if (attempt < 4) {
      clock = new Date(at.getTime() + [1000, 2000, 4000][attempt - 1]!);
      expect(row.next_at).toEqual(clock);
      // Due-time comparison is inclusive, but one millisecond early must not deliver.
      expect(await s.worker({ retry, now: () => new Date(clock.getTime() - 1) }).runOnce()).toEqual(
        counts(),
      );
    }
  }
  const attempts = await rows("pg-retries", "outbox_attempts");
  expect(attempts).toHaveLength(18);
  const audits = await rows("pg-retries", "audit_records");
  expect(audits).toHaveLength(9);
  for (const sent of attempts.filter((r) => r.phase === "sent")) {
    const result = attempts.find(
      (r) => r.outbox_id === sent.outbox_id && r.attempt === sent.attempt && r.phase === "result",
    )!;
    expect(sent.request_hash).toBe(digest(sent.request));
    expect(result.response_hash).toBe(digest(result.response));
    expect(
      audits.find((r) => r.event.outbox_id === sent.outbox_id && r.event.attempt === sent.attempt)!
        .event,
    ).toMatchObject({
      v: 1,
      kind: "delivery",
      request_hash: sent.request_hash,
      response_hash: result.response_hash,
    });
  }
  for (const audit of audits) {
    expect(audit.hash).toBe(auditHash(audit.event, Number(audit.seq), audit.prev_hash));
    expect(
      verify(
        null,
        Buffer.from(audit.hash, "hex"),
        createPublicKey(signer.privateKey),
        Buffer.from(audit.sig, "base64"),
      ),
    ).toBe(true);
  }
  expect(audits[0]!.prev_hash).toBe("0".repeat(64));
  for (let i = 1; i < audits.length; i++) {
    expect(Number(audits[i]!.seq)).toBe(i + 1);
    expect(audits[i]!.prev_hash).toBe(audits[i - 1]!.hash);
  }
  for (const table of ["outbox", "outbox_attempts", "audit_records", "idempotency_records"]) {
    const result = await admin.query(
      `SELECT row_to_json(t) FROM mortise.${table} t WHERE tenant_id=$1`,
      ["pg-retries"],
    );
    expect(JSON.stringify(result.rows)).not.toContain(FAKE_SECRET);
  }
});

test("01 验收 8: 后台在租约过期后投成，前后两次投递收到同一个幂等键", async () => {
  const done = deferred();
  const s = setup("pg-inline-timeout", async (m, { signal }) => {
    if (m.attempt === 1) {
      await new Promise<void>((resolve) =>
        signal.addEventListener("abort", () => resolve(), { once: true }),
      );
      done.resolve();
    }
    return { kind: "delivered", response: receipt };
  });
  const seeded = await s.seed({
    attempts: 1,
    leaseToken: randomUUID(),
    leaseUntil: new Date(now.getTime() + 60_000),
  });
  expect(
    await attemptDelivery({
      ...seeded,
      pool: appPool,
      role: "mortise_app",
      binding: s.binding,
      signer,
      via: "inline",
      deadline: new Date(now.getTime() + 25),
      retry: DEFAULT_RETRY,
      now: () => now,
    }),
  ).toEqual({ kind: "unknown" });
  await done.promise;
  expect(await s.worker().runOnce()).toEqual(counts());
  expect(await s.worker({ now: () => new Date(now.getTime() + 60_001) }).runOnce()).toEqual(
    counts(1),
  );
  expect(s.received.map((r) => r.message.idempotencyKey)).toEqual([
    seeded.message.idempotencyKey,
    seeded.message.idempotencyKey,
  ]);
});

test("01 验收 21: 后台投成那次的 outbox_attempts 按这个系统所有角色脱敏字段的并集去掉", async () => {
  const s = setup("pg-mask");
  await s.seed();
  expect(await s.worker().runOnce()).toEqual(counts(1));
  const result = (await rows("pg-mask", "outbox_attempts")).find((r) => r.phase === "result");
  expect(result).toMatchObject({ response: maskedReceipt, response_hash: digest(maskedReceipt) });
});

test("01 验收 9: 被别的事务锁住的行被跳过，没到点、租约未过期、系统不认识或没有 deliver 的消息不领", async () => {
  const s = setup("pg-filter");
  const locked = await s.seed({ nextAt: new Date(now.getTime() - 1000) });
  const unlocked = await s.seed();
  const future = await s.seed({ nextAt: new Date(now.getTime() + 1) });
  const leased = await s.seed({
    leaseToken: randomUUID(),
    leaseUntil: new Date(now.getTime() + 1),
  });
  const unknown = await s.seed({ system: "unknown" });
  const noDeliver = await s.seed({ system: "without-deliver" });
  const systems = [
    s.binding,
    {
      connector: {
        system: "without-deliver",
        tools: () => [],
        execute: async () => ({ data: null }),
      },
      rbac: s.rbac,
    },
  ];
  const lockerPool = new Pool(installed.configs.mortise_owner);
  const locker = await lockerPool.connect();
  // The owner is subject to RLS: set the tenant before locking the row.
  await locker.query("BEGIN");
  await locker.query("SELECT set_config('app.tenant_id', $1, true)", ["pg-filter"]);
  await locker.query("SELECT id FROM mortise.outbox WHERE tenant_id=$1 AND id=$2 FOR UPDATE", [
    "pg-filter",
    locked.message.id,
  ]);
  const run = s.worker({ systems, batchSize: 1 }).runOnce();
  // If SKIP LOCKED is removed, detect the lock wait and release without waiting for lock_timeout.
  const waiting = lockWait("WITH candidates").then(
    async () => {
      await locker.query("COMMIT");
      return "blocked";
    },
    () => "not-blocked",
  );
  try {
    const result = await Promise.race([
      run.then((value) => ({ value })),
      waiting.then((value) => ({ blocked: value })),
    ]);
    expect(result).toEqual({ value: counts(1) });
    expect(s.received.map((r) => r.message.outboxId)).toEqual([unlocked.message.id]);
  } finally {
    await locker.query("COMMIT");
    locker.release();
    await lockerPool.end();
    await run;
    await waiting;
  }
  expect(await s.worker({ systems }).runOnce()).toEqual(counts(1));
  expect(s.received.map((r) => r.message.outboxId).sort()).toEqual(
    [unlocked.message.id, locked.message.id].sort(),
  );
  for (const m of [future, leased, unknown, noDeliver])
    expect((await rows("pg-filter", "outbox")).find((r) => r.id === m.message.id)).toMatchObject({
      status: "pending",
      attempts: 0,
    });
});

test("01 验收 10: 次数用尽且租约过期的 pending 消息标 failed 并留审计，不再投", async () => {
  const s = setup("pg-exhausted");
  const retry = { firstDelayMs: 1, maxDelayMs: 2, maxAttempts: 2 };
  const seeded = await s.seed({ attempts: 2, leaseUntil: now });
  await admin.query(
    `INSERT INTO mortise.outbox_attempts (tenant_id,outbox_id,attempt,phase,request,request_hash,created_at)
    VALUES ($1,$2,2,'sent',$3::jsonb,$4,$5)`,
    [
      "pg-exhausted",
      seeded.message.id,
      JSON.stringify(deliveryRequest(seeded.message)),
      digest(deliveryRequest(seeded.message)),
      now,
    ],
  );
  await s.seed({ attempts: 2, leaseUntil: new Date(now.getTime() + 1) });
  expect(await s.worker({ retry }).runOnce()).toEqual(counts(0, 0, 1));
  expect(s.deliver).not.toHaveBeenCalled();
  const audits = await rows("pg-exhausted", "audit_records");
  expect(audits).toHaveLength(2);
  expect(audits[0].event).toMatchObject({
    outcome: "unknown",
    attempt: 2,
    status_after: "pending",
    request_hash: digest(deliveryRequest(seeded.message)),
  });
  expect(audits[0].event.reason).toBeUndefined();
  const audit = audits[1];
  expect(audit.event).toMatchObject({
    kind: "delivery",
    outcome: "unknown",
    reason: "max_attempts",
    status_after: "failed",
    attempt: 2,
    request_hash: digest(deliveryRequest(seeded.message)),
  });
  expect(
    (await rows("pg-exhausted", "outbox")).find((r) => r.id === seeded.message.id),
  ).toMatchObject({ status: "failed", attempts: 2, lease_token: null, lease_until: null });
  expect(await s.worker({ retry }).runOnce()).toEqual(counts());
});

test("01 验收 10: 单条数据库错误不影响同批其他消息，领取错误向调用方抛出", async () => {
  const s = setup("pg-db-error");
  const failing = await s.seed();
  const succeeding = await s.seed();
  await admin.query(`CREATE FUNCTION public.outbox_test_fail_result() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN IF NEW.tenant_id = 'pg-db-error' AND NEW.outbox_id = '${failing.message.id}' AND NEW.phase = 'result'
      THEN RAISE EXCEPTION 'synthetic result failure'; END IF; RETURN NEW; END $$;
    CREATE TRIGGER outbox_test_fail_result BEFORE INSERT ON mortise.outbox_attempts FOR EACH ROW EXECUTE FUNCTION public.outbox_test_fail_result()`);
  try {
    expect(await s.worker().runOnce()).toEqual(counts(1));
    const outbox = await rows("pg-db-error", "outbox");
    expect(outbox.find((r) => r.id === failing.message.id)).toMatchObject({
      status: "pending",
      attempts: 1,
    });
    expect(outbox.find((r) => r.id === failing.message.id)!.lease_token).not.toBeNull();
    expect(outbox.find((r) => r.id === succeeding.message.id)).toMatchObject({
      status: "delivered",
    });
    expect(
      (await rows("pg-db-error", "outbox_attempts"))
        .filter((r) => r.outbox_id === failing.message.id)
        .map((r) => r.phase),
    ).toEqual(["sent"]);
    expect(await rows("pg-db-error", "audit_records")).toHaveLength(1);
  } finally {
    await admin.query("DROP FUNCTION public.outbox_test_fail_result() CASCADE");
  }
  const closed = new Pool(installed.configs.mortise_worker);
  await closed.end();
  await expect(s.worker({ pool: closed }).runOnce()).rejects.toThrow();
});

test("01 验收 9: 新投递方仍在途时旧投递方先返回，令牌和记账保持隔离", async () => {
  for (const oldKind of ["delivered", "retryable"] as const) {
    const tenant = `pg-token-in-flight-${oldKind}`;
    const firstEntered = deferred();
    const secondEntered = deferred();
    const releaseFirst = deferred();
    const releaseSecond = deferred();
    const s = setup(tenant, async (m) => {
      if (m.attempt === 1) {
        firstEntered.resolve();
        await releaseFirst.promise;
        if (oldKind === "retryable") return { kind: "retryable", message: "synthetic" };
      } else {
        secondEntered.resolve();
        await releaseSecond.promise;
      }
      return { kind: "delivered", response: null };
    });
    await s.seed();
    const first = s.worker().runOnce();
    let second: ReturnType<ReturnType<typeof s.worker>["runOnce"]> | undefined;
    try {
      await firstEntered.promise;
      const [oldLease] = await rows(tenant, "outbox");
      second = s.worker({ now: () => new Date(now.getTime() + 120_000) }).runOnce();
      await secondEntered.promise;
      const [newLease] = await rows(tenant, "outbox");
      expect(newLease).toMatchObject({ status: "pending", attempts: 2 });
      expect(newLease.lease_token).not.toBe(oldLease.lease_token);
      releaseFirst.resolve();
      expect(await first).toEqual(counts());
      expect(await rows(tenant, "outbox")).toEqual([newLease]);
      expect(
        (await rows(tenant, "outbox_attempts")).map((r) => [r.attempt, r.phase]).sort(),
      ).toEqual([
        [1, "sent"],
        [2, "sent"],
      ]);
      expect((await rows(tenant, "audit_records")).map((r) => r.event.outcome)).toEqual([
        "unknown",
      ]);
      releaseSecond.resolve();
      expect(await second).toEqual(counts(1));
      expect((await rows(tenant, "outbox"))[0]).toMatchObject({
        status: "delivered",
        attempts: 2,
        lease_token: null,
        lease_until: null,
      });
      expect(
        (await rows(tenant, "outbox_attempts"))
          .filter((r) => r.phase === "result")
          .map((r) => r.attempt),
      ).toEqual([2]);
    } finally {
      releaseFirst.resolve();
      releaseSecond.resolve();
      await Promise.allSettled([first, ...(second ? [second] : [])]);
    }
  }
});

test("01 验收 9: 次数耗尽路径的旧令牌不改状态也不写审计", async () => {
  const tenant = "pg-exhausted-old-token";
  const s = setup(tenant);
  const seeded = await s.seed({
    attempts: 10,
    leaseToken: randomUUID(),
    leaseUntil: new Date(now.getTime() + 60_000),
  });
  const before = await rows(tenant, "outbox");
  const options = {
    ...seeded,
    pool: workerPool,
    role: "mortise_worker" as const,
    signer,
    via: "worker" as const,
    now: () => now,
  };
  expect(await failExhausted({ ...options, leaseToken: randomUUID() })).toEqual({ kind: "stale" });
  expect(await rows(tenant, "outbox")).toEqual(before);
  expect(await rows(tenant, "audit_records")).toEqual([]);
  expect(await rows(tenant, "outbox_attempts")).toEqual([]);
  expect(s.deliver).not.toHaveBeenCalled();
  expect(await failExhausted(options)).toEqual({ kind: "failed" });
  expect((await rows(tenant, "audit_records")).map((r) => r.event)).toEqual([
    expect.objectContaining({ outcome: "unknown", reason: "max_attempts", status_after: "failed" }),
  ]);
});

test("01 验收 9: 不同租户相同消息 id 只领取已到期的那条", async () => {
  const s = setup("pg-composite-claim");
  const id = randomUUID();
  const ready = await s.seed({ id }, "pg-composite-a");
  const future = await s.seed(
    { id, nextAt: new Date(now.getTime() + 86_400_000) },
    "pg-composite-b",
  );
  const beforeFuture = await rows(future.message.tenantId, "outbox");
  expect(await s.worker().runOnce()).toEqual(counts(1));
  expect(s.received.map((r) => ({ tenantId: r.message.tenantId, id: r.message.outboxId }))).toEqual(
    [{ tenantId: "pg-composite-a", id: ready.message.id }],
  );
  expect((await rows(ready.message.tenantId, "outbox"))[0]).toMatchObject({
    status: "delivered",
    attempts: 1,
  });
  expect(await rows(future.message.tenantId, "outbox")).toEqual(beforeFuture);
  expect(await rows(future.message.tenantId, "outbox_attempts")).toEqual([]);
  expect(await rows(future.message.tenantId, "audit_records")).toEqual([]);
});

test("01 验收 9: 耗尽消息的新租约到期后记账作废且不计入 failed", async () => {
  for (const offset of [0, 1]) {
    const tenant = `pg-exhausted-expiry-${offset}`;
    const s = setup(tenant);
    const seeded = await s.seed({ attempts: 10 });
    let reads = 0;
    const expired = new Date(now.getTime() + 60_000 + offset);
    expect(await s.worker({ now: () => (++reads === 1 ? now : expired) }).runOnce()).toEqual(
      counts(),
    );
    const [row] = await rows(tenant, "outbox");
    expect(row).toMatchObject({
      status: "pending",
      attempts: 10,
      lease_until: new Date(now.getTime() + 60_000),
    });
    expect(row.lease_token).not.toBeNull();
    expect(row.lease_token).not.toBe(seeded.leaseToken);
    expect(await rows(tenant, "outbox_attempts")).toEqual([]);
    expect(await rows(tenant, "audit_records")).toEqual([]);
    expect(s.deliver).not.toHaveBeenCalled();
    expect(await s.worker({ now: () => expired }).runOnce()).toEqual(counts(0, 0, 1));
    expect((await rows(tenant, "outbox"))[0]).toMatchObject({
      status: "failed",
      lease_token: null,
      lease_until: null,
    });
  }
});
