import { generateKeyPairSync } from "node:crypto";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { Client as LegacyClient } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport as LegacyTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { createGovernance } from "../../packages/core/src/governance.js";
import { createAdminPool, installForTest, Pool } from "../../packages/core/test/postgres.js";
import { assertDatabaseRole } from "../../packages/server/src/database-role.js";
import { loadRequestConfig } from "../../packages/server/src/config.js";
import { createHttpServer } from "../../packages/server/src/http.js";
import { actorUserId } from "../../packages/server/src/identity.js";
import { startServe } from "../../packages/server/src/cli/serve.js";
import { createRuntimeSystems } from "../../packages/server/src/systems.js";
import { ROLE_CLAIM, TENANT_CLAIM } from "../../packages/server/src/token.js";
import { startWorker } from "../../packages/server/src/worker.js";
import { claims, identityFixture, signed } from "./identity-fixture.js";

const fixture = identityFixture();
const signerKey = generateKeyPairSync("ed25519");
const signer = { keyId: "synthetic-isolation-audit", privateKey: signerKey.privateKey };
const systems = createRuntimeSystems({ demoEnabled: true });
const connector = systems[0]!.connector;
// A requester who also reviews is needed to exercise the core self-approval guard.
systems[0]!.rbac.roles.requester!.approver = true;
fixture.raw.integrations[0].tools = ["demo_read", "demo_write"];
fixture.raw.integrations[1].tools = ["demo_read"];
fixture.raw.integrations[0].serviceAccount.role = "requester";
fixture.raw.integrations[1].serviceAccount.role = "readOnly";
const config = {
  ...loadRequestConfig(JSON.stringify(fixture.raw), {
    registeredTools: ["demo_read", "demo_write"],
    systems: ["demo"],
    baseDirectory: fixture.dir,
  }),
  allowedHosts: ["127.0.0.1:8000"] as string[],
};

let installed: Awaited<ReturnType<typeof installForTest>>;
let admin: Pool;
let server: ReturnType<typeof createHttpServer>;
let base: string;
let observedCalls: { traceId?: string }[] = [];

function token(sub: string, role: string, integration = "integration-a", tenant = "tenant-a") {
  const now = Math.floor(Date.now() / 1000);
  return signed(
    claims({
      sub,
      iat: now,
      exp: now + 900,
      jti: `synthetic-${sub}-${tenant}`,
      client_id: integration,
      [TENANT_CLAIM]: tenant,
      [ROLE_CLAIM]: role,
    }),
  );
}

function headers(actor: string, integration = "integration-a") {
  return {
    authorization: `Bearer ${integration === "integration-a" ? fixture.credential : fixture.otherCredential}`,
    "x-actor-token": actor,
  };
}

async function mcp(actor: string, integration = "integration-a", legacy = false) {
  const init = { requestInit: { headers: headers(actor, integration) } };
  const client = legacy
    ? new LegacyClient({ name: "synthetic-legacy", version: "1" }, { capabilities: {} })
    : new Client({ name: "synthetic-current", version: "1" }, { capabilities: {} });
  const transport = legacy
    ? new LegacyTransport(new URL(`${base}/mcp`), init)
    : new StreamableHTTPClientTransport(new URL(`${base}/mcp`), init);
  await client.connect(transport as never);
  return client;
}

async function call(
  actor: string,
  name: string,
  args: Record<string, unknown>,
  integration = "integration-a",
  extra: Record<string, string> = {},
) {
  return fetch(`${base}/mcp`, {
    method: "POST",
    headers: {
      ...headers(actor, integration),
      accept: "application/json, text/event-stream",
      "content-type": "application/json",
      ...extra,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 7,
      method: "tools/call",
      params: { name, arguments: args },
    }),
  });
}

