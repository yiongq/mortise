// 浏览器和回环客户端都发真 HTTP。沿用 helpers.companyLogin，只将上游登录重定向替换为
// oidc-fixture 签发的一次性回调。最终确认 POST、CSP、303 和客户端收件都由 Chrome 处理。
import { createServer } from "node:http";
import { expect, test, type Page } from "@playwright/test";
import { checkTestDatabase } from "../../packages/core/test/pg-global-setup.js";
import {
  closeServer,
  employee,
  listen,
  startConsent,
  type Consent,
} from "../server/mcp-consent-flow-fixture.js";
import { ISSUER } from "../server/oauth-fixture.js";

let service: Consent;
test.beforeAll(async () => {
  await checkTestDatabase(process.env.TEST_DATABASE_URL);
  service = await startConsent();
});
test.afterAll(async () => {
  await service?.close();
});

async function choose(page: Page, choice: "允许" | "拒绝", omitCsrf = false) {
  const received: URLSearchParams[] = [];
  const receiver = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (url.pathname === "/back") received.push(url.searchParams);
    res.writeHead(200, { "content-type": "text/plain", "cache-control": "no-store" });
    res.end("done");
  });
  const port = await listen(receiver);
  try {
    const client = await service.client(`http://127.0.0.1:${port}/back`, "<b>Desktop</b>");
    await page.route(
      (url) => url.origin === service.origin && url.pathname === "/oauth/authorize",
      async (route) => {
        if (route.request().method() !== "GET") return route.continue();
        const start = await route.fetch({ maxRedirects: 0 });
        const location = start.headers().location ?? "";
        if (start.status() !== 303 || !location.startsWith(`${ISSUER}/login/oauth/authorize?`))
          return route.fulfill({ status: 400, body: "Expected login" });
        const { callback } = service.as.authorize(location, employee);
        return route.fulfill({
          response: start,
          headers: { ...start.headers(), location: service.origin + callback },
        });
      },
    );
    // Only public authorization parameters. Never navigate with a verifier, code or token.
    const {
      client_id,
      redirect_uri,
      response_type,
      code_challenge,
      code_challenge_method,
      state,
      resource,
    } = client.params;
    const path = `/oauth/authorize?${new URLSearchParams({ client_id, redirect_uri, response_type, code_challenge, code_challenge_method, state, resource })}`;
    await page.goto(`${service.origin}${path}`);
    await expect(page.locator("body")).toContainText("<b>Desktop</b> 想以你的身份使用 Mortise");
    await expect(page.locator("body")).not.toContainText("自称");
    await expect(page.locator("body")).toContainText("名称由客户端填写");
    await expect(page.locator("body")).toContainText(client.params.redirect_uri);
    await expect(page.locator("body")).toContainText(
      "跳回你这台电脑上的程序；本机任何程序都能用这个地址",
    );
    if (omitCsrf)
      await page
        .locator('input[name="csrf"]')
        .evaluateAll((inputs) => inputs.forEach((input) => input.remove()));
    const submitted = page.waitForResponse(
      (r) => r.request().method() === "POST" && new URL(r.url()).origin === service.origin,
    );
    await page.getByRole("button", { name: choice, exact: true }).click();
    const response = await submitted;
    if (omitCsrf) {
      expect(response.status()).toBe(403);
      expect("location" in response.headers()).toBe(false);
      expect(received.length).toBe(0);
      return;
    }
    expect(response.status()).toBe(303);
    await expect(page.locator("body")).toHaveText("done");
    expect(received.length).toBe(1);
    const back = received[0];
    expect(back.get("state")).toBe(client.params.state);
    if (choice === "拒绝") {
      expect(back.get("error")).toBe("access_denied");
      expect(back.has("code")).toBe(false);
    } else {
      expect(back.has("error")).toBe(false);
      expect(Boolean(back.get("code"))).toBe(true);
      expect((await client.exchange(back.get("code")!)).status).toBe(200);
    }
  } finally {
    await closeServer(receiver);
  }
}

test("mcp-consent 验收 7: 拒绝后浏览器跳回本机，只回错误和原 state", async ({ page }) => {
  await choose(page, "拒绝");
});
test("mcp-consent 验收 7: 缺少防跨站令牌时不跳回本机", async ({ page }) => {
  await choose(page, "拒绝", true);
});
test("mcp-consent 验收 8: 允许后浏览器跳回本机，授权码能用", async ({ page }) => {
  await choose(page, "允许");
});
