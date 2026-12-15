import { createHash, generateKeyPairSync, randomBytes } from "node:crypto";
import { chmodSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import {
  createFailedDeliveryReader,
  createGovernance,
  createWebSessionStore,
  type WebSessionRecord,
  type WebSessionStore,
} from "../../packages/core/src/index.js";
import { createTestDatabase } from "../../packages/core/test/pglite.js";
import { loadRequestConfig, type LoadedRequestConfig } from "../../packages/server/src/config.js";
import { createHttpApp } from "../../packages/server/src/http.js";
import { createRuntimeSystems } from "../../packages/server/src/systems.js";
import { webOAuthTrustDigest } from "../../packages/server/src/web-auth.js";
import { WEB_HEADERS } from "../../packages/server/src/web-routes.js";
import { WEB_TEXT } from "../../packages/server/src/web-views.js";
import {
  casdoorJwk,
  casdoorRole,
  CLIENT_A,
  clock,
  ISSUER,
  oauthFixture,
  ORG_A,
  ORG_B,
  WEB_A,
  WEB_B,
} from "./oauth-fixture.js";
import { startAuthorizationServer, type GrantOptions } from "./oidc-fixture.js";

// spec 12 第 4 步：审批网页用公司账号登录（验收 15）。经 Hono 的 fetch 入口打真路由、真会话存储
// （PGlite），换令牌发到本机的仿授权服务器（oidc-fixture.ts）；真库和整条链路在 oauth-web.pg.test.ts。
const ORIGIN = "http://127.0.0.1:18080";
const HOST = "127.0.0.1:18080";
const APPROVER = "00000000-0000-4000-8000-0000000000aa";
const CLEAR = "__Host-mortise-oidc=; Max-Age=0; Path=/; Secure; HttpOnly; SameSite=Lax";
const fixture = oauthFixture();
const keyFile = join(fixture.dir, "csrf.key");
writeFileSync(keyFile, Buffer.alloc(32, 7), { mode: 0o600 });
chmodSync(keyFile, 0o600);

let time = clock * 1000;
const now = () => new Date(time);
const seconds = () => Math.floor(time / 1000);
let db: Awaited<ReturnType<typeof createTestDatabase>>;
let as: Awaited<ReturnType<typeof startAuthorizationServer>>;
/** Every store write, in order: no failure may add one. */
const writes: string[] = [];
const created: Omit<WebSessionRecord, "revokedAt">[] = [];
/** Which store call fails, for the 503 path. */
let fault: "find" | "revoke" | "create" | undefined;
/** Every store call with its tenant, in order: which session a login looks up and revokes. */
const calls: string[] = [];
/** Fake time a create takes, before and after its write. */
let slowCreate: { before: number; after: number } | undefined;
let sessions: WebSessionStore;

beforeAll(async () => {
  db = await createTestDatabase();
  as = await startAuthorizationServer({ now: seconds });
  const store = createWebSessionStore({ pool: db.pool, now });
  const failure = () => Promise.reject(new Error("synthetic store failure"));
  sessions = {
    create: async (record) => {
      if (fault === "create") return failure();
      writes.push("create");
      calls.push(`create ${record.tenantId}`);
      created.push(record);
      time += slowCreate?.before ?? 0;
      await store.create(record);
      time += slowCreate?.after ?? 0;
    },
    find: (tenantId, sidHash) => {
      if (fault === "find") return failure();
      calls.push(`find ${tenantId}`);
      return store.find(tenantId, sidHash);
    },
    revoke: (tenantId, sidHash) => {
      if (fault === "revoke") return failure();
      writes.push("revoke");
      calls.push(`revoke ${tenantId}`);
      return store.revoke(tenantId, sidHash);
    },
  };
}, 30_000);
afterAll(async () => {
  await as?.close();
  await db?.close();
  rmSync(fixture.dir, { recursive: true, force: true });
});

type Raw = ReturnType<typeof oauthFixture>["raw"] & {
  web?: { origin: string; csrfKeyFile: string };
};
function raw(): Raw {
  const value: Raw = structuredClone(fixture.raw);
  value.allowedOrigins = [ORIGIN];
  value.allowedHosts = [HOST, "localhost:18080"];
  value.web = { origin: ORIGIN, csrfKeyFile: "csrf.key" };
  for (const integration of value.integrations) integration.tools = ["demo_read"];
  value.oauth.tools = ["demo_read"];
  value.oauth.web.tokenEndpoint = as.tokenEndpoint;
  for (const org of [ORG_A, ORG_B] as const)
    value.oauth.organizations[org].roles = [
      { casdoor: "approver", role: "reviewer" },
      { casdoor: "employee", role: "requester" },
    ];
  return value;
}
function load(value: unknown = raw()): LoadedRequestConfig {
  return loadRequestConfig(JSON.stringify(value), {
    registeredTools: ["demo_read", "demo_write"],
    systems: ["demo", "synthetic"],
    baseDirectory: fixture.dir,
  });
}
function serve(config: LoadedRequestConfig = load()) {
  const systems = createRuntimeSystems({ demoEnabled: true });
  const governance = createGovernance({
    pool: db.pool,
    systems,
    signer: { keyId: "synthetic-web", privateKey: generateKeyPairSync("ed25519").privateKey },
    now,
    approvalBaseUrl: config.approvalBaseUrl,
  });
  const app = createHttpApp({
    config,
    connectors: systems.map((s) => s.connector),
    governance,
    approvals: governance,
    web: {
      sessions,
      failedDeliveries: createFailedDeliveryReader({ pool: db.pool, systems }),
      now,
    },
  });
  return (path: string, init: RequestInit = {}) =>
    app.request(`${ORIGIN}${path}`, {
      ...init,
      headers: { host: HOST, ...Object.fromEntries(new Headers(init.headers)) },
    });
}
let request: ReturnType<typeof serve>;
beforeAll(() => {
  request = serve();
});

function cookieOf(response: Response, name: string): string {
  const found = response.headers.getSetCookie().find((c) => c.startsWith(`${name}=`));
  if (!found) throw new Error(`Expected ${name}`);
  return found.split(";", 1)[0];
}
async function startLogin(organization = ORG_A, returnTo = "/approvals", ask = request) {
  const response = await ask(
    `/login/oidc/start?${new URLSearchParams({ org: organization, returnTo })}`,
  );
  expect(response.status).toBe(303);
  return {
    cookie: cookieOf(response, "__Host-mortise-oidc"),
    location: response.headers.get("location")!,
  };
}
/** A whole login with one change at most; `old` is the browser's current session cookie. */
type Change = readonly [name: string, where: string, value: unknown];
async function login(change?: Change, old = "", grant: Partial<GrantOptions> = {}, ask = request) {
  const started = await startLogin(ORG_A, "/approvals", ask);
  const options: GrantOptions = { organization: ORG_A, sub: APPROVER, ...grant };
  const [, where, value] = change ?? ["", "", undefined];
  if (where === "claim") {
    const [claim, replacement] = value as [string, unknown];
    options.claims = { ...options.claims, [claim]: replacement };
  }
  if (where === "kid") Object.assign(options, { header: { kid: value }, key: value });
  if (where === "behavior") options.behavior = value as GrantOptions["behavior"];
  const { callback } = as.authorize(started.location, options);
  const url = new URL(callback, ORIGIN);
  let cookie: string | undefined = started.cookie;
  if (where === "query") {
    const [param, op, replacement] = value as [string, string, string?];
    if (op === "delete") url.searchParams.delete(param);
    if (op === "set") url.searchParams.set(param, replacement!);
    if (op === "append") url.searchParams.append(param, replacement!);
    if (op === "duplicate") url.searchParams.append(param, url.searchParams.get(param)!);
  }
  if (where === "cookie") {
    const parts = started.cookie.split(".");
    if (value === "missing") cookie = undefined;
    if (value === "duplicate") cookie = `${started.cookie}; ${started.cookie}`;
    if (value === "mac")
      cookie = [
        ...parts.slice(0, 7),
        `${parts[7][0] === "A" ? "B" : "A"}${parts[7].slice(1)}`,
      ].join(".");
    if (value === "version") cookie = started.cookie.replace("=v1.", "=v2.");
  }
  const saved = time;
  if (where === "time") time += (value as number) * 1000;
  const headers = { cookie: [cookie, old].filter(Boolean).join("; ") };
  try {
    if (where === "replay") {
      // First use, from a browser with no session: logs in. The second use is the case.
      const first = await ask(`${url.pathname}${url.search}`, { headers: { cookie: cookie! } });
      expect(first.status).toBe(303);
    }
    return await ask(`${url.pathname}${url.search}`, { headers });
  } finally {
    time = saved;
  }
}
async function approvals(cookie: string, ask = request): Promise<number> {
  const response = await ask("/approvals", { headers: { cookie } });
  await response.arrayBuffer();
  return response.status;
}

/** 03's web headers: the callback URL carries a code, so no-store and Referrer-Policy matter. */
function expectWebHeaders(response: Response, name: string) {
  for (const [header, value] of Object.entries(WEB_HEADERS))
    expect(response.headers.get(header), `${name} ${header}`).toBe(value);
  expect(response.headers.get("x-trace-id"), name).toMatch(/^[0-9a-f]{32}$/);
}

let failurePage: string | undefined;
async function expectFailure(response: Response, name: string) {
  expect(response.status, name).toBe(401);
  expectWebHeaders(response, name);
  expect(response.headers.getSetCookie(), name).toEqual([CLEAR]);
  expect(response.headers.get("location"), name).toBeNull();
  const html = (await response.text()).replace(/<code>[0-9a-f]{32}<\/code>/, "<code>trace</code>");
  expect(html, name).toContain(WEB_TEXT.oidcFailed);
  for (const echo of ["invalid_grant", "synthetic error", "released"])
    expect(html, name).not.toContain(echo);
  failurePage ??= html;
  expect(html, name).toBe(failurePage);
}

const CASES: readonly Change[] = [
  ["Cookie 缺失", "cookie", "missing"],
  ["Cookie 重复", "cookie", "duplicate"],
  ["Cookie 过期（恰好 10 分钟）", "time", 600],
  ["Cookie 签名不对", "cookie", "mac"],
  ["Cookie 版本不对", "cookie", "version"],
  ["state 不对", "query", ["state", "set", "A".repeat(43)]],
  ["state 重复", "query", ["state", "duplicate"]],
  ["带 error", "query", ["error", "append", "access_denied"]],
  ["缺 iss", "query", ["iss", "delete"]],
  ["iss 不对", "query", ["iss", "set", "http://127.0.0.1:18082"]],
  ["iss 重复", "query", ["iss", "duplicate"]],
  ["缺授权码", "query", ["code", "delete"]],
  ["授权码重复", "query", ["code", "duplicate"]],
  ["授权码含控制字符", "query", ["code", "set", "synthetic\u{7f}code"]],
  ["授权码 2049 字节", "query", ["code", "set", "c".repeat(2049)]],
  ["同一个授权码第二次", "replay", true],
  ["换令牌响应超过 64 KiB", "behavior", "oversize"],
  ["换令牌响应解压后超过 64 KiB", "behavior", "gzip-bomb"],
  ["换令牌回重定向", "behavior", "redirect"],
  ["ID 令牌 aud 是本组织的 MCP 客户端", "claim", ["aud", [CLIENT_A]]],
  ["ID 令牌 aud 是两项数组", "claim", ["aud", [WEB_A, CLIENT_A]]],
  ["ID 令牌 azp 不对", "claim", ["azp", CLIENT_A]],
  ["ID 令牌 nonce 不对", "claim", ["nonce", "B".repeat(43)]],
  ["ID 令牌 owner 不对", "claim", ["owner", ORG_B]],
  ["ID 令牌 tokenType 是 access-token", "claim", ["tokenType", "access-token"]],
  ["ID 令牌 iss 不对", "claim", ["iss", "http://127.0.0.1:18082"]],
  ["ID 令牌签名钥匙不在本组织 kids", "kid", "cert-demo-org-b"],
];

describe("12 验收 15: 网页 OIDC 登录的失败路径和会话期限", () => {
  test("feishu-login 验收 14: 设了 providerHint 时跳转带 provider_hint，其余参数不变；值不合规加载失败", async () => {
    const plain = new URL((await startLogin()).location);
    expect(plain.searchParams.has("provider_hint")).toBe(false);
    const value = raw();
    (value.oauth.web as { providerHint?: unknown }).providerHint = "Lark_login-2";
    const hinted = new URL((await startLogin(ORG_A, "/approvals", serve(load(value)))).location);
    expect(hinted.searchParams.get("provider_hint")).toBe("Lark_login-2");
    expect(`${hinted.origin}${hinted.pathname}`).toBe(`${plain.origin}${plain.pathname}`);
    const keys = (url: URL) => [...url.searchParams.keys()].sort();
    expect(keys(hinted)).toEqual([...keys(plain), "provider_hint"].sort());
    for (const name of ["response_type", "client_id", "redirect_uri", "scope", "prompt"])
      expect(hinted.searchParams.get(name), name).toBe(plain.searchParams.get(name));
    for (const bad of [
      "",
      "fei shu",
      "feishu&x=1",
      "a.b",
      "a/b",
      "a%20b",
      "a+b",
      "飞书",
      "a".repeat(65),
      1,
      null,
    ]) {
      const broken = raw();
      (broken.oauth.web as { providerHint?: unknown }).providerHint = bad;
      expect(() => load(broken), String(bad)).toThrow();
    }
    const ok = raw();
    (ok.oauth.web as { providerHint?: unknown }).providerHint = "a".repeat(64);
    // 按 unknown 读：旧代码的类型里没有这个键，red-on-base 的类型检查不该报错。
    const loaded = load(ok).oauth?.web as { providerHint?: unknown } | undefined;
    expect(loaded?.providerHint).toBe("a".repeat(64));
  });

  test("12 验收 15: start 只发 Cookie 和 303，参数照 spec；HEAD 回 405；登录页只有链接", async () => {
    const before = await login();
    expect(before.status).toBe(303);
    const old = cookieOf(before, "__Host-mortise-session");
    writes.length = 0;
    const response = await request(
      `/login/oidc/start?org=${ORG_A}&returnTo=%2Fdeliveries%2Ffailed`,
      {
        headers: { cookie: old },
      },
    );
    expect(response.status).toBe(303);
    expectWebHeaders(response, "start");
    const [setCookie, ...others] = response.headers.getSetCookie();
    expect(others).toEqual([]);
    expect(setCookie).toMatch(
      /^__Host-mortise-oidc=v1\.[0-9]+(\.[A-Za-z0-9_-]+){6}; Max-Age=600; Path=\/; Secure; HttpOnly; SameSite=Lax$/,
    );
    const parts = setCookie.split(";", 1)[0].slice("__Host-mortise-oidc=".length).split(".");
    expect(Number(parts[1])).toBe(seconds() + 600);
    expect(Buffer.from(parts[2], "base64url").toString()).toBe(ORG_A);
    expect(Buffer.from(parts[6], "base64url").toString()).toBe("/deliveries/failed");
    for (const random of [parts[3], parts[4], parts[5]])
      expect(Buffer.from(random, "base64url")).toHaveLength(32);
    const location = new URL(response.headers.get("location")!);
    expect(`${location.origin}${location.pathname}`).toBe(`${ISSUER}/login/oauth/authorize`);
    expect(Object.fromEntries(location.searchParams)).toEqual({
      response_type: "code",
      client_id: WEB_A,
      redirect_uri: `${ORIGIN}/login/oidc/callback`,
      scope: "openid",
      state: parts[3],
      nonce: parts[4],
      code_challenge: createHash("sha256").update(parts[5]).digest("base64url"),
      code_challenge_method: "S256",
      prompt: "login",
    });
    expect(location.search).not.toContain(parts[5]);
    // start neither creates nor revokes a session.
    expect(writes).toEqual([]);
    expect(await approvals(old)).toBe(200);
    for (const path of ["/login/oidc/start", "/login/oidc/callback"])
      for (const method of ["HEAD", "POST", "PUT", "DELETE", "OPTIONS", "PATCH"]) {
        const name = `${method} ${path}`;
        const other = await request(`${path}?org=${ORG_A}`, { method, headers: { cookie: old } });
        expect(other.status, name).toBe(405);
        expect(other.headers.get("allow"), name).toBe("GET");
        expect(other.headers.getSetCookie(), name).toEqual([]);
        expectWebHeaders(other, name);
        await other.arrayBuffer();
      }
    expect(writes).toEqual([]);
    for (const org of ["demo-org-c", "constructor", ""]) {
      const unknown = await request(`/login/oidc/start?org=${org}`);
      await expectFailure(unknown, `未配置的组织 ${org}`);
    }
    await expectFailure(
      await request(`/login/oidc/start?org=${ORG_A}&org=${ORG_B}`),
      "两个 org 参数",
    );
    // The login page: a link per organization with a webClientId, and no form to Casdoor (E29).
    const page = await (await request("/login?returnTo=%2Fdeliveries%2Ffailed")).text();
    for (const org of [ORG_A, ORG_B])
      expect(page).toContain(
        `href="/login/oidc/start?org=${org}&amp;returnTo=%2Fdeliveries%2Ffailed"`,
      );
    expect([...page.matchAll(/<form\b[^>]*\baction="([^"]*)"/g)].map((m) => m[1])).toEqual([
      "/login",
    ]);
    expect(page).not.toContain("127.0.0.1:18081");
    expect(writes).toEqual([]);
  });

  test("12 验收 15: 每种失败都回同一个失败页，不发令牌请求就能拦的不发，不建也不撤会话", async () => {
    for (const change of CASES) {
      const [name, where] = change;
      // Control: the same flow without the change logs in (and replaces the previous session).
      const control = await login(undefined, "");
      expect(control.status, `${name} 的对照`).toBe(303);
      const old = cookieOf(control, "__Host-mortise-session");
      writes.length = 0;
      const sent = as.requests.length;
      const response = await login(change, old);
      await expectFailure(response, name);
      // A replay's first use (no session in that browser) created one; the failure added none.
      expect(writes, name).toEqual(where === "replay" ? ["create"] : []);
      const exchanged = as.requests.length - sent;
      expect(exchanged, name).toBe(
        ["cookie", "time", "query"].includes(where) ? 0 : where === "replay" ? 2 : 1,
      );
      expect(await approvals(old), name).toBe(200);
    }
    expect(as.followed).toBe(0);
    // What we sent: exactly these five fields, and no client secret.
    expect(Object.keys(as.requests.at(-1)!).sort()).toEqual([
      "client_id",
      "code",
      "code_verifier",
      "grant_type",
      "redirect_uri",
    ]);
    expect(as.requests.at(-1)).toMatchObject({
      grant_type: "authorization_code",
      client_id: WEB_A,
      redirect_uri: `${ORIGIN}/login/oidc/callback`,
    });
  }, 30_000);

  test("feishu-login 验收 4: 没角色的身份令牌在审批页看到无权限提示、不建会话", async () => {
    // Row security hides the rows from mortise_app without a tenant; the pool has one connection.
    const rows = async () => {
      await db.pool.query("RESET ROLE");
      const found = await db.pool.query("SELECT * FROM mortise.web_sessions ORDER BY sid_hash");
      await db.pool.query("SET ROLE mortise_app");
      return found.rows;
    };
    const noRole = [
      ["角色为空", []],
      ["角色都对不上映射", [casdoorRole(ORG_A, "visitor")]],
      ["映射到的角色停用了", [casdoorRole(ORG_A, "approver", false)]],
      ["映射到的角色是别的组织的", [casdoorRole(ORG_B, "approver")]],
    ] as const;
    for (const [name, roles] of noRole) {
      const old = cookieOf(await login(), "__Host-mortise-session");
      const before = await rows();
      expect(before.length, name).toBeGreaterThan(0);
      writes.length = 0;
      const response = await login([name, "claim", ["roles", roles]], old);
      expect(response.status, name).toBe(403);
      expectWebHeaders(response, name);
      expect(response.headers.getSetCookie(), name).toEqual([CLEAR]);
      expect(response.headers.get("location"), name).toBeNull();
      const html = await response.text();
      expect(html, name).toContain("你的账号还没有权限，请找管理员");
      expect(html, name).not.toContain(WEB_TEXT.oidcFailed);
      expect(writes, name).toEqual([]);
      expect(await rows(), name).toEqual(before);
      expect(await approvals(old), `${name}：原来的登录不动`).toBe(200);
    }
  });

  test("feishu-login 验收 4: 没角色又有别的毛病的令牌，还是同一个失败页，不说角色的事", async () => {
    const claims = CASES.filter(([, where]) => where === "claim" || where === "kid");
    expect(claims.length).toBeGreaterThanOrEqual(8);
    const stale = seconds() - 60;
    for (const change of [
      ...claims,
      ["ID 令牌没有 auth_time", "claim", ["auth_time", undefined]],
      ["ID 令牌 auth_time 早于这次登录", "claim", ["auth_time", stale]],
      ["ID 令牌过期了", "claim", ["exp", stale]],
      ["ID 令牌角色字段的形状不对", "claim", ["roles", "approver"]],
    ] as readonly Change[]) {
      writes.length = 0;
      await expectFailure(await login(change, "", { claims: { roles: [] } }), change[0]);
      expect(writes, change[0]).toEqual([]);
    }
  });

  test("12 验收 15: 换令牌 5 秒超时回失败页", async () => {
    const control = await login();
    expect(control.status).toBe(303);
    const old = cookieOf(control, "__Host-mortise-session");
    writes.length = 0;
    const started = performance.now();
    const response = await login(["换令牌超时", "behavior", "hang"], old);
    const elapsed = performance.now() - started;
    await expectFailure(response, "换令牌超时");
    expect(elapsed).toBeGreaterThanOrEqual(4900);
    expect(elapsed).toBeLessThanOrEqual(6000);
    expect(writes).toEqual([]);
    expect(await approvals(old)).toBe(200);
    as.release();
  }, 30_000);

  test("12 验收 15: 同时在途的换令牌最多 8 个，第 9 个直接失败", async () => {
    const hanging = Array.from({ length: 8 }, () => login(undefined, "", { behavior: "hang" }));
    await vi.waitFor(() => expect(as.held).toBe(8), { timeout: 4000 });
    const sent = as.requests.length;
    const ninth = await login();
    await expectFailure(ninth, "第 9 个");
    expect(as.requests.length).toBe(sent);
    as.release();
    for (const response of await Promise.all(hanging)) await expectFailure(response, "放行后");
    // The slots come back: the next login succeeds.
    expect((await login()).status).toBe(303);
  }, 30_000);

  test("12 验收 15: 成功时先撤旧会话；会话到期是 min(ID 令牌到期, 15 分钟)，不续期", async () => {
    const first = await login();
    const old = cookieOf(first, "__Host-mortise-session");
    writes.length = 0;
    created.length = 0;
    // The code was issued five minutes ago, so the ID token has ten minutes left (P1: iat is
    // when Casdoor issued the code). The password was typed for this login, so auth_time is now
    // (approval-decision-channel §接口 3).
    const response = await login(undefined, old, {
      iat: seconds() - 300,
      claims: { auth_time: seconds() },
    });
    expect(response.status).toBe(303);
    expectWebHeaders(response, "回调成功");
    expect(response.headers.get("location")).toBe("/approvals");
    expect(writes).toEqual(["revoke", "create"]);
    expect(await approvals(old)).toBe(303);
    const cookies = response.headers.getSetCookie();
    expect(cookies[0]).toBe(CLEAR);
    expect(cookies[1]).toMatch(
      /^__Host-mortise-session=v1\.[^;]+; Max-Age=600; Path=\/; Secure; HttpOnly; SameSite=Lax$/,
    );
    const fresh = cookieOf(response, "__Host-mortise-session");
    expect(created[0].expiresAt).toBe(new Date((seconds() + 600) * 1000).toISOString());
    expect(created[0].actorExpiresAt).toBe(created[0].expiresAt);
    expect(created[0].principal).toEqual({
      tenantId: "tenant-casdoor-a",
      userId: created[0].principal.userId,
      role: "reviewer",
      via: "casdoor-mcp",
    });
    expect(await approvals(fresh)).toBe(200);
    // Browsing does not extend it: one second before the ID token's exp it works, at exp it ends.
    time += 599_000;
    expect(await approvals(fresh)).toBe(200);
    time += 1000;
    expect(await approvals(fresh)).toBe(303);
    time -= 600_000;
    // A longer-lived ID token is capped at 15 minutes after login.
    const value = raw();
    value.oauth.maxTokenLifetimeSeconds = 3600;
    const longer = serve(load(value));
    created.length = 0;
    const capped = await login(undefined, "", { claims: { exp: seconds() + 3600 } }, longer);
    expect(capped.status).toBe(303);
    expect(capped.headers.getSetCookie()[1]).toContain("; Max-Age=900;");
    expect(created[0].expiresAt).toBe(new Date((seconds() + 900) * 1000).toISOString());
    expect(created[0].actorExpiresAt).toBe(new Date((seconds() + 3600) * 1000).toISOString());
  });

  test("12 验收 15: 带着解析不了的会话 Cookie 也能登录，授权码只换一次", async () => {
    writes.length = 0;
    const sent = as.requests.length;
    const response = await login(undefined, "__Host-mortise-session=abc");
    expect(response.status).toBe(303);
    expect(as.requests.length - sent).toBe(1);
    expect(writes).toEqual(["create"]);
    expect(await approvals(cookieOf(response, "__Host-mortise-session"))).toBe(200);
  });

  test("12 验收 15: 旧会话按它自己的租户撤；查不到或租户写错的只查不撤；坏字符的换令牌前就失败", async () => {
    // B's session in this browser, then a login to A: B's session goes, in B's own tenant.
    const startedB = await startLogin(ORG_B);
    const { callback } = as.authorize(startedB.location, { organization: ORG_B, sub: APPROVER });
    const b = cookieOf(
      await request(callback, { headers: { cookie: startedB.cookie } }),
      "__Host-mortise-session",
    );
    calls.length = 0;
    const response = await login(undefined, b);
    expect(response.status).toBe(303);
    expect(calls).toEqual([
      "find tenant-casdoor-b",
      "revoke tenant-casdoor-b",
      "create tenant-casdoor-a",
    ]);
    expect(await approvals(b)).toBe(303);
    const a = cookieOf(response, "__Host-mortise-session");
    expect(await approvals(a)).toBe(200);
    // Well-formed but no such session: looked up, nothing revoked, A's session untouched.
    const [, tenant, sid] = a.split(".");
    const tenantB = Buffer.from("tenant-casdoor-b").toString("base64url");
    const misses: readonly [string, string, string][] = [
      ["查不到的 sid", `v1.${tenant}.${randomBytes(32).toString("base64url")}`, "tenant-casdoor-a"],
      ["A 的 sid 配 B 的租户", `v1.${tenantB}.${sid}`, "tenant-casdoor-b"],
    ];
    for (const [name, value, looked] of misses) {
      calls.length = 0;
      const missed = await login(undefined, `__Host-mortise-session=${value}`);
      expect(missed.status, name).toBe(303);
      expect(calls, name).toEqual([`find ${looked}`, "create tenant-casdoor-a"]);
      expect(await approvals(a), name).toBe(200);
    }
    // 03's fixed cookie list: a bad character, an empty value or a duplicate fails before the
    // code is spent, and no session is looked up.
    for (const bad of ["__Host-mortise-session=a%b", "__Host-mortise-session=", `${a}; ${a}`]) {
      calls.length = 0;
      const sent = as.requests.length;
      await expectFailure(await login(undefined, bad), bad);
      expect(as.requests.length - sent, bad).toBe(0);
      expect(calls, bad).toEqual([]);
    }
    expect(await approvals(a)).toBe(200);
  });

  test("12 验收 15: ID 令牌只剩不到 1 秒时回失败页，旧会话不撤", async () => {
    const control = await login();
    const old = cookieOf(control, "__Host-mortise-session");
    writes.length = 0;
    // exp is one second after the code; the callback comes half a second later. The token is
    // still valid to the second, but no whole second of session is left.
    expect(time % 1000).toBe(0);
    const response = await login(["ID 令牌只剩半秒", "time", 0.5], old, {
      claims: { exp: seconds() + 1 },
    });
    await expectFailure(response, "ID 令牌只剩半秒");
    expect(writes).toEqual([]);
    expect(await approvals(old)).toBe(200);
    // Control: exactly one second left logs in, with a one-second cookie (the bound from above).
    writes.length = 0;
    const exact = await login(undefined, old, { claims: { exp: seconds() + 1 } });
    expect(exact.status).toBe(303);
    expect(exact.headers.getSetCookie()[1]).toMatch(
      /^__Host-mortise-session=v1\.[^;]+; Max-Age=1;/,
    );
    expect(writes).toEqual(["revoke", "create"]);
    expect(await approvals(old)).toBe(303);
    expect(await approvals(cookieOf(exact, "__Host-mortise-session"))).toBe(200);
  });

  test("12 验收 15: 写库期间跨到剩不到 1 秒：写成的回失败页、没写成的回 503，旧会话都已撤", async () => {
    expect(time % 1000).toBe(0);
    // Exactly one second left passes the check before the revoke; the write then takes the time.
    const delays = [
      ["写完时剩不到 1 秒", { before: 0, after: 1 }, 401],
      ["写库时跨过会话到期", { before: 1000, after: 0 }, 503],
    ] as const;
    for (const [name, delay, status] of delays) {
      const old = cookieOf(await login(), "__Host-mortise-session");
      writes.length = 0;
      created.length = 0;
      const saved = time;
      slowCreate = delay;
      let response: Response;
      try {
        response = await login(undefined, old, { claims: { exp: seconds() + 1 } });
      } finally {
        slowCreate = undefined;
        time = saved;
      }
      if (status === 401) await expectFailure(response, name);
      else {
        expect(response.status, name).toBe(503);
        expect(response.headers.getSetCookie(), name).toEqual([CLEAR]);
        expect(await response.text(), name).toContain(WEB_TEXT.loginUnavailable);
      }
      expect(writes, name).toEqual(["revoke", "create"]);
      expect(await approvals(old), name).toBe(303);
      // Written in time: the row stays, with no cookie anyone holds. Too late: the store refused.
      const [row] = created;
      expect((await sessions.find(row.tenantId, row.sidHash)) !== null, name).toBe(status === 401);
    }
  });

  test("12 验收 15: 组织 B 的主管用 B 的 webClientId 登录，会话落在 B 的租户", async () => {
    created.length = 0;
    const sent = as.requests.length;
    const started = await startLogin(ORG_B);
    expect(new URL(started.location).searchParams.get("client_id")).toBe(WEB_B);
    const { callback } = as.authorize(started.location, { organization: ORG_B, sub: APPROVER });
    const response = await request(callback, { headers: { cookie: started.cookie } });
    expect(response.status).toBe(303);
    expect(as.requests.slice(sent).map((form) => form.client_id)).toEqual([WEB_B]);
    expect(created.map((r) => [r.tenantId, r.principal.tenantId, r.principal.via])).toEqual([
      ["tenant-casdoor-b", "tenant-casdoor-b", "casdoor-mcp"],
    ]);
    expect(await approvals(cookieOf(response, "__Host-mortise-session"))).toBe(200);
  });

  test("12 验收 15: 会话库出错回 503 不建会话，只有建会话那步出错时旧会话已撤", async () => {
    for (const op of ["find", "revoke", "create"] as const) {
      const control = await login();
      const old = cookieOf(control, "__Host-mortise-session");
      writes.length = 0;
      fault = op;
      let response: Response;
      try {
        response = await login(undefined, old);
      } finally {
        fault = undefined;
      }
      expect(response.status, op).toBe(503);
      expectWebHeaders(response, op);
      expect(response.headers.getSetCookie(), op).toEqual([CLEAR]);
      expect(await response.text(), op).toContain(WEB_TEXT.loginUnavailable);
      // 03: revoke and create are two transactions; only a failed create leaves the old one gone.
      expect(writes, op).toEqual(op === "create" ? ["revoke"] : []);
      expect(await approvals(old), op).toBe(op === "create" ? 303 : 200);
    }
  });

  test("12 验收 15: 同一个 state 的 6 个并发回调只建 1 条会话，其余回失败页", async () => {
    writes.length = 0;
    const sent = as.requests.length;
    const started = await startLogin();
    const { callback } = as.authorize(started.location, { organization: ORG_A, sub: APPROVER });
    const responses = await Promise.all(
      Array.from({ length: 6 }, () => request(callback, { headers: { cookie: started.cookie } })),
    );
    expect(responses.filter((r) => r.status === 303)).toHaveLength(1);
    for (const response of responses)
      if (response.status !== 303) await expectFailure(response, "并发回调");
    expect(writes).toEqual(["create"]);
    expect(as.requests.length - sent).toBe(6);
  });

  test("12 验收 15: 换令牌响应声明超过 64 KiB 不等读完就拒；gzip 按解压后的大小算", async () => {
    // Within the limit gzip logs in, so the bomb in CASES fails on its size, not its encoding.
    expect((await login(undefined, "", { behavior: "gzip" })).status).toBe(303);
    const control = await login();
    const old = cookieOf(control, "__Host-mortise-session");
    writes.length = 0;
    const hungUp = as.hungUp;
    const started = performance.now();
    const response = await login(["声明超过 64 KiB", "behavior", "oversize-declared"], old);
    const elapsed = performance.now() - started;
    await expectFailure(response, "声明超过 64 KiB");
    // Reading on would wait for the missing bytes until the 5 second timeout.
    expect(elapsed).toBeLessThan(4000);
    // The refused body is dropped too: the connection goes at once, not at the timeout.
    await vi.waitFor(() => expect(as.hungUp).toBe(hungUp + 1), { timeout: 1000 });
    expect(writes).toEqual([]);
    expect(await approvals(old)).toBe(200);
    as.release();
  }, 30_000);

  test("12 验收 15: 打开时 __Host-mortise-oidc 进 03 的固定 Cookie 名单，重复回 400；没打开时照旧忽略", async () => {
    const session = cookieOf(await login(), "__Host-mortise-session");
    const twice = "__Host-mortise-oidc=a; __Host-mortise-oidc=b";
    expect(await approvals(session)).toBe(200);
    expect(await approvals(`${session}; ${twice}`)).toBe(400);
    const value = raw();
    Reflect.deleteProperty(value.oauth, "web");
    const off = serve(load(value));
    expect(await approvals(twice, off)).toBe(303);
    // Control: 03's own names still fail on a duplicate there.
    expect(await approvals("__Host-mortise-session=a; __Host-mortise-session=b", off)).toBe(400);
  });

  test("12 验收 15: 改了 organizations 里的角色顺序后旧会话失效，信任摘要覆盖 spec 列的各项", async () => {
    const response = await login();
    const cookie = cookieOf(response, "__Host-mortise-session");
    expect(await approvals(cookie)).toBe(200);
    const reordered = raw();
    reordered.oauth.organizations[ORG_A].roles.reverse();
    const after = serve(load(reordered));
    expect(await approvals(cookie, after)).toBe(303);
    // Control: the same configuration loaded again still accepts it.
    expect(await approvals(cookie, serve())).toBe(200);
    expect(await approvals(cookie)).toBe(200);
    const base = webOAuthTrustDigest(load().oauth!);
    // Each item the spec lists changes the digest; set order alone does not.
    writeFileSync(
      join(fixture.dir, "other-jwks.json"),
      JSON.stringify({
        keys: [
          casdoorJwk("cert-demo-org"),
          casdoorJwk("cert-demo-org-b"),
          {
            ...generateKeyPairSync("ec", { namedCurve: "prime256v1" }).publicKey.export({
              format: "jwk",
            }),
            kid: "cert-ec",
            alg: "ES256",
          },
        ],
      }),
    );
    const organizations = load().oauth!.organizations;
    const reversed = Object.fromEntries(Object.entries(organizations).reverse());
    const cases: readonly [string, string, unknown, boolean][] = [
      ["id", "id", "casdoor-other", false],
      ["issuer", "issuer", "http://localhost:18081", false],
      ["resource", "resource", "http://localhost:18080/mcp", false],
      ["公钥内容", "jwksFile", "other-jwks.json", false],
      ["授权端点", "web.authorizationEndpoint", `${ISSUER}/login/oauth/other`, false],
      ["令牌端点", "web.tokenEndpoint", `${as.tokenEndpoint}x`, false],
      ["clients", `organizations.${ORG_A}.clients`, [CLIENT_A, "synthetic-mcp-client-c"], false],
      ["webClientId", `organizations.${ORG_A}.webClientId`, "synthetic-web-client-c", false],
      ["kids", `organizations.${ORG_A}.kids`, ["cert-demo-org"], false],
      ["租户", `organizations.${ORG_A}.tenantId`, "tenant-casdoor-c", false],
      ["角色映射", `organizations.${ORG_A}.roles.0.role`, "requester", false],
      ["rolesBySystem", `organizations.${ORG_A}.roles.0.rolesBySystem`, { demo: "x" }, false],
      ["kids 次序", `organizations.${ORG_A}.kids`, ["cert-ec", "cert-demo-org"], true],
      ["组织次序", "organizations", reversed, true],
    ];
    for (const [name, path, replacement, same] of cases) {
      const value = raw();
      const keys = path.split(".");
      let target = value.oauth as unknown as Record<string, unknown>;
      for (const key of keys.slice(0, -1)) target = target[key] as Record<string, unknown>;
      target[keys.at(-1)!] = replacement;
      // An issuer moves with its authorization endpoint (same origin, spec 12).
      if (name === "issuer")
        value.oauth.web.authorizationEndpoint = "http://localhost:18081/login/oauth/authorize";
      expect(webOAuthTrustDigest(load(value).oauth!) === base, name).toBe(same);
    }
  });

  test("12 验收 15: 没开公司账号登录时两个路由不存在、登录页没有链接", async () => {
    const value = raw();
    Reflect.deleteProperty(value.oauth, "web");
    const off = serve(load(value));
    for (const path of ["/login/oidc/start", "/login/oidc/callback"]) {
      const response = await off(`${path}?org=${ORG_A}`);
      expect(response.status, path).toBe(404);
      expect(response.headers.get("content-type"), path).toContain("application/json");
      await response.arrayBuffer();
    }
    const page = await (await off("/login")).text();
    expect(page).not.toContain("/login/oidc/start");
    expect(page).not.toContain("用公司账号登录");
  });
});
