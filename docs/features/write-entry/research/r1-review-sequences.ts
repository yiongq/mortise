// 挑刺评审用：拿真的核心（PGlite 内存库）把防重值 × 审批单 × 重放的先后顺序走一遍，
// 再在内存里核对两处入口层的事实（读工具带多余键、TOOL_RESULT_SCHEMA 和 OpenAPI 的关系）。
// 防重值按 spec 的设计经 invoke 的 idempotencyKey 传入，状态查询按 spec「接口」第 3 节的投影从 getApproval 算。
// 跑法（仓库根目录）：node --import tsx docs/features/write-entry/research/r1-review-sequences.ts
// 不连外网，不读环境变量和密钥，不写文件；数据库在内存里，跑完即丢。
import { createHash, generateKeyPairSync } from "node:crypto";
import { z } from "zod";
import { createGovernance } from "../../../../packages/core/src/governance.js";
import type { ApprovalView } from "../../../../packages/core/src/approvals.js";
import { IdempotencyConflictError } from "../../../../packages/core/src/idempotency.js";
import { loadRbacConfig } from "../../../../packages/core/src/rbac.js";
import { withTenantTx } from "../../../../packages/core/src/tenant-tx.js";
import type { Connector, Principal, ToolResult } from "../../../../packages/core/src/types.js";
import { createTestDatabase } from "../../../../packages/core/test/pglite.js";
import { compileToolRegistry } from "../../../../packages/server/src/http.js";
import { buildOpenApi } from "../../../../packages/server/src/openapi.js";
import { TOOL_RESULT_SCHEMA } from "../../../../packages/server/src/tool-results.js";

let failures = 0;
function check(label: string, actual: unknown, expected: unknown) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) failures++;
  console.log(
    `  ${ok ? "符合" : "不符"}  ${label}：${JSON.stringify(actual)}${ok ? "" : `（期望 ${JSON.stringify(expected)}）`}`,
  );
}
function note(label: string, value: unknown) {
  console.log(`  记录  ${label}：${JSON.stringify(value)}`);
}

const executed: Array<Record<string, unknown>> = [];
const W = {
  name: "w",
  description: "写一条",
  effect: "write" as const,
  input: z.strictObject({ note: z.string() }),
  output: z.unknown(),
};
const R = {
  name: "r",
  description: "查一下",
  effect: "read" as const,
  input: z.strictObject({ q: z.string().optional() }),
  output: z.unknown(),
};
const connector: Connector = {
  system: "crm",
  tools: () => [W, R],
  execute: async (call) => {
    executed.push(call.args);
    return { data: { note: call.args.note ?? null } };
  },
};
const rbac = loadRbacConfig({
  roles: {
    requester: { tools: ["w"], approval: ["w"] },
    reviewer: { tools: [], approver: true },
    stranger: { tools: [] },
    direct: { tools: ["w"] },
  },
});
const who = (tenantId: string, userId: string, role: string): Principal => ({
  tenantId,
  userId,
  role,
  via: "review",
});
const requester = who("t1", "u-req", "requester");
const reviewer = who("t1", "u-rev", "reviewer");
const stranger = who("t1", "u-str", "stranger");
const outsider = who("t2", "u-out", "requester");
const direct = who("t1", "u-dir", "direct");

const HOUR = 3_600_000;
let clock = Date.parse("2026-12-05T00:00:00.000Z");
const db = await createTestDatabase();
const app = createGovernance({
  pool: db.pool,
  systems: [{ connector, rbac }],
  signer: { keyId: "review", privateKey: generateKeyPairSync("ed25519").privateKey },
  approvalBaseUrl: "/approvals",
  now: () => new Date(clock),
});

