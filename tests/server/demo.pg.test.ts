import { generateKeyPairSync } from "node:crypto";
import { readFileSync, rmSync, mkdtempSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { afterAll, beforeAll, expect, test } from "vitest";
import { verifyAuditExport } from "../../packages/core/src/audit-export.js";
import { createGovernance } from "../../packages/core/src/governance.js";
import { createAdminPool, installForTest, type Pool } from "../../packages/core/test/postgres.js";
import { loadRequestConfig } from "../../packages/server/src/config.js";
import { createHttpServer } from "../../packages/server/src/http.js";
import { createRuntimeSystems } from "../../packages/server/src/systems.js";
import { ROLE_CLAIM, TENANT_CLAIM } from "../../packages/server/src/token.js";
import { claims, identityFixture, signed } from "./identity-fixture.js";

const fixture = identityFixture();
const scratch = mkdtempSync(join(tmpdir(), "mortise-demo-e2e-"));
const keys = generateKeyPairSync("ed25519");
const signer = { keyId: "synthetic-demo-audit-key", privateKey: keys.privateKey };
const systems = createRuntimeSystems({ demoEnabled: true });
const connector = systems[0]!.connector;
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

function actor(sub: string, role: string, integration = "integration-a", tenant = "tenant-a") {
  const now = Math.floor(Date.now() / 1000);
  return signed(
    claims({
      sub,
      iat: now,
      exp: now + 900,
      jti: `synthetic-${sub}`,
      client_id: integration,
      [TENANT_CLAIM]: tenant,
      [ROLE_CLAIM]: role,
    }),
  );
}

function headers(token: string, integration = "integration-a") {
  return {
    authorization: `Bearer ${integration === "integration-a" ? fixture.credential : fixture.otherCredential}`,
    "x-actor-token": token,
  };
}

async function client(token: string, integration = "integration-a") {
  const instance = new Client(
    { name: "synthetic-demo-client", version: "1" },
    { capabilities: {} },
  );
  const transport = new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
    requestInit: { headers: headers(token, integration) },
  });
  await instance.connect(transport);
  return instance;
}

async function rawCall(
  token: string,
  name: string,
  args: Record<string, unknown>,
  extraHeaders: Record<string, string> = {},
  integration = "integration-a",
) {
  return fetch(`${base}/mcp`, {
    method: "POST",
    headers: {
      ...headers(token, integration),
      accept: "application/json, text/event-stream",
      "content-type": "application/json",
      ...extraHeaders,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 20,
      method: "tools/call",
      params: { name, arguments: args },
    }),
  });
}

async function counts() {
  const result = await admin.query(`
    SELECT
      (SELECT count(*)::int FROM demo.records) AS business,
      (SELECT count(*)::int FROM mortise.approvals) AS approvals,
      (SELECT count(*)::int FROM mortise.idempotency_records) AS idempotency,
      (SELECT count(*)::int FROM mortise.outbox) AS outbox,
      (SELECT count(*)::int FROM mortise.audit_records) AS audit
  `);
  return result.rows[0] as Record<string, number>;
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
  });
  server = createHttpServer({ config, connectors: [connector], governance, approvals: governance });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected local address");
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
  rmSync(scratch, { recursive: true, force: true });
});

