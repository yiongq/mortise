import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { createGovernance, type GovernanceOptions } from "../../packages/core/src/governance.js";
import type { Connector } from "../../packages/core/src/types.js";
import { createAdminPool, installForTest, Pool } from "../../packages/core/test/postgres.js";
import { now, principal, signer } from "./approvals-fixture.js";
import { businessDdl, call, deferred, fixture } from "./governance-fixture.js";

let installed: Awaited<ReturnType<typeof installForTest>>;
let pool: Pool;
let admin: Pool;
beforeAll(async () => {
  installed = await installForTest();
  pool = new Pool({ ...installed.configs.mortise_app, max: 4 });
  admin = createAdminPool();
  await admin.query(businessDdl);
});
afterAll(async () => {
  await pool?.end();
  if (admin) {
    await admin.query(
      "DROP TABLE IF EXISTS public.gov_test_business, public.gov_test_targets CASCADE",
    );
    await admin.query("DROP FUNCTION IF EXISTS public.gov_test_fail_allow() CASCADE");
    await admin.end();
  }
  await installed?.cleanup();
});
function setup(tenant: string, options: Partial<GovernanceOptions> = {}) {
  const f = fixture();
  const app = createGovernance({
    pool,
    systems: [f.binding],
    signer,
    approvalBaseUrl: "/approvals",
    now: () => now,
    ...options,
  });
  const p = principal(tenant, "initiator", "unrestricted");
  const invoke = (c = call(), who = p) => app.invoke(f.connector, who, c);
  return { ...f, app, p, invoke };
}
const business = async (tenant: string) =>
  (await admin.query("SELECT * FROM public.gov_test_business WHERE tenant_id=$1", [tenant])).rows;
const records = async (tenant: string) =>
  (await admin.query("SELECT * FROM mortise.idempotency_records WHERE tenant_id=$1", [tenant]))
    .rows;
const events = async (tenant: string) =>
  (
    await admin.query("SELECT event FROM mortise.audit_records WHERE tenant_id=$1 ORDER BY seq", [
      tenant,
    ])
  ).rows.map((r) => r.event);
const err = (message = "执行失败") => ({ kind: "error", message, traceId: "synthetic-trace" });
/** Observe real lock waits, rather than relying on scheduling delays. */
async function lockWait(sql: string) {
  const deadline = performance.now() + 3000;
  while (performance.now() < deadline) {
    const { rows } = await admin.query(
      "SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE $1",
      [`%${sql}%`],
    );
    if (rows.length) return;
  }
  throw new Error("expected database lock wait");
}

