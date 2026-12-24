// 使用 mcp-consent-flow-fixture 的本机 Casdoor 替身。只从 HTTP 页面取 Cookie、表单和跳转地址。
import { afterAll, beforeAll, expect, test } from "vitest";
import { startConsent, tenant, type Consent } from "./mcp-consent-flow-fixture.js";
import { actorUserId } from "../../packages/server/src/identity.js";
import { ISSUER, ORG_A, SUB_A, SUB_B } from "./oauth-fixture.js";
import { formFields } from "./web-route-fixture.js";
import { flow, required, cookieOf } from "./mcp-consent-flow-client.js";

let f: Consent;
beforeAll(async () => {
  f = await startConsent(undefined, undefined, { extraRead: true });
});
afterAll(async () => {
  await f?.close();
});

test("mcp-consent 验收 3、8、9: 每次向公司登录，允许后可按本人身份读，重复换码撤销授权", async () => {
  const { allow, tokens, ownRow, tool, invalidGrant } = flow(f);
  const { client, code } = await allow();
  const { access } = await tokens(await client.exchange(code));
  await ownRow(await tool(access));
  await invalidGrant(await client.exchange(code));
  expect((await tool(access)).status).toBe(401);
});

async function issue(input?: Awaited<ReturnType<Consent["client"]>>) {
  const { allow, tokens } = flow(f);
  const { client, code, session } = await allow(input);
  const { access, refresh } = await tokens(await client.exchange(code));
  return {
    client,
    session,
    access,
    refresh,
    renew: (value = refresh) =>
      f.submit("/oauth/token", {
        client_id: client.params.client_id,
        grant_type: "refresh_token",
        refresh_token: value,
        resource: f.resource,
      }),
  };
}
function mcp(access: string, id = "own", write = false) {
  return rpc(
    access,
    "tools/call",
    write
      ? { name: "demo_write", arguments: { id, value: "draft" } }
      : { name: "demo_read", arguments: { id } },
  );
}
function rpc(access: string, method: string, params: object) {
  return f.request("/mcp", {
    method: "POST",
    headers: {
      accept: "application/json, text/event-stream",
      "content-type": "application/json",
      authorization: `Bearer ${access}`,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method,
      params,
    }),
  });
}
async function callMcp(access: string, id = "own", write = false) {
  return (await rpcResult(await mcp(access, id, write))).structuredContent;
}
async function rpcResult(response: Response) {
  expect(response.status).toBe(200);
  const text = await response.text();
  const json = response.headers.get("content-type")?.includes("text/event-stream")
    ? required(text.split("\n").find((line) => line.startsWith("data: "))).slice(6)
    : text;
  return JSON.parse(json).result;
}

test("mcp-consent 验收 8: 错误校验串、跳回地址或客户端也消耗授权码，满 60 秒失效", async () => {
  const { allow, invalidGrant, tokens } = flow(f);
  const other = await f.client();
  for (const change of [
    { code_verifier: "z".repeat(43) },
    { redirect_uri: "http://127.0.0.1:53210/other" },
    { client_id: other.params.client_id },
  ] as Record<string, string>[]) {
    const { client, code } = await allow();
    await invalidGrant(await client.exchange(code, change));
    await invalidGrant(await client.exchange(code));
  }
  const early = await allow();
  f.advance(59);
  await tokens(await early.client.exchange(early.code));
  const late = await allow();
  f.advance(60);
  await invalidGrant(await late.client.exchange(late.code));
});

test("mcp-consent 验收 8: 并行换码只有一份令牌，另一次重用令牌失效", async () => {
  const { allow, invalidGrant, tokens, tool } = flow(f);
  const { client, code } = await allow();
  const responses = await Promise.all([client.exchange(code), client.exchange(code)]);
  expect(responses.map((r) => r.status).sort()).toEqual([200, 400]);
  const { access } = await tokens(responses.find((r) => r.status === 200)!);
  await invalidGrant(responses.find((r) => r.status === 400)!);
  expect((await tool(access)).status).toBe(401);
});

