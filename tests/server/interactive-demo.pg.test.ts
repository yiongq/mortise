// 真应用、治理和 Postgres；授权端沿用 oidc-fixture.ts 的签名 ID 令牌与一次性授权码。
// 只在 invoke 边界模拟请求未送达、返回丢失或时间推进，按进入调用的次数统计重提。
import { readFileSync } from "node:fs";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { createAdminPool, installForTest, Pool } from "../../packages/core/test/postgres.js";
import { createHttpApp } from "../../packages/server/src/http.js";
import { actorUserId } from "../../packages/server/src/identity.js";
import { createWebAuth } from "../../packages/server/src/web-auth.js";
import { ISSUER, ORG_B, SUB_A, SUB_B } from "./oauth-fixture.js";
import { companyWebFixture, formFields, origin } from "./web-route-fixture.js";

const tenantId = "tenant-casdoor-a";
const reviewer = {
  tenantId,
  via: "casdoor-mcp",
  role: "reviewer",
  userId: actorUserId(ISSUER, SUB_A),
};
const requester = {
  tenantId,
  via: "interactive-demo",
  role: "requester",
  userId: "interactive-requester",
};
const pump = { id: "WO-1001", value: "检查 3 号线真空泵" };
const filter = { id: "WO-1002", value: "更换 2 号线过滤器" };
const unavailable = "暂时无法核实，请刷新";
const startTime = new Date("2026-12-16T08:09:10.123Z");
const expiry = new Date(startTime.getTime() + 60_000);
let installed: Awaited<ReturnType<typeof installForTest>>;
let pool: Pool;
let admin: Pool;
let f: Awaited<ReturnType<typeof companyWebFixture>>;
let cookie: string;
let app: ReturnType<typeof createHttpApp>;

beforeAll(async () => {
  installed = await installForTest();
  admin = createAdminPool();
  await admin.query(
    readFileSync(new URL("../../packages/server/demo/install.sql", import.meta.url), "utf8"),
  );
  pool = new Pool({ ...installed.configs.mortise_app, max: 6, statement_timeout: 2_000 });
  f = await companyWebFixture(pool, 60_000);
  f.setTime(startTime);
  cookie = (await f.companyLogin(SUB_A)).cookie;
});

beforeEach(async () => {
  f.setTime(startTime);
  await admin.query(`TRUNCATE demo.records, mortise.approvals, mortise.idempotency_records,
    mortise.outbox, mortise.outbox_attempts, mortise.audit_records, mortise.audit_heads, mortise.audit_anchors`);
});
afterEach(() => vi.restoreAllMocks());
afterAll(async () => {
  await f?.close();
  await pool?.end();
  if (admin) {
    await admin.query("DROP SCHEMA IF EXISTS demo CASCADE");
    await admin.end();
  }
  await installed?.cleanup();
});

async function start() {
  const { startInteractiveDemo } = await import(
    new URL("../../packages/server/src/interactive-demo.ts", import.meta.url).href
  );
  return startInteractiveDemo({
    pool,
    governance: f.governance,
    connector: f.connectors[0],
    reviewerId: reviewer.userId,
    now: f.web.now,
  });
}

async function round() {
  const original = f.governance.invoke.bind(f.governance);
  const invoke = vi.spyOn(f.governance, "invoke");
  const web = { ...f.web, interactiveDemo: await start() };
  app = createHttpApp({ ...f, web });
  const { rows } = await admin.query<{ id: string }>(
    "SELECT id FROM mortise.approvals ORDER BY args->>'id'",
  );
  expect(rows).toHaveLength(2);
  expect(invoke).toHaveBeenCalledTimes(2);
  return { first: rows[0].id, second: rows[1].id, original, invoke };
}

