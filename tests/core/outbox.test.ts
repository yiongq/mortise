import { createHash, randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, test } from "vitest";
import {
  attemptDelivery,
  backoffMs,
  DEFAULT_RETRY,
  deliveryRequest,
  digest,
  failExhausted,
  LEASE_MARGIN_MS,
  systemMask,
  type AttemptDeliveryOptions,
} from "../../packages/core/src/delivery.js";
import { createOutboxWorker } from "../../packages/core/src/outbox.js";
import { withTenantTx } from "../../packages/core/src/tenant-tx.js";
import { createTestDatabase } from "../../packages/core/test/pglite.js";
import { now, principal, signer } from "./approvals-fixture.js";
import { callAuditEvent } from "../../packages/core/src/call-audit.js";
import { deferred } from "./governance-fixture.js";
import {
  changeLease,
  FAKE_SECRET,
  maskedReceipt,
  outboxFixture,
  receipt,
  rejected,
  retryable,
  seedOutbox,
  tenantRows,
} from "./outbox-fixture.js";

let db: Awaited<ReturnType<typeof createTestDatabase>>;
beforeAll(async () => {
  db = await createTestDatabase();
});
afterAll(async () => {
  await db?.close();
});
async function setup(tenant: string) {
  const f = outboxFixture();
  const seeded = await seedOutbox(db.pool, tenant);
  const options: AttemptDeliveryOptions = {
    ...seeded,
    pool: db.pool,
    role: "mortise_app",
    binding: f.binding,
    signer,
    via: "inline",
    deadline: new Date(now.getTime() + 30_000),
    retry: DEFAULT_RETRY,
    now: () => now,
  };
  return {
    ...f,
    options,
    run: (overrides: Partial<AttemptDeliveryOptions> = {}) =>
      attemptDelivery({ ...options, ...overrides }),
  };
}
const rows = (tenant: string, table: Parameters<typeof tenantRows>[2]) =>
  tenantRows(db.pool, tenant, table);

// A bounded wait detects accidental nested pool acquisition without leaving a timer behind.
async function bounded<T>(promise: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("connection held during deliver")), 500);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

test("01 验收 10: 退避从 firstDelayMs 起翻倍、封顶 maxDelayMs，第 maxAttempts 次可重试失败标 failed", async () => {
  const s = await setup("unit-backoff");
  const retry = { firstDelayMs: 1000, maxDelayMs: 2500, maxAttempts: 5 };
  s.deliver.mockImplementation(async () => retryable());
  for (let attempt = 1; attempt <= 5; attempt++) {
    const leaseToken = await changeLease(db.pool, s.options.message, attempt);
    expect(await s.run({ retry, attempt, leaseToken })).toEqual({
      kind: attempt === 5 ? "failed" : "retried",
    });
    const [row] = await rows("unit-backoff", "outbox");
    expect(row.attempts).toBe(attempt);
    expect(row.status).toBe(attempt === 5 ? "failed" : "pending");
    expect(row.lease_token).toBeNull();
    expect(row.lease_until).toBeNull();
    if (attempt < 5)
      expect(row.next_at).toEqual(new Date(now.getTime() + [1000, 2000, 2500, 2500][attempt - 1]!));
  }
  const attempts = await rows("unit-backoff", "outbox_attempts");
  for (let attempt = 1; attempt <= 5; attempt++)
    expect(
      attempts
        .filter((r) => r.attempt === attempt)
        .map((r) => r.phase)
        .sort(),
    ).toEqual(["result", "sent"]);
  expect(
    backoffMs(
      { firstDelayMs: 1, maxDelayMs: Number.MAX_SAFE_INTEGER, maxAttempts: 10 },
      Number.MAX_SAFE_INTEGER,
    ),
  ).toBe(Number.MAX_SAFE_INTEGER);
  expect(backoffMs(DEFAULT_RETRY, 1)).toBe(60_000);
  expect(LEASE_MARGIN_MS).toBe(30_000);
  const events = await rows("unit-backoff", "audit_records");
  expect(events.at(-1)!.event).toMatchObject({
    outcome: "retryable",
    reason: "max_attempts",
    status_after: "failed",
  });
});

