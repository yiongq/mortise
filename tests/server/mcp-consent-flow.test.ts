// 内嵌 PGlite 跑同一套迁移。Casdoor 替身见 mcp-consent-flow-fixture；说明文件桩只复现
// 指定网址对应一份 JSON 或取不到，DNS、下载限额和超时另由下载器测试覆盖。
import { afterAll, beforeAll, expect, test } from "vitest";
import { createTestDatabase } from "../../packages/core/test/pglite.js";
import { withTenantTx } from "../../packages/core/src/tenant-tx.js";
import { renderConsent } from "../../packages/server/src/oauth-views.js";
import { WEB_HEADERS } from "../../packages/server/src/web-routes.js";
import { claims, signed } from "./identity-fixture.js";
import { cookieOf, flow, required } from "./mcp-consent-flow-client.js";
import { employee, startConsent, tenant, type Consent } from "./mcp-consent-flow-fixture.js";
import { ORG_A, WEB_A, WEB_B } from "./oauth-fixture.js";
import { formFields } from "./web-route-fixture.js";

// 建库属于环境准备，能否用授权配置启动服务则是被测行为。
// 首次使用时启动，同一文件共用结果。旧版本拒绝配置时每条用例都能报告失败。
let database: Awaited<ReturnType<typeof createTestDatabase>>;
let starting: Promise<Consent> | undefined;
let running: Consent | undefined;
beforeAll(async () => {
  database = await createTestDatabase();
}, 30_000);
async function consent() {
  starting ??= startConsent(database);
  running = await starting;
  return running;
}
afterAll(async () => {
  if (running) await running.close();
  else if (!starting) await database?.close();
});

const pathFor = (query: Record<string, string>) => `/oauth/authorize?${new URLSearchParams(query)}`;
async function localError(response: Response) {
  expect(response.status).toBe(400);
  expect(response.headers.has("location")).toBe(false);
  expect(response.headers.get("content-type")).toContain("text/html");
  return response.text();
}

test("mcp-consent 验收 3: 已有公司或调用者登录也重新登录，回跳编号一次有效且十分钟失效", async () => {
  const f = await consent();
  const { login, confirmation, page, target } = flow(f);
  const client = await f.client();
  const form = await f.request("/login?returnTo=%2Fapprovals");
  const actor = signed(claims({ iat: f.seconds(), exp: f.seconds() + 900 }));
  const logged = await f.submit(
    "/login",
    {
      ...formFields(await form.text(), "/login"),
      integrationId: "integration-a",
      actorToken: actor,
    },
    cookieOf(form, "login"),
  );
  const first = await confirmation(client, cookieOf(logged, "session"));
  await localError(await page(first.next.href, first.session));
  const done = await login(await page(client.path, first.session));
  const next = target(done);
  f.advance(600);
  await localError(await page(next.href, cookieOf(done, "session")));
  // 编号只认登录它的那个会话，别的公司会话拿来也不行。
  const mine = await login(await f.request(client.path));
  const other = await login(await f.request(client.path));
  await localError(await page(target(mine).href, cookieOf(other, "session")));
  expect((await page(target(mine).href, cookieOf(mine, "session"))).status).toBe(200);
  // 十分钟从发起登录算起，登录回来不重新计。
  const slow = await page(client.path, first.session);
  f.advance(300);
  const returned = await login(slow);
  f.advance(300);
  await localError(await page(target(returned).href, cookieOf(returned, "session")));
  const stale = await login(await f.request(client.path), {
    ...employee,
    claims: { auth_time: f.seconds() - 31 },
  });
  expect(stale.status).toBe(401);
  expect(stale.headers.has("location")).toBe(false);
});

