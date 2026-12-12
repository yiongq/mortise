import { generateKeyPairSync, randomUUID } from "node:crypto";
import { readFileSync, rmSync } from "node:fs";
import { createServer as createNodeServer } from "node:http";
import { Writable } from "node:stream";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { exportAudit } from "../../packages/core/src/audit-export.js";
import { createGovernance } from "../../packages/core/src/governance.js";
import type { Governance, Principal } from "../../packages/core/src/types.js";
import { createAdminPool, installForTest, type Pool } from "../../packages/core/test/postgres.js";
import { loadRequestConfig, type LoadedRequestConfig } from "../../packages/server/src/config.js";
import { createHttpServer } from "../../packages/server/src/http.js";
import { actorUserId } from "../../packages/server/src/identity.js";
import { createRuntimeSystems } from "../../packages/server/src/systems.js";
import { createTelemetry, type Telemetry } from "../../packages/server/src/telemetry.js";
import { verifyOAuthAccessToken } from "../../packages/server/src/token.js";
import { claims, signed } from "./identity-fixture.js";
import {
  accessClaims,
  CLIENT_B,
  casdoorRole,
  casdoorSign,
  ISSUER,
  ORG_A,
  ORG_B,
  oauthFixture,
  SUB_A,
  SUB_B,
} from "./oauth-fixture.js";

// spec 12 第 2 步：OAuth 访问令牌经真的 Node 服务、真核心和真 Postgres（验收 4、10、13）。
const fixture = oauthFixture();
const raw = structuredClone(fixture.raw);
for (const integration of raw.integrations) integration.tools = ["demo_read", "demo_write"];
for (const org of [ORG_A, ORG_B] as const)
  raw.oauth.organizations[org].roles = [
    { casdoor: "approver", role: "reviewer" },
    { casdoor: "employee", role: "requester" },
  ];
const registry = {
  registeredTools: ["demo_read", "demo_write"],
  systems: ["demo"],
  baseDirectory: fixture.dir,
};
const TENANT_A = "tenant-casdoor-a";
const TENANT_B = "tenant-casdoor-b";
const APPROVER_A = "00000000-0000-4000-8000-0000000000aa";
const APPROVER_B = "00000000-0000-4000-8000-0000000000bb";
const MISSING =
  'Bearer resource_metadata="http://127.0.0.1:18080/.well-known/oauth-protected-resource/mcp", scope="mortise.mcp"';
const INVALID = `${MISSING}, error="invalid_token"`;

const signerKey = generateKeyPairSync("ed25519");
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
const principals: Principal[] = [];

beforeAll(async () => {
  installed = await installForTest();
  admin = createAdminPool();
  await admin.query(
    readFileSync(new URL("../../packages/server/demo/install.sql", import.meta.url), "utf8"),
  );
  // "cross" sits in tenant A but names B's user as owner: only the tenant keeps B out.
  await admin.query(
    "INSERT INTO demo.records(tenant_id,id,owner,value,secret) VALUES ($1,'a-own',$3,'a-value','synthetic-secret'),($1,'cross',$4,'tenant-a-value','synthetic-secret'),($2,'own',$4,'tenant-b-value','synthetic-secret')",
    [TENANT_A, TENANT_B, actorUserId(ISSUER, SUB_A), actorUserId(ISSUER, SUB_B)],
  );
  core = createGovernance({
    pool: installed.pools.mortise_app,
    systems,
    signer: { keyId: "synthetic-oauth-audit", privateKey: signerKey.privateKey },
    approvalBaseUrl: "http://127.0.0.1:18080/approvals",
  });
});
afterAll(async () => {
  if (admin) {
    await admin.query("DROP SCHEMA IF EXISTS demo CASCADE");
    await admin.end();
  }
  await installed?.cleanup();
  rmSync(fixture.dir, { recursive: true, force: true });
});