test("01 验收 10: 不可重试直接标 failed，deliver 抛异常按可重试，异常和 message 原文不进库", async () => {
  for (const [tenant, throws] of [
    ["unit-rejected", false],
    ["unit-threw", true],
  ] as const) {
    const s = await setup(tenant);
    s.deliver.mockImplementation(async () => {
      if (throws) throw new Error(FAKE_SECRET);
      return rejected();
    });
    expect(await s.run()).toEqual({ kind: throws ? "retried" : "failed" });
    const events = await rows(tenant, "audit_records");
    expect(events[0]!.event).toMatchObject({
      outcome: throws ? "retryable" : "rejected",
      ...(throws ? { reason: "deliver_threw" } : {}),
    });
    expect(JSON.stringify([events, await rows(tenant, "outbox_attempts")])).not.toContain(
      FAKE_SECRET,
    );
  }
});

test("01 验收 10: sent 行在 deliver 被调用之前已提交，调用期间不占连接", async () => {
  const s = await setup("unit-sent-first");
  s.deliver.mockImplementation(async () => {
    const attempts = await bounded(rows("unit-sent-first", "outbox_attempts"));
    expect(attempts).toHaveLength(1);
    expect(attempts[0]).toMatchObject({
      phase: "sent",
      request: deliveryRequest(s.options.message),
      request_hash: digest(deliveryRequest(s.options.message)),
    });
    return { kind: "delivered", response: null };
  });
  expect(await s.run()).toEqual({ kind: "delivered", response: null });
});

test("01 验收 10: 假密钥不进 outbox_attempts、audit_records、idempotency_records", async () => {
  for (const throws of [false, true]) {
    const tenant = `unit-secret-${throws}`;
    const s = await setup(tenant);
    if (throws) s.deliver.mockRejectedValue(new Error(FAKE_SECRET));
    else s.deliver.mockResolvedValue(retryable());
    await s.run();
    await withTenantTx(db.pool, tenant, async (client) => {
      for (const table of ["outbox", "outbox_attempts", "audit_records", "idempotency_records"]) {
        const result = await client.query(
          `SELECT row_to_json(t) AS row FROM mortise.${table} t WHERE tenant_id=$1`,
          [tenant],
        );
        expect(JSON.stringify(result.rows)).not.toContain(FAKE_SECRET);
      }
    });
  }
});

test("01 验收 10: deliver 超过截止时间：不记 result 行、不动 outbox 行，晚到的返回被丢弃", async () => {
  const s = await setup("unit-timeout");
  const late = deferred();
  const aborted = deferred();
  const completed = deferred();
  s.deliver.mockImplementation(async (_m, { signal }) => {
    await new Promise<void>((resolve) =>
      signal.addEventListener(
        "abort",
        () => {
          aborted.resolve();
          resolve();
        },
        { once: true },
      ),
    );
    await late.promise;
    completed.resolve();
    return { kind: "delivered", response: receipt };
  });
  const before = await rows("unit-timeout", "outbox");
  const first = s.run({ deadline: new Date(now.getTime() + 35) });
  try {
    expect(await bounded(first)).toEqual({ kind: "unknown" });
    await aborted.promise;
  } finally {
    late.resolve();
    await completed.promise;
    await first;
  }
  expect(await rows("unit-timeout", "outbox")).toEqual(before);
  expect((await rows("unit-timeout", "outbox_attempts")).map((r) => r.phase)).toEqual(["sent"]);
  s.deliver.mockResolvedValue({ kind: "delivered", response: null });
  const leaseToken = await changeLease(db.pool, s.options.message, 2);
  expect(await s.run({ attempt: 2, leaseToken })).toEqual({ kind: "delivered", response: null });
  const events = (await rows("unit-timeout", "audit_records")).map((r) => r.event);
  expect(events).toHaveLength(2);
  expect(events[0]).toMatchObject({
    outcome: "unknown",
    attempt: 1,
    status_after: "pending",
    request_hash: digest(deliveryRequest(s.options.message)),
  });
  expect(events[0]).not.toHaveProperty("response_hash");
});