test("mcp-consent 验收 9: MCP 和 HTTP 都按本人行权限，审计含客户端编号不含名字，15 分钟过期", async () => {
  const { tool, ownRow } = flow(f);
  const { client, access } = await issue();
  const payload = JSON.parse(Buffer.from(required(access.split(".")[1]), "base64url").toString());
  expect([payload.aud].flat()).toEqual([f.resource]);
  expect(payload.client_id).toBe(client.params.client_id);
  expect(payload.sub).toBe(actorUserId(ISSUER, SUB_A));
  expect(payload["urn:mortise:tenant"]).toBe(tenant);
  expect(payload["urn:mortise:role"]).toBe("requester");
  expect(payload.exp - payload.iat).toBe(900);
  const mine = await callMcp(access);
  expect(mine.kind).toBe("ok");
  expect(mine.data.value).toBe("my-row");
  await ownRow(await tool(access));
  const other = await tool(access, "demo_read", { id: "other" });
  expect(other.status).toBe(200);
  for (const body of [await other.json(), await callMcp(access, "other")]) {
    expect(body.kind).toBe("refusal");
    expect(body.reason).toBe("row_denied");
  }
  const { rows } = await f.admin.query(
    "SELECT event FROM mortise.audit_records WHERE tenant_id=$1 AND event->>'kind'='tool_call' ORDER BY seq DESC LIMIT 4",
    [tenant],
  );
  expect(rows.length).toBe(4);
  for (const { event } of rows) {
    expect(event.user_id).toBe(actorUserId(ISSUER, SUB_A));
    expect(event.role).toBe("requester");
    expect(event.clientId).toBe(client.params.client_id);
    expect(JSON.stringify(event).includes(client.name)).toBe(false);
  }
  f.advance(899);
  await ownRow(await tool(access));
  f.advance(1);
  expect((await tool(access)).status).toBe(401);
  expect((await mcp(access)).status).toBe(401);
});

test("mcp-consent 验收 9: 本人发起后以同一公司账号登录为审批人，页面拒绝自批", async () => {
  const { login, page } = flow(f);
  const { access } = await issue();
  const pending = await callMcp(access, "self-approval", true);
  expect(pending.kind).toBe("pending");
  const id = required(pending.approvalId);
  const path = `/approvals/${id}`;
  async function review(sub: string) {
    const done = await login(await f.request(`/login/oidc/start?org=${ORG_A}`), {
      organization: ORG_A,
      sub,
      roles: [{ owner: ORG_A, name: "approver" }],
    });
    const session = cookieOf(done, "session");
    const response = await page(path, session);
    expect(response.status).toBe(200);
    return { session, html: await response.text() };
  }
  const self = await review(SUB_A);
  expect(self.html.includes("这是你发起的审批单，不能自己批准或拒绝。")).toBe(true);
  expect(self.html.includes('name="decision"')).toBe(false);
  const peer = await review(SUB_B);
  const action = path + "/decision";
  const fields = formFields(peer.html, action, "approved");
  expect((await f.submit(action, fields, self.session)).status).toBe(403);
  // 只验证跨会话表单会被 CSRF 拒绝还不够。沿用 web-routes 的自批测试，以本人会话
  // 按公开的 WebAuth 接口取得有效表单令牌，确认真正执行到审批判断后也没有放行。
  const viewer = await f.auth.authenticate(
    new Request(f.origin, { headers: { cookie: self.session } }),
  );
  const ownFields = {
    decision: "approved",
    csrf: f.auth.issueFormCsrf(viewer!, action, "approved"),
  };
  const rejected = await f.submit(action, ownFields, self.session);
  expect(flow(f).target(rejected).pathname).toBe(path);
  const status = async () =>
    (await f.admin.query("SELECT status FROM mortise.approvals WHERE id=$1", [id])).rows[0].status;
  expect(await status()).toBe("pending");
  expect((await f.submit(action, fields, peer.session)).status).toBe(303);
  expect(await status()).toBe("approved");
});