async function call(p: Principal, args: Record<string, unknown>, key?: string): Promise<unknown> {
  try {
    const result: ToolResult = await app.invoke(connector, p, {
      tool: "w",
      args,
      traceId: "review-trace",
      ...(key === undefined ? {} : { idempotencyKey: key }),
    });
    return result;
  } catch (error) {
    return error instanceof IdempotencyConflictError ? { thrown: "IdempotencyConflictError" } : { thrown: String(error) };
  }
}
const kind = (r: unknown) => (r as { kind?: string; thrown?: string }).kind ?? (r as { thrown: string }).thrown;
const approvalId = (r: unknown) => (r as { approvalId?: string }).approvalId;
// spec「接口」第 3 节第 3、4 步的投影。
async function status(p: Principal, id: string) {
  const view: ApprovalView | null = await app.getApproval(p, id);
  if (!view) return { status: "not_found" };
  return {
    status: view.status,
    tool: view.tool,
    expiresAt: view.expiresAt,
    ...(view.decidedAt === undefined ? {} : { decidedAt: view.decidedAt }),
    consumed: view.consumedAt !== undefined,
  };
}
async function snapshot() {
  const out: Record<string, unknown> = {};
  for (const tenant of ["t1", "t2"])
    for (const table of ["approvals", "idempotency_records", "outbox", "audit_records"])
      out[`${tenant}.${table}`] = await withTenantTx(
        db.pool,
        tenant,
        async (client) =>
          (await client.query(`SELECT count(*)::int AS n, md5(coalesce(string_agg(t::text, '|' ORDER BY t::text), '')) AS h FROM biz.${table} t`)).rows[0],
        { readOnly: true },
      );
  return out;
}
async function keyRecords(caller: string) {
  return withTenantTx(
    db.pool,
    "t1",
    async (client) =>
      (await client.query("SELECT key FROM biz.idempotency_records WHERE caller_id = $1 ORDER BY key", [caller])).rows.map(
        (row) => row.key as string,
      ),
    { readOnly: true },
  );
}
async function auditEvents() {
  return withTenantTx(
    db.pool,
    "t1",
    async (client) => (await client.query("SELECT event FROM biz.audit_records ORDER BY seq")).rows.map((row) => row.event as Record<string, unknown>),
    { readOnly: true },
  );
}