test("mcp-consent 验收 4、7: 客户端名字只当文字，列本人读写权限和完整地址，两种选择都校验防跨站令牌", async () => {
  const f = await consent();
  const client = await f.client("http://127.0.0.1:53210/back?tab=1", "<b>Desktop</b>");
  const { confirmation, decision } = flow(f);
  const { session, html } = await confirmation(client);
  const text = html.replace(/<[^>]*>/g, "");
  for (const fragment of [
    "&lt;b&gt;Desktop&lt;/b&gt; 想以你的身份使用 Mortise",
    client.params.redirect_uri,
    "跳回你这台电脑上的程序；本机任何程序都能用这个地址",
    "读：",
    "需审批",
    "查询审批进度",
    "不能批准或拒绝",
    "mortise_approval_status",
    "只能碰你有权限的行",
    "名称由客户端填写，请确认是你刚发起的连接",
    "读取 1 类数据",
    "写入 1 项",
    "demo_read",
    "demo_write",
    "允许",
    "拒绝",
  ])
    expect(text.includes(fragment), fragment).toBe(true);
  expect(text).not.toContain("自称");
  expect(html).not.toContain("verified-source");
  expect(html.includes(client.name)).toBe(false);
  for (const choice of ["allow", "deny"] as const) {
    const { action, fields } = decision(html, choice);
    const missing: Record<string, string> = { ...fields };
    delete missing.csrf;
    for (const attempt of [missing, { ...fields, csrf: "wrong" }]) {
      const response = await f.submit(action, attempt, session);
      expect(response.status).toBe(403);
      expect(response.headers.has("location")).toBe(false);
    }
  }
});

test("mcp-consent 验收 4: 只翻译实际授予的工具，未知工具保留原名，纯读不出现写入提示", () => {
  const tools = [
    { name: "feishu_parts_search", label: "备件", effect: "read" as const },
    { name: "catalog_lookup", effect: "read" as const },
  ];
  const html = String(
    renderConsent(
      { clientName: "Local Studio", clientId: "local", redirectUri: "http://localhost:52001/back" },
      tools,
      "request",
      () => "synthetic",
    ),
  );
  expect(html).toContain("Local Studio");
  expect(html).toContain("读取 2 类数据");
  expect(html).toContain("备件");
  expect(html).toContain("feishu_parts_search");
  expect(html).toContain("catalog_lookup");
  expect(html).not.toContain("工厂概况");
  expect(html).not.toMatch(/写入 \d+ 项/);
  expect(html).not.toContain("需审批");
  expect(html).toContain("查询审批进度");
  expect(html).toContain("<code>mortise_approval_status</code>");
});

const graded = { tool: "demo_write", when: { field: "amount", gt: 100 } };
test.each([
  { approval: [], expected: "无需审批" },
  { approval: [graded], expected: "按条件审批" },
  { approval: [graded, "demo_write"], expected: "需审批" },
])(
  "mcp-consent 验收 4、12: 确认页和管理页按角色的实际写入规则显示 $expected",
  async ({ approval, expected }) => {
    const other = await startConsent(await createTestDatabase(), undefined, { approval });
    try {
      const { confirmation, allow, tokens, page, tool } = flow(other);
      const client = await other.client();
      const { html } = await confirmation(client);
      const { code, session } = await allow(client);
      const { access } = await tokens(await client.exchange(code));
      // 合成写入不含 amount，条件规则按缺失字段的保守判定进入审批。
      const write = await tool(access, "demo_write", { id: "sample", value: "draft" });
      expect(write.status).toBe(200);
      expect((await write.json()).kind).toBe(approval.length ? "pending" : "ok");
      const grants = await page("/oauth/grants", session);
      for (const view of [html, await grants.text()]) {
        expect(view).toContain("写入 1 项");
        expect(view).toContain(`<span>${expected}</span>`);
        expect(view).toContain(`<code>demo_write</code>（${expected}）`);
        expect(view).not.toContain("要审批");
        expect(view).toContain("读取 1 类");
        expect(view).toContain("查询审批进度");
        expect(view).toContain("<code>mortise_approval_status</code>");
      }
    } finally {
      await other.close();
    }
  },
  30000,
);

test("mcp-consent 验收 5: 没有实际可用工具不出现允许，未知客户端和地址不符同一错误页", async () => {
  const f = await consent();
  const client = await f.client();
  const { html } = await flow(f).confirmation(client, "", {
    ...employee,
    roles: [{ owner: ORG_A, name: "approver" }],
  });
  expect(html.includes("你的账号还没有可用的工具，请找管理员")).toBe(true);
  expect(html.includes('value="allow"')).toBe(false);
  const { params } = client;
  const unknown = await localError(await f.request(pathFor({ ...params, client_id: "absent" })));
  const mismatch = await localError(
    await f.request(pathFor({ ...params, redirect_uri: params.redirect_uri + "/" })),
  );
  expect(unknown.length > 0 && unknown === mismatch).toBe(true);
});