function request(path: string, session = cookie, fields?: Record<string, string>, source = origin) {
  return app.request(origin + path, {
    headers: {
      host: new URL(origin).host,
      cookie: session,
      origin: source,
      "content-type": "application/x-www-form-urlencoded",
    },
    ...(fields ? { method: "POST", body: new URLSearchParams(fields) } : {}),
  });
}
async function page(id?: string, session = cookie) {
  const response = await request(id ? `/approvals/${id}` : "/approvals", session);
  expect(response.status).toBe(200);
  return response.text();
}
function form(html: string, id: string, decision: string) {
  return formFields(html, `/approvals/${id}/decision`, decision);
}
async function submit(id: string, fields: Record<string, string>, session = cookie) {
  const res = await request(`/approvals/${id}/decision`, session, fields);
  expect(res.status).toBe(303);
  expect(res.headers.get("location")).toBe(`/approvals/${id}`);
}
async function decide(id: string, decision = "approved", session = cookie) {
  await submit(id, form(await page(id, session), id, decision), session);
  return page(id, session);
}

async function records() {
  return (await admin.query("SELECT tenant_id, owner, id, value FROM demo.records ORDER BY id"))
    .rows;
}
async function status(id: string) {
  return (await admin.query("SELECT status FROM mortise.approvals WHERE id=$1", [id])).rows[0]
    .status;
}

function noRetry(html: string) {
  expect(html).not.toMatch(/重试|批准后不会自动执行|投递结果另查|失败写回列表/);
}

test("interactive-demo 验收 3: 批准后只写原发起人的一行", async () => {
  const { first, second, invoke } = await round();
  expect(await records()).toEqual([]);
  const pending = await page(second);
  expect(pending).toContain("等待审批，未写入");
  expect(pending).toContain("发起申请");
  expect(pending).toContain("自动再提交");
  noRetry(pending);
  const html = await decide(second);
  noRetry(html);
  expect(html).not.toContain(`action="/approvals/${second}/decision"`);
  const result = html.split("写入结果").at(-1)!;
  for (const text of ["已写入", filter.id, filter.value]) expect(result).toContain(text);
  expect(result).not.toContain(pump.value);
  expect(await records()).toEqual([{ tenant_id: tenantId, owner: requester.userId, ...filter }]);
  expect(await status(first)).toBe("pending");
  expect(invoke).toHaveBeenCalledTimes(3);
  const calls = invoke.mock.calls.map(([connector, p, call]) => {
    expect(connector).toBe(f.connectors[0]);
    expect(p).toEqual(requester);
    expect(call.tool).toBe("demo_write");
    expect(call.idempotencyKey).toBeTruthy();
    expect(call.traceId).toBeTruthy();
    return call;
  });
  expect(calls.map((c) => c.args)).toEqual([pump, filter, filter]);
  expect(calls[0].idempotencyKey).not.toBe(calls[1].idempotencyKey);
  expect(calls[2].idempotencyKey).toBe(calls[1].idempotencyKey);
  expect(new Set(calls.map((c) => c.traceId)).size).toBe(3);
});

test("interactive-demo 验收 4: 拒绝不再调用也不写入", async () => {
  const { first, invoke } = await round();
  const html = await decide(first, "denied");
  expect(html).toContain("已拒绝，未写入");
  expect(html).not.toContain("写入成功");
  noRetry(html);
  expect(html).not.toContain(`action="/approvals/${first}/decision"`);
  expect(await status(first)).toBe("denied");
  expect(await records()).toEqual([]);
  expect(invoke).toHaveBeenCalledTimes(2);
});