try {
  console.log("S13 · 验收 13 的每一步");
  const p1 = await call(requester, { note: "a" }, "k-1");
  check("requester 调 W {a, k-1}", kind(p1), "pending");
  check("execute 次数", executed.length, 0);
  check("待批时防重记录被占了吗（requester 的防重记录）", await keyRecords("u-req"), []);
  const id1 = approvalId(p1)!;
  const pendingView = await status(requester, id1);
  check("requester 查状态", [pendingView.status, (pendingView as { consumed?: boolean }).consumed], ["pending", false]);
  check("reviewer 查状态和 requester 一样", await status(reviewer, id1), pendingView);
  for (const [label, p, id] of [
    ["stranger", stranger, id1],
    ["outsider（别的租户）", outsider, id1],
    ["不存在的 UUID", requester, "01900000-0000-7000-8000-000000000000"],
    ["not-a-uuid", requester, "not-a-uuid"],
  ] as const)
    check(`${label} 查`, await status(p, id), { status: "not_found" });
  const before = await snapshot();
  for (let i = 0; i < 5; i++) await status(requester, id1);
  check("连查 5 次后四张表行数和内容都没变", JSON.stringify(await snapshot()) === JSON.stringify(before), true);
  check("reviewer 批准", (await app.decide(reviewer, id1, "approved")).kind, "decided");
  const approvedView = await status(requester, id1);
  check("批准后 requester 查状态", [approvedView.status, (approvedView as { consumed?: boolean }).consumed], ["approved", false]);
  check("requester 再调 W {a, k-1}", kind(await call(requester, { note: "a" }, "k-1")), "ok");
  check("execute 次数和收到的参数", executed, [{ note: "a" }]);
  const consumedView = await status(requester, id1);
  check("执行后查状态", [consumedView.status, (consumedView as { consumed?: boolean }).consumed], ["approved", true]);
  check("第三次调 W {a, k-1}", kind(await call(requester, { note: "a" }, "k-1")), "replayed");
  check("execute 次数", executed.length, 1);
  check("{b, k-1}", kind(await call(requester, { note: "b" }, "k-1")), "IdempotencyConflictError");
  const events = await auditEvents();
  check(
    "审计事件里有没有 args 这个字段（验收 13 最后一步要查它里面的键）",
    events.some((event) => Object.hasOwn(event, "args")),
    false,
  );
  note("审计事件里出现过的字段", [...new Set(events.flatMap((event) => Object.keys(event)))].sort());
  const sha = (value: string) => createHash("sha256").update(value).digest("hex");
  check(
    "带 k-1 的那几条审计事件的 idempotency_key_hash 是不是 sha256(\"k-1\")",
    events.filter((event) => event.user_id === "u-req" && event.idempotency_key_hash === sha("k-1")).map((event) => event.decision),
    ["PENDING", "ALLOW", "REPLAYED", "CONFLICT"],
  );

  console.log("S14 · 验收 14 的每一步");
  executed.length = 0;
  const a = await call(requester, { note: "a14" }, "k-1b");
  const b = await call(requester, { note: "a14" }, "k-2b");
  check("k-1、k-2 两次都 pending 且 approvalId 相同", [kind(a), kind(b), approvalId(a) === approvalId(b)], ["pending", "pending", true]);
  await app.decide(reviewer, approvalId(a)!, "approved");
  check("批准后 k-1 再调", kind(await call(requester, { note: "a14" }, "k-1b")), "ok");
  const b2 = await call(requester, { note: "a14" }, "k-2b");
  check("k-2 再调：pending 且是新单", [kind(b2), approvalId(b2) !== approvalId(a)], ["pending", true]);
  check("execute 一共一次", executed.length, 1);
  const directKinds = [];
  for (const key of ["k-3", "k-4", undefined, undefined]) directKinds.push(kind(await call(direct, { note: "c" }, key)));
  check("不要审批的角色：k-3、k-4、不带、不带", directKinds, ["ok", "ok", "ok", "replayed"]);
  check("execute 多了三次（一共 4）", executed.length, 4);

  console.log("S-pend · 待批期间同一个防重值换了内容");
  executed.length = 0;
  const x = await call(requester, { note: "x" }, "k-5");
  const y = await call(requester, { note: "y" }, "k-5");
  check("{x, k-5} 待批中再提 {y, k-5}：被拒了吗", [kind(x), kind(y)], ["pending", "pending"]);
  await app.decide(reviewer, approvalId(x)!, "approved");
  await app.decide(reviewer, approvalId(y)!, "approved");
  check("两单都批准后 {x, k-5}", kind(await call(requester, { note: "x" }, "k-5")), "ok");
  check("{y, k-5}", kind(await call(requester, { note: "y" }, "k-5")), "IdempotencyConflictError");
  check("y 那张单之后查状态（工具说明说这时「用原来的参数和原来的 idempotency_key 再调一次才会执行」）", await status(requester, approvalId(y)!).then((s) => [s.status, (s as { consumed?: boolean }).consumed]), ["approved", false]);

  console.log("S-race · 批准后两个防重值同时抢一张审批单（单连接池，事务级交错）");
  executed.length = 0;
  const r1 = await call(requester, { note: "race" }, "k-6");
  const r2 = await call(requester, { note: "race" }, "k-7");
  check("同一张待批单", approvalId(r1) === approvalId(r2), true);
  await app.decide(reviewer, approvalId(r1)!, "approved");
  const raced = await Promise.all([call(requester, { note: "race" }, "k-6"), call(requester, { note: "race" }, "k-7")]);
  check("两个同时再调的结果（排序后）", raced.map(kind).sort(), ["ok", "pending"]);
  check("execute 次数", executed.length, 1);
  check("输的一方的防重记录没留下（只占了赢的那个）", (await keyRecords("u-req")).filter((k) => k === "k-6" || k === "k-7").length, 1);

  console.log("S-submit · 同参数不同防重值同时提交");
  const s = await Promise.all([call(requester, { note: "same" }, "k-8"), call(requester, { note: "same" }, "k-9")]);
  check("两个都 pending、同一张单", [s.map(kind), approvalId(s[0]) === approvalId(s[1])], [["pending", "pending"], true]);

  console.log("S-mixed · 一次带防重值、一次不带（要审批的角色）");
  executed.length = 0;
  const m1 = await call(requester, { note: "mix" }, "k-10");
  const m2 = await call(requester, { note: "mix" });
  check("共用一张待批单", approvalId(m1) === approvalId(m2), true);
  await app.decide(reviewer, approvalId(m1)!, "approved");
  check("不带的先来", kind(await call(requester, { note: "mix" })), "ok");
  check("带 k-10 的后来", kind(await call(requester, { note: "mix" }, "k-10")), "pending");
  check("execute 次数", executed.length, 1);

  console.log("S-ttl · 防重记录 24 小时过期前后（不要审批的角色）");
  executed.length = 0;
  check("{e, k-11}", kind(await call(direct, { note: "e" }, "k-11")), "ok");
  clock += 24 * HOUR - 1;
  check("差 1 毫秒到 24 小时时同样重试", kind(await call(direct, { note: "e" }, "k-11")), "replayed");
  clock += 1;
  check("正好 24 小时时同样重试", kind(await call(direct, { note: "e" }, "k-11")), "ok");
  check("execute 次数（spec 一页里『同一次请求重试时填同一个值，不会重复执行』没写 24 小时）", executed.length, 2);
  clock += 24 * HOUR;
  check("再过 24 小时，同一个防重值换内容 {f, k-11}：不再算冲突", kind(await call(direct, { note: "f" }, "k-11")), "ok");
  check("要审批的角色：{a, k-1} 过了 24 小时再重试", kind(await call(requester, { note: "a" }, "k-1")), "pending");

  console.log("S-expire · 审批单过期、被拒之后再调");
  executed.length = 0;
  const e1 = await call(requester, { note: "exp" }, "k-12");
  clock += 24 * HOUR;
  check("待批单过了 24 小时查状态", (await status(requester, approvalId(e1)!)).status, "expired");
  const e2 = await call(requester, { note: "exp" }, "k-12");
  check("再调：新的待批单", [kind(e2), approvalId(e2) !== approvalId(e1)], ["pending", true]);
  const ap = await call(requester, { note: "late" }, "k-13");
  await app.decide(reviewer, approvalId(ap)!, "approved");
  clock += 24 * HOUR + 1;
  const lateView = await status(requester, approvalId(ap)!);
  check("批准了但过了到期时间还没用：查状态", [lateView.status, (lateView as { consumed?: boolean }).consumed], ["approved", false]);
  note("这张单的 expiresAt 和当前时间", [lateView.expiresAt, new Date(clock).toISOString()]);
  const late = await call(requester, { note: "late" }, "k-13");
  check("照工具说明用原参数、原防重值再调", kind(late), "pending");
  check("execute 次数", executed.length, 0);
  const d1 = await call(requester, { note: "deny" }, "k-14");
  await app.decide(reviewer, approvalId(d1)!, "denied");
  check("被拒后查状态", await status(requester, approvalId(d1)!).then((v) => [v.status, (v as { consumed?: boolean }).consumed]), ["denied", false]);
  check("被拒后再调", kind(await call(requester, { note: "deny" }, "k-14")), "refusal");
  check("再查状态", await status(requester, approvalId(d1)!).then((v) => [v.status, (v as { consumed?: boolean }).consumed]), ["denied", true]);
  const d3 = await call(requester, { note: "deny" }, "k-14");
  check("第三次调：又开一张新的待批单", [kind(d3), approvalId(d3) !== approvalId(d1)], ["pending", true]);

  console.log("入口层 · 读工具带多余的键、TOOL_RESULT_SCHEMA 和 OpenAPI");
  const registry = compileToolRegistry([connector]);
  const rejects = (name: string, value: unknown) => {
    try {
      registry.get(name)!.compiled.parse(value);
      return false;
    } catch {
      return true;
    }
  };
  check("R 带 idempotency_key 现在被拒", rejects("r", { q: "x", idempotency_key: "k-1" }), true);
  check("W 带 idempotency_key 现在被拒（HTTP 请求体走的就是它）", rejects("w", { note: "a", idempotency_key: "k-1" }), true);
  const integration = { id: "i", credentialSha256: "0".repeat(64), tenantIds: ["t1"], tools: ["w", "r"], issuers: [] };
  const docs = () =>
    (["3.1", "3.0"] as const).map((dialect) => buildOpenApi(dialect, registry, integration as never, "http://127.0.0.1/approvals"));
  const beforeDocs = JSON.stringify(docs());
  const errorBranch = (TOOL_RESULT_SCHEMA.oneOf as Array<{ properties: Record<string, unknown> }>)[4]!;
  const original = errorBranch.properties;
  errorBranch.properties = { ...original, code: { const: "idempotency_conflict" } };
  const changed = docs();
  errorBranch.properties = original;
  check("照「接口」第 2 节给 TOOL_RESULT_SCHEMA 的 error 加可选 code 后，两份 OpenAPI 文档还和原来一样吗", JSON.stringify(changed) === beforeDocs, false);
  note(
    "改后 3.1 文档里 ToolResultError 的属性",
    Object.keys((changed[0] as { components: { schemas: Record<string, { properties: object }> } }).components.schemas.ToolResultError!.properties),
  );
} finally {
  await db.close();
}
console.log(failures === 0 ? "全部符合" : `不符 ${failures} 处`);