test("01 验收 9: 令牌不是自己的或租约已过期时不发请求，记账作废", async () => {
  const s = await setup("unit-stale");
  expect(await s.run({ leaseToken: randomUUID() })).toEqual({ kind: "stale" });
  expect(await s.run({ now: () => new Date(now.getTime() + 60_000) })).toEqual({ kind: "stale" });
  expect(s.deliver).not.toHaveBeenCalled();
  expect(await rows("unit-stale", "outbox_attempts")).toHaveLength(0);
  for (const kind of ["delivered", "retryable"] as const) {
    const tenant = `unit-stale-${kind}`;
    const t = await setup(tenant);
    t.deliver.mockImplementation(async () => {
      await changeLease(db.pool, t.options.message, 2);
      return kind === "delivered" ? { kind, response: null } : retryable();
    });
    const before = await rows(tenant, "outbox");
    expect(await t.run()).toEqual({ kind: "stale" });
    expect((await rows(tenant, "outbox_attempts")).map((r) => r.phase)).toEqual(["sent"]);
    expect(await rows(tenant, "audit_records")).toHaveLength(0);
    const [after] = await rows(tenant, "outbox");
    expect(after.status).toBe(before[0]!.status);
    expect(after.lease_token).not.toBe(t.options.leaseToken);
  }
});

test("01 验收 21: 外部回执按这个系统所有角色脱敏字段的并集去掉后才存和返回，嵌套字段也一样", async () => {
  const s = await setup("unit-mask");
  expect(systemMask(s.rbac).sort()).toEqual(["card", "phone"]);
  expect(await s.run()).toEqual({ kind: "delivered", response: maskedReceipt });
  const result = (await rows("unit-mask", "outbox_attempts")).find((r) => r.phase === "result");
  expect(result).toMatchObject({ response: maskedReceipt, response_hash: digest(maskedReceipt) });
  expect(receipt.card).toBe("synthetic-card");
});

test("01 验收 25: 投递的三种结果和结果不明各留一条审计，带 v: 1 和摘要，搜不到载荷里的标记串", async () => {
  const s = await setup("unit-audit");
  const outcomes = [{ kind: "delivered", response: receipt }, retryable(), rejected()] as const;
  for (let i = 0; i < outcomes.length; i++) {
    const tenant = `unit-audit-${i}`;
    const t = await setup(tenant);
    t.deliver.mockResolvedValue(outcomes[i]!);
    await t.run();
    const [event] = (await rows(tenant, "audit_records")).map((r) => r.event);
    const attempts = await rows(tenant, "outbox_attempts");
    expect(event).toMatchObject({
      kind: "delivery",
      v: 1,
      tenant_id: tenant,
      outcome: outcomes[i]!.kind,
      attempt: 1,
      via: "inline",
      outbox_id: t.options.message.id,
      ts: now.toISOString(),
      system: t.connector.system,
      operation: "write",
      idempotency_key_hash: createHash("sha256")
        .update(t.options.message.idempotencyKey, "utf8")
        .digest("hex"),
      request_hash: attempts.find((r) => r.phase === "sent")!.request_hash,
      response_hash: attempts.find((r) => r.phase === "result")!.response_hash,
    });
    expect(JSON.stringify(event)).not.toContain("synthetic-payload-marker");
    expect(JSON.stringify(event)).not.toContain(t.options.message.idempotencyKey);
  }
  // Last attempt crashed: recover its missing outcome before the terminal exhausted audit.
  await withTenantTx(db.pool, "unit-audit", async (client) => {
    await client.query(
      `INSERT INTO mortise.outbox_attempts (tenant_id,outbox_id,attempt,phase,request,request_hash,created_at)
      VALUES ($1,$2,1,'sent',$3::jsonb,$4,$5)`,
      [
        "unit-audit",
        s.options.message.id,
        JSON.stringify(deliveryRequest(s.options.message)),
        digest(deliveryRequest(s.options.message)),
        now,
      ],
    );
  });
  expect(await failExhausted(s.options)).toEqual({ kind: "failed" });
  const [unknown, event] = (await rows("unit-audit", "audit_records")).map((r) => r.event);
  expect(unknown).toMatchObject({
    outcome: "unknown",
    status_after: "pending",
    attempt: 1,
    request_hash: digest(deliveryRequest(s.options.message)),
  });
  expect(unknown.reason).toBeUndefined();
  expect(event).toMatchObject({
    kind: "delivery",
    v: 1,
    outcome: "unknown",
    reason: "max_attempts",
    status_after: "failed",
    request_hash: digest(deliveryRequest(s.options.message)),
  });
  expect(JSON.stringify(event)).not.toContain("synthetic-payload-marker");
  expect(await failExhausted(s.options)).toEqual({ kind: "stale" });
  expect(await rows("unit-audit", "audit_records")).toHaveLength(2);
});

