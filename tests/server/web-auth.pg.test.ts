import { generateKeyPairSync } from "node:crypto";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, expect, test } from "vitest";
import { createWebSessionStore } from "../../packages/core/src/web-session.js";
import { withTenantTx } from "../../packages/core/src/tenant-tx.js";
import { installForTest, Pool } from "../../packages/core/test/postgres.js";
import { loadRequestConfig } from "../../packages/server/src/config.js";
import { createWebAuth } from "../../packages/server/src/web-auth.js";
import { claims, clock, identityFixture, signed } from "./identity-fixture.js";

let installed: Awaited<ReturnType<typeof installForTest>>;
const fixture = identityFixture();
const origin = "http://localhost:8000";
writeFileSync(join(fixture.dir, "csrf.key"), Buffer.alloc(32, 19), { mode: 0o600 });
const config = loadRequestConfig(
  JSON.stringify({
    ...fixture.raw,
    allowedHosts: ["localhost:8000"],
    allowedOrigins: [origin],
    approvalBaseUrl: `${origin}/approvals`,
    web: { origin, csrfKeyFile: "csrf.key" },
  }),
  { registeredTools: ["read"], systems: ["synthetic"], baseDirectory: fixture.dir },
);

beforeAll(async () => {
  installed = await installForTest();
});
afterAll(async () => {
  try {
    await installed?.cleanup();
  } finally {
    rmSync(fixture.dir, { recursive: true, force: true });
  }
});