async function start(tools: string[], telemetry?: Telemetry) {
  const value = structuredClone(raw);
  value.oauth.tools = tools;
  const loaded = loadRequestConfig(JSON.stringify(value), registry);
  const hosts = [...loaded.allowedHosts];
  const config: LoadedRequestConfig = { ...loaded, allowedHosts: hosts };
  const tracking: Governance = {
    allowedTools: (c, p) => core.allowedTools(c, p),
    invoke: async (c, p, call) => {
      principals.push(p);
      return core.invoke(c, p, call);
    },
  };
  const server = createHttpServer({
    config,
    connectors: [connector],
    governance: tracking,
    approvals: core,
    ...(telemetry ? { telemetry } : {}),
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected TCP address");
  hosts.push(`127.0.0.1:${address.port}`);
  return {
    base: `http://127.0.0.1:${address.port}`,
    oauth: config.oauth!,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

/** A Casdoor access token of organization A or B, valid now, with its own jti. */
function token(org: "a" | "b", role: string, overrides: Record<string, unknown> = {}): string {
  const t = Math.floor(Date.now() / 1000);
  const b = org === "b";
  return casdoorSign(
    {
      ...accessClaims(),
      iat: t,
      nbf: t,
      auth_time: t,
      exp: t + 900,
      jti: `admin/${randomUUID()}`,
      ...(b ? { owner: ORG_B, azp: CLIENT_B, sub: SUB_B } : {}),
      roles: [casdoorRole(b ? ORG_B : ORG_A, role)],
      ...overrides,
    },
    { alg: "RS256", kid: b ? "cert-demo-org-b" : "cert-demo-org", typ: "JWT" },
    b ? "cert-demo-org-b" : "cert-demo-org",
  );
}

/** Official client pinned to the modern protocol, with the token as its only identity. */
async function modern(base: string, bearer: string) {
  const client = new Client(
    { name: "synthetic-oauth", version: "1" },
    { capabilities: {}, versionNegotiation: { mode: { pin: "2026-07-28" } } },
  );
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
      requestInit: { headers: { authorization: `Bearer ${bearer}` } },
    }),
  );
  expect(client.getProtocolEra()).toBe("modern");
  expect(client.getNegotiatedProtocolVersion()).toBe("2026-07-28");
  expect(client.getDiscoverResult()).toBeDefined();
  return client;
}

function call(
  base: string,
  headers: Record<string, string>,
  name: string,
  args: Record<string, unknown>,
  path = "/mcp",
) {
  return fetch(`${base}${path}`, {
    method: "POST",
    headers: {
      accept: "application/json, text/event-stream",
      "content-type": "application/json",
      ...headers,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 7,
      method: "tools/call",
      params: { name, arguments: args },
    }),
  });
}
const bearer = (value: string) => ({ authorization: `Bearer ${value}` });

/** JSON-RPC body of a stateless reply, plain JSON or one SSE event. */
function rpc(text: string, contentType: string | null): Record<string, unknown> {
  const json = contentType?.includes("text/event-stream")
    ? text
        .split("\n")
        .find((line) => line.startsWith("data: "))!
        .slice(6)
    : text;
  return JSON.parse(json) as Record<string, unknown>;
}
async function structured(response: Response) {
  expect(response.status).toBe(200);
  const body = rpc(await response.text(), response.headers.get("content-type"));
  return (body.result as { structuredContent: Record<string, unknown> }).structuredContent;
}

function captureOutput() {
  const lines: string[] = [];
  const spies = [process.stdout, process.stderr].map((stream) =>
    vi.spyOn(stream, "write").mockImplementation((chunk) => {
      lines.push(String(chunk));
      return true;
    }),
  );
  return {
    text: () => lines.join(""),
    records: () =>
      lines
        .flatMap((line) => line.split("\n"))
        .filter((line) => line.startsWith('{"time":'))
        .map((line) => JSON.parse(line) as Record<string, unknown>),
    restore: () => spies.forEach((spy) => spy.mockRestore()),
  };
}

