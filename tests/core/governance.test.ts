import { Writable } from "node:stream";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import {
  createGovernance,
  IdempotencyConflictError,
  type GovernanceOptions,
} from "../../packages/core/src/governance.js";
import { exportAudit } from "../../packages/core/src/audit-export.js";
import {
  callAuditEvent,
  CallAuditError,
  classifyError,
  errorMessage,
} from "../../packages/core/src/call-audit.js";
import { deriveKey, requestDigest } from "../../packages/core/src/idempotency.js";
import { withTenantTx } from "../../packages/core/src/tenant-tx.js";
import { TxStatementError } from "../../packages/core/src/tx.js";
import type { Connector, Tx } from "../../packages/core/src/types.js";
import { createTestDatabase } from "../../packages/core/test/pglite.js";
import { now, principal, signer } from "./approvals-fixture.js";
import { businessDdl, call, fixture, rejectedSql } from "./governance-fixture.js";

let db: Awaited<ReturnType<typeof createTestDatabase>>;
beforeAll(async () => {
  db = await createTestDatabase();
  await db.pool.query("RESET ROLE");
  await db.pool.query(businessDdl);
  await db.pool.query(`CREATE TABLE public.gov_test_fail_audit (tenant text, decision text);
    CREATE FUNCTION public.gov_test_fail_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
      IF EXISTS (SELECT 1 FROM public.gov_test_fail_audit WHERE tenant=NEW.tenant_id AND decision=NEW.event->>'decision') THEN
        RAISE EXCEPTION 'synthetic audit failure';
      END IF;
      RETURN NEW;
    END $$;
    GRANT SELECT, INSERT, DELETE ON public.gov_test_fail_audit TO mortise_app;
    CREATE TRIGGER gov_test_fail_audit BEFORE INSERT ON mortise.audit_records FOR EACH ROW EXECUTE FUNCTION public.gov_test_fail_audit();`);
  await db.pool.query("SET ROLE mortise_app");
});
afterAll(async () => {
  await db?.close();
});
function setup(tenant: string, o: Partial<GovernanceOptions> = {}) {
  const f = fixture();
  const app = createGovernance({
    pool: db.pool,
    systems: [f.binding],
    signer,
    approvalBaseUrl: "/approval",
    now: () => now,
    ...o,
  });
  const p = principal(tenant);
  const invoke = (c = call(), who = p) => app.invoke(f.connector, who, c);
  return { ...f, app, p, invoke };
}
async function target(tenant: string, owner = "initiator") {
  await db.pool.query("INSERT INTO public.gov_test_targets VALUES ($1, 'target', $2)", [
    tenant,
    owner,
  ]);
}
const records = (tenant: string) =>
  withTenantTx(
    db.pool,
    tenant,
    async (c) => (await c.query("SELECT * FROM mortise.idempotency_records")).rows,
  );
const events = (tenant: string) =>
  withTenantTx(db.pool, tenant, async (c) =>
    (await c.query("SELECT event FROM mortise.audit_records ORDER BY seq")).rows.map(
      (r) => r.event,
    ),
  );
const writes = async (tenant: string) =>
  (await db.pool.query("SELECT * FROM public.gov_test_business WHERE tenant_id=$1", [tenant])).rows;
async function noWrite(tenant: string) {
  expect(await records(tenant)).toEqual([]);
  expect(await writes(tenant)).toEqual([]);
}
const err = (message = "执行失败") => ({ kind: "error", message, traceId: "synthetic-trace" });