test("01 验收 5: 同一幂等键并发两次只执行一次，24 小时后当新请求", async () => {
  let clock = now;
  const s = setup("concurrent", { now: () => clock });
  const entered = deferred();
  const release = deferred();
  const execute = s.connector.execute;
  s.connector.execute = vi.fn<Connector["execute"]>(async (...args) => {
    const data = await execute(...args);
    entered.resolve();
    await release.promise;
    return data;
  });
  const first = s.invoke();
  await entered.promise;
  const second = s.invoke();
  try {
    await lockWait("INSERT INTO mortise.idempotency_records");
  } finally {
    release.resolve();
  }
  const [a, b] = await Promise.all([first, second]);
  expect(a.kind).toBe("ok");
  expect(b.kind).toBe("replayed");
  expect(a.kind === "ok" && a.data).toEqual(b.kind === "replayed" && b.data);
  expect(s.connector.execute).toHaveBeenCalledTimes(1);
  expect(await business(s.p.tenantId)).toHaveLength(1);
  const [original] = await records(s.p.tenantId);
  await admin.query(
    "UPDATE mortise.idempotency_records SET writes = $2::jsonb WHERE tenant_id=$1",
    [
      s.p.tenantId,
      JSON.stringify([{ outboxId: "expired-outbox", system: "test", status: "delivered" }]),
    ],
  );
  clock = new Date(now.getTime() + 86_400_000); // Exactly at expiry; no cleanup job.
  const expired = await s.invoke(call("other", "key", { value: "next" }));
  expect(expired.kind).toBe("ok");
  const rows = await records(s.p.tenantId);
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({
    key: original.key,
    tool: "other",
    created_at: clock,
    writes: null,
  });
  expect(s.connector.execute).toHaveBeenCalledTimes(2);
});
test("01 验收 5: 占键等锁超时返回固定错误且不执行，原调用可提交", async () => {
  const s = setup("lock-timeout", { lockTimeoutMs: 300 });
  const entered = deferred();
  const release = deferred();
  const execute = s.connector.execute;
  s.connector.execute = vi.fn<Connector["execute"]>(async (...args) => {
    const data = await execute(...args);
    entered.resolve();
    await release.promise;
    return data;
  });
  const first = s.invoke();
  await entered.promise;
  let result;
  try {
    result = await s.invoke();
  } finally {
    release.resolve();
  }
  expect(result).toEqual(err("等锁超时"));
  expect((await first).kind).toBe("ok");
  expect(s.connector.execute).toHaveBeenCalledTimes(1);
  expect((await events(s.p.tenantId)).find((e) => e.decision === "ERROR")).toMatchObject({
    error_category: "lock_timeout",
    sqlstate: "55P03",
  });
});
test("01 验收 7: 执行中途三种出错都不留下任何写入且可重试", async () => {
  for (const mode of ["connector", "audit", "disconnect"] as const) {
    const s = setup(`rollback-${mode}`);
    const execute = s.connector.execute;
    if (mode === "audit") {
      await admin.query(`CREATE FUNCTION public.gov_test_fail_allow() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
        IF NEW.event->>'decision' = 'ALLOW' THEN RAISE EXCEPTION 'synthetic-private-audit-error'; END IF; RETURN NEW;
        END $$;
        CREATE TRIGGER gov_test_fail_allow BEFORE INSERT ON mortise.audit_records FOR EACH ROW EXECUTE FUNCTION public.gov_test_fail_allow();`);
    }
    s.connector.execute = vi.fn<Connector["execute"]>(async (...args) => {
      const data = await execute(...args);
      if (mode === "connector") throw new Error("synthetic-private-error");
      if (mode === "disconnect") {
        const [{ pid }] = (
          await args[2].query<{ pid: number }>("SELECT pg_backend_pid() AS pid", [])
        ).rows;
        await admin.query("SELECT pg_terminate_backend($1)", [pid]);
        // Force a round trip; disconnect must never be returned as success.
        await args[2].query("SELECT 1", []);
      }
      return data;
    });
    try {
      expect(await s.invoke()).toEqual(err(mode === "audit" ? "审计写入失败" : "执行失败"));
      expect(await business(s.p.tenantId)).toEqual([]);
      expect(await records(s.p.tenantId)).toEqual([]);
      expect(
        (await admin.query("SELECT * FROM mortise.outbox WHERE tenant_id=$1", [s.p.tenantId])).rows,
      ).toEqual([]);
      const logged = await events(s.p.tenantId);
      expect(logged).toHaveLength(1);
      expect(logged[0]).toMatchObject({
        decision: "ERROR",
        error_category: mode === "audit" ? "audit_failed" : "execution_failed",
      });
    } finally {
      if (mode === "audit") await admin.query("DROP FUNCTION public.gov_test_fail_allow() CASCADE");
    }
    s.connector.execute = vi.fn(execute);
    expect((await s.invoke()).kind).toBe("ok");
    expect(await business(s.p.tenantId)).toHaveLength(1);
    expect(await records(s.p.tenantId)).toHaveLength(1);
  }
});
test("01 验收 7: 读调用写 ALLOW 审计失败不给数据", async () => {
  const s = setup("read-audit-failure");
  await admin.query(`CREATE FUNCTION public.gov_test_fail_allow() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
    IF NEW.event->>'decision' = 'ALLOW' THEN RAISE EXCEPTION 'synthetic-private-error'; END IF; RETURN NEW; END $$;
    CREATE TRIGGER gov_test_fail_allow BEFORE INSERT ON mortise.audit_records FOR EACH ROW EXECUTE FUNCTION public.gov_test_fail_allow();`);
  try {
    expect(await s.invoke(call("read"))).toEqual(err("审计写入失败"));
    expect((await events(s.p.tenantId))[0]).toMatchObject({
      decision: "ERROR",
      error_category: "audit_failed",
    });
  } finally {
    await admin.query("DROP FUNCTION public.gov_test_fail_allow() CASCADE");
  }
});
test("01 验收 26: 连接回池不带租户，忘设租户的事务读写不到，改租户被提交前核对拦下", async () => {
  const single = new Pool({ ...installed.configs.mortise_app, max: 1 });
  try {
    const s = setup("reset-a", { pool: single });
    let backend: number | undefined;
    const execute = s.connector.execute;
    s.connector.execute = vi.fn<Connector["execute"]>(async (...args) => {
      const [{ isolation, pid }] = (
        await args[2].query<{ isolation: string; pid: number }>(
          "SELECT current_setting('transaction_isolation') AS isolation, pg_backend_pid() AS pid",
          [],
        )
      ).rows;
      expect(isolation).toBe("read committed");
      backend = pid;
      return execute(...args);
    });
    expect((await s.invoke()).kind).toBe("ok");
    const reset = async () => {
      const {
        rows: [current],
      } = await single.query(
        "SELECT current_setting('app.tenant_id', true) AS tenant, pg_backend_pid() AS pid",
      );
      expect(current).toEqual({ tenant: "", pid: backend });
      const c = await single.connect();
      try {
        await c.query("BEGIN");
        expect((await c.query("SELECT * FROM mortise.idempotency_records")).rows).toEqual([]);
        await expect(
          c.query(
            "INSERT INTO mortise.idempotency_records (tenant_id,caller_id,key,tool,request_hash) VALUES ('reset-a','u','forgot','write','hash')",
          ),
        ).rejects.toMatchObject({ code: "42501" });
      } finally {
        await c.query("ROLLBACK");
        c.release();
      }
    };
    await reset();
    s.connector.execute = vi.fn<Connector["execute"]>(async (...args) => {
      await args[2].query("SELECT query_to_xml($1, false, false, '')", [
        "SELECT set_config('app.tenant_id', 'session-b', false)",
      ]);
      await args[2].query("SELECT query_to_xml($1, false, false, '')", [
        "SELECT set_config('app.tenant_id', 'reset-a', true)",
      ]);
      return execute(...args);
    });
    expect((await s.invoke(call("write", "session", { value: "session" }))).kind).toBe("ok");
    await reset();
    s.connector.execute = vi.fn<Connector["execute"]>(async (_c, _p, tx) => {
      await tx.query("SELECT query_to_xml($1, false, false, '')", [
        "SELECT set_config('app.tenant_id', 'wrong-tenant', true)",
      ]);
      return { data: { private: "must-not-return" } };
    });
    expect(await s.invoke(call("read"))).toEqual(err());
    await reset();
  } finally {
    await single.end();
  }
});
test("01 验收 28: 预检后目标被转走，写工具返回 row_denied 不执行", async () => {
  const s = setup("ownership-race");
  const p = { ...s.p, role: "member" };
  await admin.query("INSERT INTO public.gov_test_targets VALUES ($1,'target',$2)", [
    p.tenantId,
    p.userId,
  ]);
  const preimage = s.connector.preimage!;
  s.connector.preimage = vi.fn<NonNullable<Connector["preimage"]>>(async (...args) => {
    const data = await preimage(...args);
    if (args[2].readOnly)
      await admin.query(
        "UPDATE public.gov_test_targets SET owner='someone-else' WHERE tenant_id=$1",
        [p.tenantId],
      );
    return data;
  });
  expect(await s.invoke(call(), p)).toMatchObject({ kind: "refusal", reason: "row_denied" });
  expect(s.connector.execute).not.toHaveBeenCalled();
  expect(await business(p.tenantId)).toEqual([]);
  expect(await records(p.tenantId)).toEqual([]);
  expect((await events(p.tenantId))[0]).toMatchObject({ decision: "DENY", reason: "row_denied" });
});
test("01 验收 28: 执行事务重核前像加锁后，转交必须等本次提交", async () => {
  const s = setup("ownership-lock");
  const p = { ...s.p, role: "member" };
  await admin.query("INSERT INTO public.gov_test_targets VALUES ($1,'target',$2)", [
    p.tenantId,
    p.userId,
  ]);
  const competitor = createAdminPool();
  let transfer: Promise<unknown> | undefined;
  let transferred = false;
  const preimage = s.connector.preimage!;
  s.connector.preimage = vi.fn<NonNullable<Connector["preimage"]>>(async (...args) => {
    const data = await preimage(...args);
    if (!args[2].readOnly) {
      transfer = competitor
        .query("UPDATE public.gov_test_targets SET owner='someone-else' WHERE tenant_id=$1", [
          p.tenantId,
        ])
        .then(() => {
          transferred = true;
        });
      await lockWait("UPDATE public.gov_test_targets");
      expect(transferred).toBe(false);
    }
    return data;
  });
  try {
    expect((await s.invoke(call(), p)).kind).toBe("ok");
    await transfer;
    expect(transferred).toBe(true);
    expect(await business(p.tenantId)).toHaveLength(1);
  } finally {
    await competitor.end();
  }
});
test("01 验收 6: 占键被抢先后回查并报冲突，绝不直接执行", async () => {
  const s = setup("claim-lost-conflict");
  const preimage = s.connector.preimage!;
  s.connector.preimage = vi.fn<NonNullable<Connector["preimage"]>>(async (...args) => {
    const data = await preimage(...args);
    if (args[2].readOnly) {
      // Another caller completes between lookup and claim.
      await admin.query(
        `INSERT INTO mortise.idempotency_records (tenant_id,caller_id,key,tool,request_hash,created_at)
        VALUES ($1,$2,'key','write','competitor',$3) ON CONFLICT (tenant_id,caller_id,key) DO UPDATE SET created_at=EXCLUDED.created_at`,
        [args[1].tenantId, args[1].userId, now],
      );
    }
    return data;
  });
  // The first competitor is a real completed record; conflict on recheck is safer than execution.
  await admin.query("INSERT INTO public.gov_test_targets VALUES ($1,'target',$2)", [
    s.p.tenantId,
    s.p.userId,
  ]);
  await expect(s.invoke(call(), { ...s.p, role: "member" })).rejects.toMatchObject({
    code: "idempotency_conflict",
  });
  expect(s.connector.execute).not.toHaveBeenCalled();
});

