// test:oauth 自带的一次性 Casdoor、Postgres 和 DEMO_RUN_DIR 中当场生成的账号。
// 旧演示网页应用没开续期。仅在这组测试中按上线模板开，收尾恢复应用和用户原值。
import { chromium } from "@playwright/test";
import { afterAll, beforeAll, expect, test } from "vitest";
import {
  adminSession,
  authorizationCode,
  clients,
  editRole,
  ISSUER,
  runFile,
  users,
  type CasdoorSession,
} from "./casdoor-real.js";
import { cookieOf, flow, required } from "./mcp-consent-flow-client.js";
import { startConsent, type Consent } from "./mcp-consent-flow-fixture.js";

const app = "mortise-web-a";
const user = "demo-org/emp-a";
const webClientId = clients[app].clientId;
const query = { id: `admin/${app}` };
let f: Consent;
let admin: CasdoorSession;
let original: Record<string, unknown> | undefined;

async function configure(json: Record<string, unknown>) {
  const response = await admin.request("POST", "/api/update-application", { query, json });
  expect(response.body.status).toBe("ok");
}

beforeAll(async () => {
  f = await startConsent(undefined, {
    webClientId,
    jwksFile: runFile("oauth-jwks.json"),
    tokenEndpoint: `${ISSUER}/api/login/oauth/access_token`,
  });
  admin = await adminSession();
  const read = await admin.request("GET", "/api/get-application", { query });
  expect(read.body.status).toBe("ok");
  original = read.body.data;
  await configure({
    ...original,
    redirectUris: [`${f.origin}/login/oidc/callback`],
    grantTypes: ["authorization_code", "refresh_token"],
    refreshExpireInHours: 720,
    disableRefreshRotation: false,
  });
});
afterAll(async () => {
  try {
    if (original) await configure(original);
  } finally {
    await f?.close();
  }
});

test("mcp-consent 验收 3: 真 Casdoor，已有浏览器会话再次授权仍要求输密码", async () => {
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  try {
    const page = await browser.newPage();
    for (let round = 0; round < 2; round++) {
      const client = await f.client();
      await page.goto(f.origin + client.path);
      const form = page.locator("form").filter({ has: page.locator("input[type=password]") });
      const password = form.locator("input[type=password]");
      await password.waitFor();
      const url = new URL(page.url());
      expect(url.origin).toBe(ISSUER);
      expect(url.searchParams.get("prompt")).toBe("login");
      await form
        .locator("input:not([type=password]):not([type=hidden]):not([type=checkbox])")
        .first()
        .fill("emp-a");
      // insertText 不把密码带进 Playwright 操作日志。
      await password.focus();
      await page.keyboard.insertText(users[user]);
      await form.locator("button[type=submit]").click();
      await page.getByRole("button", { name: "允许", exact: true }).waitFor();
      expect(new URL(page.url()).pathname).toBe("/oauth/continue");
    }
  } finally {
    await browser.close();
  }
}, 120_000);

async function grant() {
  const client = await f.client();
  const { target, page, decision, tokens } = flow(f);
  const start = await f.request(client.path);
  const auth = target(start);
  expect(auth.origin + auth.pathname).toBe(`${ISSUER}/login/oauth/authorize`);
  const params = auth.searchParams;
  expect(params.get("client_id")).toBe(webClientId);
  expect(params.get("prompt")).toBe("login");
  const state = required(params.get("state"));
  const issued = await authorizationCode({
    application: app,
    user,
    state,
    redirectUri: required(params.get("redirect_uri")),
    scope: required(params.get("scope")),
    nonce: required(params.get("nonce")),
    challenge: required(params.get("code_challenge")),
  });
  const callback = new URLSearchParams({ code: required(issued.code), state, iss: ISSUER });
  const done = await page(`/login/oidc/callback?${callback}`, cookieOf(start, "oidc"));
  const session = cookieOf(done, "session");
  const consent = await page(target(done).href, session);
  expect(consent.status).toBe(200);
  const { action, fields } = decision(await consent.text(), "allow");
  const back = target(await f.submit(action, fields, session));
  const pair = await tokens(await client.exchange(required(back.searchParams.get("code"))));
  const renew = (refresh = pair.refresh) =>
    f.submit("/oauth/token", {
      grant_type: "refresh_token",
      refresh_token: refresh,
      client_id: client.params.client_id,
      resource: f.resource,
    });
  return { ...pair, renew };
}

test("mcp-consent 验收 11: 真 Casdoor 网页应用连续续期、重用旧令牌和同时续期", async () => {
  const { tokens, invalidGrant, tool } = flow(f);
  const one = await grant();
  const two = await tokens(await one.renew());
  expect(two.refresh !== one.refresh).toBe(true);
  const three = await tokens(await one.renew(two.refresh));
  expect(three.refresh !== two.refresh).toBe(true);
  expect((await tool(three.access)).status).toBe(200);
  await invalidGrant(await one.renew());
  expect((await tool(three.access)).status).toBe(401);
  const other = await grant();
  const results = await Promise.all([other.renew(), other.renew()]);
  expect(results.map((r) => r.status).sort()).toEqual([200, 400]);
  const fresh = await tokens(results.find((r) => r.status === 200)!);
  await invalidGrant(results.find((r) => r.status === 400)!);
  expect((await tool(fresh.access)).status).toBe(401);
});

test("mcp-consent 验收 11: 真 Casdoor 员工改为审批人后按新权限，移除全部角色后撤销", async () => {
  const { tool, tokens, invalidGrant } = flow(f);
  const current = await grant();
  const member = async (roleName: string, add: boolean) => {
    const result = await editRole(admin, "demo-org/" + roleName, (role) => {
      const members = new Set<string>(role.users);
      if (add) members.add(user);
      else members.delete(user);
      return { ...role, users: [...members] };
    });
    expect(result.body.status).toBe("ok");
  };
  try {
    await member("employee", false);
    await member("approver", true);
    const changed = await tokens(await current.renew());
    expect((await tool(changed.access)).status).toBe(404);
    await member("approver", false);
    await invalidGrant(await current.renew(changed.refresh));
    expect((await tool(changed.access)).status).toBe(401);
  } finally {
    try {
      await member("approver", false);
    } finally {
      await member("employee", true);
    }
  }
});

test("mcp-consent 验收 11: 真 Casdoor 停用员工后续期失败，恢复账号也不恢复原授权", async () => {
  const { invalidGrant, tool } = flow(f);
  const current = await grant();
  const read = await admin.request("GET", "/api/get-user", { query: { id: user } });
  expect(read.body.status).toBe("ok");
  const setDisabled = async (isForbidden: boolean) => {
    const result = await admin.request("POST", "/api/update-user", {
      query: { id: user, columns: "is_forbidden" },
      json: { ...read.body.data, isForbidden },
    });
    expect(result.body.status).toBe("ok");
  };
  try {
    await setDisabled(true);
    await invalidGrant(await current.renew());
  } finally {
    await setDisabled(read.body.data.isForbidden);
  }
  expect((await tool(current.access)).status).toBe(401);
  await invalidGrant(await current.renew());
});