test("01 验收 24: tx.query 拒绝事务控制、改租户和空参数的两条语句，读工具事务只读", async () => {
  for (const [i, sql] of rejectedSql.entries()) {
    const s = setup(`sql-${i}`);
    s.connector.execute = vi.fn<Connector["execute"]>(async (_c, p, tx) => {
      await tx.query(
        "INSERT INTO public.gov_test_business (tenant_id, value) VALUES ($1, 'before')",
        [p.tenantId],
      );
      await tx.query(sql, []);
      return { data: null };
    });
    expect(await s.invoke(call(), { ...s.p, role: "unrestricted" })).toEqual(err());
    await noWrite(s.p.tenantId);
  }
  const s = setup("read-only-sql");
  s.connector.execute = vi.fn<Connector["execute"]>(async (_c, p, tx) => {
    await tx.query(
      "INSERT INTO mortise.approvals (tenant_id, initiator_id, system, tool, args, args_hash, status, expires_at) VALUES ($1, 'user', 'test', 'write', '{}', 'hash', 'pending', $2)",
      [p.tenantId, now],
    );
    return { data: null };
  });
  expect(await s.invoke(call("read"))).toEqual(err());
  expect((await events(s.p.tenantId))[0]).toMatchObject({ decision: "ERROR", sqlstate: "25006" });
});
test("01 验收 24: 接住被拒 SQL 或 enqueue 的异常也必须整笔回滚", async () => {
  for (const mode of ["query", "enqueue"] as const) {
    const s = setup(`swallowed-${mode}`);
    s.connector.execute = vi.fn<Connector["execute"]>(async (_c, p, tx) => {
      await tx.query(
        "INSERT INTO public.gov_test_business (tenant_id,value) VALUES ($1, 'before')",
        [p.tenantId],
      );
      try {
        if (mode === "query") await tx.query("COMMIT", []);
        else await tx.enqueue({ system: "test", operation: "write", payload: {} });
      } catch {
        /* deliberately swallowed */
      }
      return { data: null };
    });
    expect(await s.invoke(call(), { ...s.p, role: "unrestricted" })).toEqual(err());
    await noWrite(s.p.tenantId);
  }
  for (const tool of ["read", "write"]) {
    const s = setup(`enqueue-${tool}`);
    s.connector.execute = vi.fn<Connector["execute"]>(async (_c, _p, tx) => {
      await tx.enqueue({ system: "test", operation: "write", payload: {} });
      return { data: null };
    });
    expect(await s.invoke(call(tool), { ...s.p, role: "unrestricted" })).toEqual(err());
    await noWrite(s.p.tenantId);
  }
});
test("01 验收 24: 调用结束后保存的 Tx 不能访问已经回池的连接", async () => {
  const s = setup("closed-tx");
  let saved!: Tx;
  s.connector.execute = vi.fn<Connector["execute"]>(async (_c, _p, tx) => {
    saved = tx;
    return { data: null };
  });
  expect((await s.invoke(call("read"))).kind).toBe("refusal");
  await expect(saved.query("select 1", [])).rejects.toBeInstanceOf(TxStatementError);
});
test("01 验收 6: 同键换参数或换工具报冲突，别的调用者互不影响", async () => {
  const s = setup("conflict");
  await target(s.p.tenantId);
  const first = await s.invoke();
  expect(first.kind).toBe("ok");
  const replay = await s.invoke();
  expect(replay).toMatchObject({
    kind: "replayed",
    data: first.kind === "ok" ? first.data : null,
    firstSeenAt: now.toISOString(),
  });
  await expect(s.invoke(call("write", "key", { value: "different" }))).rejects.toBeInstanceOf(
    IdempotencyConflictError,
  );
  await expect(s.invoke(call("other"))).rejects.toMatchObject({ code: "idempotency_conflict" });
  expect(s.connector.execute).toHaveBeenCalledTimes(1);
  const other = await s.invoke(call("write", "key", { value: "other-caller" }), {
    ...s.p,
    userId: "other",
    role: "unrestricted",
  });
  expect(other.kind).toBe("ok");
  expect((await events(s.p.tenantId)).map((e) => e.decision)).toEqual([
    "ALLOW",
    "REPLAYED",
    "CONFLICT",
    "CONFLICT",
    "ALLOW",
  ]);
});
test("01 验收 21: 存下和重放的幂等结果都脱敏，删掉目标后重试仍是 replayed", async () => {
  const clock = vi.fn(() => now);
  const s = setup("mask", { now: clock });
  await target(s.p.tenantId);
  const first = await s.invoke();
  expect(clock).toHaveBeenCalledTimes(3);
  expect(first).toMatchObject({ kind: "ok", data: { visible: "yes" }, maskedFields: ["secret"] });
  expect(first).not.toHaveProperty("writes");
  expect(first.kind === "ok" && first.data).not.toHaveProperty("secret");
  const row = (await records(s.p.tenantId))[0]!;
  expect(row.result).not.toHaveProperty("secret");
  expect(row.writes).toBeNull();
  await db.pool.query("DELETE FROM public.gov_test_targets WHERE tenant_id=$1", [s.p.tenantId]);
  const replay = await s.invoke();
  expect(replay.kind).toBe("replayed");
  expect(replay).not.toHaveProperty("writes");
  const more = await s.invoke(call(), { ...s.p, role: "extraMask" });
  expect(more.kind === "replayed" && more.data).not.toHaveProperty("visible");
  const unmasked = await s.invoke(call(), { ...s.p, role: "unrestricted" });
  expect(unmasked.kind === "replayed" && unmasked.data).not.toHaveProperty("secret");
  expect(s.connector.preimage).toHaveBeenCalledTimes(2);
  expect(vi.mocked(s.connector.preimage!).mock.calls.map((c) => c[2].readOnly)).toEqual([
    true,
    false,
  ]);
  expect(s.connector.execute).toHaveBeenCalledTimes(1);
});
test("01 验收 25: 报错和审计里搜不到参数原文和异常原文，各类调用都有审计", async () => {
  const marker = "unique-synthetic-argument-marker";
  const s = setup("audit-privacy");
  await target(s.p.tenantId);
  const c = call("write", "private-key", { value: marker });
  const success = await s.invoke(c);
  expect(success.kind).toBe("ok");
  await s.invoke(c);
  await expect(s.invoke({ ...c, tool: "other" })).rejects.toBeInstanceOf(IdempotencyConflictError);
  await s.invoke(call("read", "private-key", { value: marker }));
  await s.invoke(c, { ...s.p, role: "readOnly" });
  // A different key reaches the unique constraint; pg detail includes marker.
  expect(await s.invoke({ ...c, idempotencyKey: "unique-error" })).toEqual(err());
  s.connector.execute = vi.fn<Connector["execute"]>(async () => {
    throw Object.assign(new Error(marker), { detail: marker, stack: marker });
  });
  const failure = await s.invoke({ ...c, idempotencyKey: "connector-error" });
  expect(failure).toEqual(err());
  expect(JSON.stringify(failure)).not.toContain(marker);
  const logged = await events(s.p.tenantId);
  expect(logged.map((e) => e.decision)).toEqual([
    "ALLOW",
    "REPLAYED",
    "CONFLICT",
    "ALLOW",
    "DENY",
    "ERROR",
    "ERROR",
  ]);
  for (const event of logged) {
    expect(event).toMatchObject({
      v: 1,
      kind: "tool_call",
      ts: now.toISOString(),
      trace_id: c.traceId,
      user_id: s.p.userId,
    });
    expect(JSON.stringify(event)).not.toContain(marker);
    expect(JSON.stringify(event)).not.toContain("private-key");
  }
  expect(logged[5]).toMatchObject({ error_category: "execution_failed", sqlstate: "23505" });
  expect(logged[6]).toMatchObject({ error_category: "execution_failed" });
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
  expect(exported).not.toContain(marker);
  expect(exported).not.toContain("private-key");
});
test("01 验收 17: 整条调用解析系统角色、透传 principal、收窄列表和读结果", async () => {
  const s = setup("pipeline");
  const p = { ...s.p, role: "unrestricted", rolesBySystem: { test: "member" } };
  expect(await s.invoke(call("read"), p)).toEqual({
    kind: "ok",
    data: [{ owner: p.userId, visible: "yes" }],
    maskedFields: ["secret"],
  });
  expect(s.connector.execute).toHaveBeenCalledWith(
    call("read"),
    { ...p, role: "member" },
    expect.objectContaining({ readOnly: true, tenantId: p.tenantId }),
  );
  expect(
    s.app
      .allowedTools(s.connector, { ...p, rolesBySystem: { test: "readOnly" } })
      .map((t) => t.name),
  ).toEqual(["read"]);
  expect(s.app.allowedTools(s.connector, { ...p, role: "ghost", rolesBySystem: {} })).toEqual([]);
  expect(
    s.app
      .allowedTools({ ...s.connector }, { ...p, rolesBySystem: { test: "readOnly" } })
      .map((t) => t.name),
  ).toEqual(["read"]);
  expect(s.app.allowedTools({ ...s.connector, system: "unregistered" }, p)).toEqual([]);
  expect(await s.invoke(call("ghost"), { ...s.p, role: "unrestricted" })).toEqual(err("未知工具"));
  s.connector.execute = vi.fn<Connector["execute"]>(async () => {
    throw new Error("private-exception");
  });
  expect(await s.invoke(call("read"))).toEqual(err());
  expect((await events(s.p.tenantId)).at(-1)).toMatchObject({ decision: "ERROR" });
});
test("01 验收 17: 整条调用拒绝越权和未知角色，前像不存在与非本人逐字节相同", async () => {
  const s = setup("denials");
  expect(await s.invoke(call(), { ...s.p, role: "readOnly" })).toMatchObject({
    kind: "refusal",
    reason: "tool_not_allowed",
  });
  expect(await s.invoke(call(), { ...s.p, role: "ghost" })).toMatchObject({
    kind: "refusal",
    reason: "unknown_role",
  });
  const missing = await s.invoke(call("write", "key", { id: "target" }));
  await target(s.p.tenantId, "someone-else");
  const forbidden = await s.invoke(call("write", "key", { id: "target" }));
  expect(JSON.stringify(missing)).toBe(JSON.stringify(forbidden));
  expect(forbidden).toMatchObject({ kind: "refusal", reason: "row_denied" });
  expect(s.connector.execute).not.toHaveBeenCalled();
  expect((await events(s.p.tenantId)).map((e) => e.decision)).toEqual([
    "DENY",
    "DENY",
    "DENY",
    "DENY",
  ]);
  await noWrite(s.p.tenantId);
});
test("01 验收 17: 整条调用创建时拒绝工具和系统重名，编程错误不碰库", async () => {
  const s = setup("programmer-errors");
  const options = { pool: db.pool, signer, approvalBaseUrl: "/approval" };
  expect(() =>
    createGovernance({
      ...options,
      systems: [s.binding, { ...s.binding, connector: { ...s.connector, system: "another" } }],
    }),
  ).toThrow();
  expect(() =>
    createGovernance({
      ...options,
      systems: [s.binding, { ...s.binding, connector: { ...s.connector, tools: () => [] } }],
    }),
  ).toThrow();
  const spy = vi.spyOn(db.pool, "connect");
  try {
    await expect(s.app.invoke({ ...s.connector }, s.p, call())).rejects.toBeInstanceOf(TypeError);
    await expect(
      s.app.invoke({ ...s.connector, system: "unregistered" }, s.p, call()),
    ).rejects.toBeInstanceOf(TypeError);
    for (const field of ["tenantId", "userId", "role"])
      await expect(s.invoke(call(), { ...s.p, [field]: "" })).rejects.toBeInstanceOf(TypeError);
    await expect(s.invoke(call("write", "key", { bad: undefined }))).rejects.toBeInstanceOf(
      TypeError,
    );
    expect(spy).not.toHaveBeenCalled();
  } finally {
    spy.mockRestore();
  }
  for (const key of [
    "approvalTtlMs",
    "idempotencyTtlMs",
    "inlineDeliveryTimeoutMs",
    "lockTimeoutMs",
  ]) {
    for (const value of [null, 0, -1, 0.5, Infinity, Number.MAX_SAFE_INTEGER + 1])
      expect(() => createGovernance({ ...options, systems: [s.binding], [key]: value })).toThrow(
        TypeError,
      );
  }
});
test("01 验收 26: 读调用提交前核对租户，写调用提交前核对角色", async () => {
  for (const mode of ["tenant", "role"] as const) {
    const s = setup(`verify-${mode}`);
    s.connector.execute = vi.fn<Connector["execute"]>(async (_c, p, tx) => {
      if (mode === "role")
        await tx.query(
          "INSERT INTO public.gov_test_business (tenant_id,value) VALUES ($1,'before')",
          [p.tenantId],
        );
      await tx.query("SELECT query_to_xml($1, false, false, '')", [
        mode === "tenant"
          ? "SELECT set_config('app.tenant_id', 'other', true)"
          : "SELECT set_config('role', 'postgres', true)",
      ]);
      return { data: { private: "must-not-return" } };
    });
    expect(
      await s.invoke(call(mode === "tenant" ? "read" : "write"), { ...s.p, role: "unrestricted" }),
    ).toEqual(err());
    await noWrite(s.p.tenantId);
    expect((await events(s.p.tenantId)).at(-1)).toMatchObject({ decision: "ERROR" });
  }
});
test("01 验收 26: RESET ALL 失败的调用销毁连接", async () => {
  const client = await db.pool.connect();
  const release = vi.spyOn(client, "release");
  const query = client.query.bind(client);
  const spy = vi.spyOn(client, "query").mockImplementation(((sql: string, values?: unknown[]) => {
    if (sql === "RESET ALL") return Promise.reject(new Error("reset failure"));
    return query(sql, values);
  }) as typeof client.query);
  // Match approvals.test.ts: use a minimal pool to inspect release(true), without destroying PGlite's one real connection.
  const selectedPool = { connect: async () => client } as typeof db.pool;
  const s = setup("reset-destroy", { pool: selectedPool });
  release.mockImplementation(() => {});
  try {
    expect((await s.invoke(call("read"))).kind).toBe("ok");
    expect(release).toHaveBeenCalledWith(true);
  } finally {
    spy.mockRestore();
    release.mockRestore();
    client.release();
  }
});
test("01 验收 25: 拒绝、重放、冲突和读成功的审计失败都不给数据", async () => {
  for (const decision of ["DENY", "REPLAYED", "CONFLICT", "ALLOW"]) {
    const s = setup(`audit-fail-${decision}`);
    await target(s.p.tenantId);
    if (decision === "REPLAYED" || decision === "CONFLICT") await s.invoke();
    await db.pool.query("INSERT INTO public.gov_test_fail_audit VALUES ($1,$2)", [
      s.p.tenantId,
      decision,
    ]);
    const result =
      decision === "DENY"
        ? await s.invoke(call(), { ...s.p, role: "ghost" })
        : decision === "CONFLICT"
          ? await s.invoke(call("other"))
          : await s.invoke(call(decision === "ALLOW" ? "read" : "write"));
    expect(result).toEqual(err("审计写入失败"));
    expect((await events(s.p.tenantId)).at(-1)).toMatchObject({
      decision: "ERROR",
      error_category: "audit_failed",
      sqlstate: "P0001",
    });
  }
});
test("01 验收 6: 派生键稳定、空显式键回退，undefined 结果存为 JSON null", async () => {
  const s = setup("derived-key");
  s.connector.execute = vi.fn<Connector["execute"]>(async () => ({ data: undefined }));
  const p = { ...s.p, role: "unrestricted" };
  const first = await s.invoke(call("write", "", { b: 2, a: 1 }), p);
  expect(first).toEqual({ kind: "ok", data: null, maskedFields: [] });
  expect(await s.invoke(call("write", "", { a: 1, b: 2 }), p)).toMatchObject({
    kind: "replayed",
    data: null,
  });
  const [record] = await records(s.p.tenantId);
  expect(record.key).toBe(deriveKey(p.tenantId, p.userId, "write", { a: 1, b: 2 }));
  const [{ is_null: sqlNull }] = await withTenantTx(
    db.pool,
    p.tenantId,
    async (c) =>
      (await c.query("SELECT result IS NULL AS is_null FROM mortise.idempotency_records")).rows,
  );
  expect(sqlNull).toBe(false);
  expect(requestDigest("write", {})).not.toBe(requestDigest("other", {}));
});
test("01 验收 7: 不能规范化的写结果回滚，错误审计失败仍返回固定错误", async () => {
  const s = setup("invalid-result");
  s.connector.execute = vi.fn<Connector["execute"]>(async (_c, p, tx) => {
    await tx.query("INSERT INTO public.gov_test_business (tenant_id,value) VALUES ($1,'before')", [
      p.tenantId,
    ]);
    return { data: { date: now } };
  });
  await db.pool.query("INSERT INTO public.gov_test_fail_audit VALUES ($1,'ERROR')", [s.p.tenantId]);
  expect(await s.invoke(call(), { ...s.p, role: "unrestricted" })).toEqual(err());
  await noWrite(s.p.tenantId);
});
test("01 验收 25: 错误只保留合法 SQLSTATE，审计撞锁归类为等锁超时", () => {
  expect(
    classifyError(new CallAuditError("audit_failed", { code: "55P03", message: "private" })),
  ).toEqual({ category: "lock_timeout", sqlstate: "55P03" });
  expect(classifyError({ code: "bad-private-code" })).toEqual({ category: "execution_failed" });
  expect(errorMessage("lock_timeout")).toBe("等锁超时");
  const e = callAuditEvent({
    now,
    principal: principal("t"),
    call: call(),
    system: "test",
    effect: "read",
    decision: "ALLOW",
    error: { category: "execution_failed", sqlstate: "23505" },
  });
  expect(e).not.toHaveProperty("error_category");
  expect(e).not.toHaveProperty("sqlstate");
});