test("01 验收 6: 连续两次占键被抢先时只回查一次并返回固定错误", async () => {
  const single = new Pool({ ...installed.configs.mortise_app, max: 1 });
  const client = await single.connect();
  const query = client.query.bind(client);
  let lookups = 0;
  let claims = 0;
  // A concurrent retention task removes the winner before each lookup. Each
  // preflight then arranges another winner, exercising the bounded retry path.
  const spy = vi.spyOn(client, "query").mockImplementation((async (
    sql: string,
    values?: unknown[],
  ) => {
    if (typeof sql === "string" && sql.startsWith("SELECT request_hash")) {
      lookups++;
      await admin.query(
        "DELETE FROM mortise.idempotency_records WHERE tenant_id='claim-lost-twice'",
      );
    }
    if (typeof sql === "string" && sql.startsWith("INSERT INTO mortise.idempotency_records"))
      claims++;
    return query(sql, values);
  }) as typeof client.query);
  client.release();
  const s = setup("claim-lost-twice", { pool: single });
  const p = { ...s.p, role: "member" };
  await admin.query("INSERT INTO public.gov_test_targets VALUES ($1,'target',$2)", [
    p.tenantId,
    p.userId,
  ]);
  const preimage = s.connector.preimage!;
  s.connector.preimage = vi.fn<NonNullable<Connector["preimage"]>>(async (...args) => {
    const data = await preimage(...args);
    await admin.query(
      "INSERT INTO mortise.idempotency_records (tenant_id,caller_id,key,tool,request_hash,created_at) VALUES ($1,$2,'key','write','competitor',$3)",
      [p.tenantId, p.userId, now],
    );
    return data;
  });
  try {
    expect(await s.invoke(call(), p)).toEqual(err());
    expect(lookups).toBe(2);
    expect(claims).toBe(2);
    expect(s.connector.execute).not.toHaveBeenCalled();
    expect(await business(p.tenantId)).toEqual([]);
    expect((await events(p.tenantId)).map((e) => e.decision)).toEqual(["ERROR"]);
  } finally {
    spy.mockRestore();
    await single.end();
  }
});
