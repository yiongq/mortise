import { spawnSync } from "node:child_process";
import { generateKeyPairSync, randomBytes, randomUUID } from "node:crypto";
import { chmodSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer as createNodeServer } from "node:http";
import { join } from "node:path";
import { Writable } from "node:stream";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { exportAudit } from "../../packages/core/src/audit-export.js";
import { createGovernance } from "../../packages/core/src/governance.js";
import {
  createFailedDeliveryReader,
  createWebSessionStore,
} from "../../packages/core/src/index.js";
import { createAdminPool, installForTest, type Pool } from "../../packages/core/test/postgres.js";
import { loadRequestConfig, type LoadedRequestConfig } from "../../packages/server/src/config.js";
import { createHttpServer } from "../../packages/server/src/http.js";
import { actorUserId } from "../../packages/server/src/identity.js";
import { createRuntimeSystems } from "../../packages/server/src/systems.js";
import { createTelemetry, type Telemetry } from "../../packages/server/src/telemetry.js";
import { createWebAuth } from "../../packages/server/src/web-auth.js";
import {
  accessClaims,
  casdoorRole,
  casdoorSign,
  ISSUER,
  oauthFixture,
  ORG_A,
  ORG_B,
  SUB_A,
} from "./oauth-fixture.js";
import { postgres18Path } from "../support/pg-client.js";
import { startAuthorizationServer, type GrantOptions } from "./oidc-fixture.js";
import { formFields } from "./web-route-fixture.js";

// spec 12 第 4 步：审批网页用公司账号登录，经真的 Node 服务、真核心和真 Postgres（验收 10、13 的
// 网页部分）。换令牌发到本机的仿授权服务器（oidc-fixture.ts）。
const ORIGIN = "http://127.0.0.1:18080";
const TENANT_A = "tenant-casdoor-a";
const APPROVER_A = "00000000-0000-4000-8000-0000000000aa";
const APPROVER_B = "00000000-0000-4000-8000-0000000000bb";
const fixture = oauthFixture();
const keyFile = join(fixture.dir, "csrf.key");
writeFileSync(keyFile, Buffer.alloc(32, 11), { mode: 0o600 });
chmodSync(keyFile, 0o600);

const systems = createRuntimeSystems({ demoEnabled: true });
const connector = systems[0]!.connector;
/** What the connector itself was handed: tool calls with their Principal, and deliveries. */
const received: string[] = [];
const execute = connector.execute.bind(connector);
connector.execute = async (call, principal, tx) => {
  received.push(JSON.stringify({ call, principal }));
  return execute(call, principal, tx);
};
const deliver = connector.deliver!.bind(connector);
connector.deliver = async (message, options) => {
  received.push(JSON.stringify(message));
  return deliver(message, options);
};

let installed: Awaited<ReturnType<typeof installForTest>>;
let admin: Pool;
let core: ReturnType<typeof createGovernance>;
let as: Awaited<ReturnType<typeof startAuthorizationServer>>;
beforeAll(async () => {
  installed = await installForTest();
  admin = createAdminPool();
  await admin.query(
    readFileSync(new URL("../../packages/server/demo/install.sql", import.meta.url), "utf8"),
  );
  core = createGovernance({
    pool: installed.pools.mortise_app,
    systems,
    signer: { keyId: "synthetic-oauth-web", privateKey: generateKeyPairSync("ed25519").privateKey },
    approvalBaseUrl: `${ORIGIN}/approvals`,
  });
  as = await startAuthorizationServer({ now: () => Math.floor(Date.now() / 1000) });
});
afterAll(async () => {
  await as?.close();
  if (admin) {
    await admin.query("DROP SCHEMA IF EXISTS demo CASCADE");
    await admin.end();
  }
  await installed?.cleanup();
  rmSync(fixture.dir, { recursive: true, force: true });
});