test("01 验收 25: 每个事务仅取一次时钟，写入及审计使用所属事务的时间", async () => {
  let ticks = 0;
  const at = (n: number) => new Date(now.getTime() + n * 1000);
  const clock = vi.fn(() => at(ticks++));
  const s = setup("transaction-clock", { now: clock });
  const p = { ...s.p, role: "unrestricted" };
  expect((await s.invoke(call(), p)).kind).toBe("ok");
  expect(clock).toHaveBeenCalledTimes(3);
  expect((await records(p.tenantId))[0].created_at).toEqual(at(2));
  expect((await events(p.tenantId))[0].ts).toBe(at(2).toISOString());
  expect((await s.invoke(call("read"), p)).kind).toBe("ok");
  expect((await events(p.tenantId)).at(-1).ts).toBe(at(4).toISOString());
  const replay = await s.invoke(call(), p);
  expect(replay).toMatchObject({ kind: "replayed", firstSeenAt: at(2).toISOString() });
  expect((await events(p.tenantId)).at(-1).ts).toBe(at(6).toISOString());
  await s.invoke(call(), { ...p, role: "ghost" });
  expect((await events(p.tenantId)).at(-1).ts).toBe(at(7).toISOString());
  s.connector.preimage = vi.fn(async () => null);
  await s.invoke(call("write", "absent"), p);
  expect((await events(p.tenantId)).at(-1).ts).toBe(at(10).toISOString());
  expect(clock).toHaveBeenCalledTimes(11);
});