test("interactive-demo 验收 5: 一批一拒回看逐单真实审计", async () => {
  const { first, second, invoke } = await round();
  // 让后续序号跨过 9，且给同一单加一条不属于摘要的事件。
  await admin.query(`UPDATE mortise.audit_heads SET seq=9`);
  await admin.query(`INSERT INTO mortise.audit_records
    SELECT tenant_id, 8, prev_hash, hash, key_id, sig, event || '{"decision":"ERROR","ts":"other-event"}'::jsonb
    FROM mortise.audit_records WHERE seq=1`);
  f.setTime(new Date("2026-12-16T08:09:23.456Z"));
  await decide(second, "denied");
  await decide(first);
  const list = await page();
  expect(list).toContain("现在没有等你审批的单");
  const section = list.split("本轮演示").at(-1)!;
  expect(list).toContain("本轮演示");
  for (const text of [
    pump.id,
    filter.id,
    "已批准",
    "已拒绝",
    `href="/approvals/${first}"`,
    `href="/approvals/${second}"`,
  ])
    expect(section).toContain(text);
  expect(section.indexOf(pump.id)).toBeLessThan(section.indexOf(filter.id));
  for (const [id, other, actions] of [
    [first, second, ["发起申请", "批准", "写入成功"]],
    [second, first, ["发起申请", "拒绝"]],
  ] as const) {
    const html = await page(id);
    expect(html).toContain("审计摘要");
    const summary = html.split("审计摘要").at(-1)!;
    const { rows } = await admin.query(
      `SELECT seq,event->>'ts' AS ts, sig, hash FROM mortise.audit_records
      WHERE event->>'approval_id'=$1 AND event->>'decision'<>'ERROR' ORDER BY seq`,
      [id],
    );
    expect(rows).toHaveLength(actions.length);
    expect([...summary.matchAll(/<time\b[^>]*datetime="([^"]+)"/g)].map((m) => m[1])).toEqual(
      rows.map((r) => r.ts),
    );
    let tail = summary.replace(/<[^>]*>/g, " ");
    for (const [i, { seq, sig, hash }] of rows.entries()) {
      expect(summary).not.toContain(sig);
      expect(summary).not.toContain(hash);
      expect(tail).toMatch(new RegExp(`\\b${seq}\\b`));
      expect(tail).toContain("2026-12-16 16:09");
      expect(tail).toContain(actions[i]);
      tail = tail.slice(tail.indexOf(actions[i]) + actions[i].length);
    }
    for (const value of [
      other,
      "other-event",
      "synthetic-demo-secret",
      "args_hash",
      "trace_id",
      "idempotency_key_hash",
      reviewer.userId,
      requester.userId,
    ])
      expect(summary).not.toContain(value);
  }
  expect(invoke).toHaveBeenCalledTimes(3);
});

test("interactive-demo 验收 6: 竞争决定刷新和过期不多写", async () => {
  const { first, second, invoke } = await round();
  for (const id of [first, second]) {
    const html = await page(id);
    const yes = form(html, id, "approved");
    const other = form(html, id, id === first ? "approved" : "denied");
    await Promise.all([submit(id, yes), submit(id, other)]);
    await page();
    await page(id);
    await submit(id, yes);
    const decisions = await admin.query(
      `SELECT event->>'decision' AS state FROM mortise.audit_records
      WHERE event->>'kind'='approval_decision' AND event->>'approval_id'=$1`,
      [id],
    );
    expect(decisions.rows).toEqual([{ state: await status(id) }]);
    expect(
      invoke.mock.calls
        .slice(2)
        .filter(([, , call]) => call.args.id === (id === first ? pump.id : filter.id)),
    ).toHaveLength((await status(id)) === "approved" ? 1 : 0);
  }
  expect(await status(first)).toBe("approved");
  expect(await records()).toHaveLength((await status(second)) === "approved" ? 2 : 1);
});

test("interactive-demo 验收 6: 待批和批准后提交前恰好到期都不再调用", async () => {
  const { first, second, invoke } = await round();
  const stale = form(await page(first), first, "approved");
  const original = f.governance.decide.bind(f.governance);
  vi.spyOn(f.governance, "decide").mockImplementationOnce(async (...args) => {
    const result = await original(...args);
    f.setTime(expiry);
    return result;
  });
  expect(await decide(second)).toContain("已批准但已过期，未写入");
  await submit(first, stale);
  expect(await page(first)).toContain("已过期，未写入");
  expect(
    (await admin.query("SELECT decided_at FROM mortise.approvals WHERE id=$1", [first])).rows,
  ).toEqual([{ decided_at: null }]);
  expect(await records()).toEqual([]);
  expect(invoke).toHaveBeenCalledTimes(2);
});