const cookieValue = (cookie: string) => cookie.split(";", 1)[0];
const post = (path: string, data: Record<string, string>, cookie: string) =>
  new Request(`${origin}${path}`, {
    method: "POST",
    headers: {
      cookie,
      origin,
      "sec-fetch-site": "same-origin",
      "content-type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams(data),
  });

const now = () => new Date(clock * 1000);
function instance(pool: Pool, currentConfig = config) {
  return createWebAuth({
    config: currentConfig,
    sessions: createWebSessionStore({ pool, now }),
    now,
  });
}
function loginWith(auth: ReturnType<typeof createWebAuth>) {
  const challenge = auth.issueLoginChallenge();
  return auth.login(
    post(
      "/login",
      {
        integrationId: "integration-a",
        actorToken: signed(),
        csrf: challenge.csrf,
        returnTo: "/approvals",
      },
      cookieValue(challenge.setCookie),
    ),
  );
}
const sessionRequest = (login: Awaited<ReturnType<typeof loginWith>>) =>
  new Request(`${origin}/approvals`, { headers: { cookie: cookieValue(login.setCookies[0]) } });

test("03 验收 7: 真库并发登录各建有效会话，跨实例登出只撤当前 sid", async () => {
  const pool = new Pool({ ...installed.configs.mortise_app, max: 4 });
  try {
    const auth = instance(pool);
    const [a, b] = await Promise.all([loginWith(auth), loginWith(auth)]);
    expect(a.session.sidHash).not.toBe(b.session.sidHash);
    const snapshot = () =>
      withTenantTx(
        pool,
        a.session.tenantId,
        async (client) =>
          (
            await client.query(
              "SELECT sid_hash, revoked_at FROM mortise.web_sessions WHERE sid_hash = ANY($1) ORDER BY sid_hash",
              [[a.session.sidHash, b.session.sidHash]],
            )
          ).rows,
      );
    const before = await snapshot();
    expect(before).toHaveLength(2);
    expect(before.every((row) => row.revoked_at === null)).toBe(true);
    const other = instance(installed.pools.mortise_app);
    for (const result of [a, b])
      expect(await other.authenticate(sessionRequest(result))).toEqual(result.session);
    await other.logout(
      post(
        "/logout",
        { csrf: auth.issueFormCsrf(a.session, "/logout") },
        cookieValue(a.setCookies[0]),
      ),
    );
    expect(await auth.authenticate(sessionRequest(a))).toBeNull();
    expect(await auth.authenticate(sessionRequest(b))).toEqual(b.session);
    const after = await snapshot();
    expect(after).toHaveLength(2);
    expect(after.find((row) => row.sid_hash === a.session.sidHash).revoked_at).toEqual(now());
    expect(after.find((row) => row.sid_hash === b.session.sidHash).revoked_at).toBeNull();
  } finally {
    await pool.end();
  }
});

test.each(["签发方公钥", "所选集成工具集合"] as const)(
  "03 验收 7: 真库%s A→B→A 拒绝旧 Cookie，恢复仅接受未撤销会话",
  async (change) => {
    const auth = instance(installed.pools.mortise_app);
    const alive = await loginWith(auth);
    const revoked = await loginWith(auth);
    const newKey = generateKeyPairSync("ec", { namedCurve: "prime256v1" }).publicKey;
    const changed =
      change === "签发方公钥"
        ? {
            ...config,
            issuers: config.issuers.map((issuer) => ({
              ...issuer,
              jwks: {
                keys: issuer.jwks.keys.map((key) =>
                  key.algorithm === "ES256" ? { ...key, key: newKey } : key,
                ),
              },
            })),
          }
        : {
            ...config,
            integrations: config.integrations.map((integration) =>
              integration.id === "integration-a" ? { ...integration, tools: [] } : integration,
            ),
          };
    const rotated = instance(installed.pools.mortise_app, changed);
    for (const result of [alive, revoked]) {
      expect(await auth.authenticate(sessionRequest(result))).toEqual(result.session);
      expect(await rotated.authenticate(sessionRequest(result))).toBeNull();
    }
    await createWebSessionStore({ pool: installed.pools.mortise_app, now }).revoke(
      revoked.session.tenantId,
      revoked.session.sidHash,
    );
    const restored = instance(installed.pools.mortise_app, config);
    expect(await restored.authenticate(sessionRequest(alive))).toEqual(alive.session);
    expect(await restored.authenticate(sessionRequest(revoked))).toBeNull();
  },
);

test.each(["登出", "换号"] as const)(
  "03 验收 7: 真库撤销 UPDATE 权限后%s失败、无成功 Cookie 且保留唯一旧会话",
  async (operation) => {
    const { mortise_app: app, mortise_owner: owner } = installed.pools;
    const now = () => new Date(clock * 1000);
    const sessions = createWebSessionStore({ pool: app, now });
    const auth = createWebAuth({ config, sessions, now });
    const challenge = auth.issueLoginChallenge();
    const login = (subject: string, cookie: string) =>
      auth.login(
        post(
          "/login",
          {
            integrationId: "integration-a",
            actorToken: signed(claims({ sub: subject })),
            csrf: challenge.csrf,
            returnTo: "/approvals",
          },
          cookie,
        ),
      );
    const first = await login(`synthetic-${operation}`, cookieValue(challenge.setCookie));
    const cookie = cookieValue(first.setCookies[0]);
    const request = new Request(`${origin}/approvals`, { headers: { cookie } });
    const snapshot = () =>
      withTenantTx(
        app,
        first.session.tenantId,
        async (client) =>
          (await client.query("SELECT * FROM mortise.web_sessions ORDER BY sid_hash")).rows,
      );
    const before = await snapshot();
    const oldRecord = await sessions.find(first.session.tenantId, first.session.sidHash);
    expect(oldRecord).not.toBeNull();
    expect(await auth.authenticate(request)).toEqual(first.session);
    await owner.query("REVOKE UPDATE (revoked_at) ON mortise.web_sessions FROM mortise_app");
    try {
      const attempt =
        operation === "登出"
          ? auth.logout(
              post("/logout", { csrf: auth.issueFormCsrf(first.session, "/logout") }, cookie),
            )
          : login("synthetic-replacement", `${cookieValue(challenge.setCookie)}; ${cookie}`);
      // A resolved return value would carry clearCookie or setCookies to the HTTP layer.
      await expect(attempt).rejects.toMatchObject({ status: 503 });
      expect(await sessions.find(first.session.tenantId, first.session.sidHash)).toEqual(oldRecord);
      expect(await auth.authenticate(request)).toEqual(first.session);
      expect(await snapshot()).toEqual(before);
    } finally {
      await owner.query("GRANT UPDATE (revoked_at) ON mortise.web_sessions TO mortise_app");
      await sessions.revoke(first.session.tenantId, first.session.sidHash);
    }
  },
);