async function start(telemetry?: Telemetry) {
  const raw = structuredClone(fixture.raw) as typeof fixture.raw & {
    web?: { origin: string; csrfKeyFile: string };
  };
  raw.allowedOrigins = [ORIGIN];
  raw.web = { origin: ORIGIN, csrfKeyFile: "csrf.key" };
  for (const integration of raw.integrations) integration.tools = ["demo_read", "demo_write"];
  raw.oauth.tools = ["demo_read", "demo_write"];
  raw.oauth.web.tokenEndpoint = as.tokenEndpoint;
  for (const org of [ORG_A, ORG_B] as const)
    raw.oauth.organizations[org].roles = [
      { casdoor: "approver", role: "reviewer" },
      { casdoor: "employee", role: "requester" },
    ];
  const loaded = loadRequestConfig(JSON.stringify(raw), {
    registeredTools: ["demo_read", "demo_write"],
    systems: ["demo", "synthetic"],
    baseDirectory: fixture.dir,
  });
  const hosts = [...loaded.allowedHosts];
  const config: LoadedRequestConfig = { ...loaded, allowedHosts: hosts };
  const sessions = createWebSessionStore({ pool: installed.pools.mortise_app });
  const server = createHttpServer({
    config,
    connectors: [connector],
    governance: core,
    approvals: core,
    ...(telemetry ? { telemetry } : {}),
    web: {
      sessions,
      failedDeliveries: createFailedDeliveryReader({ pool: installed.pools.mortise_app, systems }),
    },
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected TCP address");
  hosts.push(`127.0.0.1:${address.port}`);
  return {
    base: `http://127.0.0.1:${address.port}`,
    config,
    auth: createWebAuth({ config, sessions }),
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

/** An organization A employee's Casdoor access token for /mcp, valid now, with its own jti. */
function employeeToken(extra: Record<string, unknown> = {}): string {
  const t = Math.floor(Date.now() / 1000);
  return casdoorSign({
    ...accessClaims(),
    iat: t,
    nbf: t,
    auth_time: t,
    exp: t + 900,
    jti: `admin/${randomUUID()}`,
    roles: [casdoorRole(ORG_A, "employee")],
    ...extra,
  });
}
function call(base: string, token: string, args: Record<string, unknown>) {
  return fetch(`${base}/mcp`, {
    method: "POST",
    headers: {
      accept: "application/json, text/event-stream",
      "content-type": "application/json",
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 7,
      method: "tools/call",
      params: { name: "demo_write", arguments: args },
    }),
  });
}
async function structured(response: Response) {
  expect(response.status).toBe(200);
  const text = await response.text();
  const json = response.headers.get("content-type")?.includes("text/event-stream")
    ? text
        .split("\n")
        .find((line) => line.startsWith("data: "))!
        .slice(6)
    : text;
  return (JSON.parse(json) as { result: { structuredContent: Record<string, unknown> } }).result
    .structuredContent;
}

type Kept = { response: Response; text: string; cookie: boolean };
/** Browser-side company login; every response is kept for the leak scan. */
async function webLogin(
  base: string,
  grant: GrantOptions,
  keep: Kept[],
  change: "none" | "state" = "none",
) {
  const started = await fetch(
    `${base}/login/oidc/start?${new URLSearchParams({ org: grant.organization })}`,
    { redirect: "manual" },
  );
  // The start response's Set-Cookie carries the PKCE verifier by design (spec 12); nothing else may.
  keep.push({ response: started, text: await started.text(), cookie: false });
  expect(started.status).toBe(303);
  const oidc = started.headers.getSetCookie()[0].split(";", 1)[0];
  const { callback } = as.authorize(started.headers.get("location")!, grant);
  const url = new URL(callback, base);
  if (change === "state") url.searchParams.set("state", "A".repeat(43));
  const done = await fetch(url, { headers: { cookie: oidc }, redirect: "manual" });
  keep.push({ response: done, text: await done.text(), cookie: true });
  const session = done.headers
    .getSetCookie()
    .find((c) => c.startsWith("__Host-mortise-session="))
    ?.split(";", 1)[0];
  return { status: done.status, session, traceId: done.headers.get("x-trace-id")! };
}
function page(base: string, path: string, cookie: string) {
  return fetch(`${base}${path}`, { headers: { cookie }, redirect: "manual" });
}
function decide(base: string, path: string, cookie: string, fields: Record<string, string>) {
  return fetch(`${base}${path}`, {
    method: "POST",
    headers: { cookie, origin: ORIGIN, "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(fields),
    redirect: "manual",
  });
}
async function status(id: string): Promise<string> {
  return (await admin.query("SELECT status FROM mortise.approvals WHERE id=$1", [id])).rows[0]
    .status;
}

test("12 验收 10: 组织 B 的主管经网页登录批不了租户 A 的单", async () => {
  const s = await start();
  const keep: Kept[] = [];
  try {
    const employee = employeeToken();
    const args = { id: "web-pay-a", value: "synthetic-web-a" };
    const pending = await structured(await call(s.base, employee, args));
    expect(pending.kind).toBe("pending");
    const id = pending.approvalId as string;
    const path = `/approvals/${id}`;
    // B's approver, logged in through the web with B's own company account.
    const b = await webLogin(
      s.base,
      { organization: ORG_B, sub: APPROVER_B, roles: [{ owner: ORG_B, name: "approver" }] },
      keep,
    );
    expect(b.status).toBe(303);
    const bSession = await s.auth.authenticate(
      new Request(s.base, { headers: { cookie: b.session! } }),
    );
    expect(bSession?.principal).toEqual({
      tenantId: "tenant-casdoor-b",
      userId: actorUserId(ISSUER, APPROVER_B),
      role: "reviewer",
      via: "casdoor-mcp",
    });
    const list = await page(s.base, "/approvals", b.session!);
    expect(list.status).toBe(200);
    expect(await list.text()).not.toContain(id);
    const detail = await page(s.base, path, b.session!);
    expect(detail.status).toBe(404);
    await detail.arrayBuffer();
    // A form token B could only forge for its own session: the core still finds no such ticket.
    const decideSpy = vi.spyOn(core, "decide");
    try {
      const forged = await decide(s.base, `${path}/decision`, b.session!, {
        csrf: s.auth.issueFormCsrf(bSession!, `${path}/decision`, "approved"),
        decision: "approved",
      });
      expect(forged.status).toBe(303);
      await forged.arrayBuffer();
      expect(decideSpy).toHaveBeenCalledTimes(1);
      expect(await decideSpy.mock.results[0].value).toEqual({
        kind: "refusal",
        reason: "not_found",
      });
    } finally {
      decideSpy.mockRestore();
    }
    expect(await status(id)).toBe("pending");
    // Control: A's own approver, through the same web login, sees and approves it.
    const a = await webLogin(s.base, { organization: ORG_A, sub: APPROVER_A }, keep);
    expect(a.status).toBe(303);
    const own = await page(s.base, path, a.session!);
    expect(own.status).toBe(200);
    const approve = formFields(await own.text(), `${path}/decision`, "approved");
    const decided = await decide(s.base, `${path}/decision`, a.session!, approve);
    expect(decided.status).toBe(303);
    expect(decided.headers.get("location")).toBe(path);
    await decided.arrayBuffer();
    expect(await status(id)).toBe("approved");
    const audit = await admin.query(
      "SELECT event FROM mortise.audit_records WHERE tenant_id=$1 AND event->>'kind'='approval_decision' AND event->>'approval_id'=$2",
      [TENANT_A, id],
    );
    expect(audit.rows.map((row) => row.event)).toMatchObject([
      { approver_id: actorUserId(ISSUER, APPROVER_A), decision: "approved" },
    ]);
    expect((await structured(await call(s.base, employee, args))).kind).toBe("ok");
    expect((await structured(await call(s.base, employee, args))).kind).toBe("replayed");
    const rows = await admin.query("SELECT tenant_id, owner FROM demo.records WHERE id=$1", [
      args.id,
    ]);
    expect(rows.rows).toEqual([{ tenant_id: TENANT_A, owner: actorUserId(ISSUER, SUB_A) }]);
  } finally {
    await s.close();
  }
});

test("feishu-login 验收 6: 库和审计里没有姓名、邮箱、手机号", async () => {
  // 上线模板让 Casdoor 不发这几项；这里假设它发了，Mortise 也不许存。
  const person = () => {
    const value = () => `pii${randomBytes(12).toString("hex")}`;
    return { name: value(), displayName: value(), email: value(), phone_number: value() };
  };
  const [initiator, approver] = [person(), person()];
  const s = await start();
  const keep: Kept[] = [];
  try {
    const token = employeeToken(initiator);
    const args = { id: "web-pii-write", value: "synthetic-pii" };
    const pending = await structured(await call(s.base, token, args));
    expect(pending.kind).toBe("pending");
    const path = `/approvals/${pending.approvalId as string}`;
    const login = await webLogin(
      s.base,
      { organization: ORG_A, sub: APPROVER_A, claims: approver },
      keep,
    );
    expect(login.status).toBe(303);
    const detail = await page(s.base, path, login.session!);
    const approve = formFields(await detail.text(), `${path}/decision`, "approved");
    const decided = await decide(s.base, `${path}/decision`, login.session!, approve);
    await decided.arrayBuffer();
    expect(await status(pending.approvalId as string)).toBe("approved");
    expect((await structured(await call(s.base, token, args))).kind).toBe("ok");
  } finally {
    await s.close();
  }
  const client = postgres18Path();
  let dump;
  try {
    dump = spawnSync("pg_dump", ["--format=plain", "--dbname", process.env.TEST_DATABASE_URL!], {
      encoding: "utf8",
      maxBuffer: 256 * 1024 * 1024,
      env: { ...process.env, PATH: client.path },
    });
  } finally {
    if (client.scratch) rmSync(client.scratch, { recursive: true, force: true });
  }
  expect(dump.status, dump.stderr).toBe(0);
  const chunks: string[] = [];
  const sink = new Writable({
    write(chunk, _encoding, callback) {
      chunks.push(String(chunk));
      callback();
    },
  });
  await exportAudit(installed.pools.mortise_app, TENANT_A, sink);
  for (const [name, content] of [
    ["整库数据导出", dump.stdout],
    ["审计导出", chunks.join("")],
  ] as const) {
    // 对照：两个人的编号都在，说明这次的操作真的在里面。
    for (const sub of [SUB_A, APPROVER_A])
      expect(content.includes(actorUserId(ISSUER, sub)), `${name} 里有 ${sub} 的编号`).toBe(true);
    for (const value of [...Object.values(initiator), ...Object.values(approver)])
      expect(content.includes(value), `${name} 里有令牌带来的 ${value}`).toBe(false);
  }
});

test("12 验收 13: 网页登录的 ID 令牌、授权码、校验串标记不进日志追踪错误审计发件箱连接器网页 HTML 和网址", async () => {
  const packets: Buffer[] = [];
  const collector = createNodeServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      packets.push(Buffer.concat(chunks));
      res.writeHead(200);
      res.end();
    });
  });
  await new Promise<void>((resolve) => collector.listen(0, "127.0.0.1", resolve));
  const address = collector.address();
  if (!address || typeof address === "string") throw new Error("Expected TCP address");
  const telemetry = createTelemetry({ otlpEndpoint: `http://127.0.0.1:${address.port}/v1/traces` });
  const s = await start(telemetry);
  received.length = 0;
  const issuedBefore = as.issued.length;
  const requestsBefore = as.requests.length;
  const keep: Kept[] = [];
  const lines: string[] = [];
  const spies = [process.stdout, process.stderr].map((stream) =>
    vi.spyOn(stream, "write").mockImplementation((chunk) => {
      lines.push(String(chunk));
      return true;
    }),
  );
  let traceId: string;
  let retryTrace: string;
  let webTrace: string;
  try {
    // A full approval: pending over /mcp, approved after a company login, executed and delivered.
    const employee = employeeToken();
    const args = { id: "web-leak-write", value: "synthetic-web-leak" };
    const first = await call(s.base, employee, args);
    traceId = first.headers.get("x-trace-id")!;
    expect(traceId).toMatch(/^[0-9a-f]{32}$/);
    const pending = await structured(first);
    const path = `/approvals/${pending.approvalId as string}`;
    const a = await webLogin(s.base, { organization: ORG_A, sub: APPROVER_A }, keep);
    expect(a.status).toBe(303);
    webTrace = a.traceId;
    const detail = await page(s.base, path, a.session!);
    const html = await detail.text();
    keep.push({ response: detail, text: html, cookie: true });
    const approved = await decide(
      s.base,
      `${path}/decision`,
      a.session!,
      formFields(html, `${path}/decision`, "approved"),
    );
    keep.push({ response: approved, text: await approved.text(), cookie: true });
    const retry = await call(s.base, employee, args);
    retryTrace = retry.headers.get("x-trace-id")!;
    expect((await structured(retry)).kind).toBe("ok");
    // Failures after an exchange: wrong nonce, oversized response, Casdoor's error text naming
    // the code and the verifier (a replayed code); and one refused before any exchange.
    const failures: [string, GrantOptions, "none" | "state"][] = [
      ["nonce 不对", { organization: ORG_A, sub: APPROVER_A, claims: { nonce: "x" } }, "none"],
      ["响应超大", { organization: ORG_A, sub: APPROVER_A, behavior: "oversize" }, "none"],
      ["重定向", { organization: ORG_A, sub: APPROVER_A, behavior: "redirect" }, "none"],
      ["state 不对", { organization: ORG_A, sub: APPROVER_A }, "state"],
    ];
    for (const [name, grant, change] of failures)
      expect((await webLogin(s.base, grant, keep, change)).status, name).toBe(401);
    // Replay: the same callback twice; Casdoor's refusal echoes code and verifier.
    const started = await fetch(`${s.base}/login/oidc/start?org=${ORG_A}`, { redirect: "manual" });
    keep.push({ response: started, text: await started.text(), cookie: false });
    const oidc = started.headers.getSetCookie()[0].split(";", 1)[0];
    const { callback } = as.authorize(started.headers.get("location")!, {
      organization: ORG_A,
      sub: APPROVER_A,
    });
    for (const expected of [303, 401]) {
      const response = await fetch(new URL(callback, s.base), {
        headers: { cookie: oidc },
        redirect: "manual",
      });
      keep.push({ response, text: await response.text(), cookie: true });
      expect(response.status).toBe(expected);
    }
  } finally {
    spies.forEach((spy) => spy.mockRestore());
    await s.close();
    await telemetry.shutdown();
    await new Promise<void>((resolve) => collector.close(() => resolve()));
  }
  // Markers: every code, ID token (whole and its signature segment), access and refresh token
  // the authorization server handed out in this test, and every verifier we sent it.
  const markers: string[] = [];
  for (const value of as.issued.slice(issuedBefore)) {
    markers.push(value);
    if (value.split(".").length === 3) markers.push(value.split(".")[2]);
  }
  for (const form of as.requests.slice(requestsBefore)) markers.push(form.code_verifier);
  expect(markers.length).toBeGreaterThanOrEqual(20);
  async function audit(tenant: string): Promise<string> {
    const chunks: string[] = [];
    const sink = new Writable({
      write(chunk, _encoding, callback) {
        chunks.push(String(chunk));
        callback();
      },
    });
    await exportAudit(installed.pools.mortise_app, tenant, sink);
    return chunks.join("");
  }
  const tables = (
    await admin.query(
      "SELECT json_agg(t)::text AS rows FROM (SELECT row_to_json(o) AS t FROM mortise.outbox o UNION ALL SELECT row_to_json(a) FROM mortise.outbox_attempts a UNION ALL SELECT row_to_json(p) FROM mortise.approvals p UNION ALL SELECT row_to_json(i) FROM mortise.idempotency_records i UNION ALL SELECT row_to_json(w) FROM mortise.web_sessions w) AS all_rows",
    )
  ).rows[0].rows as string;
  const responses = keep
    .map(({ response, text, cookie }) => {
      const headers = [...response.headers].filter(([name]) => cookie || name !== "set-cookie");
      return `${response.status} ${JSON.stringify(headers)} ${text}`;
    })
    .join("\n");
  const otlp = Buffer.concat(packets);
  const sinks: [string, string | Buffer, (string | Buffer)[]][] = [
    // [sink, scanned content, what must be found in it to prove the scan saw this run]
    ["请求日志", lines.join(""), [traceId, webTrace]],
    ["追踪导出", otlp, [traceId, Buffer.from(traceId, "hex")]],
    ["追踪导出（网页回调）", otlp, [webTrace, Buffer.from(webTrace, "hex")]],
    ["网页 HTML、错误响应、跳转地址和响应头", responses, [webTrace]],
    ["审计导出", (await audit(TENANT_A)) + (await audit("tenant-casdoor-b")), [retryTrace]],
    // The connector runs on the approved retry, so that call's trace is the proof here.
    ["连接器收到的参数", received.join("\n"), [retryTrace]],
    ["发件箱、审批、幂等和会话表", tables, ["web-leak-write"]],
  ];
  for (const [name, content, proofs] of sinks) {
    expect(
      proofs.some((proof) => content.includes(proof as string)),
      name,
    ).toBe(true);
    const leaked = markers.filter((marker) => content.includes(marker));
    expect(leaked, name).toEqual([]);
  }
});
