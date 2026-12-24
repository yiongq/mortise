import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { createTestDatabase } from "../../packages/core/test/pglite.js";
import { createHttpApp, createHttpServer } from "../../packages/server/src/http.js";
import { createWebAuth } from "../../packages/server/src/web-auth.js";
import * as webRoutes from "../../packages/server/src/web-routes.js";
import { WEB_CSS_CACHE, WEB_HEADERS } from "../../packages/server/src/web-routes.js";
import { WEB_CSS, WEB_CSS_PATH, WEB_TEXT } from "../../packages/server/src/web-views.js";
import { companyWebFixture, formFields, origin, webFixture } from "./web-route-fixture.js";

let db: Awaited<ReturnType<typeof createTestDatabase>>;
let f: ReturnType<typeof webFixture>;
/** Company login on: only its sessions decide (approval-decision-channel). */
let c: Awaited<ReturnType<typeof companyWebFixture>>;
beforeAll(async () => {
  db = await createTestDatabase();
  f = webFixture(db.pool);
  c = await companyWebFixture(db.pool);
}, 30_000);
afterAll(async () => {
  await c?.close();
  await f?.close();
  await db?.close();
});
function secure(response: Response) {
  for (const [key, value] of Object.entries(WEB_HEADERS))
    expect(response.headers.get(key)).toBe(value);
}
async function detail(cookie: string, id: string) {
  const response = await f.request(`/approvals/${id}`, { headers: { cookie } });
  return { response, html: await response.text() };
}
async function companyDetail(cookie: string, id: string) {
  const response = await c.request(`/approvals/${id}`, { headers: { cookie } });
  return { response, html: await response.text() };
}