test("mcp-consent 验收 11: 续期连续轮换两次，重复用最早的一枚撤掉整条授权", async () => {
  const { tokens, invalidGrant, tool, ownRow } = flow(f);
  const grant = await issue();
  const one = await tokens(await grant.renew());
  expect(one.refresh !== grant.refresh).toBe(true);
  const two = await tokens(await grant.renew(one.refresh));
  expect(two.refresh !== one.refresh).toBe(true);
  await ownRow(await tool(two.access));
  await invalidGrant(await grant.renew());
  for (const token of [grant.access, one.access, two.access])
    expect((await tool(token)).status).toBe(401);
  await invalidGrant(await grant.renew(two.refresh));
});

test("mcp-consent 验收 11: 两个请求同时续期只有一个成功，另一个撤掉整条授权", async () => {
  const { tokens, invalidGrant, tool } = flow(f);
  const grant = await issue();
  const before = f.upstream.calls;
  const results = await Promise.all([grant.renew(), grant.renew()]);
  expect(results.map((r) => r.status).sort()).toEqual([200, 400]);
  expect(f.upstream.calls - before).toBe(1);
  await invalidGrant(results.find((r) => r.status === 400)!);
  const issued = await tokens(results.find((r) => r.status === 200)!);
  expect((await tool(issued.access)).status).toBe(401);
  await invalidGrant(await grant.renew(issued.refresh));
});

test("mcp-consent 验收 11: 上游暂不可用保留原授权，换角色用新权限，停用或没角色撤销", async () => {
  const { tokens, invalidGrant, tool, ownRow } = flow(f);
  try {
    const grant = await issue();
    f.upstream.mode = "busy";
    const failed = await grant.renew();
    expect(failed.status).toBe(503);
    expect((await failed.json()).error).toBe("temporarily_unavailable");
    await ownRow(await tool(grant.access));
    f.upstream.mode = "reviewer";
    const updated = await tokens(await grant.renew());
    expect((await tool(updated.access)).status).toBe(404);
    for (const mode of ["empty", "disabled"] as const) {
      const fresh = await issue();
      f.upstream.mode = mode;
      await invalidGrant(await fresh.renew());
      f.upstream.mode = "ok";
      expect((await tool(fresh.access)).status).toBe(401);
      await invalidGrant(await fresh.renew());
    }
  } finally {
    f.upstream.mode = "ok";
  }
});

test("mcp-consent 验收 11: 最后一次续期满 30 天失效", async () => {
  const { tokens, invalidGrant } = flow(f);
  const grant = await issue();
  f.advance(30 * 86400 - 1);
  const one = await tokens(await grant.renew());
  f.advance(30 * 86400);
  await invalidGrant(await grant.renew(one.refresh));
});

async function grants(session: string) {
  const response = await flow(f).page("/oauth/grants", session);
  expect(response.status).toBe(200);
  const html = await response.text();
  const actions = [...html.matchAll(/action="(\/oauth\/grants\/[^"/]+\/revoke)"/g)].map(
    (m) => m[1],
  );
  return { html, actions };
}

test("mcp-consent 验收 12: 管理页按每条授权最近核对的角色展示工具，不套用当前网页角色", async () => {
  const { tokens } = flow(f);
  const one = await issue(await f.client("https://client.example/a", "Writer A"));
  const two = await issue(await f.client("https://client.example/b", "Reader B"));
  try {
    f.upstream.mode = "reviewer";
    const renewed = await tokens(await one.renew());
    const result = await rpcResult(await rpc(renewed.access, "tools/list", {}));
    expect(result.tools.map((t: { name: string }) => t.name)).toEqual(["mortise_approval_status"]);
  } finally {
    f.upstream.mode = "ok";
  }
  const list = await grants(two.session);
  const row = (name: string) =>
    required(list.html.split("<li").find((s) => s.includes(name))).split("</li>")[0];
  expect(row("Writer A")).toContain("仅可查询审批状态");
  expect(row("Writer A")).toContain("<code>mortise_approval_status</code>");
  expect(row("Writer A")).not.toContain("demo_read");
  expect(row("Writer A")).not.toContain("demo_write");
  expect(row("Reader B")).toContain("demo_read");
  expect(row("Reader B")).toContain("demo_write");
  expect(row("Reader B")).toContain("写入 1 项");
  expect(row("Reader B")).toContain("<span>需审批</span>");
  expect(row("Reader B")).toContain("查询审批进度");
  const action = required(/action="(\/oauth\/grants\/[^"/]+\/revoke)"/.exec(row("Writer A"))?.[1]);
  expect((await f.submit(action, formFields(list.html, action), two.session)).status).toBe(303);
  const remaining = await grants(two.session);
  expect(remaining.html).not.toContain("Writer A");
  expect(remaining.html).toContain("Reader B");
});