test("interactive-demo 验收 6: 再次调用中到期另起的新单只走普通审批", async () => {
  const { first, second, invoke, original } = await round();
  invoke.mockImplementationOnce((...args) => {
    f.setTime(expiry);
    return original(...args);
  });
  expect(await decide(first)).toContain("已批准但已过期，未写入");
  const pending = await f.governance.listPending(reviewer, { approversOnly: true });
  expect(pending).toHaveLength(1);
  const id = pending[0].id;
  expect([first, second]).not.toContain(id);
  const list = await page();
  expect(list).toContain(id);
  for (const old of [first, second]) expect(list).toContain(old);
  expect(await page(id)).not.toContain("审计摘要");
  expect(await decide(id)).toContain("已批准，等待原发起人重试");
  expect(await page()).not.toContain(id);
  const originalPage = await page(first);
  expect(originalPage).toContain("已批准但已过期，未写入");
  expect(originalPage.match(/发起申请/g)).toHaveLength(1);
  expect(await records()).toEqual([]);
  expect(invoke).toHaveBeenCalledTimes(3);
});

test("interactive-demo 验收 7: 决定与写入分别核实及读失败恢复", async () => {
  const { first, second, invoke, original } = await round();
  invoke.mockRejectedValueOnce(new Error("not submitted"));
  const waiting = await decide(first);
  expect(waiting).toContain("已批准，尚未确认写入");
  noRetry(waiting);
  expect(await records()).toEqual([]);
  invoke.mockImplementationOnce(async (...args) => {
    await original(...args);
    throw new Error("reply lost");
  });
  const done = await decide(second);
  expect(done).toContain("已写入");
  expect(done).toContain("写入成功");
  noRetry(done);
  expect(await records()).toEqual([{ tenant_id: tenantId, owner: requester.userId, ...filter }]);
  f.setTime(expiry);
  expect(await page(first)).toContain("已批准但已过期，未写入");
  expect(await page(second)).toContain("已写入");
  expect(invoke).toHaveBeenCalledTimes(4);
});

function checkUnavailable(html: string) {
  expect(html).toContain(unavailable);
  expect(html).not.toMatch(/已写入|未写入|发起申请|写入成功|尚未确认写入/);
  noRetry(html);
}

test("interactive-demo 验收 7: 新增列表和详情 SQL 各自阻塞超时，解除后可回看", async () => {
  const { first, second, invoke } = await round();
  await decide(first);
  await decide(second, "denied");
  const locker = await admin.connect();
  try {
    await locker.query("BEGIN");
    await locker.query("LOCK demo.records IN ACCESS EXCLUSIVE MODE");
    checkUnavailable(await page(first));
    await locker.query("ROLLBACK");
    expect(await page(first)).toContain("写入成功");
    // 只在原页面的待批查询结束后阻塞新增列表查询。
    const original = f.governance.listPending.bind(f.governance);
    vi.spyOn(f.governance, "listPending").mockImplementationOnce(async (...args) => {
      const result = await original(...args);
      await locker.query("BEGIN");
      await locker.query("LOCK mortise.approvals IN ACCESS EXCLUSIVE MODE");
      return result;
    });
    const failed = await page();
    expect(failed).toContain("刷新");
    for (const hidden of [first, second, pump.id, filter.id]) expect(failed).not.toContain(hidden);
  } finally {
    await locker.query("ROLLBACK");
    locker.release();
  }
  const list = await page();
  for (const visible of [first, second, pump.id, filter.id]) expect(list).toContain(visible);
  expect(invoke).toHaveBeenCalledTimes(3);
});

