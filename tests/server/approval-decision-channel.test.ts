import { generateKeyPairSync, randomUUID } from "node:crypto";
import { chmodSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { API } from "typescript/unstable/sync";
import { SyntaxKind, type Node } from "typescript/unstable/ast";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import {
  createFailedDeliveryReader,
  createGovernance,
  createWebSessionStore,
} from "../../packages/core/src/index.js";
import { approvalGate } from "../../packages/core/src/approvals.js";
import { withTenantTx } from "../../packages/core/src/tenant-tx.js";
import { createTestDatabase } from "../../packages/core/test/pglite.js";
import { loadRequestConfig, type LoadedRequestConfig } from "../../packages/server/src/config.js";
import { createHttpApp, createHttpServer } from "../../packages/server/src/http.js";
import { actorUserId } from "../../packages/server/src/identity.js";
import { createRuntimeSystems } from "../../packages/server/src/systems.js";
import { ROLE_CLAIM, TENANT_CLAIM } from "../../packages/server/src/token.js";
import { createWebAuth } from "../../packages/server/src/web-auth.js";
import { WEB_TEXT } from "../../packages/server/src/web-views.js";
import { claims, signed } from "./identity-fixture.js";
import {
  accessClaims,
  accessHeader,
  casdoorRole,
  casdoorSign,
  ISSUER,
  oauthFixture,
  ORG_A,
  ORG_B,
} from "./oauth-fixture.js";
import { startAuthorizationServer, type GrantOptions } from "./oidc-fixture.js";
import { formFields } from "./web-route-fixture.js";

// approval-decision-channel：审批决定只从输过密码的公司账号会话和飞书回调进来。经 Hono 的 fetch
// 入口打真路由、真核心（PGlite）；公司账号登录走本机的仿授权服务器（oidc-fixture.ts）。
const ORIGIN = "http://127.0.0.1:18080";
const HOST = "127.0.0.1:18080";
const APPROVER = "00000000-0000-4000-8000-0000000000aa";
const EMPLOYEE = "00000000-0000-4000-8000-0000000000ab";
const READ_ONLY_NOTICE =
  "用令牌登录只能查看，不能批准或拒绝。请用公司账号登录审批页，或在飞书审批里处理。";
const CLEAR = "__Host-mortise-oidc=; Max-Age=0; Path=/; Secure; HttpOnly; SameSite=Lax";
const fixture = oauthFixture();
writeFileSync(join(fixture.dir, "csrf.key"), Buffer.alloc(32, 9), { mode: 0o600 });
chmodSync(join(fixture.dir, "csrf.key"), 0o600);

// Actor tokens are checked against the real clock, so the fake one starts there.
let time = Date.now();
const now = () => new Date(time);
const seconds = () => Math.floor(time / 1000);
let db: Awaited<ReturnType<typeof createTestDatabase>>;
let as: Awaited<ReturnType<typeof startAuthorizationServer>>;

type Raw = ReturnType<typeof oauthFixture>["raw"] & {
  web?: { origin: string; csrfKeyFile: string };
};
function raw(): Raw {
  const value: Raw = structuredClone(fixture.raw);
  value.allowedOrigins = [ORIGIN];
  value.allowedHosts = [HOST];
  value.web = { origin: ORIGIN, csrfKeyFile: "csrf.key" };
  for (const integration of value.integrations) integration.tools = ["demo_read", "demo_write"];
  // The service account of integration-a approves demo writes (验收 2).
  value.integrations[0].serviceAccount.role = "reviewer";
  value.oauth.tools = ["demo_read", "demo_write"];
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

let config: LoadedRequestConfig;
let governance: ReturnType<typeof createGovernance>;
let sessions: ReturnType<typeof createWebSessionStore>;
let request: (path: string, init?: RequestInit) => Promise<Response>;
beforeAll(async () => {
  db = await createTestDatabase();
  as = await startAuthorizationServer({ now: seconds });
  config = load();
  const systems = createRuntimeSystems({ demoEnabled: true });
  governance = createGovernance({
    pool: db.pool,
    systems,
    signer: { keyId: "synthetic-adc", privateKey: generateKeyPairSync("ed25519").privateKey },
    now,
    approvalBaseUrl: config.approvalBaseUrl,
  });
  sessions = createWebSessionStore({ pool: db.pool, now });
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
  request = async (path, init = {}) =>
    app.request(`${ORIGIN}${path}`, {
      ...init,
      headers: { host: HOST, ...Object.fromEntries(new Headers(init.headers)) },
    });
}, 30_000);
afterAll(async () => {
  await as?.close();
  await db?.close();
  rmSync(fixture.dir, { recursive: true, force: true });
});

const tokenUser = (sub: string) => actorUserId("issuer-a", sub);
const companyUser = (sub: string) => actorUserId(ISSUER, sub);

async function seed(tenantId: string, initiatorId: string, ttlMs = 60_000) {
  const result = await withTenantTx(db.pool, tenantId, (client) =>
    approvalGate(client, {
      tenantId,
      system: "demo",
      tool: "demo_write",
      args: { id: randomUUID(), value: "synthetic value" },
      initiatorId,
      ttlMs,
      now: now(),
    }),
  );
  return result.approval;
}
/** Everything a decision would change: the row, the audit chain, the outbox. */
async function state(tenantId: string, id: string) {
  return withTenantTx(db.pool, tenantId, async (client) => {
    const row = (
      await client.query(
        "SELECT status, approver_id, decided_at FROM mortise.approvals WHERE id = $1",
        [id],
      )
    ).rows[0];
    const audit = (
      await client.query("SELECT event FROM mortise.audit_records ORDER BY seq")
    ).rows.map((r) => r.event as Record<string, unknown>);
    const outbox = Number(
      (await client.query("SELECT count(*) AS n FROM mortise.outbox")).rows[0].n,
    );
    return {
      row,
      audit: audit.length,
      outbox,
      decisions: audit.filter((e) => e.kind === "approval_decision" && e.approval_id === id).length,
    };
  });
}
function expectUntouched(before: Awaited<ReturnType<typeof state>>, after: typeof before) {
  expect(after).toEqual(before);
  expect(after.row).toEqual({ status: "pending", approver_id: null, decided_at: null });
  expect(after.decisions).toBe(0);
}

function actorToken(sub: string, role: string, tenant = "tenant-a") {
  return signed(
    claims({
      sub,
      iat: seconds(),
      exp: seconds() + 900,
      [ROLE_CLAIM]: role,
      [TENANT_CLAIM]: tenant,
      client_id: tenant === "tenant-a" ? "integration-a" : "integration-b",
    }),
  );
}
function captureStdout() {
  const lines: string[] = [];
  const spy = vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
    lines.push(String(chunk));
    return true;
  });
  return {
    records: () =>
      lines
        .flatMap((line) => line.split("\n"))
        .filter((line) => line.startsWith('{"time":'))
        .map((line) => JSON.parse(line) as Record<string, unknown>),
    restore: () => spy.mockRestore(),
  };
}

