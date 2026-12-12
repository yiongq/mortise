import { createHash, createHmac, generateKeyPairSync } from "node:crypto";
import { chmodSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { WebSessionRecord, WebSessionStore } from "../../packages/core/src/index.js";
import { afterAll, describe, expect, test, vi } from "vitest";
import { loadRequestConfig } from "../../packages/server/src/config.js";
import {
  createWebAuth,
  WebAuthFailure,
  webTrustDigest,
} from "../../packages/server/src/web-auth.js";
import {
  parseWebForm,
  requireWebOrigin,
  safeReturnTo,
} from "../../packages/server/src/web-security.js";
import { claims, clock, identityFixture, signed } from "./identity-fixture.js";

import {
  TENANT_CLAIM,
  verifyActorIdentity,
  verifyIdentityTokenJwks,
} from "../../packages/server/src/token.js";

const fixture = identityFixture();
afterAll(() => rmSync(fixture.dir, { recursive: true, force: true }));
const keyPath = join(fixture.dir, "csrf.key");
writeFileSync(keyPath, Buffer.alloc(32, 19), { mode: 0o600 });
chmodSync(keyPath, 0o600);
const raw = {
  ...fixture.raw,
  allowedHosts: ["localhost:8000"],
  allowedOrigins: ["http://localhost:8000"],
  approvalBaseUrl: "http://localhost:8000/approvals",
  web: { origin: "http://localhost:8000", csrfKeyFile: "csrf.key" },
};
const registry = { registeredTools: ["read"], systems: ["synthetic"], baseDirectory: fixture.dir };
const config = loadRequestConfig(JSON.stringify(raw), registry);

// Synthetic store reproduces exact tenant/hash lookup, expiry and one-way revoke; PG RLS is covered separately.
class MemorySessions implements WebSessionStore {
  records = new Map<string, WebSessionRecord>();
  createFailure = false;
  readFailure = false;
  revokeFailure = false;
  create(record: Omit<WebSessionRecord, "revokedAt">): Promise<void> {
    if (this.createFailure) return Promise.reject(new Error("synthetic database failure"));
    this.records.set(`${record.tenantId}:${record.sidHash}`, record);
    return Promise.resolve();
  }
  find(tenantId: string, sidHash: string): Promise<WebSessionRecord | null> {
    if (this.readFailure) return Promise.reject(new Error("synthetic database failure"));
    const record = this.records.get(`${tenantId}:${sidHash}`);
    return Promise.resolve(record && !record.revokedAt ? record : null);
  }
  revoke(tenantId: string, sidHash: string): Promise<void> {
    if (this.revokeFailure) return Promise.reject(new Error("synthetic database failure"));
    const record = this.records.get(`${tenantId}:${sidHash}`);
    if (record && !record.revokedAt) record.revokedAt = new Date(clock * 1000).toISOString();
    return Promise.resolve();
  }
}

const origin = "http://localhost:8000";
const header = (cookie: string) => ({ cookie, origin, "sec-fetch-site": "same-origin" });
function post(
  path: string,
  data: Record<string, string>,
  cookie: string,
  headers = header(cookie),
) {
  return new Request(`${origin}${path}`, {
    method: "POST",
    headers: { ...headers, "content-type": "application/x-www-form-urlencoded; charset=UTF-8" },
    body: new URLSearchParams(data),
  });
}
function cookieValue(setCookie: string): string {
  return setCookie.split(";", 1)[0];
}
function setup(now = () => new Date(clock * 1000)) {
  const sessions = new MemorySessions();
  const auth = createWebAuth({ config, sessions, now });
  const challenge = auth.issueLoginChallenge();
  const login = (
    overrides: Record<string, string> = {},
    cookie = cookieValue(challenge.setCookie),
  ) =>
    auth.login(
      post(
        "/login",
        {
          integrationId: "integration-a",
          actorToken: signed(),
          csrf: challenge.csrf,
          returnTo: "/approvals",
          ...overrides,
        },
        cookie,
      ),
    );
  return { auth, sessions, challenge, login };
}

describe("03 验收 7: 会话与登出", () => {
  test("03 验收 7: 仅 audience 改变时旧 Cookie 失效，其他信任配置不变", async () => {
    const { auth, sessions, login } = setup();
    const first = await login();
    const request = new Request(`${origin}/approvals`, {
      headers: { cookie: cookieValue(first.setCookies[0]) },
    });
    const changed = createWebAuth({
      config: {
        ...config,
        issuers: config.issuers.map((issuer) =>
          issuer.issuer === "issuer-a" ? { ...issuer, audience: "other-audience" } : issuer,
        ),
      },
      sessions,
      now: () => new Date(clock * 1000),
    });
    expect(await auth.authenticate(request)).toEqual(first.session);
    expect(await changed.authenticate(request)).toBeNull();
    expect(await auth.authenticate(request)).toEqual(first.session);
  });
  test("03 验收 6–7: 签名登录、会话精确查询、表单绑定和当前 sid 登出", async () => {
    const { auth, sessions, challenge, login } = setup();
    const result = await login();
    expect(result.location).toBe("/approvals");
    expect(result.setCookies[0]).toContain("; Secure; HttpOnly; SameSite=Lax");
    expect(result.setCookies[1]).toContain("Max-Age=0");
    const cookie = cookieValue(result.setCookies[0]);
    expect(cookie).not.toContain(signed());
    const request = new Request(`${origin}/approvals`, { headers: { cookie } });
    const session = await auth.authenticate(request);
    expect(session?.principal).toEqual(result.session.principal);
    expect(session?.sidHash).toMatch(/^[0-9a-f]{64}$/);
    expect(sessions.records.size).toBe(1);
    expect([...sessions.records.values()][0].expiresAt).toBe(
      new Date((clock + 900) * 1000).toISOString(),
    );
    const approve = auth.issueFormCsrf(
      session!,
      "/approvals/00000000-0000-4000-8000-000000000001/decision",
      "approved",
    );
    const route = "/approvals/00000000-0000-4000-8000-000000000001/decision";
    const formRequest = post(route, { csrf: approve }, cookie);
    expect(() =>
      auth.verifyFormCsrf(formRequest, session!, route, approve, "approved"),
    ).not.toThrow();
    for (const [path, decision] of [
      [route, "denied"],
      ["/logout", "approved"],
    ])
      expect(() => auth.verifyFormCsrf(formRequest, session!, path, approve, decision)).toThrow(
        WebAuthFailure,
      );
    const logoutToken = auth.issueFormCsrf(session!, "/logout");
    const ended = await auth.logout(post("/logout", { csrf: logoutToken }, cookie));
    expect(ended.clearCookie).toContain("Max-Age=0");
    expect(await auth.authenticate(request)).toBeNull();
    expect(challenge.csrf).toMatch(/^v1\.[0-9]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
  });
});
describe("03 验收 6: 登录签名与来源绑定", () => {
  test("03 验收 6: 来源、签名、actor-only 与严格表单失败关闭", async () => {
    const { auth, challenge, login } = setup();
    await expect(login({ actorToken: "" })).rejects.toMatchObject({ status: 400 });
    await expect(login({ actorToken: "bad-token" })).rejects.toMatchObject({ status: 401 });
    await expect(
      login({ csrf: challenge.csrf.slice(0, -1) + (challenge.csrf.endsWith("A") ? "E" : "A") }),
    ).rejects.toMatchObject({
      status: 403,
    });
    await expect(login({}, "__Host-mortise-login=v1.1.bad.bad")).rejects.toMatchObject({
      status: 403,
    });
    await expect(
      login({}, `${cookieValue(challenge.setCookie)}; ${cookieValue(challenge.setCookie)}`),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      auth.login(
        post(
          "/login",
          {
            integrationId: "integration-a",
            actorToken: signed(),
            csrf: challenge.csrf,
            returnTo: "",
          },
          cookieValue(challenge.setCookie),
          {
            cookie: cookieValue(challenge.setCookie),
            origin: "https://evil.test",
            "sec-fetch-site": "cross-site",
          },
        ),
      ),
    ).rejects.toMatchObject({ status: 403 });
    for (const body of ["a=1&a=2", "a=%GG", "a=%FF", "a%5Bx%5D=1", "a=1&unknown=2"])
      await expect(
        parseWebForm(
          new Request(`${origin}/login`, {
            method: "POST",
            headers: { "content-type": "application/x-www-form-urlencoded" },
            body,
          }),
          ["a"],
        ),
      ).rejects.toMatchObject({ status: 400 });
    await expect(
      parseWebForm(
        new Request(`${origin}/login`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: "{}",
        }),
        [],
      ),
    ).rejects.toMatchObject({ status: 415 });
    await expect(
      parseWebForm(
        new Request(`${origin}/login`, {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: `a=${"x".repeat(33 * 1024)}`,
        }),
        ["a"],
      ),
    ).rejects.toMatchObject({ status: 413 });
    expect(safeReturnTo("//evil.test")).toBe("/approvals");
    expect(safeReturnTo("/%2F%2Fevil.test")).toBe("/approvals");
    expect(safeReturnTo("/deliveries/failed")).toBe("/deliveries/failed");
  });
});
describe("03 验收 7: 换号和配置", () => {
  test("03 验收 7: 仅变更所选集成工具集合后新实例拒绝旧 Cookie", async () => {
    const { sessions, login } = setup();
    const result = await login();
    const cookie = cookieValue(result.setCookies[0]);
    const request = new Request(`${origin}/approvals`, { headers: { cookie } });
    const now = () => new Date(clock * 1000);
    expect(await createWebAuth({ config, sessions, now }).authenticate(request)).not.toBeNull();
    const changed = structuredClone(raw);
    changed.integrations[0].tools = [];
    const drifted = loadRequestConfig(JSON.stringify(changed), registry);
    expect(
      await createWebAuth({ config: drifted, sessions, now }).authenticate(request),
    ).toBeNull();
    expect(await createWebAuth({ config, sessions, now }).authenticate(request)).not.toBeNull();
  });

  test("03 验收 7: 换号先撤旧，创建失败无成功 Cookie；主库故障不能当未登录", async () => {
    const { auth, sessions, challenge, login } = setup();
    const first = await login();
    const oldCookie = cookieValue(first.setCookies[0]);
    sessions.createFailure = true;
    await expect(
      login({}, `${cookieValue(challenge.setCookie)}; ${oldCookie}`),
    ).rejects.toMatchObject({ status: 503 });
    expect(
      await auth.authenticate(
        new Request(`${origin}/approvals`, { headers: { cookie: oldCookie } }),
      ),
    ).toBeNull();
    sessions.readFailure = true;
    await expect(
      auth.authenticate(new Request(`${origin}/approvals`, { headers: { cookie: oldCookie } })),
    ).rejects.toMatchObject({ status: 503 });
  });

  test("03 验收 7: 信任摘要随选中集成变化，集合次序不影响摘要", async () => {
    const { sessions, login } = setup();
    const result = await login();
    const cookie = cookieValue(result.setCookies[0]);
    const shuffled = structuredClone(raw);
    shuffled.integrations[0].issuers.reverse();
    shuffled.issuers.reverse();
    const reordered = loadRequestConfig(JSON.stringify(shuffled), registry);
    expect(webTrustDigest(reordered, reordered.integrations[0])).toBe(
      webTrustDigest(config, config.integrations[0]),
    );
    const changed = structuredClone(raw);
    changed.integrations[0].credentialSha256 = "a".repeat(64);
    const drifted = loadRequestConfig(JSON.stringify(changed), registry);
    const changedAuth = createWebAuth({
      config: drifted,
      sessions,
      now: () => new Date(clock * 1000),
    });
    expect(webTrustDigest(drifted, drifted.integrations[0])).not.toBe(
      webTrustDigest(config, config.integrations[0]),
    );
    expect(
      await changedAuth.authenticate(new Request(`${origin}/approvals`, { headers: { cookie } })),
    ).toBeNull();
  });
});
describe("03 验收 7: 会话行与成功响应的有效期边界", () => {
  test.each([
    [
      "unknown field",
      (r: any) => {
        r.extra = true;
      },
    ],
    [
      "non-string date",
      (r: any) => {
        r.createdAt = clock * 1000;
      },
    ],
    [
      "non-canonical date",
      (r: any) => {
        r.createdAt = "2027-01-15";
      },
    ],
    [
      "oversized role",
      (r: any) => {
        r.principal.role = "r".repeat(513);
      },
    ],
    [
      "oversized principal",
      (r: any) => {
        r.principal.rolesBySystem = Object.fromEntries(
          Array.from({ length: 100 }, (_, i) => [`system${i}`, "r".repeat(100)]),
        );
      },
    ],
    [
      "malformed actor subject",
      (r: any) => {
        r.principal.userId = "actor:forged";
      },
    ],
    [
      "untrusted actor issuer",
      (r: any) => {
        r.principal.userId =
          "actor:" + Buffer.from(JSON.stringify(["untrusted", "user"])).toString("base64url");
      },
    ],
  ])("invalid stored row: %s", async (_name, mutate) => {
    const { auth, sessions, login } = setup();
    const result = await login();
    mutate([...sessions.records.values()][0]);
    expect(
      await auth.authenticate(
        new Request(origin, { headers: { cookie: cookieValue(result.setCookies[0]) } }),
      ),
    ).toBeNull();
  });
  test("creation that finishes at expiry never returns successful cookies", async () => {
    let time = clock;
    const { sessions, login } = setup(() => new Date(time * 1000));
    const create = sessions.create.bind(sessions);
    vi.spyOn(sessions, "create").mockImplementation(async (record) => {
      await create(record);
      time += 900;
    });
    await expect(login().then(() => undefined)).rejects.toMatchObject({ status: 401 });
  });
  test("duplicate login cookies are rejected even when reading the session", async () => {
    const { auth, login } = setup();
    const result = await login();
    await expect(
      auth.authenticate(
        new Request(origin, {
          headers: {
            cookie: `${cookieValue(result.setCookies[0])}; __Host-mortise-login=a; __Host-mortise-login=b`,
          },
        }),
      ),
    ).rejects.toMatchObject({ status: 400 });
  });
});

describe("03 验收 8: 严格表单解码与 POST 保护", () => {
  test("BOM is preserved instead of silently changing field names", async () => {
    await expect(
      parseWebForm(
        new Request(origin, {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: "%EF%BB%BFcsrf=value",
        }),
        ["csrf"],
      ),
    ).rejects.toMatchObject({ status: 400 });
  });
  test("a form CSRF token does not authorize GET or HEAD", async () => {
    const { auth, login } = setup();
    const { session } = await login();
    const csrf = auth.issueFormCsrf(session, "/logout");
    for (const method of ["GET", "HEAD"]) {
      expect(() =>
        auth.verifyFormCsrf(
          new Request(`${origin}/logout`, { method, headers: { origin } }),
          session,
          "/logout",
          csrf,
        ),
      ).toThrow(WebAuthFailure);
    }
  });
});

// Only assertions about status reach failure output; never dump cookies or token-bearing results.
const noValue = (promise: Promise<unknown>) => promise.then(() => undefined);
const sessionRequest = (cookie: string) =>
  new Request(`${origin}/approvals`, { headers: { cookie } });
function macToken(fields: (string | number)[], exp: number, key = Buffer.alloc(32, 19)) {
  const nonce = Buffer.alloc(32, 42).toString("base64url");
  const mac = createHmac("sha256", key)
    .update(JSON.stringify([...fields, exp, nonce]))
    .digest("base64url");
  return `v1.${exp}.${nonce}.${mac}`;
}

describe("03 验收 6: actor 验签与预认证协议", () => {
  test.each([
    [
      "signature",
      () =>
        signed().split(".").slice(0, 2).join(".") + "." + Buffer.alloc(64).toString("base64url"),
    ],
    ["issuer", () => signed(claims({ iss: "unknown" }))],
    ["audience", () => signed(claims({ aud: "other" }))],
    ["integration", () => signed(claims({ client_id: "integration-b" }))],
    ["tenant", () => signed(claims({ [TENANT_CLAIM]: "tenant-b" }))],
    ["expiry", () => signed(claims({ exp: clock }))],
    ["future issue", () => signed(claims({ iat: clock + 31 }))],
  ])("rejects %s without a service-account fallback or stored row", async (_name, token) => {
    const { login, sessions } = setup();
    await expect(noValue(login({ actorToken: token() }))).rejects.toMatchObject({ status: 401 });
    expect(sessions.records.size).toBe(0);
  });
  test("same subject from different issuers is isolated; metadata shares verified claims", async () => {
    const { login } = setup();
    const a = await login();
    const b = await login({ actorToken: signed(claims({ iss: "issuer-b" })) });
    expect(a.session.principal.userId !== b.session.principal.userId).toBe(true);
    const verified = verifyActorIdentity(config, config.integrations[0], signed(), clock);
    expect(verified).toEqual({
      principal: a.session.principal,
      expiresAt: clock + 900,
      issuer: "issuer-a",
      audience: "mortise",
    });
    expect(verifyIdentityTokenJwks(config, config.integrations[0], signed(), clock)).toEqual(
      verified.principal,
    );
  });
  test("challenge has canonical HMAC, 32 byte nonce, strict cookie attributes and fresh nonce", () => {
    const { auth, challenge } = setup();
    const [version, exp, nonce, mac] = challenge.csrf.split(".");
    expect(version).toBe("v1");
    expect(Number(exp)).toBe(clock + 300);
    expect(Buffer.from(nonce, "base64url").length).toBe(32);
    const expected = createHmac("sha256", config.web!.csrfKey)
      .update(JSON.stringify(["login", origin, Number(exp), nonce]))
      .digest("base64url");
    expect(mac === expected).toBe(true);
    expect(challenge.csrf !== auth.issueLoginChallenge().csrf).toBe(true);
    expect(
      challenge.setCookie
        .split(";")
        .slice(1)
        .map((p) => p.trim()),
    ).toEqual(["Max-Age=300", "Path=/", "Secure", "HttpOnly", "SameSite=Lax"]);
  });
  test.each([
    ["expired", () => macToken(["login", origin], clock)],
    ["too far", () => macToken(["login", origin], clock + 301)],
    ["wrong origin", () => macToken(["login", "https://other.test"], clock + 100)],
    ["wrong purpose", () => macToken(["web-form", origin], clock + 100)],
    ["wrong key", () => macToken(["login", origin], clock + 100, Buffer.alloc(32, 20))],
    ["leading zero", () => macToken(["login", origin], clock + 100).replace("v1.", "v1.0")],
    ["unsafe integer", () => macToken(["login", origin], Number.MAX_SAFE_INTEGER + 1)],
    ["short nonce", () => `v1.${clock + 100}.YQ.${Buffer.alloc(32).toString("base64url")}`],
    ["wrong version", () => macToken(["login", origin], clock + 100).replace("v1.", "v2.")],
    ["invalid trailing bits", () => `v1.${clock + 100}.${"A".repeat(42)}B.${"A".repeat(43)}`],
  ])("rejects attacker-matching cookie and csrf: %s", async (_name, make) => {
    const { login, sessions } = setup();
    const value = make();
    await expect(
      noValue(login({ csrf: value }, `__Host-mortise-login=${value}`)),
    ).rejects.toMatchObject({ status: 403 });
    expect(sessions.records.size).toBe(0);
  });
  test("old tab challenge fails; valid preauthentication credential may be reused", async () => {
    const { auth, challenge, login, sessions } = setup();
    const second = auth.issueLoginChallenge();
    await expect(noValue(login({}, cookieValue(second.setCookie)))).rejects.toMatchObject({
      status: 403,
    });
    await login();
    await login();
    expect(sessions.records.size).toBe(2);
    expect(challenge.csrf !== second.csrf).toBe(true);
  });
});

describe("03 验收 7: Cookie、时序和配置轮换", () => {
  test("cookie encodes exact tenant and random sid; database contains only its hash", async () => {
    const { auth, sessions, login, challenge } = setup();
    const result = await login();
    const value = cookieValue(result.setCookies[0]).split("=")[1];
    const [version, tenant, sid] = value.split(".");
    expect(version).toBe("v1");
    expect(Buffer.from(tenant, "base64url").toString()).toBe("tenant-a");
    expect(Buffer.from(sid, "base64url").length).toBe(32);
    expect(sid !== challenge.csrf.split(".")[2]).toBe(true);
    expect(
      createHash("sha256").update(Buffer.from(sid, "base64url")).digest("hex") ===
        result.session.sidHash,
    ).toBe(true);
    expect(JSON.stringify([...sessions.records.values()]).includes(sid)).toBe(false);
    expect(
      result.setCookies[0]
        .split(";")
        .slice(1)
        .map((p) => p.trim()),
    ).toEqual(["Max-Age=900", "Path=/", "Secure", "HttpOnly", "SameSite=Lax"]);
    const find = vi.spyOn(sessions, "find");
    await auth.authenticate(sessionRequest(cookieValue(result.setCookies[0])));
    await auth.authenticate(sessionRequest(cookieValue(result.setCookies[0])));
    expect(find).toHaveBeenCalledTimes(2);
    expect(find).toHaveBeenLastCalledWith("tenant-a", result.session.sidHash);
  });
  test.each(
    [
      "__Host-mortise-session=bad",
      `__Host-mortise-session=v1.${Buffer.from("tenant-a").toString("base64url")}.${"A".repeat(42)}B`,
      `__Host-mortise-session=v1.${Buffer.from([255]).toString("base64url")}.${"A".repeat(43)}`,
      `__Host-mortise-session=v1.${Buffer.from("界".repeat(43)).toString("base64url")}.${"A".repeat(43)}`,
      `__Host-mortise-session=v1.${Buffer.from("tenant-a").toString("base64url")}.YQ`,
      "__Host-mortise-session=a; __Host-mortise-session=b",
      "__Host-mortise-session=a; __Host-mortise-session",
      "__Host-mortise-session=%76%31",
      ' __Host-mortise-session="value"',
      "__Host-mortise-session=YWJj=",
    ].map((cookie, index) => ({ cookie, index })),
  )("rejects malformed cookie case $index before database reads", async ({ cookie }) => {
    const { auth, sessions } = setup();
    const find = vi.spyOn(sessions, "find");
    await expect(noValue(auth.authenticate(sessionRequest(cookie)))).rejects.toMatchObject({
      status: 400,
    });
    expect(find).not.toHaveBeenCalled();
  });
  test("forged well-formed sid and tenant never search another tenant; other cookies are not identity", async () => {
    const { auth, sessions, login } = setup();
    const result = await login();
    const cookie = cookieValue(result.setCookies[0]);
    const find = vi.spyOn(sessions, "find");
    expect(
      await auth.authenticate(sessionRequest(cookie.replace("dGVuYW50LWE", "dGVuYW50LWI"))),
    ).toBeNull();
    expect(find).toHaveBeenCalledTimes(1);
    expect(find).toHaveBeenCalledWith("tenant-b", result.session.sidHash);
    expect(
      await auth.authenticate(
        sessionRequest(
          `__Host-mortise-session=v1.dGVuYW50LWE.${Buffer.alloc(32).toString("base64url")}`,
        ),
      ),
    ).toBeNull();
    expect(await auth.authenticate(sessionRequest("other=value"))).toBeNull();
  });
  test.each([60, 1800])(
    "absolute expiry is min(actor expiry, 15 minutes): %s seconds",
    async (duration) => {
      let time = clock;
      const { auth, login } = setup(() => new Date(time * 1000));
      const result = await login({ actorToken: signed(claims({ exp: clock + duration })) });
      const seconds = Math.min(duration, 900);
      expect(result.session.expiresAt).toBe(new Date((clock + seconds) * 1000).toISOString());
      time += seconds - 1;
      expect(
        (await auth.authenticate(sessionRequest(cookieValue(result.setCookies[0]))))?.expiresAt,
      ).toBe(result.session.expiresAt);
      time++;
      expect(await auth.authenticate(sessionRequest(cookieValue(result.setCookies[0])))).toBeNull();
    },
  );
  test("bad new identity/CSRF never revoke old session; revoke failure prevents create", async () => {
    const { sessions, login, challenge } = setup();
    const first = await login();
    const cookies = `${cookieValue(challenge.setCookie)}; ${cookieValue(first.setCookies[0])}`;
    const revoke = vi.spyOn(sessions, "revoke");
    const create = vi.spyOn(sessions, "create");
    await expect(noValue(login({ actorToken: "invalid" }, cookies))).rejects.toMatchObject({
      status: 401,
    });
    await expect(noValue(login({ csrf: "invalid" }, cookies))).rejects.toMatchObject({
      status: 403,
    });
    expect(revoke).not.toHaveBeenCalled();
    sessions.revokeFailure = true;
    await expect(noValue(login({}, cookies))).rejects.toMatchObject({ status: 503 });
    expect(create).not.toHaveBeenCalled();
  });
  test("cross-tenant replacement revokes old sid first and creates a fresh sid", async () => {
    const { sessions, auth, login, challenge } = setup();
    const first = await login();
    const events: string[] = [];
    const revoke = sessions.revoke.bind(sessions),
      create = sessions.create.bind(sessions);
    vi.spyOn(sessions, "revoke").mockImplementation(async (tenant, sid) => {
      events.push(`revoke:${tenant}`);
      await revoke(tenant, sid);
    });
    vi.spyOn(sessions, "create").mockImplementation(async (record) => {
      events.push(`create:${record.tenantId}`);
      await create(record);
    });
    const second = await login(
      {
        integrationId: "integration-b",
        actorToken: signed(claims({ client_id: "integration-b", [TENANT_CLAIM]: "tenant-b" })),
      },
      `${cookieValue(challenge.setCookie)}; ${cookieValue(first.setCookies[0])}`,
    );
    expect(events).toEqual(["revoke:tenant-a", "create:tenant-b"]);
    expect(second.session.sidHash !== first.session.sidHash).toBe(true);
    expect(await auth.authenticate(sessionRequest(cookieValue(first.setCookies[0])))).toBeNull();
    expect(
      (await auth.authenticate(sessionRequest(cookieValue(second.setCookies[0]))))?.tenantId,
    ).toBe("tenant-b");
  });
  test("concurrent logins create independent sessions; logout crosses instances but only revokes current sid", async () => {
    const { auth, sessions, login } = setup();
    const [a, b] = await Promise.all([login(), login()]);
    expect(a.session.sidHash !== b.session.sidHash).toBe(true);
    const other = createWebAuth({ config, sessions, now: () => new Date(clock * 1000) });
    sessions.revokeFailure = true;
    const request = () =>
      post(
        "/logout",
        { csrf: auth.issueFormCsrf(a.session, "/logout") },
        cookieValue(a.setCookies[0]),
      );
    await expect(noValue(other.logout(request()))).rejects.toMatchObject({ status: 503 });
    expect((await auth.authenticate(sessionRequest(cookieValue(a.setCookies[0])))) !== null).toBe(
      true,
    );
    sessions.revokeFailure = false;
    await other.logout(request());
    expect(await auth.authenticate(sessionRequest(cookieValue(a.setCookies[0])))).toBeNull();
    expect((await auth.authenticate(sessionRequest(cookieValue(b.setCookies[0])))) !== null).toBe(
      true,
    );
    await login(); // logout does not revoke the actor token
  });
  test("key contents invalidate sessions, reordered keys/path do not; A→B→A restores only unrevoked rows", async () => {
    const { auth, sessions, login } = setup();
    const first = await login();
    const request = sessionRequest(cookieValue(first.setCookies[0]));
    const reorder = {
      ...config,
      issuers: [...config.issuers].reverse().map((i) => ({
        ...i,
        jwksFile: "different-path",
        jwks: { keys: [...i.jwks.keys].reverse() },
      })),
    };
    expect(webTrustDigest(reorder, reorder.integrations[0])).toBe(
      webTrustDigest(config, config.integrations[0]),
    );
    const newKey = generateKeyPairSync("ec", { namedCurve: "prime256v1" }).publicKey;
    const rotated = {
      ...config,
      issuers: config.issuers.map((i) => ({
        ...i,
        jwks: {
          keys: i.jwks.keys.map((k) => (k.algorithm === "ES256" ? { ...k, key: newKey } : k)),
        },
      })),
    };
    const changed = createWebAuth({ config: rotated, sessions, now: () => new Date(clock * 1000) });
    expect(await changed.authenticate(request)).toBeNull();
    expect((await auth.authenticate(request)) !== null).toBe(true);
    await sessions.revoke(first.session.tenantId, first.session.sidHash);
    expect(await auth.authenticate(request)).toBeNull();
  });
});

describe("03 验收 8: 来源、表单与跳转的正反矩阵", () => {
  test.each([
    {},
    { origin: "null" },
    { origin: "https://evil.test" },
    { origin: origin + "/" },
    { origin, "sec-fetch-site": "cross-site" },
    { origin, "sec-fetch-site": "same-site" },
    { origin, "sec-fetch-site": "none" },
    { origin, "sec-fetch-site": "same-origin, same-origin" },
  ])("requires both Origin and Fetch Metadata checks: %#", (headers) => {
    expect(() =>
      requireWebOrigin(
        new Request(origin, { method: "POST", headers: headers as Record<string, string> }),
        origin,
      ),
    ).toThrow(WebAuthFailure);
  });
  test("same origin may omit Fetch Metadata; both checks apply to signed forms", async () => {
    const { auth, login } = setup();
    const { session } = await login();
    const csrf = auth.issueFormCsrf(session, "/logout");
    const request = new Request(origin, { method: "POST", headers: { origin } });
    expect(() => auth.verifyFormCsrf(request, session, "/logout", csrf)).not.toThrow();
    expect(() =>
      auth.verifyFormCsrf(
        new Request(origin, { method: "POST", headers: { origin: "null" } }),
        session,
        "/logout",
        csrf,
      ),
    ).toThrow(WebAuthFailure);
  });
  test("form HMAC binds exact session, tenant, method, path, decision, origin and expiry", async () => {
    let time = clock;
    const { auth, login, sessions } = setup(() => new Date(time * 1000));
    const { session } = await login({ actorToken: signed(claims({ exp: clock + 60 })) });
    const path = "/approvals/00000000-0000-4000-8000-000000000001/decision";
    const csrf = auth.issueFormCsrf(session, path, "approved");
    const [, exp, nonce, mac] = csrf.split(".");
    expect(Number(exp)).toBe(clock + 60);
    const expected = createHmac("sha256", config.web!.csrfKey)
      .update(
        JSON.stringify([
          "web-form",
          origin,
          session.tenantId,
          session.sidHash,
          "POST",
          path,
          "approved",
          Number(exp),
          nonce,
        ]),
      )
      .digest("base64url");
    expect(mac === expected).toBe(true);
    const req = post(path, {}, "");
    for (let i = 0; i < 2; i++)
      expect(() => auth.verifyFormCsrf(req, session, path, csrf, "approved")).not.toThrow();
    for (const changed of [
      { ...session, tenantId: "tenant-b" },
      { ...session, sidHash: "a".repeat(64) },
    ])
      expect(() => auth.verifyFormCsrf(req, changed, path, csrf, "approved")).toThrow(
        WebAuthFailure,
      );
    const rotated = createWebAuth({
      config: { ...config, web: { origin, csrfKey: Buffer.alloc(32, 21) } },
      sessions,
      now: () => new Date(time * 1000),
    });
    expect(() => rotated.verifyFormCsrf(req, session, path, csrf, "approved")).toThrow(
      WebAuthFailure,
    );
    const refreshed = rotated.issueFormCsrf(session, path, "approved");
    expect(() => rotated.verifyFormCsrf(req, session, path, refreshed, "approved")).not.toThrow();
    const cookie = cookieValue((await login()).setCookies[0]);
    expect((await rotated.authenticate(sessionRequest(cookie))) !== null).toBe(true);
    time += 60;
    expect(() => auth.verifyFormCsrf(req, session, path, csrf, "approved")).toThrow(WebAuthFailure);
    expect(() => auth.issueFormCsrf(session, path)).toThrow(WebAuthFailure);
  });
  test("actual stream limit, decoded actor size, UTF-8 charset and single decoding", async () => {
    const request = (body: string, contentType = "application/x-www-form-urlencoded") =>
      new Request(origin, {
        method: "POST",
        headers: { "content-type": contentType, "content-length": "1" },
        body,
      });
    expect((await parseWebForm(request("a=" + "x".repeat(32766)), ["a"])).a.length).toBe(32766);
    await expect(
      noValue(parseWebForm(request("a=" + "x".repeat(32767)), ["a"])),
    ).rejects.toMatchObject({ status: 413 });
    expect(
      (await parseWebForm(request("actorToken=" + "x".repeat(8192)), ["actorToken"])).actorToken
        .length,
    ).toBe(8192);
    await expect(
      noValue(parseWebForm(request("actorToken=" + "%C3%A9".repeat(4097)), ["actorToken"])),
    ).rejects.toMatchObject({ status: 400 });
    expect(
      await parseWebForm(
        request("a=%252F+%E4%B8%AD", 'application/x-www-form-urlencoded; charset="UTF-8"'),
        ["a"],
      ),
    ).toEqual({ a: "%2F 中" });
    for (const body of [
      "a=%",
      "a=%C0%AF",
      "a=%ED%A0%80",
      "a=%F0%9F",
      "a=1&%61=2",
      "a",
      "a=1&&",
      "a=中",
      "a=1&__proto__=x",
    ])
      await expect(noValue(parseWebForm(request(body), ["a"]))).rejects.toMatchObject({
        status: 400,
      });
    for (const type of [
      "text/plain",
      "application/x-www-form-urlencoded; charset=latin1",
      "application/x-www-form-urlencoded; charset=utf-8; extra=1",
    ])
      await expect(noValue(parseWebForm(request("a=x", type), ["a"]))).rejects.toMatchObject({
        status: 415,
      });
  });
  test("returnTo accepts once-decoded whitelisted pages only", async () => {
    const detail = "/approvals/00000000-0000-4000-8000-000000000001";
    for (const path of ["/approvals", "/deliveries/failed", detail]) {
      expect(safeReturnTo(path)).toBe(path);
      const form = await parseWebForm(post("/login", { returnTo: path }, ""), ["returnTo"]);
      expect(safeReturnTo(form.returnTo)).toBe(path);
    }
    for (const path of [
      "https://evil.test",
      "//evil.test",
      "\\evil.test",
      "/approvals?x=1",
      "/approvals#x",
      "/api/tools",
      "/logout",
      "/%2F%2Fevil.test",
      "%2Fdeliveries%2Ffailed",
      "/approvals/../logout",
      detail + "\n",
      "/approvals/bad-id",
    ])
      expect(safeReturnTo(path) === "/approvals").toBe(true);
    const { login } = setup();
    expect((await login({ returnTo: "https://evil.test" })).location).toBe("/approvals");
  });
});
