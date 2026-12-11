import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { z } from "zod";
import { createGovernance } from "../../packages/core/src/governance.js";
import { loadRbacConfig } from "../../packages/core/src/rbac.js";
import { withTenantTx } from "../../packages/core/src/tenant-tx.js";
import type { ApprovalSync, Connector, ToolSpec } from "../../packages/core/src/types.js";
import { createTestDatabase } from "../../packages/core/test/pglite.js";
import { now, principal, signer } from "./approvals-fixture.js";
import { businessDdl } from "./governance-fixture.js";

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

const RULE = { field: "owner", equals: "$self.userId" };
const ME = "initiator";
const denied = { kind: "refusal", reason: "row_denied", rule: "owner==$self.userId" };

interface Options {
  /** Row rules on the caller's role; on by default. */
  rows?: boolean;
  /** Whether `write` needs approval. */
  approval?: boolean;
  /** When present, the connector has a `preimage` that returns this. */
  preimage?: unknown;
}

/**
 * A connector without `preimage` (unless asked) whose `write` adds a business row and an outbox
 * message in the call's transaction, then returns `data` as its result. Each tenant is its own
 * test, so the tables are counted per tenant.
 */
function setup(tenant: string, data: unknown, options: Options = {}) {
  const connector: Connector = {
    system: "t",
    tools: () =>
      ["read", "write"].map((name): ToolSpec => ({
        name,
        effect: name === "read" ? "read" : "write",
        description: name,
        input: z.object({}),
        output: z.unknown(),
      })),
    async execute(call, p, tx) {
      if (call.tool === "read") return { data };
      await tx.query("INSERT INTO public.gov_test_business (tenant_id, value) VALUES ($1, $2)", [
        p.tenantId,
        String(call.idempotencyKey),
      ]);
      await tx.enqueue({ system: "t", operation: "w", payload: {} });
      return { data };
    },
    async deliver() {
      return { kind: "delivered", response: null };
    },
  };
  if ("preimage" in options) connector.preimage = vi.fn(async () => options.preimage);
  const sync = {
    onPending: vi.fn<ApprovalSync["onPending"]>(() => []),
    onDecided: vi.fn<ApprovalSync["onDecided"]>(() => []),
  };
  const rbac = loadRbacConfig({
    roles: {
      member: {
        tools: "*",
        ...(options.rows === false ? {} : { rows: [RULE] }),
        ...(options.approval ? { approval: ["write"] } : {}),
      },
    },
  });
  const app = createGovernance({
    pool: db.pool,
    systems: [{ connector, rbac }],
    signer,
    approvalBaseUrl: "/approvals",
    approvalSync: sync,
    now: () => now,
  });
  const p = principal(tenant);
  const invoke = (tool: string, key: string) =>
    app.invoke(connector, p, { tool, args: {}, idempotencyKey: key, traceId: "trace" });
  const select = (sql: string) =>
    withTenantTx(db.pool, tenant, async (client) => (await client.query(sql)).rows);
  const state = async () => ({
    business: (
      await db.pool.query(
        "SELECT count(*)::int AS n FROM public.gov_test_business WHERE tenant_id = $1",
        [tenant],
      )
    ).rows[0].n as number,
    outbox: (await select("SELECT count(*)::int AS n FROM mortise.outbox"))[0].n as number,
    idempotency: (await select("SELECT count(*)::int AS n FROM mortise.idempotency_records"))[0]
      .n as number,
    approvals: (await select("SELECT count(*)::int AS n FROM mortise.approvals"))[0].n as number,
  });
  const lastAudit = async () => {
    const audits = await select("SELECT event FROM mortise.audit_records ORDER BY seq");
    return audits.at(-1)?.event as { decision: string; reason?: string } | undefined;
  };
  return { invoke, state, lastAudit, sync, connector };
}

/** 验收 1 写明的全部后果：拒绝、三张表都没留下东西、审计最后一条是 DENY。 */
async function expectRolledBackDenial(s: ReturnType<typeof setup>, key: string) {
  expect(await s.invoke("write", key)).toEqual(denied);
  expect(await s.state()).toMatchObject({ business: 0, outbox: 0, idempotency: 0 });
  expect(await s.lastAudit()).toMatchObject({ decision: "DENY", reason: "row_denied" });
}

test("write-row-check 验收 1: 复现 没前像的写返回列表时必须整笔拒绝", async () => {
  await expectRolledBackDenial(setup("wrc-1", [{ owner: "someone-else" }]), "k1");
});