test("interactive-demo 验收 7: 业务行、消费和审计矛盾均不宣称成功，恢复后可刷新核实", async () => {
  const { first, invoke } = await round();
  await decide(first);
  await admin.query("UPDATE demo.records SET value='different'");
  const mismatch = await page(first);
  checkUnavailable(mismatch);
  expect(mismatch).not.toContain("different");
  await admin.query("UPDATE demo.records SET value=$1, owner='another'", [pump.value]);
  checkUnavailable(await page(first));
  await admin.query("UPDATE demo.records SET owner=$1", [requester.userId]);
  await admin.query("UPDATE mortise.approvals SET consumed_at=NULL WHERE id=$1", [first]);
  checkUnavailable(await page(first));
  await admin.query("UPDATE mortise.approvals SET consumed_at=decided_at WHERE id=$1", [first]);
  const { rows } = await admin.query(
    "SELECT seq,event FROM mortise.audit_records WHERE event->>'approval_id'=$1 ORDER BY seq",
    [first],
  );
  for (const [index, key] of [
    [0, "system"],
    [0, "user_id"],
    [1, "initiator_id"],
    [1, "approver_id"],
    [2, "tool"],
    [2, "user_id"],
    [2, "decision"],
  ] as const) {
    const { seq, event } = rows[index];
    await admin.query("UPDATE mortise.audit_records SET event=$1 WHERE seq=$2", [
      { ...event, [key]: "other" },
      seq,
    ]);
    checkUnavailable(await page(first));
    await admin.query("UPDATE mortise.audit_records SET event=$1 WHERE seq=$2", [event, seq]);
  }
  await admin.query(
    `INSERT INTO mortise.audit_records
    SELECT tenant_id, 90, prev_hash, hash, key_id, sig, event FROM mortise.audit_records WHERE seq=$1`,
    [rows[2].seq],
  );
  checkUnavailable(await page(first));
  await admin.query("DELETE FROM mortise.audit_records WHERE seq=90");
  expect(await page(first)).toContain("写入成功");
  expect(invoke).toHaveBeenCalledTimes(3);
});

// 对于没有决定按钮的账号，仍以实际会话和目标决定生成有效 CSRF，单独验证权限。
async function validApproval(id: string, session: string) {
  const auth = createWebAuth({ config: f.config, ...f.web });
  const login = await auth.authenticate(new Request(origin, { headers: { cookie: session } }));
  expect(login).not.toBeNull();
  return {
    decision: "approved",
    csrf: auth.issueFormCsrf(login!, `/approvals/${id}/decision`, "approved"),
  };
}

test("interactive-demo 验收 8: 会话和本轮样例共同限制展示", async () => {
  const { first, second, invoke } = await round();
  const path = `/approvals/${first}`;
  for (const url of ["/approvals", path]) expect((await request(url, "")).status).toBe(303);
  const employee = await f.companyLogin(SUB_A, "employee");
  const external = await f.companyLogin(SUB_A, "approver", ORG_B);
  const other = await f.companyLogin(SUB_B);
  // 隔离夹具让令牌主管也能看同租户普通单，真实配置不开放这种重叠租户。
  const integration = f.config.integrations.find((i) => i.id === "integration-b")!;
  const originalTenants = integration.tenantIds;
  integration.tenantIds = [...originalTenants, tenantId];
  try {
    const token = await f.login(SUB_A, "reviewer", tenantId);
    for (const user of [employee, external, token, other]) {
      expect(await page(undefined, user.cookie)).not.toContain("本轮演示");
      const detail = await request(path, user.cookie);
      expect(detail.status).toBe(user === employee || user === external ? 404 : 200);
      expect(await detail.text()).not.toMatch(/写入结果|审计摘要|自动再提交/);
    }
    expect(
      (await request(path + "/decision", token.cookie, await validApproval(first, token.cookie)))
        .status,
    ).toBe(403);
  } finally {
    integration.tenantIds = originalTenants;
  }
  expect(await decide(first, "approved", other.cookie)).toContain("已批准，等待原发起人重试");
  expect(await page(first)).toContain("已批准，尚未确认写入");
  const outside = await f.seed("other", tenantId);
  expect(await decide(outside.id)).toContain("已批准，等待原发起人重试");
  // 在浏览器看过原单之后改变参数，POST 必须重新核验。
  const yes = form(await page(second), second, "approved");
  await admin.query(
    `UPDATE mortise.approvals SET args=args || '{"extra":"field"}'::jsonb WHERE id=$1`,
    [second],
  );
  expect(await page(second)).not.toContain("审计摘要");
  await submit(second, yes);
  expect(await page(second)).toContain("已批准，等待原发起人重试");
  expect(await page()).not.toContain(second);
  expect(await records()).toEqual([]);
  expect(invoke).toHaveBeenCalledTimes(2);
});

