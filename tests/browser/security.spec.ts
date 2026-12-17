import type { Page } from "@playwright/test";
import { test, expect, type Harness } from "./fixture.js";
import {
  companyLogin,
  expectPending,
  expectWebHeaders,
  formAt,
  formFields,
  login,
  pending,
  submit,
} from "./helpers.js";

test.describe("03 验收 8: 浏览器 Cookie、CSRF、CSP 和跳转", () => {
  test("Chrome 接受回环 Secure Cookie，正常登录/登出且 Cookie 不能认证 API", async ({
    page,
    context,
    harness,
  }) => {
    const response = await page.goto(`${harness.origin}/login`);
    expectWebHeaders(await response!.allHeaders());
    const preauth = (await context.cookies()).find(
      (cookie) => cookie.name === "__Host-mortise-login",
    );
    const { value: _preauthValue, ...preauthAttributes } = preauth ?? { value: "" };
    expect(preauthAttributes).toMatchObject({
      secure: true,
      httpOnly: true,
      sameSite: "Lax",
      path: "/",
      domain: "127.0.0.1",
    });
    const setCookie = (await response!.headerValues("set-cookie")).find((value) =>
      value.startsWith("__Host-mortise-login="),
    );
    expect(setCookie !== undefined, "登录页设置预认证 Cookie").toBe(true);
    expect(/;\s*Domain=/i.test(setCookie ?? ""), "预认证 Cookie 不带 Domain").toBe(false);
    const maxAge = Number(/Max-Age=(\d+)/i.exec(setCookie!)?.[1]);
    expect(maxAge).toBeGreaterThan(0);
    expect(maxAge).toBeLessThanOrEqual(300);
    const fields = await formFields(formAt(page, "/login"));
    expect(fields.csrf === preauth?.value).toBe(true);
    const scriptSeesLogin = (await page.evaluate(() => document.cookie)).includes(
      "__Host-mortise-login",
    );
    expect(scriptSeesLogin, "页面脚本读不到预认证 Cookie").toBe(false);

    const loggedIn = await login(page, harness);
    const cookies = await context.cookies();
    const session = cookies.find((cookie) => cookie.name === "__Host-mortise-session");
    // 比较属性前去掉 value，失败消息才不会带出会话值。
    const { value: _sessionValue, ...sessionAttributes } = session ?? { value: "" };
    expect(sessionAttributes).toMatchObject({
      secure: true,
      httpOnly: true,
      sameSite: "Lax",
      path: "/",
      domain: "127.0.0.1",
    });
    expect(session?.value.startsWith("v1.")).toBe(true);
    expect(session!.value.length).toBeLessThan(512);
    const sessionHeader = (await loggedIn.headerValues("set-cookie")).find((value) =>
      value.startsWith("__Host-mortise-session="),
    );
    // 只断言布尔结果：失败消息会进报告，不能带出 Cookie 原值。
    expect(sessionHeader !== undefined, "登录响应设置会话 Cookie").toBe(true);
    expect(/;\s*Domain=/i.test(sessionHeader ?? ""), "会话 Cookie 不带 Domain").toBe(false);
    expect(cookies.some((cookie) => cookie.name === "__Host-mortise-login")).toBe(false);
    const scriptSeesSession = (await page.evaluate(() => document.cookie)).includes(
      "__Host-mortise-session",
    );
    expect(scriptSeesSession, "页面脚本读不到会话 Cookie").toBe(false);

    // context.request uses the real browser Cookie jar, with no platform/actor headers.
    // 02 的审批 JSON 只有单据路径（没有列表路由），用一张不存在的规范 UUID 证明 Cookie 不能当身份。
    for (const path of [
      "/api/openapi-3.1.json",
      "/api/openapi-3.0.json",
      "/api/v1/approvals/00000000-0000-4000-8000-000000000000",
    ])
      expect(
        (await page.request.get(`${harness.origin}${path}`, { maxRedirects: 0 })).status(),
      ).toBe(401);
    for (const path of ["/api/v1/tools/demo_read", "/mcp"])
      expect(
        (
          await page.request.post(`${harness.origin}${path}`, {
            data: { id: "synthetic" },
            maxRedirects: 0,
          })
        ).status(),
      ).toBe(401);
    const logout = await submit(page, formAt(page, "/logout"), "/logout");
    expect(logout.status()).toBe(303);
    expect(logout.headers()["location"]).toBe("/login");
    await page.waitForURL(`${harness.origin}/login`);
    expect(
      (await context.cookies()).some((cookie) => cookie.name === "__Host-mortise-session"),
    ).toBe(false);
    // A fresh network request, not a browser back/forward snapshot, proves revocation.
    const revoked = await page.request.get(`${harness.origin}/approvals`, {
      headers: { cookie: `__Host-mortise-session=${session!.value}` },
      maxRedirects: 0,
    });
    expect([302, 303]).toContain(revoked.status());
    expect(new URL(revoked.headers()["location"], harness.origin).pathname).toBe("/login");
  });

  test("有效 Cookie/CSRF 仍拒绝跨站、null、缺 Origin 与错误 Fetch Metadata", async ({
    page,
    harness,
  }) => {
    const item = await pending(page, harness);
    const sources: Record<string, string>[] = [
      { origin: harness.attackerOrigin, "sec-fetch-site": "cross-site" },
      { origin: "null" },
      {},
      { origin: harness.origin, "sec-fetch-site": "cross-site" },
      { origin: harness.origin, "sec-fetch-site": "same-site" },
    ];
    await page.goto(`${harness.origin}/login`);
    const fields = {
      ...(await formFields(formAt(page, "/login"))),
      integrationId: harness.integrationId,
      actorToken: harness.token("reviewer"),
    };
    for (const headers of sources) {
      const result = await page.request.post(`${harness.origin}/login`, {
        headers,
        form: fields,
        maxRedirects: 0,
      });
      expect(result.status()).toBe(403);
      expectWebHeaders(result.headers());
      expect(
        (await page.context().cookies()).some((cookie) => cookie.name === "__Host-mortise-session"),
      ).toBe(false);
    }
    await companyLogin(page, harness, item.path);
    for (const path of ["/logout", `${item.path}/decision`]) {
      const form = formAt(page, path, path.endsWith("/decision") ? "approved" : undefined);
      const values = await formFields(form);
      for (const headers of sources) {
        const result = await page.request.post(`${harness.origin}${path}`, {
          headers,
          form: values,
          maxRedirects: 0,
        });
        expect(result.status()).toBe(403);
        expectWebHeaders(result.headers());
        await expectPending(harness, item.id);
        expect(
          (await page.request.get(`${harness.origin}${item.path}`, { maxRedirects: 0 })).status(),
        ).toBe(200);
      }
    }
    // Sec-Fetch-Site may be absent; exact Origin plus a bound valid token is sufficient.
    const approved = await page.request.post(`${harness.origin}${item.path}/decision`, {
      headers: { origin: harness.origin },
      form: await formFields(formAt(page, `${item.path}/decision`, "approved")),
      maxRedirects: 0,
    });
    expect(approved.status()).toBe(303);
    expect(await harness.approvalStatus(item.id)).toBe("approved");
  });

  for (const opaque of [false, true]) {
    test(`${opaque ? "sandbox 表单发送 Origin:null" : "真实跨站表单"}不能登录、登出或决定`, async ({
      page,
      context,
      harness,
    }) => {
      const item = await pending(page, harness);
      await page.goto(`${harness.origin}/login`);
      const loginFields = {
        ...(await formFields(formAt(page, "/login"))),
        integrationId: harness.integrationId,
        actorToken: harness.token("reviewer"),
      };
      await attack(page, harness, "/login", loginFields, opaque);
      expect(
        (await context.cookies()).some((cookie) => cookie.name === "__Host-mortise-session"),
      ).toBe(false);
      await companyLogin(page, harness, item.path);
      const logoutFields = await formFields(formAt(page, "/logout"));
      const decisionFields = await formFields(formAt(page, `${item.path}/decision`, "approved"));
      await attack(page, harness, "/logout", logoutFields, opaque);
      expect(
        (await page.request.get(`${harness.origin}${item.path}`, { maxRedirects: 0 })).status(),
      ).toBe(200);
      await attack(page, harness, `${item.path}/decision`, decisionFields, opaque);
      await expectPending(harness, item.id);
    });
  }

  test("同源表单仍需 CSRF，并绑定会话、路径和决定", async ({ page, harness }) => {
    const item = await pending(page, harness);
    await page.goto(`${harness.origin}/login`);
    const fields = {
      ...(await formFields(formAt(page, "/login"))),
      integrationId: harness.integrationId,
      actorToken: harness.token("reviewer"),
    };
    for (const csrf of ["", "v1.0.invalid.invalid"]) {
      expect(
        (
          await page.request.post(`${harness.origin}/login`, {
            headers: { origin: harness.origin },
            form: { ...fields, csrf },
            maxRedirects: 0,
          })
        ).status(),
      ).toBe(403);
    }
    await companyLogin(page, harness, item.path);
    const decision = await formFields(formAt(page, `${item.path}/decision`, "approved"));
    const logout = await formFields(formAt(page, "/logout"));
    for (const invalid of [
      { ...decision, csrf: "" },
      { ...decision, csrf: "v1.0.invalid.invalid" },
      { ...decision, csrf: logout.csrf },
      { ...decision, decision: "denied" },
    ]) {
      expect(
        (
          await page.request.post(`${harness.origin}${item.path}/decision`, {
            headers: { origin: harness.origin },
            form: invalid,
            maxRedirects: 0,
          })
        ).status(),
      ).toBe(403);
      await expectPending(harness, item.id);
    }
    expect(
      (
        await page.request.post(`${harness.origin}/logout`, {
          headers: { origin: harness.origin },
          form: { csrf: decision.csrf },
          maxRedirects: 0,
        })
      ).status(),
    ).toBe(403);
    // Re-login creates a new sid; an old session's correctly signed token must fail.
    await companyLogin(page, harness, item.path);
    expect(
      (
        await page.request.post(`${harness.origin}${item.path}/decision`, {
          headers: { origin: harness.origin },
          form: decision,
          maxRedirects: 0,
        })
      ).status(),
    ).toBe(403);
    await expectPending(harness, item.id);
    expect(
      (
        await submit(page, formAt(page, `${item.path}/decision`, "denied"), `${item.path}/decision`)
      ).status(),
    ).toBe(303);
    expect(await harness.approvalStatus(item.id)).toBe("denied");
  });

  test("原文 XSS 被转义，三屏和登录页具备固定 CSP 且没有脚本", async ({ page, harness }) => {
    const payload = '<img src=x onerror="window.__xss=1"><script>window.__xss=1</script>&"';
    const item = await pending(page, harness, payload);
    await companyLogin(page, harness, item.path);
    for (const path of [item.path, "/approvals", "/deliveries/failed", "/login"]) {
      const response = await page.goto(`${harness.origin}${path}`);
      expect(response!.status()).toBe(200);
      expectWebHeaders(await response!.allHeaders());
      await expect(page.locator("script, [onerror], [onload]")).toHaveCount(0);
      expect(await page.evaluate(() => Reflect.get(window, "__xss"))).toBeUndefined();
      if (path === item.path) {
        await page.getByText("查看参数原文（JSON）", { exact: true }).click();
        const rendered = await page.locator("body").innerText();
        expect(rendered).toContain(JSON.stringify(payload).slice(1, -1));
        expect(await response!.text()).toContain("&lt;img");
        expect(await response!.text()).not.toContain("<img src=x");
        await expect(page.locator('img[src="x"]')).toHaveCount(0);
      }
    }
    // Exercise the browser's CSP enforcement, not just the response header string.
    const violated = page.evaluate(
      () =>
        new Promise<string>((resolve) => {
          document.addEventListener(
            "securitypolicyviolation",
            (event) => resolve(event.effectiveDirective),
            { once: true },
          );
          const script = document.createElement("script");
          script.textContent = "window.__xss=1";
          document.body.append(script);
        }),
    );
    expect(await violated).toBe("script-src-elem");
    expect(await page.evaluate(() => Reflect.get(window, "__xss"))).toBeUndefined();
  });

  test("returnTo 的 GET 和 POST 都仅允许三类原样站内目的页", async ({ page, harness }) => {
    const item = await pending(page, harness);
    for (const destination of ["/approvals", "/deliveries/failed", item.path]) {
      const response = await login(page, harness, destination);
      expect(response.headers()["location"]).toBe(destination);
      await expect(page).toHaveURL(`${harness.origin}${destination}`);
    }
    for (const invalid of [
      "https://example.invalid/",
      "//example.invalid/",
      "/\\example.invalid/",
      "/approvals?next=x",
      "/approvals\n",
      "%2Fapprovals",
      "/api/v1/approvals",
      "/logout",
      "/approvals/not-a-uuid",
    ]) {
      const fromQuery = await login(page, harness, invalid);
      expect(fromQuery.headers()["location"]).toBe("/approvals");
      await expect(page).toHaveURL(`${harness.origin}/approvals`);
      const fromBody = await login(page, harness, "/approvals", invalid);
      expect(fromBody.headers()["location"]).toBe("/approvals");
      await expect(page).toHaveURL(`${harness.origin}/approvals`);
    }
  });
});