test("mcp-consent 验收 5: 缺 PKCE、plain 或资源不符只向已登记地址返回 invalid_request", async () => {
  const f = await consent();
  const { params } = await f.client();
  for (const field of ["code_challenge", "code_challenge_method", "plain", "resource"]) {
    const q: Record<string, string> = { ...params };
    if (field === "plain") q.code_challenge_method = "plain";
    else if (field === "resource") q.resource += "/";
    else delete q[field];
    const back = flow(f).target(await f.request(pathFor(q)));
    expect(back.origin + back.pathname).toBe(params.redirect_uri);
    expect(back.searchParams.get("error")).toBe("invalid_request");
    expect(back.searchParams.has("code")).toBe(false);
    await localError(await f.request(pathFor({ ...q, redirect_uri: params.redirect_uri + "/" })));
  }
});

test("mcp-consent 验收 6: 登录后才取说明文件，核实 https 地址，本机只显示名称和来源，文件不符或取不到不跳回", async () => {
  const f = await consent();
  const { params } = await f.client();
  const { login, target, page } = flow(f);
  const id = "https://vendor.example/client.json";
  const web = "https://vendor.example/callback";
  const doc = { client_id: id, client_name: "Desktop", redirect_uris: [web, params.redirect_uri] };
  async function show(redirect: string, document: unknown) {
    f.metadata.document = document;
    const before = f.metadata.calls.length;
    const started = await f.request(pathFor({ ...params, client_id: id, redirect_uri: redirect }));
    expect(f.metadata.calls.length).toBe(before);
    const done = await login(started);
    const response = await page(target(done).href, cookieOf(done, "session"));
    expect(f.metadata.calls.slice(before)).toEqual([id]);
    return response;
  }
  const verified = await show(web, doc);
  expect(verified.status).toBe(200);
  const verifiedHtml = await verified.text();
  expect(verifiedHtml.replace(/<[^>]*>/g, "")).toContain("Desktop（已核实：vendor.example）");
  expect(verifiedHtml).toContain('class="verified-source"');
  const local = await show(params.redirect_uri, doc);
  expect(local.status).toBe(200);
  const text = await local.text();
  expect(text.replace(/<[^>]*>/g, "")).toContain("Desktop 想以你的身份使用 Mortise");
  expect(text).not.toContain("自称");
  expect(text).not.toContain("verified-source");
  expect(text.includes("说明文件来自 vendor.example")).toBe(true);
  expect(text.includes("已核实：")).toBe(false);
  expect(text).toContain("名称由客户端填写");
  await localError(await show(web + "/", doc));
  for (const bad of [undefined, { ...doc, client_id: id + "/other" }]) {
    const html = await localError(await show(web, bad));
    expect(html.includes("取不到这个客户端的说明文件")).toBe(true);
    // page-polish 验收 9：授权途中的提示页不叫人回审批页。
    expect(html).toContain("<span>客户端授权</span>");
    expect(html).toContain("可以关掉这个页面");
    expect(html).not.toContain('href="/approvals"');
  }
});

test("mcp-consent 验收 10: 三种令牌当 Bearer 或会话 Cookie 均不能打开审批页或批准，单子不变", async () => {
  const f = await consent();
  const { allow, tokens, ticket, personal, target } = flow(f);
  const { client, code } = await allow();
  const { access, refresh } = await tokens(await client.exchange(code));
  const id = await ticket(access);
  const path = `/approvals/${id}`;
  const { token } = await personal();
  for (const value of [access, refresh, token]) {
    for (const headers of [
      { authorization: `Bearer ${value}` },
      { cookie: `__Host-mortise-session=${value}` },
    ] as Record<string, string>[]) {
      function rejected(response: Response) {
        if (headers.cookie) {
          expect(response.status).toBe(400);
          expect(response.headers.has("location")).toBe(false);
        } else expect(target(response).pathname).toBe("/login");
      }
      for (const route of ["/approvals", path]) {
        const response = await f.request(route, { headers });
        rejected(response);
      }
      const decide = await f.request(path + "/decision", {
        method: "POST",
        headers: { ...headers, origin: f.origin },
        body: new URLSearchParams({ decision: "approved", csrf: "absent" }),
      });
      rejected(decide);
    }
  }
  const row = await withTenantTx(
    f.admin,
    tenant,
    async (db) =>
      (
        await db.query(
          "SELECT status, approver_id, decided_at FROM mortise.approvals WHERE id=$1",
          [id],
        )
      ).rows[0],
  );
  expect(required(row?.status)).toBe("pending");
  expect(row.approver_id).toBeNull();
  expect(row.decided_at).toBeNull();
});