test("01 验收 10: createOutboxWorker 的选项非法时抛 TypeError", () => {
  const f = outboxFixture();
  const base = { pool: db.pool, systems: [f.binding], signer };
  for (const value of [0, -1, 1.5, Infinity, NaN, Number.MAX_SAFE_INTEGER + 1, null]) {
    expect(() => createOutboxWorker({ ...base, batchSize: value as number })).toThrow(TypeError);
    expect(() => createOutboxWorker({ ...base, leaseMs: value as number })).toThrow(TypeError);
    for (const key of ["firstDelayMs", "maxDelayMs", "maxAttempts"] as const)
      expect(() =>
        createOutboxWorker({
          ...base,
          retry: { ...DEFAULT_RETRY, [key]: value } as typeof DEFAULT_RETRY,
        }),
      ).toThrow(TypeError);
  }
  expect(() => createOutboxWorker({ ...base, systems: [f.binding, f.binding] })).toThrow(TypeError);
  expect(() =>
    createOutboxWorker({ ...base, retry: { firstDelayMs: 2, maxDelayMs: 1, maxAttempts: 1 } }),
  ).toThrow(TypeError);
});

test("01 验收 10: 非 JSON 回执不改变投成结果，已过期截止时间不调用，缺 deliver 抛 TypeError", async () => {
  const cycle: Record<string, unknown> = {};
  cycle.self = cycle;
  for (const [i, response] of [
    undefined,
    1n,
    cycle,
    () => null,
    new Date(now),
    { safe: 1, optional: undefined },
  ].entries()) {
    const s = await setup(`unit-json-${i}`);
    s.deliver.mockResolvedValue({ kind: "delivered", response });
    expect(await s.run()).toEqual({
      kind: "delivered",
      response: i < 4 ? null : i === 4 ? now.toISOString() : { safe: 1 },
    });
  }
  const s = await setup("unit-expired-deadline");
  expect(await s.run({ deadline: now })).toEqual({ kind: "unknown" });
  expect(s.deliver).not.toHaveBeenCalled();
  const { deliver: _deliver, ...connector } = s.connector;
  await expect(s.run({ binding: { connector, rbac: s.rbac } })).rejects.toThrow(TypeError);
});

test("01 验收 10: 同步投递阻塞超过截止时间也丢弃结果并触发取消", async () => {
  const s = await setup("unit-sync-timeout");
  let signal: AbortSignal | undefined;
  s.deliver.mockImplementation(async (_m, o) => {
    signal = o.signal;
    const until = performance.now() + 12;
    while (performance.now() < until) {
      /* Simulate a connector blocking the timer callback. */
    }
    return { kind: "delivered", response: receipt };
  });
  expect(await s.run({ deadline: new Date(now.getTime() + 3) })).toEqual({ kind: "unknown" });
  expect(signal?.aborted).toBe(true);
  expect((await rows("unit-sync-timeout", "outbox_attempts")).map((r) => r.phase)).toEqual([
    "sent",
  ]);
});