/** A REST decision with the given headers: 404 not_found, logged unmatched, nothing changes. */
async function expectNoRestDecision(tenantId: string, id: string, headers: Record<string, string>) {
  const before = await state(tenantId, id);
  const decide = vi.spyOn(governance, "decide");
  const out = captureStdout();
  try {
    const response = await request(`/api/v1/approvals/${id}/decision`, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify({ decision: "approved" }),
    });
    expect(response.status).toBe(404);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body).toMatchObject({ code: "not_found", message: "Request failed" });
    const records = out.records();
    expect(records).toHaveLength(1);
    expect(records[0].route).toBe("unmatched");
    expect(Object.hasOwn(records[0], "integrationId")).toBe(false);
  } finally {
    out.restore();
  }
  expect(decide).not.toHaveBeenCalled();
  decide.mockRestore();
  expectUntouched(before, await state(tenantId, id));
}

describe("approval-decision-channel 接口第 1 节: REST 决定接口不在了", () => {
  test("approval-decision-channel 验收 1: 复现 REST 决定接口加调用者令牌批不了", async () => {
    const approval = await seed("tenant-a", tokenUser("worker"));
    await expectNoRestDecision("tenant-a", approval.id, {
      authorization: `Bearer ${fixture.credential}`,
      "x-actor-token": actorToken("boss", "reviewer"),
    });
  });

  test("approval-decision-channel 验收 2: 复现 服务账号只凭平台凭证批不了", async () => {
    const approval = await seed("tenant-a", tokenUser("worker"));
    await expectNoRestDecision("tenant-a", approval.id, {
      authorization: `Bearer ${fixture.credential}`,
    });
  });

  test("approval-decision-channel 验收 3: OAuth 令牌和无凭证都是 404", async () => {
    const approval = await seed("tenant-casdoor-a", companyUser(EMPLOYEE));
    const access = casdoorSign(
      { ...accessClaims(), sub: APPROVER, roles: [casdoorRole(ORG_A, "approver")] },
      accessHeader(),
    );
    await expectNoRestDecision("tenant-casdoor-a", approval.id, {
      authorization: `Bearer ${access}`,
    });
    await expectNoRestDecision("tenant-casdoor-a", approval.id, {});
  });

  test("approval-decision-channel 验收 4: 审批单只读接口照旧", async () => {
    const approval = await seed("tenant-a", tokenUser("worker"));
    const get = (token: string, credential = fixture.credential) =>
      request(`/api/v1/approvals/${approval.id}`, {
        headers: { authorization: `Bearer ${credential}`, "x-actor-token": token },
      });
    for (const token of [actorToken("worker", "requester"), actorToken("boss", "reviewer")]) {
      const response = await get(token);
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({
        id: approval.id,
        status: "pending",
        system: "demo",
        tool: "demo_write",
      });
    }
    const otherTenant = await get(
      actorToken("boss", "reviewer", "tenant-b"),
      fixture.otherCredential,
    );
    expect(otherTenant.status).toBe(404);
    const bystander = await get(actorToken("bystander", "readOnly"));
    expect(bystander.status).toBe(404);
  });
});