async function approval(
  actor: string,
  id: string,
  decision?: unknown,
  integration = "integration-a",
) {
  const path = `${base}/api/v1/approvals/${id}${decision === undefined ? "" : "/decision"}`;
  return fetch(path, {
    method: decision === undefined ? "GET" : "POST",
    headers: {
      ...headers(actor, integration),
      ...(decision === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(decision === undefined ? {} : { body: JSON.stringify(decision) }),
  });
}

async function pending(id: string) {
  const actor = token(id, "requester");
  const client = await mcp(actor);
  try {
    const result = await client.callTool({
      name: "demo_write",
      arguments: { id, value: `synthetic-${id}` },
    });
    const approvalId = (result.structuredContent as { approvalId?: string } | undefined)
      ?.approvalId;
    if (!approvalId) throw new Error("expected pending approval");
    return { actor, approvalId };
  } finally {
    await client.close();
  }
}

beforeAll(async () => {
  installed = await installForTest();
  admin = createAdminPool();
  await admin.query(
    readFileSync(new URL("../../packages/server/demo/install.sql", import.meta.url), "utf8"),
  );
  const governance = createGovernance({
    pool: installed.pools.mortise_app,
    systems,
    signer,
    approvalBaseUrl: "http://127.0.0.1:8000/approve",
    // The interleaving case sends four calls per principal at once; the core's limit of calls in
    // flight (tests/core/governance.in-flight.test.ts) is raised so that every one of them runs.
    inFlight: { global: 8, perPrincipal: 4 },
  });
  const tracking = {
    ...governance,
    async invoke(...args: Parameters<typeof governance.invoke>) {
      observedCalls.push(args[2]);
      return governance.invoke(...args);
    },
  };
  server = createHttpServer({
    config,
    connectors: [connector],
    governance: tracking,
    approvals: governance,
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("expected local address");
  base = `http://127.0.0.1:${address.port}`;
  config.allowedHosts.push(`127.0.0.1:${address.port}`);
});

afterAll(async () => {
  if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  if (admin) {
    await admin.query("DROP SCHEMA IF EXISTS demo CASCADE");
    await admin.end();
  }
  await installed?.cleanup();
  rmSync(fixture.dir, { recursive: true, force: true });
});

test("02 验收 4: 双集成双租户并发交错及旧握手不串工具与数据", async () => {
  const a = token("parallel-a", "requester");
  const b = token("parallel-b", "readOnly", "integration-b", "tenant-b");
  await admin.query(
    "INSERT INTO demo.records(tenant_id,id,owner,value,secret) VALUES ($1,$3,$4,$5,'synthetic-secret'),($2,$3,$6,$7,'synthetic-secret')",
    [
      "tenant-a",
      "tenant-b",
      "shared",
      actorUserId("issuer-a", "parallel-a"),
      "value-a",
      actorUserId("issuer-a", "parallel-b"),
      "value-b",
    ],
  );
  const [current, legacy] = await Promise.all([mcp(a), mcp(b, "integration-b", true)]);
  try {
    const results = await Promise.all(
      Array.from({ length: 8 }, (_, index) =>
        index % 2 === 0
          ? current.callTool({ name: "demo_read", arguments: { id: "shared" } })
          : legacy.callTool({ name: "demo_read", arguments: { id: "shared" } }),
      ),
    );
    for (const [index, result] of results.entries())
      expect(result.structuredContent).toMatchObject({
        kind: "ok",
        data: { value: index % 2 === 0 ? "value-a" : "value-b" },
      });
    const [toolsA, toolsB] = await Promise.all([current.listTools(), legacy.listTools()]);
    expect(toolsA.tools.map((tool) => tool.name)).toEqual([
      "demo_read",
      "demo_write",
      "mortise_approval_status",
    ]);
    expect(toolsB.tools.map((tool) => tool.name)).toEqual(["demo_read", "mortise_approval_status"]);
    const hidden = await call(b, "demo_write", { id: "forbidden", value: "no" }, "integration-b");
    expect(await hidden.text()).not.toContain("forbidden");
    const cross = await call(a, "demo_read", { id: "shared" }, "integration-b");
    expect(cross.status).toBe(401);
  } finally {
    await Promise.allSettled([current.close(), legacy.close()]);
  }
});

test("02 验收 9: 审批拒绝矩阵与决定不执行", async () => {
  const { actor: requester, approvalId } = await pending("approval-one");
  const reviewer = token("reviewer-one", "reviewer");
  const outsider = token("outsider-one", "readOnly");
  const otherTenant = token("reviewer-b", "reviewer", "integration-b", "tenant-b");
  const before = (await admin.query("SELECT count(*)::int AS count FROM demo.records")).rows[0]
    .count;
  const crossTenant = await approval(otherTenant, approvalId, undefined, "integration-b");
  expect(crossTenant.status).toBe(404);
  const missing = await approval(reviewer, "00000000-0000-4000-8000-000000000000");
  const hidden = await approval(outsider, approvalId);
  const malformed = await approval(reviewer, "not-a-uuid");
  expect([missing.status, hidden.status, malformed.status]).toEqual([404, 404, 404]);
  const missingCode = ((await missing.json()) as { code: string }).code;
  expect(((await hidden.json()) as { code: string }).code).toBe(missingCode);
  expect(((await crossTenant.json()) as { code: string }).code).toBe(missingCode);
  expect(((await malformed.json()) as { code: string }).code).toBe(missingCode);
  // approval-decision-channel: the JSON decision route is gone; every caller, the approver
  // included, gets the same 404 and the ticket stays pending.
  for (const [actor, id, body, integration] of [
    [requester, approvalId, { decision: "approved" }, "integration-a"],
    [outsider, approvalId, { decision: "approved" }, "integration-a"],
    [otherTenant, approvalId, { decision: "approved" }, "integration-b"],
    [reviewer, "00000000-0000-4000-8000-000000000000", { decision: "approved" }, "integration-a"],
    [reviewer, approvalId, { decision: "approved", approverId: "forged" }, "integration-a"],
    [reviewer, approvalId, { decision: "approved" }, "integration-a"],
    [reviewer, approvalId, { decision: "denied" }, "integration-a"],
  ] as const) {
    const response = await approval(actor, id, body, integration);
    expect(response.status).toBe(404);
    expect(((await response.json()) as { code: string }).code).toBe("not_found");
  }
  const own = await approval(reviewer, approvalId);
  expect(own.status).toBe(200);
  expect(((await own.json()) as { status: string }).status).toBe("pending");
  expect((await admin.query("SELECT count(*)::int AS count FROM demo.records")).rows[0].count).toBe(
    before,
  );
});

test("02 验收 10: 响应、白名单日志、ToolCall 和核心审计共享 traceId", async () => {
  observedCalls = [];
  const traceId = "1234567890abcdef1234567890abcdef";
  const actor = token("trace-user", "requester");
  const lines: string[] = [];
  const spy = vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
    lines.push(String(chunk));
    return true;
  });
  let response: Response;
  try {
    response = await call(actor, "demo_read", { id: "absent" }, "integration-a", {
      traceparent: `00-${traceId}-0123456789abcdef-01`,
    });
    await response.text();
  } finally {
    spy.mockRestore();
  }
  expect(response.headers.get("x-trace-id")).toBe(traceId);
  expect(observedCalls.at(-1)?.traceId).toBe(traceId);
  expect(
    lines.some((line) => {
      try {
        return JSON.parse(line).traceId === traceId;
      } catch {
        return false;
      }
    }),
  ).toBe(true);
  const audit = await admin.query(
    "SELECT event->>'trace_id' AS trace_id FROM mortise.audit_records WHERE tenant_id=$1 AND event->>'kind'='tool_call' ORDER BY seq DESC LIMIT 1",
    ["tenant-a"],
  );
  expect(audit.rows[0].trace_id).toBe(traceId);
});

test("02 验收 12: 真库登录角色及超权角色被启动门禁拒绝", async () => {
  await expect(
    assertDatabaseRole(installed.pools.mortise_app, "mortise_app"),
  ).resolves.toBeUndefined();
  await expect(
    assertDatabaseRole(installed.pools.mortise_worker, "mortise_worker"),
  ).resolves.toBeUndefined();
  await expect(assertDatabaseRole(installed.pools.mortise_worker, "mortise_app")).rejects.toThrow();
  await expect(assertDatabaseRole(installed.pools.mortise_owner, "mortise_app")).rejects.toThrow();
  await expect(assertDatabaseRole(admin, "mortise_app")).rejects.toThrow();
  const worker = await startWorker({
    pool: installed.pools.mortise_worker,
    systems: [],
    signer,
    authorities: [],
  });
  await worker.stop();
  const keyFile = join(fixture.dir, "audit-signing.pem");
  const configFile = join(fixture.dir, "request.json");
  writeFileSync(keyFile, signerKey.privateKey.export({ type: "pkcs8", format: "pem" }));
  writeFileSync(configFile, JSON.stringify(fixture.raw));
  const env = {
    SERVER_CONFIG_FILE: configFile,
    DATABASE_URL: installed.configs.mortise_app.connectionString,
    AUDIT_SIGNING_KEY_FILE: keyFile,
    AUDIT_SIGNING_KEY_ID: signer.keyId,
    SERVER_DEMO_ENABLED: "true",
    SERVER_PORT: "0",
  };
  await expect(startServe(env, () => new Pool(installed.configs.mortise_worker))).rejects.toThrow();
  try {
    await admin.query("ALTER ROLE mortise_app SUPERUSER");
    await expect(assertDatabaseRole(installed.pools.mortise_app, "mortise_app")).rejects.toThrow();
    await expect(startServe(env, () => new Pool(installed.configs.mortise_app))).rejects.toThrow();
  } finally {
    await admin.query("ALTER ROLE mortise_app NOSUPERUSER");
  }
  try {
    await admin.query("ALTER ROLE mortise_worker BYPASSRLS");
    await expect(
      assertDatabaseRole(installed.pools.mortise_worker, "mortise_worker"),
    ).rejects.toThrow();
    const overpowered = new Pool(installed.configs.mortise_worker);
    try {
      await expect(
        startWorker({ pool: overpowered, systems: [], signer, authorities: [] }),
      ).rejects.toThrow();
    } finally {
      await overpowered.end();
    }
  } finally {
    await admin.query("ALTER ROLE mortise_worker NOBYPASSRLS");
  }
});