test("01 验收 9: 租约过期且令牌未被接手时记账作废，后台同键重投", async () => {
  const s = await setup("unit-expired-owner");
  s.deliver.mockImplementation(async () => {
    await withTenantTx(db.pool, "unit-expired-owner", async (client) => {
      await client.query("UPDATE mortise.outbox SET lease_until=$2 WHERE tenant_id=$1", [
        "unit-expired-owner",
        now,
      ]);
    });
    return { kind: "delivered", response: null };
  });
  const [before] = await rows("unit-expired-owner", "outbox");
  expect(await s.run()).toEqual({ kind: "stale" });
  expect(await rows("unit-expired-owner", "outbox")).toEqual([{ ...before, lease_until: now }]);
  expect((await rows("unit-expired-owner", "outbox_attempts")).map((r) => r.phase)).toEqual([
    "sent",
  ]);
  expect(await rows("unit-expired-owner", "audit_records")).toEqual([]);
  s.deliver.mockResolvedValue({ kind: "delivered", response: null });
  await db.pool.query("SET ROLE mortise_worker");
  try {
    expect(
      await createOutboxWorker({
        pool: db.pool,
        systems: [s.binding],
        signer,
        now: () => now,
      }).runOnce(),
    ).toEqual({ delivered: 1, retried: 0, failed: 0 });
  } finally {
    await db.pool.query("SET ROLE mortise_app");
  }
  expect(s.deliver.mock.calls.map(([m]) => m.idempotencyKey)).toEqual([
    s.options.message.idempotencyKey,
    s.options.message.idempotencyKey,
  ]);
  expect((await rows("unit-expired-owner", "outbox"))[0]!.status).toBe("delivered");
});

test("01 验收 9: 投递在途时时钟超过租约且无人接手，成功和可重试结果都作废", async () => {
  for (const kind of ["delivered", "retryable"] as const) {
    const tenant = `expired-clock-${kind}`;
    const s = await setup(tenant);
    let clock = now;
    s.deliver.mockImplementation(async () => {
      clock = new Date(now.getTime() + 60_001);
      return kind === "delivered" ? { kind, response: null } : { kind, message: "synthetic" };
    });
    const before = await rows(tenant, "outbox");
    expect(await s.run({ now: () => clock, deadline: new Date(now.getTime() + 120_000) })).toEqual({
      kind: "stale",
    });
    expect(await rows(tenant, "outbox")).toEqual(before);
    expect((await rows(tenant, "outbox_attempts")).map((r) => r.phase)).toEqual(["sent"]);
    expect(await rows(tenant, "audit_records")).toEqual([]);
  }
});

test.each([
  { mode: "direct", label: "上次直接中断" },
  { mode: "skipped", label: "中间尝试没留下 sent" },
  { mode: "rollback", label: "中间尝试插 sent 回滚" },
])("01 验收 10: $label 时补最早欠下的结果不明且不重复", async ({ mode }) => {
  const tenant = `unknown-gap-${mode}`;
  const s = await setup(tenant);
  expect(await s.run({ deadline: now })).toEqual({ kind: "unknown" });
  if (mode !== "direct") {
    const leaseToken = await changeLease(db.pool, s.options.message, 2);
    if (mode === "rollback") {
      await db.pool.query("RESET ROLE");
      try {
        await db.pool
          .query(`CREATE FUNCTION public.outbox_test_fail_sent() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
            IF NEW.tenant_id = '${tenant}' AND NEW.attempt = 2 AND NEW.phase = 'sent' THEN RAISE EXCEPTION 'synthetic-sent-refused'; END IF;
            RETURN NEW; END $$;
            CREATE TRIGGER outbox_test_fail_sent BEFORE INSERT ON mortise.outbox_attempts FOR EACH ROW EXECUTE FUNCTION public.outbox_test_fail_sent()`);
      } finally {
        await db.pool.query("SET ROLE mortise_app");
      }
      try {
        await expect(s.run({ attempt: 2, leaseToken })).rejects.toThrow("synthetic-sent-refused");
      } finally {
        await db.pool.query("RESET ROLE");
        try {
          await db.pool.query("DROP FUNCTION public.outbox_test_fail_sent() CASCADE");
        } finally {
          await db.pool.query("SET ROLE mortise_app");
        }
      }
      expect(await rows(tenant, "audit_records")).toEqual([]);
    }
  }
  const attempt = mode === "direct" ? 2 : 3;
  s.deliver.mockResolvedValue({ kind: "delivered", response: null });
  const leaseToken = await changeLease(db.pool, s.options.message, attempt);
  expect(await s.run({ attempt, leaseToken })).toEqual({
    kind: "delivered",
    response: null,
  });
  const events = (await rows(tenant, "audit_records")).map((r) => r.event);
  expect(events.filter((e) => e.outcome === "unknown")).toEqual([
    expect.objectContaining({ outcome: "unknown", attempt: 1 }),
  ]);
  expect(events.map((e) => e.outcome)).toEqual(["unknown", "delivered"]);
  expect(
    (await rows(tenant, "outbox_attempts")).filter((r) => r.attempt === 1).map((r) => r.phase),
  ).toEqual(["sent"]);
  if (mode !== "direct")
    expect((await rows(tenant, "outbox_attempts")).filter((r) => r.attempt === 2)).toEqual([]);
});

