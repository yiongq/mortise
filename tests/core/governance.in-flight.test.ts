import { afterAll, beforeAll, expect, test, vi } from "vitest";
import {
  createGovernance,
  IdempotencyConflictError,
  type GovernanceOptions,
} from "../../packages/core/src/governance.js";
import {
  checkInFlightLimits,
  createInFlightLimiter,
  DEFAULT_CALLS_IN_FLIGHT,
  DEFAULT_CALLS_PER_PRINCIPAL,
} from "../../packages/core/src/in-flight.js";
import { withTenantTx } from "../../packages/core/src/tenant-tx.js";
import type { Connector, Principal } from "../../packages/core/src/types.js";
import { createTestDatabase } from "../../packages/core/test/pglite.js";
import { now, principal, signer } from "./approvals-fixture.js";
import { businessDdl, call, deferred, fixture } from "./governance-fixture.js";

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
  const who = (userId: string): Principal => principal(tenant, userId, "unrestricted");
  const write = (p: Principal, key: string) =>
    app.invoke(f.connector, p, call("write", key, { value: key }));
  return { ...f, app, who, write };
}
const busy = { kind: "error", message: "等锁超时", traceId: "synthetic-trace" };
const events = (tenant: string) =>
  withTenantTx(db.pool, tenant, async (c) =>
    (await c.query("SELECT event FROM mortise.audit_records ORDER BY seq")).rows.map(
      (r) => r.event as Record<string, unknown>,
    ),
  );
const keys = (tenant: string) =>
  withTenantTx(db.pool, tenant, async (c) =>
    (await c.query("SELECT key FROM mortise.idempotency_records ORDER BY key")).rows.map(
      (r) => r.key,
    ),
  );

test("04 验收 5: 在途名额按主体和全局各自计数，满了立即不给，释放可重复调用且只还一次", () => {
  const limiter = createInFlightLimiter({ global: 3, perPrincipal: 2 });
  const a1 = limiter.tryAcquire("a")!;
  const a2 = limiter.tryAcquire("a")!;
  expect(limiter.tryAcquire("a")).toBeUndefined();
  const b1 = limiter.tryAcquire("b")!;
  expect(limiter.inFlight()).toEqual({ total: 3, principals: 2 });
  expect(limiter.tryAcquire("c")).toBeUndefined();
  a1();
  a1();
  expect(limiter.inFlight()).toEqual({ total: 2, principals: 2 });
  expect(limiter.tryAcquire("a")).toBeTypeOf("function");
  expect(limiter.tryAcquire("c")).toBeUndefined();
  a2();
  b1();
  expect(limiter.inFlight()).toEqual({ total: 1, principals: 1 });
});

test("04 验收 5: 在途上限默认全局 6、每主体 3，只收 1 到 64 的整数且每主体不超过全局", () => {
  expect(checkInFlightLimits()).toEqual({ global: 6, perPrincipal: 3 });
  expect([DEFAULT_CALLS_IN_FLIGHT, DEFAULT_CALLS_PER_PRINCIPAL]).toEqual([6, 3]);
  expect(checkInFlightLimits({ global: 2 })).toEqual({ global: 2, perPrincipal: 2 });
  expect(checkInFlightLimits({ global: 64, perPrincipal: 64 })).toEqual({
    global: 64,
    perPrincipal: 64,
  });
  for (const bad of [
    { global: 0 },
    { global: 65 },
    { global: 1.5 },
    { global: Number.NaN },
    { perPrincipal: 0 },
    { global: 4, perPrincipal: 5 },
    { perPrincipal: 2.5 },
  ]) {
    expect(() => checkInFlightLimits(bad), JSON.stringify(bad)).toThrow(TypeError);
    expect(() => setup("bad-limits", { inFlight: bad }), JSON.stringify(bad)).toThrow(TypeError);
  }
});