test("interactive-demo 验收 9: 审批拒绝条件和角色权限不变", async () => {
  const { first, invoke } = await round();
  expect(f.governance.allowedTools(f.connectors[0], reviewer)).toEqual([]);
  const path = `/approvals/${first}/decision`;
  const yes = form(await page(first), first, "approved");
  expect((await request(path, cookie, yes, "https://invalid.example")).status).toBe(403);
  expect((await request(path, cookie, { ...yes, csrf: "invalid" })).status).toBe(403);
  expect((await request(path, cookie, { ...yes, id: filter.id })).status).toBe(400);
  for (const user of [
    await f.companyLogin(SUB_A, "employee"),
    await f.companyLogin(SUB_A, "approver", ORG_B),
  ]) {
    await submit(first, await validApproval(first, user.cookie), user.cookie);
  }
  expect(await f.governance.decide({ ...requester, role: "reviewer" }, first, "approved")).toEqual({
    kind: "refusal",
    reason: "self_approval",
  });
  // 公司登录只生成 actor: 身份。把这张单的发起人改为当前主管，走一次带原 CSRF 的自批。
  await admin.query("UPDATE mortise.approvals SET initiator_id=$1 WHERE id=$2", [
    reviewer.userId,
    first,
  ]);
  await submit(first, yes);
  expect(await status(first)).toBe("pending");
  expect(
    (
      await admin.query(
        "SELECT 1 FROM mortise.audit_records WHERE event->>'kind'='approval_decision'",
      )
    ).rows,
  ).toEqual([]);
  expect(await records()).toEqual([]);
  expect(invoke).toHaveBeenCalledTimes(2);
});

test("interactive-demo 验收 10: 启动拒绝接管已有审批或业务数据", async () => {
  const { invoke } = await round();
  await expect(start()).rejects.toThrow();
  await admin.query("TRUNCATE mortise.approvals");
  await admin.query("INSERT INTO demo.records VALUES ($1,'old','another','existing','private')", [
    tenantId,
  ]);
  await expect(start()).rejects.toThrow();
  expect(invoke).toHaveBeenCalledTimes(2);
});

test("interactive-demo 验收 6 复现: 读取列表期间另一页决定最后一单，数量与状态一致", async () => {
  const { first, second } = await round();
  await decide(first);
  const no = form(await page(second), second, "denied");
  const original = f.governance.listPending.bind(f.governance);
  vi.spyOn(f.governance, "listPending").mockImplementationOnce(async (...args) => {
    const pending = await original(...args);
    await submit(second, no);
    return pending;
  });
  const list = await page();
  expect(list).toContain("已批准");
  expect(list).toContain("已拒绝");
  expect(list).not.toContain("张等你处理");
  expect(list).toContain("现在没有等你审批的单");
});

test("interactive-demo 验收 6 复现: 读取详情期间恰好到期，状态与决定按钮一致", async () => {
  const { first } = await round();
  const original = f.governance.getApproval.bind(f.governance);
  vi.spyOn(f.governance, "getApproval").mockImplementationOnce(async (...args) => {
    const approval = await original(...args);
    f.setTime(expiry);
    return approval;
  });
  const detail = await page(first);
  expect(detail).toContain("已过期，未写入");
  expect(detail).not.toContain("等待审批");
  expect(detail).not.toContain(`action="/approvals/${first}/decision"`);
});