const ENTRANCES = ["/oauth/grants", "/oauth/personal-token"];
test.each([{ secondOrganization: false }, { secondOrganization: true }])(
  "mcp-consent 验收 16 复现: 没登录的人打开三个入口六百次，员工仍能拿到授权码（多个组织：$secondOrganization）",
  async (scenario) => {
    const f = await startConsent(await createTestDatabase(), undefined, scenario);
    try {
      const { allow, page, target } = flow(f);
      const client = await f.client();
      const statuses = new Set<number>();
      for (let round = 0; round < 10; round++) {
        const opened = Array.from({ length: 20 }, () => [client.path, ...ENTRANCES]).flat();
        for (const response of await Promise.all(opened.map((path) => f.request(path))))
          statuses.add(response.status);
      }
      expect([...statuses]).toEqual([scenario.secondOrganization ? 200 : 303]);
      let path = client.path;
      if (scenario.secondOrganization) {
        for (const entrance of [...ENTRANCES, client.path]) {
          const html = await (await f.request(entrance)).text();
          const links = [...html.matchAll(/<a class="company" href="([^"]+)"/g)].map((m) =>
            m[1].replaceAll("&amp;", "&"),
          );
          const clients = [];
          for (const link of links)
            clients.push(target(await page(link, "")).searchParams.get("client_id"));
          expect(clients).toEqual([WEB_A, WEB_B]);
          path = links[0];
        }
      }
      expect((await allow({ ...client, path })).code).not.toBe("");
    } finally {
      await f.close();
    }
  },
  30000,
);

test("mcp-consent 验收 16: 登录前的凭条代替不了登录，换进别的授权请求不放行，太长时显示错误页", async () => {
  const f = await consent();
  const { allow, page, target } = flow(f);
  const client = await f.client();
  const { session } = await allow(client);
  const started = await f.request(client.path);
  const ticket = cookieOf(started, "oidc");
  // 已有公司会话，再加一张没登录过的凭条，都不算这次的登录。
  const absent = "A".repeat(43);
  for (const path of ["/oauth/continue", `/oauth/continue?request=${absent}`])
    await localError(await page(path, `${session}; ${ticket}`));

  const other = cookieOf(await f.request((await f.client()).path), "oidc").split(".");
  const mixed = ticket.split(".");
  expect(mixed.length).toBe(9);
  expect(mixed[7]).not.toBe(other[7]);
  mixed[7] = other[7];
  const { callback } = f.as.authorize(target(started).href, employee);
  const refused = await page(callback, mixed.join("."));
  expect(refused.status).toBe(401);
  expect(refused.headers.has("location")).toBe(false);
  expect(refused.headers.getSetCookie().some((c) => c.includes("-session="))).toBe(false);

  const sized = (length: number) => {
    const params = { ...client.params, state: "s".repeat(length) };
    return { ...client, params, path: pathFor(params) };
  };
  await allow(sized(2000));
  // 浏览器按「名字=值」算 4096 字节，超了会不声不响地丢掉。逐字加长，找到发得出的最后一张。
  let length = 2600;
  let largest = 0;
  let response = await f.request(sized(length).path);
  while (response.status === 303 && length < 2800) {
    largest = cookieOf(response, "oidc").length;
    response = await f.request(sized(++length).path);
  }
  expect(largest).toBeGreaterThan(4090);
  expect(largest).toBeLessThanOrEqual(4096);
  expect(response.headers.getSetCookie()).toEqual([]);
  await localError(response);
});

test("mcp-consent 验收 12: 授权的页面带网页的固定安全响应头，待审批页的导航有它的入口", async () => {
  const f = await consent();
  const { allow, page } = flow(f);
  const { session } = await allow();
  const grants = await page("/oauth/grants", session);
  expect(grants.status).toBe(200);
  for (const response of [grants, await f.request("/oauth/authorize")])
    for (const [name, value] of Object.entries(WEB_HEADERS))
      expect(response.headers.get(name), name).toBe(value);
  const pending = await page("/approvals", session);
  expect(await pending.text()).toContain('<a href="/oauth/grants">已授权的客户端</a>');
});