test("04 验收 5: 超出在途上限的调用不碰连接器、不占幂等键，返回等锁超时并记一条 ERROR 审计；名额随调用结束归还", async () => {
  const s = setup("in-flight-busy", { inFlight: { global: 2, perPrincipal: 1 } });
  const gate = deferred();
  const execute = s.connector.execute;
  s.connector.execute = vi.fn<Connector["execute"]>(async (c, p, tx) => {
    if (c.args.value === "held") await gate.promise;
    return execute(c, p, tx);
  });
  const held = s.write(s.who("alice"), "held");
  await vi.waitFor(() => expect(s.connector.execute).toHaveBeenCalledTimes(1));
  // The same principal is at its limit, another principal still gets the second global slot.
  const samePrincipal = s.write(s.who("alice"), "same-principal");
  const other = s.write(s.who("bob"), "other");
  const overGlobal = s.write(s.who("carol"), "over-global");
  gate.resolve();
  expect((await held).kind).toBe("ok");
  expect(await samePrincipal).toEqual(busy);
  expect((await other).kind).toBe("ok");
  expect(await overGlobal).toEqual(busy);
  expect(s.connector.execute).toHaveBeenCalledTimes(2);
  expect(s.connector.preimage).toHaveBeenCalledTimes(4);
  expect(await keys("in-flight-busy")).toEqual(["held", "other"]);
  const refused = (await events("in-flight-busy")).filter((e) => e.reason === "in_flight_limit");
  expect(refused.map((e) => [e.user_id, e.decision, e.error_category, e.effect])).toEqual([
    ["alice", "ERROR", "lock_timeout", "write"],
    ["carol", "ERROR", "lock_timeout", "write"],
  ]);
  expect(refused.some((e) => "sqlstate" in e)).toBe(false);
  // Every slot is back: both principals can call again.
  expect((await s.write(s.who("alice"), "after-alice")).kind).toBe("ok");
  expect((await s.write(s.who("carol"), "after-carol")).kind).toBe("ok");
});

test("04 验收 5: 抛错、等锁超时、回滚、冲突、拒绝和审计失败之后名额都归还", async () => {
  // One slot in all: if any path kept it, the next call would come back busy.
  const s = setup("in-flight-release", { inFlight: { global: 1, perPrincipal: 1 } });
  const alice = s.who("alice");
  const execute = s.connector.execute;
  s.connector.execute = vi.fn<Connector["execute"]>(async (c, p, tx) => {
    if (c.args.value === "throws") throw new Error("synthetic connector failure");
    if (c.args.value === "lock-timeout")
      throw Object.assign(new Error("synthetic"), { code: "55P03" });
    if (c.args.value === "rollback") await tx.query("COMMIT", []);
    return execute(c, p, tx);
  });
  const failed = { kind: "error", message: "执行失败", traceId: "synthetic-trace" };
  expect(await s.write(alice, "throws")).toEqual(failed);
  expect(await s.write(alice, "lock-timeout")).toEqual(busy);
  expect(await s.write(alice, "rollback")).toEqual(failed);
  expect((await s.write(alice, "first")).kind).toBe("ok");
  expect((await s.write(alice, "first")).kind).toBe("replayed");
  await expect(
    s.app.invoke(s.connector, alice, call("write", "first", { value: "changed" })),
  ).rejects.toBeInstanceOf(IdempotencyConflictError);
  expect(
    await s.app.invoke(s.connector, { ...alice, role: "readOnly" }, call("write", "denied")),
  ).toMatchObject({ kind: "refusal", reason: "tool_not_allowed" });
  expect((await s.app.invoke(s.connector, alice, call("read"))).kind).toBe("ok");
  expect((await s.write(alice, "last")).kind).toBe("ok");
  const decisions = (await events("in-flight-release")).map((e) => [e.decision, e.reason]);
  expect(decisions.filter(([, reason]) => reason === "in_flight_limit")).toEqual([]);
});
