import { randomUUID } from "node:crypto";
import type { Locator, Page, Response } from "@playwright/test";
import { expect, type Harness } from "./fixture.js";

/** Only public application paths. Credential-bearing URLs must never enter step titles. */
export function visitPublicPage(page: Page, service: { origin: string }, path: string) {
  if (!/^\/(?:login|approvals(?:\/[a-f0-9-]+)?|deliveries\/failed)$/.test(path))
    throw new Error("not a public page");
  return page.goto(`${service.origin}${path}`);
}

export function formAt(page: Page, path: string, decision?: string): Locator {
  const forms = page.locator(`form[action="${path}"]`);
  return decision
    ? forms.filter({ has: page.locator(`[name="decision"][value="${decision}"]`) })
    : forms;
}

export async function formFields(form: Locator): Promise<Record<string, string>> {
  return form.evaluate((element) => {
    const htmlForm = element as HTMLFormElement;
    const submitter = htmlForm.querySelector<HTMLButtonElement | HTMLInputElement>(
      'button[type="submit"], input[type="submit"], button:not([type])',
    );
    return Object.fromEntries(new FormData(htmlForm, submitter).entries()) as Record<
      string,
      string
    >;
  });
}

export async function submit(page: Page, form: Locator, path: string): Promise<Response> {
  const response = page.waitForResponse(
    (r) => new URL(r.url()).pathname === path && r.request().method() === "POST",
  );
  await form.locator('button[type="submit"], input[type="submit"], button:not([type])').click();
  return response;
}

export async function login(
  page: Page,
  harness: Harness,
  returnTo = "/approvals",
  postedReturnTo?: string,
) {
  const token = harness.token("reviewer");
  await page.goto(`${harness.origin}/login?returnTo=${encodeURIComponent(returnTo)}`);
  const tokenLogin = page.locator("details:not([open])").filter({ has: formAt(page, "/login") });
  if (await tokenLogin.count()) await tokenLogin.locator("summary").click();
  const form = formAt(page, "/login");
  if (!(await form.isVisible()))
    await page.getByText("用集成令牌登录（只能查看）", { exact: true }).click();
  const integration = form.locator('[name="integrationId"]');
  if (await integration.evaluate((element) => element.tagName === "SELECT"))
    await integration.selectOption(harness.integrationId);
  else if (await integration.evaluate((element) => (element as HTMLInputElement).type === "hidden"))
    expect(await integration.inputValue()).toBe(harness.integrationId);
  else await integration.fill(harness.integrationId);
  // fill() includes its value in Playwright report titles even with tracing disabled.
  await form.locator('[name="actorToken"]').evaluate((input, value) => {
    (input as HTMLInputElement).value = value;
  }, token);
  if (postedReturnTo !== undefined)
    await form.locator('[name="returnTo"]').evaluate((input, value) => {
      (input as HTMLInputElement).value = value;
    }, postedReturnTo);
  const response = await submit(page, form, "/login");
  expect(response.status()).toBe(303);
  expect(response.headers()["cache-control"]).toContain("no-store");
  // 只断言布尔结果：失败消息会进报告，不能带出令牌原值。
  const locationLeaksToken = (response.headers()["location"] ?? "").includes(token);
  expect(locationLeaksToken, "登录跳转地址不含令牌").toBe(false);
  await page.waitForURL((url) => url.pathname !== "/login");
  return response;
}

/**
 * The whole company login (approval-decision-channel) in the browser. The start request goes to
 * the real server; its answer reaches the browser as sent (login Cookie included), except that the
 * redirect points straight at the callback the fake Casdoor gives for that authorization request,
 * since nothing serves the authorization page. The browser then follows the callback with its own
 * Cookie and lands on `returnTo` with a session that may decide.
 */
export async function companyLogin(
  page: Page,
  harness: Harness,
  returnTo = "/approvals",
  sub = "synthetic-company-reviewer",
) {
  const isStart = (url: URL) =>
    url.origin === harness.origin && url.pathname === "/login/oidc/start";
  let authorized = false;
  await page.route(isStart, async (route) => {
    const start = await route.fetch({ maxRedirects: 0 });
    const location = start.headers()["location"] ?? "";
    if (start.status() !== 303 || !location.startsWith(`${harness.authorizationEndpoint}?`))
      return route.fulfill({ response: start });
    const { callback } = harness.authorize(location, {
      organization: harness.organization,
      sub,
      roles: [{ owner: harness.organization, name: "approver" }],
    });
    authorized = true;
    return route.fulfill({
      response: start,
      headers: { ...start.headers(), location: `${harness.origin}${callback}` },
    });
  });
  try {
    const callback = page.waitForResponse(
      (r) => new URL(r.url()).pathname === "/login/oidc/callback",
    );
    // Public: the organization and where to land, nothing that authenticates.
    const path = `/login/oidc/start?${new URLSearchParams({ org: harness.organization, returnTo })}`;
    await page.goto(`${harness.origin}${path}`);
    expect(authorized).toBe(true);
    const response = await callback;
    expect(response.status()).toBe(303);
    expect(response.headers()["location"]).toBe(returnTo);
    await page.waitForURL(`${harness.origin}${returnTo}`);
    return response;
  } finally {
    await page.unroute(isStart);
  }
}

/** A pending ticket in the company tenant, raised by its service account. */
export async function pending(page: Page, harness: Harness, value = "synthetic-browser-value") {
  const args = { id: randomUUID(), value };
  const headers = harness.serviceHeaders;
  const response = await page.request.post(`${harness.origin}/api/v1/tools/demo_write`, {
    headers,
    data: args,
  });
  expect(response.status()).toBe(200);
  const result = await response.json();
  expect(result).toMatchObject({ kind: "pending", reason: "approval_required" });
  expect(result.approvalId).toMatch(/^[0-9a-f-]{36}$/);
  return {
    args,
    headers,
    id: result.approvalId as string,
    path: `/approvals/${result.approvalId}`,
  };
}

export function expectWebHeaders(headers: Record<string, string>) {
  expect(headers["cache-control"]).toContain("no-store");
  expect(headers["referrer-policy"]).toBe("same-origin");
  const directives = new Map(
    headers["content-security-policy"]
      ?.split(";")
      .filter((v) => v.trim())
      .map((v) => {
        const [name, ...values] = v.trim().split(/\s+/);
        return [name, values.join(" ")];
      }),
  );
  for (const [name, value] of Object.entries({
    "default-src": "'none'",
    "form-action": "'self'",
    "frame-ancestors": "'none'",
    "base-uri": "'none'",
  }))
    expect(directives.get(name)).toBe(value);
  if (directives.has("style-src")) expect(directives.get("style-src")).toBe("'self'");
  expect([...directives.keys()].filter((name) => name !== "style-src").sort()).toEqual([
    "base-uri",
    "default-src",
    "form-action",
    "frame-ancestors",
  ]);
}

export async function expectPending(harness: Harness, id: string) {
  expect(await harness.approvalStatus(id)).toBe("pending");
}