async function revocable(name: string) {
  const { confirmation, decision, target, tokens, tool, ownRow } = flow(f);
  const client = await f.client("https://client.example/back", name);
  const { session, html } = await confirmation(client);
  const before = await grants(session);
  const { action, fields } = decision(html, "allow");
  const back = target(await f.submit(action, fields, session));
  const pair = await tokens(await client.exchange(required(back.searchParams.get("code"))));
  await ownRow(await tool(pair.access));
  const list = await grants(session);
  const added = list.actions.filter((path) => !before.actions.includes(path));
  expect(added.length).toBe(1);
  const revoke = added[0];
  return {
    ...pair,
    session,
    html: list.html,
    revoke,
    fields: formFields(list.html, revoke),
    renew: (value = pair.refresh) =>
      f.submit("/oauth/token", {
        client_id: client.params.client_id,
        grant_type: "refresh_token",
        refresh_token: value,
        resource: f.resource,
      }),
  };
}

test("mcp-consent 验收 12: 只列本人授权，撤别人的回 404，撤自己的访问和续期都停止", async () => {
  const { login, tool, invalidGrant, ownRow } = flow(f);
  const grant = await revocable("Workstation");
  for (const fragment of [
    "已授权的客户端",
    "Workstation",
    "https://client.example/back",
    "授权时间",
    "最近使用",
    "撤销",
  ])
    expect(grant.html.includes(fragment), fragment).toBe(true);
  const recent = required(
    grant.html.split("<li").find((part) => part.includes("Workstation")),
  ).split("</li>")[0];
  expect(recent.replace(/<[^>]*>/g, "")).toContain("Workstation");
  expect(grant.html).not.toContain("自称");
  expect(recent).not.toContain("verified-source");
  expect(recent).toMatch(/最近使用\s*\d{4}-\d{2}-\d{2} \d{2}:\d{2}/);
  const other = await login(await f.request(`/login/oidc/start?org=${ORG_A}`), {
    organization: ORG_A,
    sub: SUB_B,
  });
  const session = cookieOf(other, "session");
  const list = await grants(session);
  expect(list.html.includes("Workstation")).toBe(false);
  expect(list.actions.includes(grant.revoke)).toBe(false);
  expect((await f.submit(grant.revoke, grant.fields, session)).status).toBe(403);
  const viewer = await f.auth.authenticate(new Request(f.origin, { headers: { cookie: session } }));
  const valid = { csrf: f.auth.issueFormCsrf(viewer!, "/oauth/grants/{id}/revoke") };
  expect((await f.submit(grant.revoke, valid, session)).status).toBe(404);
  expect((await f.submit(grant.revoke, {}, grant.session)).status).toBe(403);
  await ownRow(await tool(grant.access));
  expect((await f.submit(grant.revoke, grant.fields, grant.session)).status).toBe(303);
  expect((await tool(grant.access)).status).toBe(401);
  await invalidGrant(await grant.renew());
});

test("mcp-consent 验收 12: 续期在等待上游时撤销，新旧令牌都不能让授权复活", async () => {
  const { tool, tokens, invalidGrant } = flow(f);
  const grant = await revocable("Concurrent");
  let signal!: () => void;
  let release!: () => void;
  const waiting = new Promise<void>((resolve) => {
    signal = resolve;
  });
  const resume = new Promise<void>((resolve) => {
    release = resolve;
  });
  f.upstream.wait = () => {
    signal();
    return resume;
  };
  try {
    const refreshing = grant.renew();
    await Promise.race([
      waiting,
      refreshing.then(() => {
        throw new Error("Renewal did not reach Casdoor");
      }),
    ]);
    const revoking = f.submit(grant.revoke, grant.fields, grant.session);
    release();
    const fresh = await tokens(await refreshing);
    expect((await revoking).status).toBe(303);
    for (const access of [grant.access, fresh.access])
      expect((await tool(access)).status).toBe(401);
    await invalidGrant(await grant.renew(fresh.refresh));
  } finally {
    release();
    f.upstream.wait = undefined;
  }
});