function cookieOf(response: Response, name: string): string {
  const found = response.headers.getSetCookie().find((c) => c.startsWith(`${name}=`));
  if (!found) throw new Error(`Expected ${name}`);
  return found.split(";", 1)[0];
}
async function tokenLogin(sub: string, role: string) {
  const page = await request("/login?returnTo=%2Fapprovals");
  const fields = formFields(await page.text(), "/login");
  const result = await request("/login", {
    method: "POST",
    headers: {
      origin: ORIGIN,
      cookie: page.headers.getSetCookie()[0].split(";", 1)[0],
      "content-type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({
      ...fields,
      integrationId: "integration-a",
      actorToken: actorToken(sub, role),
    }),
  });
  expect(result.status).toBe(303);
  return cookieOf(result, "__Host-mortise-session");
}
/** A company login; `claims` replaces ID token claims, `undefined` deletes one. */
async function companyCallback(grant: Partial<GrantOptions> = {}, skew = 0) {
  const started = await request(
    `/login/oidc/start?${new URLSearchParams({ org: ORG_A, returnTo: "/approvals" })}`,
  );
  expect(started.status).toBe(303);
  const cookie = cookieOf(started, "__Host-mortise-oidc");
  const { callback } = as.authorize(started.headers.get("location")!, {
    organization: ORG_A,
    sub: APPROVER,
    ...grant,
  });
  const url = new URL(callback, ORIGIN);
  const saved = time;
  time += skew * 1000;
  try {
    return await request(`${url.pathname}${url.search}`, { headers: { cookie } });
  } finally {
    time = saved;
  }
}
async function companyLogin(grant: Partial<GrantOptions> = {}) {
  const response = await companyCallback(grant);
  expect(response.status).toBe(303);
  return cookieOf(response, "__Host-mortise-session");
}
async function page(cookie: string, path: string) {
  const response = await request(path, { headers: { cookie } });
  return { response, html: await response.text() };
}
function post(path: string, fields: Record<string, string>, cookie: string) {
  return request(path, {
    method: "POST",
    headers: { origin: ORIGIN, cookie, "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(fields),
  });
}

describe("approval-decision-channel 接口第 2 节: 令牌登录的会话只看不批", () => {
  test("approval-decision-channel 验收 5: 令牌会话详情页只读并提示", async () => {
    expect(WEB_TEXT.tokenSessionReadOnly).toBe(READ_ONLY_NOTICE);
    const approval = await seed("tenant-a", tokenUser("worker"));
    const cookie = await tokenLogin("boss", "reviewer");
    const list = await page(cookie, "/approvals");
    expect(list.html).toContain(`/approvals/${approval.id}`);
    const detail = await page(cookie, `/approvals/${approval.id}`);
    expect(detail.response.status).toBe(200);
    for (const value of [
      approval.system,
      approval.tool,
      approval.initiatorId,
      approval.createdAt,
      approval.expiresAt,
      "synthetic value",
    ])
      expect(detail.html).toContain(value);
    expect(detail.html).not.toContain(`action="/approvals/${approval.id}/decision"`);
    expect(detail.html).not.toContain('name="decision"');
    expect(detail.html).toContain(READ_ONLY_NOTICE);
    // A token session's own approval keeps the self-approval notice alone.
    const own = await seed("tenant-a", tokenUser("boss"));
    const ownPage = await page(cookie, `/approvals/${own.id}`);
    expect(ownPage.html).toContain(WEB_TEXT.selfApproval);
    expect(ownPage.html).not.toContain(READ_ONLY_NOTICE);
  });

  test("approval-decision-channel 验收 6: 复现 令牌会话提交被拒且单子不变", async () => {
    const approval = await seed("tenant-a", tokenUser("worker"));
    const cookie = await tokenLogin("boss", "reviewer");
    const auth = createWebAuth({ config, sessions, now });
    const session = await auth.authenticate(new Request(ORIGIN, { headers: { cookie } }));
    expect(session).not.toBeNull();
    const path = `/approvals/${approval.id}/decision`;
    const before = await state("tenant-a", approval.id);
    const decide = vi.spyOn(governance, "decide");
    try {
      for (const decision of ["approved", "denied"] as const) {
        const response = await post(
          path,
          { csrf: auth.issueFormCsrf(session!, path, decision), decision },
          cookie,
        );
        expect(response.status).toBe(403);
        expect(await response.text()).toContain("<html");
      }
      // Refused before the id and the decision are checked.
      const bad = await post(
        "/approvals/not-a-uuid/decision",
        { csrf: "v1.synthetic", decision: "maybe" },
        cookie,
      );
      expect(bad.status).toBe(403);
      expect(decide).toHaveBeenCalledTimes(0);
    } finally {
      decide.mockRestore();
    }
    expectUntouched(before, await state("tenant-a", approval.id));
  });

  test("approval-decision-channel 验收 8: 公司账号会话照旧能批且核心规则不变", async () => {
    const cookie = await companyLogin();
    const approval = await seed("tenant-casdoor-a", companyUser(EMPLOYEE));
    const path = `/approvals/${approval.id}/decision`;
    const detail = await page(cookie, `/approvals/${approval.id}`);
    expect(detail.html).not.toContain(READ_ONLY_NOTICE);
    const result = await post(path, formFields(detail.html, path, "approved"), cookie);
    expect(result.status).toBe(303);
    expect(result.headers.get("location")).toBe(`/approvals/${approval.id}`);
    const decided = await state("tenant-casdoor-a", approval.id);
    expect(decided.row).toMatchObject({ status: "approved", approver_id: companyUser(APPROVER) });
    expect(decided.decisions).toBe(1);
    const after = await page(cookie, `/approvals/${approval.id}`);
    expect(after.html).toContain("已批准");
    expect(after.html).not.toContain(`action="${path}"`);

    const denied = await seed("tenant-casdoor-a", companyUser(EMPLOYEE));
    const deniedPath = `/approvals/${denied.id}/decision`;
    const deniedPage = await page(cookie, `/approvals/${denied.id}`);
    expect(
      (await post(deniedPath, formFields(deniedPage.html, deniedPath, "denied"), cookie)).status,
    ).toBe(303);
    expect((await state("tenant-casdoor-a", denied.id)).row.status).toBe("denied");

    // Own approval: notice, no form; a forged submit is refused by the core.
    const own = await seed("tenant-casdoor-a", companyUser(APPROVER));
    const ownPage = await page(cookie, `/approvals/${own.id}`);
    expect(ownPage.html).toContain(WEB_TEXT.selfApproval);
    expect(ownPage.html).not.toContain(`action="/approvals/${own.id}/decision"`);
    const auth = createWebAuth({ config, sessions, now });
    const session = await auth.authenticate(new Request(ORIGIN, { headers: { cookie } }));
    const ownPath = `/approvals/${own.id}/decision`;
    const forged = await post(
      ownPath,
      { csrf: auth.issueFormCsrf(session!, ownPath, "approved"), decision: "approved" },
      cookie,
    );
    expect(forged.status).toBe(303);
    expect((await state("tenant-casdoor-a", own.id)).row.status).toBe("pending");

    // Expired: no form.
    const expired = await seed("tenant-casdoor-a", companyUser(EMPLOYEE), -1);
    const expiredPage = await page(cookie, `/approvals/${expired.id}`);
    expect(expiredPage.html).toContain("已过期");
    expect(expiredPage.html).not.toContain(`/approvals/${expired.id}/decision`);

    // Not an approver: the page is the same 404 as before.
    const employee = await companyLogin({
      sub: EMPLOYEE,
      roles: [{ owner: ORG_A, name: "employee" }],
    });
    const hidden = await page(employee, `/approvals/${approval.id}`);
    expect(hidden.response.status).toBe(404);
    expect(hidden.html).toContain(WEB_TEXT.notFound);
  });
});

async function sessionRows(): Promise<number> {
  return withTenantTx(db.pool, "tenant-casdoor-a", async (client) =>
    Number((await client.query("SELECT count(*) AS n FROM mortise.web_sessions")).rows[0].n),
  );
}

describe("approval-decision-channel 接口第 3 节: 公司账号登录要输过密码", () => {
  test("approval-decision-channel 验收 13: 身份令牌没有新鲜 auth_time 时登录失败", async () => {
    const start = seconds();
    const cases: [string, unknown][] = [
      ["没有 auth_time", undefined],
      ["auth_time 是字符串", String(start)],
      ["auth_time 是小数", start + 0.5],
      ["auth_time 是 0", 0],
      ["早于登录开始超过 30 秒", start - 31],
      ["晚于现在超过 30 秒", start + 31],
    ];
    for (const [name, value] of cases) {
      const before = await sessionRows();
      const response = await companyCallback({ claims: { auth_time: value } });
      expect(response.status, name).toBe(401);
      expect(response.headers.getSetCookie(), name).toEqual([CLEAR]);
      expect(await response.text(), name).toContain(WEB_TEXT.oidcFailed);
      expect(await sessionRows(), name).toBe(before);
    }
    for (const value of [start - 30, start + 30]) {
      const response = await companyCallback({ claims: { auth_time: value } });
      expect(response.status, String(value - start)).toBe(303);
      expect(cookieOf(response, "__Host-mortise-session")).toMatch(/^__Host-mortise-session=/);
    }
    // The login started 5 minutes before the callback: still in range when auth_time is its start.
    const late = await companyCallback({ claims: { auth_time: start } }, 300);
    expect(late.status).toBe(303);
  });
});

/** Every call whose resolved signature is ApprovalDesk's `decide`, by type, as "file → function". */
function decideCallers(): string[] {
  const root = process.cwd();
  const api = new API({ cwd: root });
  try {
    const snapshot = api.updateSnapshot({
      openProjects: [`${root}/packages/server/tsconfig.json`],
    });
    const project = snapshot.getProjects()[0];
    const found: string[] = [];
    const files = project.program
      .getSourceFileNames()
      .filter((name) => name.startsWith(`${root}/packages/server/src/`));
    expect(files.length).toBeGreaterThan(20);
    for (const file of files) {
      const visit = (node: Node): void => {
        if (node.kind === SyntaxKind.CallExpression) {
          const handle = project.checker.getResolvedSignature(node)?.declaration;
          const declaration = handle?.resolve(project);
          const owner = declaration?.parent as (Node & { name?: { text?: string } }) | undefined;
          if (
            declaration?.kind === SyntaxKind.MethodSignature &&
            (declaration as Node & { name?: { text?: string } }).name?.text === "decide" &&
            owner?.kind === SyntaxKind.InterfaceDeclaration &&
            owner.name?.text === "ApprovalDesk"
          ) {
            let outer: (Node & { name?: { text?: string } }) | undefined = node;
            while (outer && outer.kind !== SyntaxKind.FunctionDeclaration) outer = outer.parent;
            found.push(`${file.slice(root.length + 1)} → ${outer?.name?.text ?? "?"}`);
          }
        }
        node.forEachChild(visit);
      };
      project.program.getSourceFile(file)!.forEachChild(visit);
    }
    return found.sort();
  } finally {
    api.close();
  }
}

test("approval-decision-channel 验收 11: 只有两处调 decide 且 MCP 无决定工具", async () => {
  expect(decideCallers()).toEqual([
    "packages/server/src/feishu-approval.ts → createFeishuCallback",
    "packages/server/src/web-routes.ts → createWebRoutes",
  ]);
  // An approver whose role has no connector tools (integration-a's service account is the demo
  // reviewer): tools/list has the read-only status tool only, no way to decide.
  const systems = createRuntimeSystems({ demoEnabled: true });
  // A free port first: the loaded config is frozen, so its Host list must name the port up front.
  const probe = createServer();
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const port = (probe.address() as AddressInfo).port;
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  const host = `127.0.0.1:${port}`;
  const server = createHttpServer({
    config: load({ ...raw(), allowedHosts: [HOST, host] }),
    connectors: systems.map((binding) => binding.connector),
    governance,
    approvals: governance,
    web: {
      sessions,
      failedDeliveries: createFailedDeliveryReader({ pool: db.pool, systems }),
      now,
    },
  });
  await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
  const client = new Client({ name: "synthetic-adc", version: "1" }, { capabilities: {} });
  try {
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`http://${host}/mcp`), {
        requestInit: { headers: { authorization: `Bearer ${fixture.credential}` } },
      }),
    );
    expect((await client.listTools()).tools.map((tool) => tool.name)).toEqual([
      "mortise_approval_status",
    ]);
  } finally {
    await client.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}, 120_000);

test("approval-decision-channel 验收 15: 演示 Casdoor 不开设备码授权和设备登录", () => {
  const data = JSON.parse(
    readFileSync("packages/server/demo/casdoor/init-data.template.json", "utf8"),
  ) as { applications?: unknown };
  const applications = data.applications as {
    grantTypes?: unknown;
    signinMethods?: unknown;
  }[];
  expect(Array.isArray(applications) && applications.length > 0).toBe(true);
  for (const app of applications) {
    expect(Array.isArray(app.grantTypes)).toBe(true);
    expect(Array.isArray(app.signinMethods)).toBe(true);
    expect(app.grantTypes as string[]).not.toContain(
      "urn:ietf:params:oauth:grant-type:device_code",
    );
    expect((app.signinMethods as { name?: unknown }[]).map((m) => m.name)).not.toContain(
      "Device login",
    );
  }
});