test("01 验收 10: 每次尝试都有 result 时不补结果不明审计", async () => {
  const s = await setup("unknown-none");
  s.deliver.mockResolvedValue({ kind: "retryable", message: "synthetic", response: null });
  for (let attempt = 1; attempt <= 3; attempt++) {
    const leaseToken = await changeLease(db.pool, s.options.message, attempt);
    expect(await s.run({ attempt, leaseToken })).toEqual({ kind: "retried" });
  }
  expect((await rows("unknown-none", "audit_records")).map((r) => r.event.outcome)).toEqual([
    "retryable",
    "retryable",
    "retryable",
  ]);
});

test("01 验收 10: 请求留痕和三项摘要按字面量及独立 SHA-256 校验", async () => {
  const tenant = "independent-delivery-hashes";
  const f = outboxFixture(async () => ({
    kind: "delivered",
    response: { z: 0, a: { card: "synthetic-card", visible: true } },
  }));
  const seeded = await seedOutbox(db.pool, tenant, {
    idempotencyKey: "synthetic-idempotency-key",
    payload: { z: 2, a: [1, { visible: true }] },
  });
  expect(
    await attemptDelivery({
      ...seeded,
      pool: db.pool,
      role: "mortise_app",
      binding: f.binding,
      signer,
      via: "inline",
      deadline: new Date(now.getTime() + 30_000),
      retry: DEFAULT_RETRY,
      now: () => now,
    }),
  ).toEqual({ kind: "delivered", response: { z: 0, a: { visible: true } } });
  const attempts = await rows(tenant, "outbox_attempts");
  const sent = attempts.find((r) => r.phase === "sent")!;
  const result = attempts.find((r) => r.phase === "result")!;
  const expectedRequest = {
    operation: "write",
    payload: { z: 2, a: [1, { visible: true }] },
    idempotencyKey: "synthetic-idempotency-key",
  };
  expect(sent.request).toEqual(expectedRequest);
  expect(f.received).toHaveLength(1);
  const actual = f.received[0]!.message;
  expect({
    operation: actual.operation,
    payload: actual.payload,
    idempotencyKey: actual.idempotencyKey,
  }).toEqual(expectedRequest);
  const requestHash = createHash("sha256")
    .update(
      '{"idempotencyKey":"synthetic-idempotency-key","operation":"write","payload":{"a":[1,{"visible":true}],"z":2}}',
    )
    .digest("hex");
  const responseHash = createHash("sha256").update('{"a":{"visible":true},"z":0}').digest("hex");
  const keyHash = createHash("sha256").update("synthetic-idempotency-key").digest("hex");
  expect(sent.request_hash).toBe(requestHash);
  expect(result.response).toEqual({ z: 0, a: { visible: true } });
  expect(result.response_hash).toBe(responseHash);
  const [audit] = await rows(tenant, "audit_records");
  expect(audit.event.request_hash).toBe(requestHash);
  expect(audit.event.response_hash).toBe(responseHash);
  expect(audit.event.idempotency_key_hash).toBe(keyHash);
});