test("interactive-demo 验收 7 复现: 待批摘要无法核实时仍说明批准会自动再提交", async () => {
  const { first, invoke } = await round();
  await admin.query("DELETE FROM mortise.audit_records WHERE event->>'approval_id'=$1", [first]);
  const detail = await page(first);
  checkUnavailable(detail);
  expect(detail).toContain(`action="/approvals/${first}/decision"`);
  expect(detail).toContain("自动再提交");
  expect(invoke).toHaveBeenCalledTimes(2);
});

test("interactive-demo 验收 13 复现: 表单过期无副作用，重新打开后只写一行", async () => {
  const { first, invoke } = await round();
  // 夹具默认 60 秒即过单。只延长该单，使提交时过期的是表单。
  await admin.query("UPDATE mortise.approvals SET expires_at=$1 WHERE id=$2", [
    new Date(startTime.getTime() + 15 * 60_000),
    first,
  ]);
  const detail = await page(first);
  const fields = form(detail, first, "approved");
  const audit = async () =>
    (await admin.query("SELECT seq, hash FROM mortise.audit_records ORDER BY seq")).rows;
  const before = await audit();
  f.setTime(new Date(startTime.getTime() + 301_000));
  const path = `/approvals/${first}`;
  const response = await request(`${path}/decision`, cookie, fields);
  expect(response.status).toBe(403);
  expect(await status(first)).toBe("pending");
  expect(await records()).toEqual([]);
  expect(await audit()).toEqual(before);
  expect(invoke).toHaveBeenCalledTimes(2);

  const html = await response.text();
  expect(html).toContain("表单可能已过期");
  expect(html).toContain(response.headers.get("x-trace-id"));
  expect(html.includes(fields.csrf)).toBe(false);
  expect(html).not.toMatch(/(?:请|建议|尝试)刷新|\/decision|name="decision"/);
  expect(html).toContain('href="/approvals"');
  const reopen = /<a\b[^>]*href="([^"]+)"[^>]*>\s*重新打开审批单\s*<\/a>/.exec(html);
  expect(reopen?.[1]).toBe(path);
  expect(detail).toMatch(/表单[^。]*5\s*分钟/);
  expect(detail).toContain("刷新");
  const fresh = await request(reopen![1]);
  expect(fresh.status).toBe(200);
  await submit(first, form(await fresh.text(), first, "approved"));
  expect(await status(first)).toBe("approved");
  expect(await records()).toEqual([{ tenant_id: tenantId, owner: requester.userId, ...pump }]);
  expect(invoke).toHaveBeenCalledTimes(3);
});

test("interactive-demo 验收 13: 来源错误只对演示入口提示恢复，链接只含合法单号", async () => {
  const { first, invoke } = await round();
  const fields = form(await page(first), first, "approved");
  const source = "https://invalid.example";
  const path = (id: string) => `/approvals/${id}/decision?from=private-query-marker`;
  const original = await f.post(path(first), fields, cookie, { origin: source });
  expect(original.status).toBe(403);
  const ordinary = await original.text();
  expect(ordinary).toContain("请求未能完成，请刷新页面后重试。");
  expect(ordinary).not.toMatch(/表单可能已过期|重新打开审批单/);

  for (const id of [first, `${first}-bad-id`]) {
    const response = await request(path(id), cookie, fields, source);
    expect(response.status).toBe(403);
    const html = await response.text();
    expect(html).toContain("表单可能已过期");
    expect(html).toContain(response.headers.get("x-trace-id"));
    expect(html).toContain('href="/approvals"');
    expect(html).not.toMatch(/请刷新页面后重试|private-query-marker|bad-id|\/decision/);
    expect(html.includes(fields.csrf)).toBe(false);
    if (id === first) {
      expect(html).toContain("重新打开审批单");
      expect(html).toContain(`href="/approvals/${first}"`);
    } else {
      expect(html).not.toMatch(/重新打开审批单|href="\/approvals\//);
    }
  }
  expect(await status(first)).toBe("pending");
  expect(await records()).toEqual([]);
  expect(invoke).toHaveBeenCalledTimes(2);
});