test("mcp-consent 验收 13: 个人取数令牌只显示一次，限 HTTP 读本人数据，不能写或查审批，能在个人页作废", async () => {
  const { personal, personalPage, ticket, tool, ownRow } = flow(f);
  const grant = await issue();
  const id = await ticket(grant.access);
  const before = await grants(grant.session);
  const { session, token, fields, html } = await personal(grant.session);
  expect(html.split(token).length).toBe(2);
  const again = await f.submit("/oauth/personal-token", fields, session);
  expect(again.status).toBe(400);
  expect((await again.text()).includes(token)).toBe(false);
  const list = await grants(session);
  const added = list.actions.filter((path) => !before.actions.includes(path));
  expect(added).toHaveLength(1);
  const row = list.html.split("<li").find((part) => part.includes(added[0]));
  expect(row?.includes("<h2>个人取数令牌</h2>")).toBe(true);
  const personalRow = required(row).split("</li>")[0];
  expect(personalRow).toContain("demo_read");
  expect(personalRow).not.toContain("demo_write");
  expect(personalRow).not.toContain("审批状态");
  expect(personalRow).not.toContain("mortise_approval_status");
  expect(personalRow).not.toContain("demo_catalog");
  expect(list.html).toContain("demo_catalog");
  expect(list.html.includes(token)).toBe(false);
  await ownRow(await tool(token));
  expect((await (await tool(token, "demo_read", { id: "other" })).json()).reason).toBe(
    "row_denied",
  );
  for (const denied of [
    await tool(token, "demo_write", { id: "not-written", value: "draft" }),
    await tool(token, "mortise_approval_status", { approval_id: id }),
  ]) {
    expect(denied.status).toBe(404);
    expect((await denied.json()).code).toBe("not_found");
  }
  const status = await f.request(`/api/v1/approvals/${id}`, {
    headers: { authorization: `Bearer ${token}` },
  });
  expect([401, 404]).toContain(status.status);
  expect((await mcp(token)).status).toBe(401);
  const revisited = await personalPage(session);
  expect(revisited.html.includes(token)).toBe(false);
  const path = "/oauth/personal-token/revoke";
  expect((await f.submit(path, formFields(revisited.html, path), revisited.session)).status).toBe(
    303,
  );
  expect((await tool(token)).status).toBe(401);
});

test("mcp-consent 验收 13: 个人令牌在上次核对满 15 分钟时检查停用，满 30 天即过期", async () => {
  const { personal, tool, ownRow } = flow(f);
  const first = await personal();
  const before = f.upstream.calls;
  try {
    f.upstream.mode = "disabled";
    f.advance(899);
    await ownRow(await tool(first.token));
    expect(f.upstream.calls).toBe(before);
    f.advance(1);
    expect((await tool(first.token)).status).toBe(401);
    expect(f.upstream.calls).toBe(before + 1);
  } finally {
    f.upstream.mode = "ok";
  }
  expect((await tool(first.token)).status).toBe(401);
  const next = await personal();
  f.advance(30 * 86400 - 1);
  await ownRow(await tool(next.token));
  f.advance(1);
  expect((await tool(next.token)).status).toBe(401);
});