test("write-row-check 验收 1: 前像返回 undefined 也算没核过，列表和比不上的对象都整笔拒绝", async () => {
  await expectRolledBackDenial(
    setup("wrc-1u-list", [{ owner: "someone-else" }], { preimage: undefined }),
    "k1u-list",
  );
  await expectRolledBackDenial(
    setup("wrc-1u-object", { owner: "someone-else" }, { preimage: undefined }),
    "k1u-object",
  );
});

test("write-row-check 验收 2: 没前像的写返回全匹配列表或空列表也拒绝", async () => {
  await expectRolledBackDenial(setup("wrc-2a", [{ owner: ME }]), "k2a");
  await expectRolledBackDenial(setup("wrc-2b", []), "k2b");
});

test("write-row-check 验收 3: 没前像的写返回不匹配的对象或 null 整笔回滚", async () => {
  await expectRolledBackDenial(setup("wrc-3a", { owner: "someone-else" }), "k3a");
  await expectRolledBackDenial(setup("wrc-3b", null), "k3b");
});

test("write-row-check 验收 4: 没前像的写返回匹配的对象照常提交", async () => {
  const s = setup("wrc-4", { owner: ME, value: "v" });
  const result = await s.invoke("write", "k4");
  expect(result).toMatchObject({ kind: "ok" });
  if (result.kind !== "ok") throw new Error("expected ok");
  expect(result.data).toEqual({ owner: ME, value: "v" });
  expect(await s.state()).toMatchObject({ business: 1, outbox: 1 });
});

test("write-row-check 验收 5: 无行规则或前像已核过时列表结果照常", async () => {
  const list = [{ owner: "someone-else" }];
  const noRules = setup("wrc-5a", list, { rows: false });
  expect(await noRules.invoke("write", "k5a")).toMatchObject({ kind: "ok", data: list });
  expect(await noRules.state()).toMatchObject({ business: 1 });

  const verified = setup("wrc-5b", list, { preimage: { owner: ME } });
  expect(await verified.invoke("write", "k5b")).toMatchObject({ kind: "ok", data: list });
  expect(await verified.state()).toMatchObject({ business: 1 });
});

test("write-row-check 验收 9: 读工具的行过滤不变", async () => {
  const list = setup("wrc-9a", [{ owner: ME }, { owner: "someone-else" }]);
  expect(await list.invoke("read", "r9a")).toMatchObject({ kind: "ok", data: [{ owner: ME }] });

  const none = setup("wrc-9b", [{ owner: "someone-else" }]);
  expect(await none.invoke("read", "r9b")).toMatchObject({ kind: "ok", data: [] });

  const object = setup("wrc-9c", { owner: "someone-else" });
  expect(await object.invoke("read", "r9c")).toEqual(denied);

  const empty = setup("wrc-9d", null);
  expect(await empty.invoke("read", "r9d")).toEqual(denied);
});

test.each([
  ["null", null],
  ["比不上的对象", { owner: "someone-else" }],
  ["含比不上行的列表", [{ owner: ME }, { owner: "someone-else" }]],
  ["空列表", []],
])("write-row-check 规矩 2: 前像是%s时审批前就拒，不开审批单", async (label, image) => {
  for (const approval of [true, false]) {
    const s = setup(`wrc-r2-${label}-${approval}`, { owner: ME }, { approval, preimage: image });
    expect(await s.invoke("write", "k")).toEqual(denied);
    expect(await s.state()).toEqual({ business: 0, outbox: 0, idempotency: 0, approvals: 0 });
    expect(s.sync.onPending).not.toHaveBeenCalled();
  }
});

test("write-row-check 规矩 4: 没有行规则时写结果原样放行，前像 null 照样拒", async () => {
  for (const [i, data] of [
    null,
    { owner: "someone-else" },
    [{ owner: "someone-else" }],
  ].entries()) {
    const s = setup(`wrc-r4-${i}`, data, { rows: false });
    expect(await s.invoke("write", "k")).toMatchObject({ kind: "ok", data });
    expect(await s.state()).toMatchObject({ business: 1, outbox: 1 });
  }
  const missing = setup("wrc-r4-null", { owner: ME }, { rows: false, preimage: null });
  expect(await missing.invoke("write", "k")).toEqual({
    kind: "refusal",
    reason: "row_denied",
    rule: "",
  });
  expect(await missing.state()).toMatchObject({ business: 0, outbox: 0 });
});