test("01 验收 25: 同一 UTF-8 幂等键的调用审计和投递审计使用相同 SHA-256", async () => {
  const tenant = "utf8-audit-key";
  const f = outboxFixture();
  const seeded = await seedOutbox(db.pool, tenant, { idempotencyKey: "synthetic-键-α" });
  expect(
    (
      await attemptDelivery({
        ...seeded,
        pool: db.pool,
        role: "mortise_app",
        binding: f.binding,
        signer,
        via: "inline",
        deadline: new Date(now.getTime() + 30_000),
        retry: DEFAULT_RETRY,
        now: () => now,
      })
    ).kind,
  ).toBe("delivered");
  const toolAudit = callAuditEvent({
    now,
    principal: principal(tenant),
    call: { tool: "write", args: {}, traceId: "synthetic-trace" },
    system: "outbox-test",
    decision: "ALLOW",
    key: "synthetic-键-α",
  });
  const [deliveryAudit] = await rows(tenant, "audit_records");
  const expected = createHash("sha256").update("synthetic-键-α", "utf8").digest("hex");
  expect(toolAudit.idempotency_key_hash).toBe(expected);
  expect(deliveryAudit.event.idempotency_key_hash).toBe(expected);
});

test("01 验收 10: 后台默认第九次仍重排、第十次失败，第七次延迟封顶一小时", async () => {
  const tenant = "default-worker-retries";
  let clock = now;
  const f = outboxFixture(async () => ({ kind: "retryable", message: "synthetic" }));
  f.connector.system = "default-worker-retries";
  await seedOutbox(db.pool, tenant, {
    system: "default-worker-retries",
    attempts: 0,
    leaseToken: null,
    leaseUntil: null,
  });
  await db.pool.query("SET ROLE mortise_worker");
  try {
    const worker = createOutboxWorker({
      pool: db.pool,
      systems: [f.binding],
      signer,
      now: () => clock,
    });
    const delays = [
      60_000, 120_000, 240_000, 480_000, 960_000, 1_920_000, 3_600_000, 3_600_000, 3_600_000,
    ];
    for (let attempt = 1; attempt <= 10; attempt++) {
      const at = clock;
      expect(await worker.runOnce()).toEqual({
        delivered: 0,
        retried: attempt < 10 ? 1 : 0,
        failed: attempt === 10 ? 1 : 0,
      });
      const [row] = await rows(tenant, "outbox");
      expect(row).toMatchObject({
        attempts: attempt,
        status: attempt === 10 ? "failed" : "pending",
        lease_token: null,
        lease_until: null,
      });
      if (attempt < 10) {
        clock = new Date(at.getTime() + delays[attempt - 1]!);
        expect(row.next_at).toEqual(clock);
      }
    }
    expect(f.deliver).toHaveBeenCalledTimes(10);
    expect(await rows(tenant, "outbox_attempts")).toHaveLength(20);
    expect((await rows(tenant, "audit_records")).at(-1)!.event).toMatchObject({
      attempt: 10,
      reason: "max_attempts",
      status_after: "failed",
    });
  } finally {
    await db.pool.query("SET ROLE mortise_app");
  }
});

test("01 验收 10: 补过结果不明后再次重试不重复补同一次审计", async () => {
  const tenant = "unknown-already-recovered";
  const s = await setup(tenant);
  expect(await s.run({ deadline: now })).toEqual({ kind: "unknown" });
  s.deliver.mockResolvedValue({ kind: "retryable", message: "synthetic", response: null });
  const secondToken = await changeLease(db.pool, s.options.message, 2);
  expect(await s.run({ attempt: 2, leaseToken: secondToken })).toEqual({ kind: "retried" });
  const later = new Date(now.getTime() + 60_000);
  const thirdToken = await changeLease(db.pool, s.options.message, 3, later);
  s.deliver.mockResolvedValue({ kind: "delivered", response: null });
  expect(
    await s.run({
      attempt: 3,
      leaseToken: thirdToken,
      now: () => later,
      deadline: new Date(later.getTime() + 30_000),
    }),
  ).toEqual({ kind: "delivered", response: null });
  expect(
    (await rows(tenant, "audit_records")).map((r) => [r.event.outcome, r.event.attempt]),
  ).toEqual([
    ["unknown", 1],
    ["retryable", 2],
    ["delivered", 3],
  ]);
});