test("12 验收 4: 合法令牌的工具交集、Principal 和日志 integrationId", async () => {
  // oauth.tools leaves out demo_write, which the requester role and integration-a both allow.
  const s = await start(["demo_read"]);
  const out = captureOutput();
  try {
    const requester = token("a", "employee");
    const reviewer = token("a", "approver", { sub: APPROVER_A });
    const client = await modern(s.base, requester);
    try {
      expect((await client.listTools()).tools.map((tool) => tool.name)).toEqual([
        "demo_read",
        "mortise_approval_status",
      ]);
      const read = await client.callTool({ name: "demo_read", arguments: { id: "a-own" } });
      expect(read.structuredContent).toMatchObject({ kind: "ok", data: { value: "a-value" } });
    } finally {
      await client.close();
    }
    expect(principals.at(-1)).toEqual({
      tenantId: TENANT_A,
      userId: actorUserId(ISSUER, SUB_A),
      role: "requester",
      via: "casdoor-mcp",
    });
    // The reviewer role allows no demo tool, so only the built-in status tool is listed.
    const other = await modern(s.base, reviewer);
    try {
      expect((await other.listTools()).tools.map((tool) => tool.name)).toEqual([
        "mortise_approval_status",
      ]);
    } finally {
      await other.close();
    }
    // Outside the intersection answers exactly like a tool that does not exist.
    const calls = principals.length;
    const unknown = await call(s.base, bearer(requester), "no_such_tool", { id: "a-own" });
    const unknownText = await unknown.text();
    for (const [who, name] of [
      [requester, "demo_write"],
      [reviewer, "demo_read"],
    ]) {
      const response = await call(s.base, bearer(who), name, { id: "a-own" });
      expect(response.status, name).toBe(unknown.status);
      expect(await response.text(), name).toBe(unknownText);
    }
    expect(principals).toHaveLength(calls);
    const audit = await admin.query(
      "SELECT event FROM mortise.audit_records WHERE tenant_id=$1 AND event->>'kind'='tool_call' ORDER BY seq DESC LIMIT 1",
      [TENANT_A],
    );
    expect(audit.rows[0].event).toMatchObject({
      user_id: actorUserId(ISSUER, SUB_A),
      role: "requester",
      via: "casdoor-mcp",
      tool: "demo_read",
      decision: "ALLOW",
    });
    const served = out
      .records()
      .filter((record) => record.route === "/mcp" && record.status === 200);
    expect(served.length).toBeGreaterThan(0);
    expect(new Set(served.map((record) => record.integrationId))).toEqual(new Set(["casdoor-mcp"]));
    expect(served.some((record) => record.resultKind === "ok")).toBe(true);
  } finally {
    out.restore();
    await s.close();
  }
});