test("mcp-consent 验收 9、11、13: 授权数据和审计不保存员工资料、上游续期令牌或客户端持有的明文凭据", async () => {
  const client = await f.client();
  const { confirmation, decision, target, tokens, tool, ownRow, personal } = flow(f);
  const claims = {
    name: "consent-test-name",
    email: "consent-test@example.invalid",
    phone_number: "consent-test-phone",
  };
  const first = f.as.issued.length;
  const { session, html } = await confirmation(client, "", {
    organization: ORG_A,
    sub: SUB_A,
    roles: [{ owner: ORG_A, name: "employee" }],
    claims,
  });
  const { action, fields } = decision(html, "allow");
  const back = target(await f.submit(action, fields, session));
  const code = required(back.searchParams.get("code"));
  const { access, refresh } = await tokens(await client.exchange(code));
  await ownRow(await tool(access));
  const { token } = await personal();
  await ownRow(await tool(token));
  const names = await f.admin.query(
    "SELECT tablename FROM pg_tables WHERE schemaname='mortise' AND (tablename LIKE 'oauth%' OR tablename='audit_records')",
  );
  expect(names.rows.length).toBeGreaterThanOrEqual(6);
  const sensitive = [
    ...f.as.issued.slice(first),
    ...Object.values(claims),
    code,
    access,
    refresh,
    token,
  ];
  for (const { tablename } of names.rows) {
    if (!/^[a-z0-9_]+$/.test(tablename)) throw new Error("Unexpected test table name");
    const rows = await f.admin.query(`SELECT row_to_json(t) AS data FROM mortise."${tablename}" t`);
    const data = JSON.stringify(rows.rows);
    for (const value of sensitive) {
      expect(data.includes(value), tablename).toBe(false);
      expect(data.includes(Buffer.from(value).toString("hex")), tablename).toBe(false);
    }
  }
});
test("mcp-consent 验收 13: 个人令牌从上游核验时算起，延后生成不能延迟停用", async () => {
  const { personalPage, tool, ownRow } = flow(f);
  const { session, fields } = await personalPage();
  f.advance(120);
  const created = await f.submit("/oauth/personal-token", fields, session);
  expect(created.status).toBe(200);
  const token = required(/<code\b[^>]*>([^<]+)<\/code>/.exec(await created.text())?.[1]);
  const calls = f.upstream.calls;
  try {
    f.upstream.mode = "disabled";
    f.advance(779);
    await ownRow(await tool(token));
    expect(f.upstream.calls).toBe(calls);
    f.advance(1);
    expect((await tool(token)).status).toBe(401);
    expect(f.upstream.calls).toBe(calls + 1);
  } finally {
    f.upstream.mode = "ok";
  }
});

test("mcp-consent 验收 12: 同一个元数据网址改名后，每条授权保留确认时的名称", async () => {
  const { confirmation, decision, target, tokens } = flow(f);
  const id = "https://vendor.example/profile.json";
  const redirect = "https://client.example/return";
  let session = "";
  for (const name of ["Desktop Alpha", "Desktop Beta"]) {
    const client = await f.client(redirect);
    f.metadata.document = { client_id: id, client_name: name, redirect_uris: [redirect] };
    const path = "/oauth/authorize?" + new URLSearchParams({ ...client.params, client_id: id });
    const result = await confirmation({ ...client, path });
    session = result.session;
    expect(result.html.includes(name)).toBe(true);
    const { action, fields } = decision(result.html, "allow");
    const back = target(await f.submit(action, fields, session));
    await tokens(await client.exchange(required(back.searchParams.get("code")), { client_id: id }));
  }
  const { html } = await grants(session);
  const text = html.replace(/<[^>]*>/g, "");
  expect(text.match(/Desktop Alpha（已核实：vendor.example）/g)?.length).toBe(1);
  expect(text.match(/Desktop Beta（已核实：vendor.example）/g)?.length).toBe(1);
  expect(html.match(/class="verified-source"/g)).toHaveLength(2);
});

test("mcp-consent 验收 7: 跳回地址保留原始查询参数编码且仅回传本次状态", async () => {
  const { confirmation, decision, target } = flow(f);
  const redirect = "https://client.example/return?x=abc%20d&v=~v";
  const client = await f.client(redirect);
  const { html, session } = await confirmation(client);
  const { action, fields } = decision(html, "deny");
  const back = target(await f.submit(action, fields, session));
  expect(back.href.startsWith(redirect + "&")).toBe(true);
  expect(back.searchParams.getAll("state")).toEqual([client.params.state]);
});