test("01 验收 5: 幂等默认24小时覆盖中间时点，自定义有效期严格按毫秒生效", async () => {
  for (const ttl of [undefined, 1000]) {
    let clock = now;
    let executions = 0;
    const s = setup(`idempotency-ttl-${ttl}`, { idempotencyTtlMs: ttl, now: () => clock });
    s.connector.execute = vi.fn(async () => ({ data: { count: ++executions } }));
    const p = { ...s.p, role: "unrestricted" };
    expect((await s.invoke(call(), p)).kind).toBe("ok");
    for (const delta of ttl === undefined ? [60_000, 86_340_000] : [999]) {
      clock = new Date(now.getTime() + delta);
      expect(await s.invoke(call(), p)).toMatchObject({
        kind: "replayed",
        data: { count: 1 },
        firstSeenAt: now.toISOString(),
      });
    }
    clock = new Date(now.getTime() + (ttl === undefined ? 86_400_000 : 1000));
    expect(await s.invoke(call(), p)).toMatchObject({ kind: "ok", data: { count: 2 } });
    expect(s.connector.execute).toHaveBeenCalledTimes(2);
    expect((await records(p.tenantId))[0].created_at).toEqual(clock);
  }
});
test("01 验收 5: 推进一秒后重放的firstSeenAt仍是首次执行时间", async () => {
  let clock = now;
  const s = setup("replay-first-seen", { now: () => clock });
  const p = { ...s.p, role: "unrestricted" };
  expect((await s.invoke(call(), p)).kind).toBe("ok");
  clock = new Date(now.getTime() + 1000);
  expect(await s.invoke(call(), p)).toMatchObject({
    kind: "replayed",
    firstSeenAt: now.toISOString(),
  });
  expect(s.connector.execute).toHaveBeenCalledTimes(1);
});