test("12 验收 10: 组织 B 读不到租户 A、批不了 A 的单，未映射组织 401", async () => {
  const s = await start(["demo_read", "demo_write"]);
  try {
    const employeeA = token("a", "employee");
    const approverA = token("a", "approver", { sub: APPROVER_A });
    const employeeB = token("b", "employee");
    const approverB = token("b", "approver", { sub: APPROVER_B });
    // B reads its own tenant; tenant A's row naming B as owner answers like a missing row.
    expect(
      await structured(await call(s.base, bearer(employeeB), "demo_read", { id: "own" })),
    ).toMatchObject({
      kind: "ok",
      data: { value: "tenant-b-value" },
    });
    const absent = await structured(
      await call(s.base, bearer(employeeB), "demo_read", { id: "no-such-row" }),
    );
    expect(absent.kind).toBe("refusal");
    const cross = await structured(
      await call(s.base, bearer(employeeB), "demo_read", { id: "cross" }),
    );
    expect({ ...cross, traceId: undefined }).toEqual({ ...absent, traceId: undefined });
    // Control: the same user put in tenant A would see that row, so the tenant is what stops it.
    const principalB = principals.at(-1)!;
    expect(principalB).toMatchObject({ tenantId: TENANT_B, userId: actorUserId(ISSUER, SUB_B) });
    const moved = await core.invoke(
      connector,
      { ...principalB, tenantId: TENANT_A },
      {
        tool: "demo_read",
        args: { id: "cross" },
        traceId: "synthetic-control-trace",
      },
    );
    expect(moved).toMatchObject({ kind: "ok", data: { value: "tenant-a-value" } });
    // A's ticket: B's approver neither sees nor decides it, through the core; the JSON decision
    // route is gone (approval-decision-channel), so it answers 404 whoever asks.
    const args = { id: "pay-a", value: "synthetic-a" };
    const pendingA = await structured(await call(s.base, bearer(employeeA), "demo_write", args));
    expect(pendingA.kind).toBe("pending");
    const idA = pendingA.approvalId as string;
    const deciderB = verifyOAuthAccessToken(s.oauth, approverB).principal;
    expect(deciderB.tenantId).toBe(TENANT_B);
    expect(await core.getApproval(deciderB, idA)).toBeNull();
    expect(await core.decide(deciderB, idA, "approved")).toEqual({
      kind: "refusal",
      reason: "not_found",
    });
    const json = await fetch(`${s.base}/api/v1/approvals/${idA}/decision`, {
      method: "POST",
      headers: { ...bearer(approverB), "content-type": "application/json" },
      body: JSON.stringify({ decision: "approved" }),
    });
    expect(json.status).toBe(404);
    // B sending A's exact arguments gets its own ticket in tenant B.
    const pendingB = await structured(await call(s.base, bearer(employeeB), "demo_write", args));
    expect(pendingB.kind).toBe("pending");
    expect(pendingB.approvalId).not.toBe(idA);
    // Control: A's own approver decides A's ticket, and A's retry runs once.
    const deciderA = verifyOAuthAccessToken(s.oauth, approverA).principal;
    expect((await core.decide(deciderA, idA, "approved")).kind).toBe("decided");
    expect((await structured(await call(s.base, bearer(employeeA), "demo_write", args))).kind).toBe(
      "ok",
    );
    expect((await structured(await call(s.base, bearer(employeeA), "demo_write", args))).kind).toBe(
      "replayed",
    );
    expect((await core.decide(deciderB, pendingB.approvalId as string, "approved")).kind).toBe(
      "decided",
    );
    expect((await structured(await call(s.base, bearer(employeeB), "demo_write", args))).kind).toBe(
      "ok",
    );
    const rows = await admin.query(
      "SELECT tenant_id, owner FROM demo.records WHERE id='pay-a' ORDER BY tenant_id",
    );
    expect(rows.rows).toEqual([
      { tenant_id: TENANT_A, owner: actorUserId(ISSUER, SUB_A) },
      { tenant_id: TENANT_B, owner: actorUserId(ISSUER, SUB_B) },
    ]);
    // An organization the configuration does not map is no identity at all.
    const unmapped = await call(
      s.base,
      bearer(token("b", "employee", { owner: "demo-org-c" })),
      "demo_read",
      {
        id: "own",
      },
    );
    expect(unmapped.status).toBe(401);
    expect(unmapped.headers.get("www-authenticate")).toBe(INVALID);
    await unmapped.arrayBuffer();
  } finally {
    await s.close();
  }
});