async function attack(
  page: Page,
  harness: Harness,
  path: string,
  fields: Record<string, string>,
  opaque: boolean,
) {
  await page.goto(harness.attackerOrigin);
  await page.evaluate(
    ({ action, values, sandboxed }) => {
      const form = document.createElement("form");
      form.method = "POST";
      form.action = action;
      for (const [name, value] of Object.entries(values)) {
        const input = document.createElement("input");
        input.type = "hidden";
        input.name = name;
        input.value = value;
        form.append(input);
      }
      const button = document.createElement("button");
      button.type = "submit";
      button.textContent = "Synthetic attack";
      form.append(button);
      if (sandboxed) {
        const frame = document.createElement("iframe");
        frame.sandbox.add("allow-forms");
        frame.srcdoc = `<!doctype html><body>${form.outerHTML}</body>`;
        document.body.append(frame);
      } else document.body.append(form);
    },
    { action: `${harness.origin}${path}`, values: fields, sandboxed: opaque },
  );
  const received = page.waitForResponse(
    (response) =>
      response.url() === `${harness.origin}${path}` && response.request().method() === "POST",
  );
  if (opaque)
    await page.frameLocator("iframe").getByRole("button", { name: "Synthetic attack" }).click();
  else await page.getByRole("button", { name: "Synthetic attack" }).click();
  const response = await received;
  const headers = await response.request().allHeaders();
  expect(headers["origin"]).toBe(opaque ? "null" : harness.attackerOrigin);
  expect(headers["sec-fetch-site"]).toBe("cross-site");
  expect(response.status()).toBe(403);
}
