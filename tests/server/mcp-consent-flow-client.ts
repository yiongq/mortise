// 通过真实页面的表单及回跳验证授权结果，测试替身只在 mcp-consent-flow-fixture.ts。
import { randomUUID } from "node:crypto";
import { expect } from "vitest";
import { employee, type Consent } from "./mcp-consent-flow-fixture.js";
import { ISSUER, WEB_A } from "./oauth-fixture.js";
import type { GrantOptions } from "./oidc-fixture.js";
import { formFields } from "./web-route-fixture.js";
export function required(value?: string | null) {
  if (!value) throw new Error("Missing OAuth response field");
  return value;
}
export function cookieOf(response: Response, name: string) {
  return required(
    response.headers
      .getSetCookie()
      .find((c) => c.startsWith(`__Host-mortise-${name}=`))
      ?.split(";", 1)[0],
  );
}
export function flow(f: Consent) {
  function target(response: Response) {
    expect(response.status).toBe(303);
    return new URL(required(response.headers.get("location")), f.origin);
  }
  function page(path: string, cookie: string) {
    return f.request(path, { headers: { cookie } });
  }
  async function login(start: Response, grant: GrantOptions = employee) {
    const auth = target(start);
    expect(auth.origin + auth.pathname).toBe(`${ISSUER}/login/oauth/authorize`);
    expect(auth.searchParams.get("prompt")).toBe("login");
    expect(auth.searchParams.get("client_id")).toBe(WEB_A);
    const { callback } = f.as.authorize(auth.href, grant);
    return page(callback, cookieOf(start, "oidc"));
  }

  async function confirmation(
    client: Awaited<ReturnType<Consent["client"]>>,
    cookie = "",
    grant: GrantOptions = employee,
  ) {
    const done = await login(await page(client.path, cookie), grant);
    const session = cookieOf(done, "session");
    const next = target(done);
    expect(next.origin + next.pathname).toBe(`${f.origin}/oauth/continue`);
    required(next.searchParams.get("request"));
    const response = await page(next.href, session);
    expect(response.status).toBe(200);
    return { session, next, html: await response.text() };
  }
  function decision(html: string, choice: "allow" | "deny") {
    const form = [...html.matchAll(/<form\b[^>]*action="([^"]+)"[^>]*>([\s\S]*?)<\/form>/g)].find(
      (m) => m[2].includes(`value="${choice}"`),
    );
    const action = required(form?.[1]);
    return { action, fields: { ...formFields(html, action, choice), decision: choice } };
  }
  async function allow(input?: Awaited<ReturnType<Consent["client"]>>) {
    const client = input ?? (await f.client());
    const { session, html } = await confirmation(client);
    const { action, fields } = decision(html, "allow");
    const back = target(await f.submit(action, fields, session));
    expect(back.origin + back.pathname).toBe(client.params.redirect_uri);
    expect(back.searchParams.get("state")).toBe(client.params.state);
    return { client, session, code: required(back.searchParams.get("code")) };
  }
  async function personalPage(cookie = "") {
    const done = await login(await page("/oauth/personal-token", cookie));
    const session = cookieOf(done, "session");
    const response = await page(target(done).href, session);
    expect(response.status).toBe(200);
    const html = await response.text();
    return { session, html, fields: formFields(html, "/oauth/personal-token") };
  }
  async function personal(cookie = "") {
    const { fields, session } = await personalPage(cookie);
    const created = await f.submit("/oauth/personal-token", fields, session);
    expect(created.status).toBe(200);
    const html = await created.text();
    return {
      session,
      fields,
      html,
      token: required(/<code\b[^>]*>([^<]+)<\/code>/.exec(html)?.[1]),
    };
  }
  async function tokens(response: Response) {
    expect(response.status).toBe(200);
    const body = (await response.json()) as { access_token: string; refresh_token: string };
    return { access: required(body.access_token), refresh: required(body.refresh_token) };
  }
  async function invalidGrant(response: Response) {
    expect(response.status).toBe(400);
    const body = await response.json();
    expect(body.error).toBe("invalid_grant");
    expect("access_token" in body).toBe(false);
  }
  async function ticket(access: string) {
    const response = await tool(access, "demo_write", { id: randomUUID(), value: "draft" });
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.kind).toBe("pending");
    return required(body.approvalId);
  }
  function tool(token: string, name = "demo_read", args: Record<string, unknown> = { id: "own" }) {
    return f.request(`/api/v1/tools/${name}`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify(args),
    });
  }
  async function ownRow(response: Response) {
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.kind).toBe("ok");
    expect(body.data.value).toBe("my-row");
  }

  return {
    page,
    target,
    login,
    confirmation,
    decision,
    allow,
    tokens,
    tool,
    ownRow,
    invalidGrant,
    ticket,
    personalPage,
    personal,
  };
}