test("12 验收 13: 访问令牌标记不进日志追踪错误审计发件箱连接器，查询串和 Cookie 里的令牌 401（ID 令牌、授权码、校验串和网页 HTML 留给第 4 步）", async () => {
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
  const s = await start(["demo_read", "demo_write"], telemetry);
  received.length = 0;
  const markers: string[] = [];
  /** Each token counts twice as a marker: whole, and its signature segment alone. */
  const mint = (value: string) => {
    markers.push(value, value.split(".")[2]);
    return value;
  };
  const responses: string[] = [];
  async function keep(response: Response): Promise<string> {
    const text = await response.text();
    responses.push(`${response.status} ${JSON.stringify([...response.headers])} ${text}`);
    return text;
  }
  const out = captureOutput();
  let traceId: string;
  try {
    // Successful read and a full write: pending, approved in the core, executed, delivered.
    const reader = mint(token("a", "employee"));
    const read = await call(s.base, bearer(reader), "demo_read", { id: "a-own" });
    traceId = read.headers.get("x-trace-id")!;
    expect(traceId).toMatch(/^[0-9a-f]{32}$/);
    expect(rpc(await keep(read), read.headers.get("content-type"))).toMatchObject({
      result: { structuredContent: { kind: "ok" } },
    });
    const writer = mint(token("a", "employee"));
    const args = { id: "leak-write", value: "synthetic-leak" };
    const first = await call(s.base, bearer(writer), "demo_write", args);
    const pending = rpc(await keep(first), first.headers.get("content-type")) as {
      result: { structuredContent: { kind: string; approvalId: string } };
    };
    expect(pending.result.structuredContent.kind).toBe("pending");
    const approver = mint(token("a", "approver", { sub: APPROVER_A }));
    const decider = verifyOAuthAccessToken(s.oauth, approver).principal;
    expect(
      (await core.decide(decider, pending.result.structuredContent.approvalId, "approved")).kind,
    ).toBe("decided");
    const done = await call(s.base, bearer(writer), "demo_write", args);
    expect(rpc(await keep(done), done.headers.get("content-type"))).toMatchObject({
      result: { structuredContent: { kind: "ok" } },
    });
    // Failures: bad signature, short scope, no role, actor header beside it, bad arguments,
    // unknown tool, and the token on routes that do not take it.
    const forged = mint(token("a", "employee"));
    const resigned = mint(
      casdoorSign(
        JSON.parse(Buffer.from(forged.split(".")[1], "base64url").toString()),
        undefined,
        "attacker",
      ),
    );
    const failures: [string, Response, number][] = [
      ["别的钥匙", await call(s.base, bearer(resigned), "demo_read", { id: "a-own" }), 401],
      [
        "scope 不够",
        await call(s.base, bearer(mint(token("a", "employee", { scope: "openid" }))), "demo_read", {
          id: "a-own",
        }),
        403,
      ],
      [
        "角色对不上",
        await call(s.base, bearer(mint(token("a", "employee", { roles: [] }))), "demo_read", {
          id: "a-own",
        }),
        403,
      ],
      [
        "带 X-Actor-Token",
        await call(
          s.base,
          { ...bearer(reader), "x-actor-token": mint(signed(claims())) },
          "demo_read",
          { id: "a-own" },
        ),
        401,
      ],
      ["参数错误", await call(s.base, bearer(reader), "demo_read", { id: "" }), 200],
      ["未知工具", await call(s.base, bearer(reader), "no_such_tool", {}), 200],
      [
        "HTTP 工具",
        await call(s.base, bearer(reader), "demo_read", { id: "a-own" }, "/api/v1/tools/demo_read"),
        401,
      ],
    ];
    for (const [name, response, status] of failures) {
      expect(response.status, name).toBe(status);
      await keep(response);
    }
    // A token in the query string or a Cookie is no identity: the request has none.
    const query = mint(token("a", "employee"));
    const viaQuery = await fetch(`${s.base}/mcp?access_token=${query}`, {
      method: "POST",
      headers: {
        accept: "application/json, text/event-stream",
        "content-type": "application/json",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    const cookie = mint(token("a", "employee"));
    const viaCookie = await fetch(`${s.base}/mcp`, {
      method: "POST",
      headers: {
        accept: "application/json, text/event-stream",
        "content-type": "application/json",
        cookie: `access_token=${cookie}; token=${cookie}`,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    for (const response of [viaQuery, viaCookie]) {
      expect(response.status).toBe(401);
      expect(response.headers.get("www-authenticate")).toBe(MISSING);
      await keep(response);
    }
  } finally {
    out.restore();
    await s.close();
    await telemetry.shutdown();
    await new Promise<void>((resolve) => collector.close(() => resolve()));
  }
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
      "SELECT json_agg(t)::text AS rows FROM (SELECT row_to_json(o) AS t FROM mortise.outbox o UNION ALL SELECT row_to_json(a) FROM mortise.outbox_attempts a UNION ALL SELECT row_to_json(p) FROM mortise.approvals p UNION ALL SELECT row_to_json(i) FROM mortise.idempotency_records i) AS all_rows",
    )
  ).rows[0].rows as string;
  const otlp = Buffer.concat(packets);
  const sinks: [string, string | Buffer, (string | Buffer)[]][] = [
    // [sink, scanned content, what must be found in it to prove the scan saw this run]
    ["请求日志", out.text(), [traceId]],
    // OTLP over HTTP carries ids as hex text in JSON or as raw bytes in protobuf.
    ["追踪导出", otlp, [traceId, Buffer.from(traceId, "hex")]],
    ["错误和成功响应", responses.join("\n"), [traceId]],
    ["审计导出", (await audit(TENANT_A)) + (await audit(TENANT_B)), [traceId]],
    ["连接器收到的参数", received.join("\n"), [traceId]],
    ["发件箱、审批和幂等表", tables, ["leak-write"]],
  ];
  expect(markers.length).toBeGreaterThanOrEqual(18);
  for (const [name, content, proofs] of sinks) {
    expect(
      proofs.some((proof) => content.includes(proof as string)),
      name,
    ).toBe(true);
    const leaked = markers.filter((marker) => content.includes(marker)).length;
    expect(leaked, name).toBe(0);
  }
});