describe("03 验收 9: 网页使用核心审批权限和最终状态", () => {
  test("纯发起人网页不可见而 JSON 可见；非法、不存在、跨租户统一 404", async () => {
    const approval = await f.seed();
    const requester = await f.login("requester", "requester");
    const list = await f.request("/approvals", { headers: { cookie: requester.cookie } });
    expect(await list.text()).toContain(WEB_TEXT.emptyPending);
    const bodies = [];
    for (const id of [approval.id, "bad-id", randomUUID()]) {
      const result = await detail(requester.cookie, id);
      expect(result.response.status).toBe(404);
      expect(result.html).toContain(WEB_TEXT.notFound);
      bodies.push(result.html.replace(/value="v1\.[^"]+"/g, 'value="csrf"'));
    }
    expect(new Set(bodies).size).toBe(1);
    const api = await f.request(`/api/v1/approvals/${approval.id}`, {
      headers: {
        authorization: `Bearer ${f.identity.credential}`,
        "x-actor-token": f.token("requester", "requester"),
      },
    });
    expect(api.status).toBe(200);
    const outsider = await f.login("reviewer", "reviewer", "tenant-b");
    expect((await detail(outsider.cookie, approval.id)).response.status).toBe(404);
    const reviewer = await f.login();
    const visible = await f.request("/approvals", { headers: { cookie: reviewer.cookie } });
    expect(await visible.text()).toContain(`/approvals/${approval.id}`);
    const page = await detail(reviewer.cookie, approval.id);
    expect(page.html).toContain("&lt;script&gt;");
    expect(page.html).not.toContain("<script>");
    for (const value of [
      approval.tool,
      approval.system,
      approval.initiatorId,
      approval.createdAt,
      approval.expiresAt,
    ])
      expect(page.html).toContain(value);
  });
  test("03 验收 9: 自批隐藏表单并明确提示，伪造提交由核心拒绝后回详情", async () => {
    const approval = await c.seed("company-reviewer", "tenant-casdoor-a");
    const self = await c.companyLogin();
    const path = `/approvals/${approval.id}/decision`;
    const initial = await companyDetail(self.cookie, approval.id);
    expect(initial.response.status).toBe(200);
    const notice = "这是你发起的审批单，不能自己批准或拒绝。";
    expect(initial.html).toContain(notice);
    expect(initial.html).not.toContain(`action="${path}"`);
    expect(initial.html).not.toContain('name="decision"');
    const auth = createWebAuth({ config: c.config, sessions: c.web.sessions, now: c.web.now });
    const session = await auth.authenticate(
      new Request(origin, { headers: { cookie: self.cookie } }),
    );
    const decide = vi.spyOn(c.approvals, "decide");
    try {
      for (const decision of ["approved", "denied"] as const) {
        const selfResult = await c.post(
          path,
          {
            csrf: auth.issueFormCsrf(session!, path, decision),
            decision,
          },
          self.cookie,
        );
        expect(selfResult.status).toBe(303);
        expect(selfResult.headers.get("location")).toBe(`/approvals/${approval.id}`);
        expect(decide).toHaveBeenLastCalledWith(session!.principal, approval.id, decision);
        expect(await decide.mock.results.at(-1)!.value).toEqual({
          kind: "refusal",
          reason: "self_approval",
        });
        const returned = await c.request(selfResult.headers.get("location")!, {
          headers: { cookie: self.cookie },
        });
        const html = await returned.text();
        expect(html).toContain("等待审批");
        expect(html).toContain(notice);
        expect(html).not.toContain(`action="${path}"`);
      }
    } finally {
      decide.mockRestore();
    }
    const other = await c.companyLogin("second");
    const page = await companyDetail(other.cookie, approval.id);
    const approve = formFields(page.html, path, "approved");
    const deny = formFields(page.html, path, "denied");
    for (const fields of [deny, approve, deny]) {
      const result = await c.post(path, fields, other.cookie);
      expect(result.status).toBe(303);
      expect(result.headers.get("location")).toBe(`/approvals/${approval.id}`);
      secure(result);
      const final = await companyDetail(other.cookie, approval.id);
      expect(final.html).toContain("已拒绝");
      expect(final.html).not.toContain(`action="${path}"`);
    }
    const expired = await c.seed("requester", "tenant-casdoor-a", -1);
    const expiredPage = await companyDetail(other.cookie, expired.id);
    expect(expiredPage.html).toContain("已过期");
    expect(expiredPage.html).not.toContain(`/approvals/${expired.id}/decision`);
  });
});

describe("03 验收 7: 网页会话失败关闭与 HEAD", () => {
  test("03 验收 7: 换号创建失败返回 503，明确重新登录并提供可用的新表单", async () => {
    const old = await f.login("old-user");
    const page = await f.request("/login?returnTo=%2Fdeliveries%2Ffailed");
    const fields = formFields(await page.text(), "/login");
    const preauth = page.headers.getSetCookie()[0].split(";", 1)[0];
    const actorToken = f.token("replacement");
    const create = vi
      .spyOn(f.web.sessions, "create")
      .mockRejectedValueOnce(new Error("private-db-marker"));
    try {
      const response = await f.post(
        "/login",
        { ...fields, integrationId: "integration-a", actorToken },
        `${preauth}; ${old.cookie}`,
      );
      expect(response.status).toBe(503);
      secure(response);
      const html = await response.text();
      expect(html).toContain(
        "登录没有完成；如果你之前已登录，原来的登录可能已经退出，请重新登录。",
      );
      expect(html).not.toContain("private-db-marker");
      expect(html).not.toContain(actorToken);
      expect(html).toContain(response.headers.get("x-trace-id"));
      const retryFields = formFields(html, "/login");
      expect(retryFields.csrf).not.toBe(fields.csrf);
      expect(retryFields.returnTo).toBe("/deliveries/failed");
      const cookies = response.headers.getSetCookie();
      expect(cookies).toHaveLength(1);
      expect(cookies[0]).toContain(`__Host-mortise-login=${retryFields.csrf};`);
      expect(cookies[0]).toContain("; Secure; HttpOnly; SameSite=Lax");
      expect((await f.request("/approvals", { headers: { cookie: old.cookie } })).status).toBe(303);
      const retry = await f.post(
        "/login",
        { ...retryFields, integrationId: "integration-a", actorToken },
        cookies[0].split(";", 1)[0],
      );
      expect(retry.status).toBe(303);
      expect(retry.headers.get("location")).toBe("/deliveries/failed");
      const cookie = retry.headers
        .getSetCookie()
        .find((c) => c.startsWith("__Host-mortise-session="))!
        .split(";", 1)[0];
      expect((await f.request("/deliveries/failed", { headers: { cookie } })).status).toBe(200);
    } finally {
      create.mockRestore();
    }
  });
  test("HEAD 不发 Cookie；未登录 POST 只返回详情，过期/撤销不清 Cookie", async () => {
    const head = await f.request("/login", { method: "HEAD" });
    expect(head.status).toBe(200);
    expect(head.headers.has("set-cookie")).toBe(false);
    expect(await head.text()).toBe("");
    secure(head);
    const path = `/approvals/${randomUUID()}`;
    const noSession = await f.post(`${path}/decision`, { decision: "approved", csrf: "x" });
    expect(noSession.status).toBe(303);
    expect(noSession.headers.get("location")).toBe(`/login?returnTo=${encodeURIComponent(path)}`);
    expect(noSession.headers.has("set-cookie")).toBe(false);
    const user = await f.login();
    const page = await f.request("/approvals", { headers: { cookie: user.cookie } });
    const logout = await f.post("/logout", formFields(await page.text(), "/logout"), user.cookie);
    expect(logout.status).toBe(303);
    expect(logout.headers.get("set-cookie")).toContain("Max-Age=0");
    secure(logout);
    for (const pagePath of ["/approvals", path, "/deliveries/failed"]) {
      const revoked = await f.request(pagePath, { headers: { cookie: user.cookie } });
      expect(revoked.status).toBe(303);
      expect(revoked.headers.has("set-cookie")).toBe(false);
    }
    const expiring = await f.login();
    f.setTime(new Date(Date.now() + 16 * 60_000));
    try {
      const expired = await f.request("/approvals", { headers: { cookie: expiring.cookie } });
      expect(expired.status).toBe(303);
      expect(expired.headers.has("set-cookie")).toBe(false);
    } finally {
      f.setTime(new Date());
    }
  });
  test("03 验收 7: 依赖故障固定 503 且不发会话 Cookie，登录故障仅换预认证", async () => {
    const user = await f.login();
    const page = await f.request("/approvals", { headers: { cookie: user.cookie } });
    const logoutFields = formFields(await page.text(), "/logout");
    const failures = [
      () => vi.spyOn(f.web.sessions, "find").mockRejectedValue(new Error("private-db-marker")),
      () => vi.spyOn(f.approvals, "listPending").mockRejectedValue(new Error("private-db-marker")),
      () =>
        vi
          .spyOn(f.web.failedDeliveries, "listFailed")
          .mockRejectedValue(new Error("private-db-marker")),
      () => vi.spyOn(f.web.sessions, "revoke").mockRejectedValue(new Error("private-db-marker")),
      () => vi.spyOn(f.web.sessions, "create").mockRejectedValue(new Error("private-db-marker")),
    ];
    for (const [i, fail] of failures.entries()) {
      const spy = fail();
      try {
        let response: Response;
        if (i === 3) response = await f.post("/logout", logoutFields, user.cookie);
        else if (i === 4) {
          const login = await f.request("/login");
          response = await f.post(
            "/login",
            {
              ...formFields(await login.text(), "/login"),
              integrationId: "integration-a",
              actorToken: f.token(),
            },
            login.headers.getSetCookie()[0].split(";", 1)[0],
          );
        } else
          response = await f.request(i === 2 ? "/deliveries/failed" : "/approvals", {
            headers: { cookie: user.cookie },
          });
        expect(response.status).toBe(503);
        secure(response);
        if (i === 4) {
          expect(response.headers.getSetCookie()).toHaveLength(1);
          expect(response.headers.getSetCookie()[0]).toMatch(/^__Host-mortise-login=/);
        } else expect(response.headers.has("set-cookie")).toBe(false);
        const text = await response.text();
        expect(text).toContain(i === 4 ? WEB_TEXT.loginUnavailable : WEB_TEXT.serviceError);
        expect(text).toContain(response.headers.get("x-trace-id"));
        expect(text).not.toContain("private-db-marker");
      } finally {
        spy.mockRestore();
      }
    }
  });
});

describe("03 验收 8: 网页安全头、CSRF、Cookie 隔离与跳转", () => {
  test("来源、表单解析和绑定令牌任一失败不调用核心", async () => {
    const approval = await c.seed("requester", "tenant-casdoor-a");
    const user = await c.companyLogin();
    const path = `/approvals/${approval.id}/decision`;
    const page = await companyDetail(user.cookie, approval.id);
    const fields = formFields(page.html, path, "approved");
    const decide = vi.spyOn(c.approvals, "decide");
    try {
      for (const headers of [
        { origin: "null" },
        { origin: "https://attacker.invalid" },
        { origin },
        { origin, "sec-fetch-site": "cross-site" },
        { origin, "sec-fetch-site": "same-site" },
      ] as Record<string, string>[]) {
        const result = await c.post(
          path,
          headers["sec-fetch-site"] || headers.origin !== origin
            ? fields
            : { ...fields, csrf: "forged" },
          user.cookie,
          headers,
        );
        expect(result.status).toBe(403);
        secure(result);
      }
      const missingOrigin = await c.request(path, {
        method: "POST",
        headers: { cookie: user.cookie, "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams(fields),
      });
      expect(missingOrigin.status).toBe(403);
      for (const badFields of [
        { ...fields, csrf: "" },
        { ...fields, decision: "denied" },
        { ...fields, csrf: formFields(page.html, "/logout").csrf },
      ])
        expect((await c.post(path, badFields, user.cookie)).status).toBe(403);
      for (const [body, status, contentType] of [
        ["decision=approved&csrf=x&csrf=y", 400, "application/x-www-form-urlencoded"],
        ["decision=approved&csrf=%XX", 400, "application/x-www-form-urlencoded"],
        ["decision=approved&csrf=%FF", 400, "application/x-www-form-urlencoded"],
        ["decision=approved&tenantId=x", 400, "application/x-www-form-urlencoded"],
        ["{}", 415, "application/json"],
        ["csrf=" + "x".repeat(32768), 413, "application/x-www-form-urlencoded"],
        ["csrf=" + "x".repeat(1024 * 1024), 413, "application/x-www-form-urlencoded"],
      ] as const) {
        const result = await c.request(path, {
          method: "POST",
          headers: { origin, cookie: user.cookie, "content-type": contentType },
          body,
        });
        expect(result.status).toBe(status);
        secure(result);
      }
      expect(decide).not.toHaveBeenCalled();
    } finally {
      decide.mockRestore();
    }
  });
  test("Cookie 不认证 API/MCP；登录 returnTo 仅白名单；错误不回填令牌", async () => {
    const user = await f.login();
    for (const path of ["/api/v1/tools/demo_read", "/api/openapi-3.1.json", "/mcp"]) {
      const result = await f.request(path, {
        method: path.includes("openapi") ? "GET" : "POST",
        headers: { cookie: user.cookie, "content-type": "application/json" },
        ...(path.includes("openapi") ? {} : { body: "{}" }),
      });
      expect(result.status).toBe(401);
    }
    for (const target of [
      "/deliveries/failed",
      `/approvals/${randomUUID()}`,
      "https://evil.invalid",
      "//evil.invalid",
      "%2Fapprovals",
      "/logout",
      "/approvals?x=y",
    ]) {
      const result = await f.login("reviewer", "reviewer", "tenant-a", target);
      expect(result.result.headers.get("location")).toBe(
        target.startsWith("/approvals/") || target === "/deliveries/failed" ? target : "/approvals",
      );
      secure(result.result);
    }
    const page = await f.request("/login");
    const preauth = page.headers.getSetCookie()[0];
    const fields = formFields(await page.text(), "/login");
    for (const csrf of [fields.csrf, "forged"]) {
      const response = await f.post(
        "/login",
        { ...fields, csrf, integrationId: "integration-a", actorToken: "bad-token-marker" },
        preauth.split(";", 1)[0],
      );
      expect(response.status).toBe(csrf === fields.csrf ? 401 : 403);
      secure(response);
      expect(response.headers.get("set-cookie")).not.toBe(preauth);
      const html = await response.text();
      expect(html).toContain(csrf === fields.csrf ? WEB_TEXT.loginInvalid : WEB_TEXT.loginStale);
      expect(html).not.toContain("bad-token-marker");
    }
  });
  test("流式网页正文超过 32 KiB 即拒绝，不等待 EOF 或继续缓冲", async () => {
    let controller: ReadableStreamDefaultController<Uint8Array>;
    const cancelled = vi.fn();
    const body = new ReadableStream<Uint8Array>({
      start(value) {
        controller = value;
        value.enqueue(new Uint8Array(32769).fill(65));
      },
      cancel: cancelled,
    });
    const request = new Request(`${origin}/login`, {
      method: "POST",
      headers: {
        host: new URL(origin).host,
        origin,
        "content-type": "application/x-www-form-urlencoded",
      },
      body,
      duplex: "half",
    } as RequestInit);
    const response = f.app.request(request);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const result = await Promise.race([
        response,
        new Promise<null>((resolve) => {
          timer = setTimeout(() => resolve(null), 500);
        }),
      ]);
      expect(result?.status).toBe(413);
      secure(result!);
      expect(cancelled).toHaveBeenCalledOnce();
    } finally {
      clearTimeout(timer);
      if (!cancelled.mock.calls.length) controller!.close();
      await response;
    }
  });

  test("登录缺失或空 CSRF 固定 403，并更换预认证凭据", async () => {
    const page = await f.request("/login");
    const fields = formFields(await page.text(), "/login");
    const cookie = page.headers.getSetCookie()[0].split(";", 1)[0];
    const create = vi.spyOn(f.web.sessions, "create");
    try {
      for (const csrfFields of [{ csrf: "" }, {}] as Record<string, string>[]) {
        const result = await f.post(
          "/login",
          {
            integrationId: "integration-a",
            actorToken: f.token(),
            returnTo: fields.returnTo,
            ...csrfFields,
          },
          cookie,
        );
        expect(result.status).toBe(403);
        secure(result);
        expect(await result.text()).toContain(WEB_TEXT.loginStale);
        expect(result.headers.get("set-cookie")).toContain("__Host-mortise-login=");
      }
      expect(create).not.toHaveBeenCalled();
    } finally {
      create.mockRestore();
    }
  });

  test("CSS 和空失败列表可用，web 关闭时所有网页路由均不存在", async () => {
    expect(WEB_CSS_PATH).toMatch(/^\/assets\/web\.[0-9a-f]{12}\.css$/);
    const page = await f.request("/login");
    expect(await page.text()).toContain(`href="${WEB_CSS_PATH}"`);
    const css = await f.request(WEB_CSS_PATH);
    expect(css.headers.get("content-type")).toBe("text/css; charset=utf-8");
    expect(await css.text()).toBe(WEB_CSS);
    // 地址带内容哈希，可以长期缓存；其余安全头照旧。
    for (const [key, value] of Object.entries(WEB_HEADERS))
      expect(css.headers.get(key)).toBe(key === "cache-control" ? WEB_CSS_CACHE : value);
    expect((await f.request("/assets/web.css")).status).toBe(404);
    const user = await f.login();
    const failed = await f.request("/deliveries/failed", { headers: { cookie: user.cookie } });
    expect(await failed.text()).toContain(WEB_TEXT.emptyFailed);
    secure(failed);
    const closed = createHttpApp({ ...f, config: { ...f.config, web: undefined } });
    for (const [method, path] of [
      ["GET", "/login"],
      ["HEAD", "/login"],
      ["POST", "/login"],
      ["POST", "/logout"],
      ["GET", "/approvals"],
      ["GET", `/approvals/${randomUUID()}`],
      ["POST", `/approvals/${randomUUID()}/decision`],
      ["GET", "/deliveries/failed"],
      ["GET", WEB_CSS_PATH],
    ])
      expect(
        (
          await closed.request(`${origin}${path}`, {
            method,
            headers: { host: new URL(origin).host },
          })
        ).status,
      ).toBe(404);
  });
  test("Node 提前拒绝来源仍返回网页安全头", async () => {
    const server = createHttpServer(f);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("Expected TCP address");
      f.config.allowedHosts.push(`127.0.0.1:${address.port}`);
      const response = await fetch(`http://127.0.0.1:${address.port}/login`, {
        method: "POST",
        headers: { origin: "null" },
        body: "csrf=x",
      });
      expect(response.status).toBe(403);
      secure(response);
      expect(response.headers.get("content-type")).toContain("text/html");
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

test("mcp-consent 接口第 8 节、interactive-demo 验收 10: 每个可选功能只认自己的页面，关着的都不认", () => {
  // 旧版本按位置收布尔值。这里不绑参数类型，好让旧代码由断言判错，而不是类型检查中止整个进程。
  const { webRoute } = webRoutes as unknown as {
    webRoute(path: string, on: Record<string, boolean>): string | undefined;
  };
  const id = "01981e2c-0000-7000-8000-000000000001";
  const pages = {
    oidc: [["/login/oidc/start"], ["/login/oidc/callback"]],
    consent: [["/oauth/authorize"], [`/oauth/grants/${id}/revoke`, "/oauth/grants/{id}/revoke"]],
    interactive: [["/approvals/demo/start"], [`/approvals/${id}/retry`, "/approvals/{id}/retry"]],
  };
  for (const [feature, routes] of Object.entries(pages))
    for (const [path, label = path] of routes)
      for (const on of Object.keys(pages))
        expect(webRoute(path, { [on]: true }), `${path} ${on}`).toBe(
          on === feature ? label : undefined,
        );
  expect(webRoute(`/approvals/${id}`, {})).toBe("/approvals/{id}");
});