test.each(["direct", "skipped", "completed", "covered"] as const)(
  "01 验收 10: 耗尽路径按真实 sent 补结果不明且不重复（%s）",
  async (mode) => {
    const tenant = `exhausted-unknown-${mode}`;
    const s = await setup(tenant);
    s.deliver.mockResolvedValue({ kind: "retryable", message: "synthetic", response: null });
    const ninth = await changeLease(db.pool, s.options.message, 9);
    expect(
      await s.run({
        attempt: 9,
        leaseToken: ninth,
        ...(mode === "completed" ? {} : { deadline: now }),
      }),
    ).toEqual({ kind: mode === "completed" ? "retried" : "unknown" });
    const tenth = await changeLease(db.pool, s.options.message, 10);
    if (mode === "covered")
      expect(await s.run({ attempt: 10, leaseToken: tenth, deadline: now })).toEqual({
        kind: "unknown",
      });
    if (mode === "completed")
      expect(
        await s.run({
          attempt: 10,
          leaseToken: tenth,
          retry: { ...DEFAULT_RETRY, maxAttempts: 11 },
        }),
      ).toEqual({ kind: "retried" });
    const attempt = mode === "direct" ? 9 : 10;
    const leaseToken = await changeLease(db.pool, s.options.message, attempt);
    const before = await rows(tenant, "outbox_attempts");
    expect(await failExhausted({ ...s.options, attempt, leaseToken })).toEqual({ kind: "failed" });
    expect(await rows(tenant, "outbox_attempts")).toEqual(before);
    const events = (await rows(tenant, "audit_records")).map((r) => r.event);
    const unknowns = events.filter((e) => e.outcome === "unknown" && e.reason !== "max_attempts");
    const ninthSent = before.find((r) => r.phase === "sent" && r.attempt === 9)!;
    const tenthSent = before.find((r) => r.phase === "sent" && r.attempt === 10);
    expect(unknowns.map((e) => [e.attempt, e.request_hash])).toEqual(
      mode === "completed"
        ? []
        : mode === "covered"
          ? [
              [9, ninthSent.request_hash],
              [10, tenthSent!.request_hash],
            ]
          : [[9, ninthSent.request_hash]],
    );
    expect(events.at(-1)).toMatchObject({
      outcome: "unknown",
      reason: "max_attempts",
      status_after: "failed",
      attempt,
    });
    expect(events.filter((e) => e.reason === "max_attempts")).toHaveLength(1);
    expect(await failExhausted({ ...s.options, attempt, leaseToken })).toEqual({ kind: "stale" });
    expect((await rows(tenant, "audit_records")).map((r) => r.event)).toEqual(events);
  },
);

test("01 验收 25: 组合字符幂等键按原始 UTF-8 字节求摘要且不做 NFC 归一化", async () => {
  const tenant = "decomposed-audit-key";
  const key = "synthetic-e\u0301-key";
  const expected = createHash("sha256").update("synthetic-e\u0301-key", "utf8").digest("hex");
  const normalized = createHash("sha256").update("synthetic-\u00e9-key", "utf8").digest("hex");
  expect(expected).not.toBe(normalized);
  expect(key.normalize("NFC")).toBe("synthetic-\u00e9-key");
  const s = await setup(tenant);
  s.options.message.idempotencyKey = key;
  await withTenantTx(db.pool, tenant, async (client) => {
    await client.query("UPDATE mortise.outbox SET idempotency_key=$2 WHERE tenant_id=$1", [
      tenant,
      key,
    ]);
  });
  expect((await s.run()).kind).toBe("delivered");
  const toolAudit = callAuditEvent({
    now,
    principal: principal(tenant),
    call: { tool: "write", args: {}, traceId: "synthetic-trace" },
    system: "outbox-test",
    decision: "ALLOW",
    key,
  });
  const [deliveryAudit] = await rows(tenant, "audit_records");
  for (const actual of [toolAudit.idempotency_key_hash, deliveryAudit.event.idempotency_key_hash]) {
    expect(actual).toBe(expected);
    expect(actual).not.toBe(normalized);
  }
});