test("02 验收 4、6、7、8、9、12、15 真客户端闭环; approval-decision-channel 验收 10: 演示闭环改用运维脚本批", async () => {
  const requesterToken = actor("owner", "requester");
  const reviewerToken = actor("reviewer", "reviewer");
  const otherUserToken = actor("other", "requester");
  const otherTenantToken = actor("owner", "readOnly", "integration-b", "tenant-b");
  const requester = await client(requesterToken);
  const reviewer = await client(reviewerToken);
  const outsider = await client(otherUserToken);
  const otherTenant = await client(otherTenantToken, "integration-b");
  try {
    expect((await requester.listTools()).tools.map((tool) => tool.name)).toEqual([
      "demo_read",
      "demo_write",
      "mortise_approval_status",
    ]);
    expect((await reviewer.listTools()).tools.map((tool) => tool.name)).toEqual([
      "mortise_approval_status",
    ]);
    expect((await otherTenant.listTools()).tools.map((tool) => tool.name)).toEqual([
      "demo_read",
      "mortise_approval_status",
    ]);

    const before = await counts();
    const bad = await rawCall(requesterToken, "demo_write", {
      id: "synthetic-1",
      value: "synthetic-value",
      unknownPrivateKey: "private-input",
    });
    const badText = await bad.text();
    expect(badText).toContain("参数错误");
    expect(badText).not.toContain("private-input");
    expect(badText).not.toContain("unknownPrivateKey");
    const hidden = await rawCall(
      otherTenantToken,
      "demo_write",
      { id: "synthetic-1", value: "synthetic-value" },
      {},
      "integration-b",
    );
    expect(await hidden.text()).not.toContain("synthetic-value");
    expect(await counts()).toEqual(before);

    const args = { id: "synthetic-1", value: "synthetic-value" };
    const pending = await requester.callTool({ name: "demo_write", arguments: args });
    expect(pending.isError).toBe(false);
    expect(pending.structuredContent).toMatchObject({
      kind: "pending",
      reason: "approval_required",
    });
    const approvalId = (pending.structuredContent as { approvalId?: string } | undefined)
      ?.approvalId;
    expect(approvalId).toBeTruthy();
    if (!approvalId) throw new Error("Expected approval identifier");
    expect((await counts()).business).toBe(before.business);

    // approval-decision-channel 验收 10: 批准走运维脚本，和 serve 一样从环境变量读库与配置。
    const operatorConfig = join(scratch, "operator-config.json");
    writeFileSync(
      operatorConfig,
      JSON.stringify({ ...fixture.raw, integrations: [fixture.raw.integrations[0]] }),
    );
    const auditKey = join(scratch, "operator-audit.pem");
    writeFileSync(auditKey, keys.privateKey.export({ type: "pkcs8", format: "pem" }));
    const approve = spawnSync(
      process.execPath,
      ["--import", "tsx", "demo/approve-as-operator.mjs", approvalId],
      {
        cwd: new URL("../../packages/server/", import.meta.url),
        env: {
          PATH: process.env.PATH,
          DATABASE_URL: installed.configs.mortise_app.connectionString,
          SERVER_CONFIG_FILE: operatorConfig,
          SERVER_DEMO_ENABLED: "true",
          AUDIT_SIGNING_KEY_FILE: auditKey,
          AUDIT_SIGNING_KEY_ID: signer.keyId,
        },
        encoding: "utf8",
        timeout: 30_000,
      },
    );
    expect(approve.status, approve.stderr).toBe(0);
    const decided = await admin.query(
      "SELECT event->>'approver_id' AS approver FROM mortise.audit_records WHERE tenant_id=$1 AND event->>'kind'='approval_decision' AND event->>'approval_id'=$2",
      ["tenant-a", approvalId],
    );
    expect(decided.rows).toHaveLength(1);
    expect(decided.rows[0].approver.startsWith("operator:")).toBe(true);
    expect((await counts()).business).toBe(before.business);

    const executed = await requester.callTool({ name: "demo_write", arguments: args });
    expect(executed.structuredContent).toMatchObject({ kind: "ok", maskedFields: ["secret"] });
    expect(JSON.stringify(executed)).not.toContain("synthetic-demo-secret");
    const replayed = await rawCall(requesterToken, "demo_write", args, {
      "idempotency-key": "attacker-selected-different-key",
    });
    expect(await replayed.text()).toContain("replayed");
    const again = await requester.callTool({ name: "demo_write", arguments: args });
    expect(again.structuredContent).toMatchObject({ kind: "replayed" });
    expect((await counts()).business - before.business).toBe(1);
    expect((await counts()).idempotency - before.idempotency).toBe(1);
    expect((await counts()).outbox - before.outbox).toBe(1);

    const own = await requester.callTool({ name: "demo_read", arguments: { id: args.id } });
    expect(own.structuredContent).toMatchObject({
      kind: "ok",
      data: { id: args.id, value: args.value },
    });
    expect(JSON.stringify(own)).not.toContain("synthetic-demo-secret");
    const wrongUser = await outsider.callTool({ name: "demo_read", arguments: { id: args.id } });
    expect(wrongUser.structuredContent).toMatchObject({ kind: "refusal", reason: "row_denied" });
    const wrongTenant = await otherTenant.callTool({
      name: "demo_read",
      arguments: { id: args.id },
    });
    expect(wrongTenant.structuredContent).toMatchObject({ kind: "refusal", reason: "row_denied" });
    const audit = await admin.query(
      "SELECT event->>'decision' AS decision FROM mortise.audit_records WHERE tenant_id=$1 ORDER BY seq",
      ["tenant-a"],
    );
    expect(audit.rows.some((row) => row.decision === "DENY")).toBe(true);
    expect((await counts()).business - before.business).toBe(1);

    const rls = await installed.pools.mortise_app.query(
      "SELECT count(*)::int AS count FROM demo.records",
    );
    expect(rls.rows[0].count).toBe(0);
  } finally {
    await Promise.allSettled([
      requester.close(),
      reviewer.close(),
      outsider.close(),
      otherTenant.close(),
    ]);
  }
});

test("02 验收 10、16: 真实导出命令以独立公钥和库外链头校验", async () => {
  const baselineRow = (
    await admin.query("SELECT seq::int AS seq, hash FROM mortise.audit_heads WHERE tenant_id=$1", [
      "tenant-a",
    ])
  ).rows[0];
  expect(baselineRow).toBeTruthy();
  const output = join(scratch, "synthetic-audit.jsonl");
  const command = spawnSync(
    process.execPath,
    ["--import", "tsx", "src/cli/audit-export.ts", "--tenant", "tenant-a", "--output", output],
    {
      cwd: new URL("../../packages/server/", import.meta.url),
      env: { ...process.env, DATABASE_URL: installed.configs.mortise_app.connectionString },
      encoding: "utf8",
      timeout: 15_000,
    },
  );
  expect(command.status, command.stderr).toBe(0);
  expect(command.stdout).not.toContain("synthetic-value");
  const verified = await verifyAuditExport(readFileSync(output, "utf8"), {
    publicKeys: { [signer.keyId]: keys.publicKey },
    tsaCaFiles: [],
    opensslBin: "openssl",
    allowUnanchored: true,
    expect: { seq: baselineRow.seq, headHash: baselineRow.hash },
  });
  expect(verified).toMatchObject({ ok: true, baselineChecked: true });
  expect(verified.records).toBeGreaterThan(0);
});
