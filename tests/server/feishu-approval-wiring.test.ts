import { generateKeyPairSync } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import {
  createFeishuApprovalBridge,
  feishuTaskId,
  taskContext,
  taskSignature,
} from "../../packages/connectors/src/feishu-approval.js";
import { createGovernance } from "../../packages/core/src/governance.js";
import { withTenantTx } from "../../packages/core/src/tenant-tx.js";
import { createTestDatabase } from "../../packages/core/test/pglite.js";
import { startServe } from "../../packages/server/src/cli/serve.js";
import { actorUserId } from "../../packages/server/src/identity.js";
import { createRuntimeSystems } from "../../packages/server/src/systems.js";
import { startWorker } from "../../packages/server/src/worker.js";
import { signer } from "../core/approvals-fixture.js";
import { approvalOk, createFakeFeishu, sealedCallback } from "../support/fake-feishu.js";

vi.setConfig({ testTimeout: 30_000 });

const TOKEN = "MARK-callback-token-0123456789abcdef0123";
const KEY = "MARK-callback-key-0123456789abcdef012345";
const CONTEXT_KEY = "MARK-context-key-0123456789abcdef0123456";
const ENV = {
  FEISHU_APP_SECRET: "MARK-app-secret-5b1c",
  FEISHU_APPROVAL_CALLBACK_TOKEN: TOKEN,
  FEISHU_APPROVAL_CALLBACK_KEY: KEY,
  FEISHU_APPROVAL_CONTEXT_KEY: CONTEXT_KEY,
};
const ISSUER = "https://idp.example";
const T = "acme";
const person = (feishuUserId: string, sub: string, role: string) => ({
  tenant: T,
  feishuUserId,
  issuer: ISSUER,
  sub,
  roles: { demo: role },
});
const systemsFile = {
  systems: [
    {
      connector: "demo",
      rbac: {
        roles: {
          requester: { tools: ["demo_write"], approval: ["demo_write"] },
          boss: { tools: [], approver: true },
        },
      },
    },
  ],
  feishuApproval: {
    appId: "cli_ab9825286fb89c1b",
    approvalCode: "CODE-123",
    approvers: [person("fu_init", "init", "boss"), person("fu_boss", "boss", "boss")],
  },
};

let dir: string;
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "mortise-feishu-wiring-"));
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** The pglite pool, except that the startup role check sees the role the process expects. */
function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const reservation = createServer();
    reservation.once("error", reject);
    reservation.listen(0, "127.0.0.1", () => {
      const address = reservation.address();
      if (!address || typeof address === "string") return reject(new Error("expected TCP"));
      reservation.close(() => resolve(address.port));
    });
  });
}

function asRole(pool: Awaited<ReturnType<typeof createTestDatabase>>["pool"], role: string) {
  return new Proxy(pool, {
    get(target, key) {
      if (key === "end") return async () => {};
      if (key === "on") return () => target;
      if (key === "query")
        return (sql: unknown, ...rest: unknown[]) =>
          typeof sql === "string" && sql.includes("session_user AS login_role")
            ? Promise.resolve({
                rows: [
                  { active_role: role, login_role: role, superuser: false, bypass_rls: false },
                ],
              })
            : (target.query as (...a: unknown[]) => unknown)(sql, ...rest);
      const value = Reflect.get(target, key);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

test("feishu-approval 验收 1、6: 真起的服务和后台进程接上了同步和回调", async () => {
  const db = await createTestDatabase();
  try {
    const systems = createRuntimeSystems({
      demoEnabled: false,
      systemsConfig: JSON.stringify(systemsFile),
      env: ENV,
    });
    const connector = systems[0]!.connector;
    const auditKey = join(dir, "audit.pem");
    await writeFile(
      auditKey,
      generateKeyPairSync("ed25519").privateKey.export({ type: "pkcs8", format: "pem" }),
    );
    await writeFile(join(dir, "systems.json"), JSON.stringify(systemsFile));
    const port = await freePort();
    await writeFile(
      join(dir, "server.json"),
      JSON.stringify({
        integrations: [],
        issuers: [],
        allowedHosts: [`127.0.0.1:${port}`],
        allowedOrigins: [],
        approvalBaseUrl: "https://mortise.example/approvals",
      }),
    );
    const service = await startServe(
      {
        SERVER_CONFIG_FILE: join(dir, "server.json"),
        SYSTEMS_CONFIG_FILE: join(dir, "systems.json"),
        SERVER_PORT: String(port),
        DATABASE_URL: "synthetic",
        AUDIT_SIGNING_KEY_FILE: auditKey,
        AUDIT_SIGNING_KEY_ID: "k",
        ...ENV,
      },
      () => asRole(db.pool, "mortise_app") as never,
    );
    let approvalId: string;
    try {
      // A pending approval made without approvalSync, so only serve's own decision writes a sync row.
      const plain = createGovernance({
        pool: db.pool,
        systems,
        signer,
        approvalBaseUrl: "https://mortise.example/approvals",
      });
      const pending = await plain.invoke(
        connector,
        { tenantId: T, userId: actorUserId(ISSUER, "init"), role: "requester", via: "test" },
        { tool: "demo_write", args: { id: "r1", value: "v" }, traceId: "trace" },
      );
      if (pending.kind !== "pending") throw new Error(`expected pending, got ${pending.kind}`);
      approvalId = pending.approvalId;
      const taskId = feishuTaskId(approvalId, "fu_boss");
      const fields = {
        action_type: "APPROVE",
        user_id: "fu_boss",
        token: TOKEN,
        action_context: taskContext({
          tenantId: T,
          approvalId,
          taskId,
          signature: taskSignature(CONTEXT_KEY, {
            tenantId: T,
            approvalId,
            taskId,
            feishuUserId: "fu_boss",
          }),
        }),
      };
      const response = await fetch(`http://127.0.0.1:${port}/feishu/approval/callback`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: Buffer.from(sealedCallback(KEY, fields)),
      });
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ code: 0 });
    } finally {
      await service.stop();
    }
    const rows = await withTenantTx(db.pool, T, (c) =>
      c.query("SELECT operation FROM mortise.outbox WHERE operation LIKE 'approval\\_sync.%'"),
    );
    expect(rows.rows.map((r) => r.operation)).toEqual(["approval_sync.result"]);

    // The worker hands that row to the Feishu bridge it was given.
    const fake = createFakeFeishu();
    fake.onApi(() => approvalOk());
    const bridge = createFeishuApprovalBridge({
      appId: systemsFile.feishuApproval.appId,
      approvalCode: systemsFile.feishuApproval.approvalCode,
      env: ENV,
      fetch: fake.fetch,
    });
    await db.pool.query("SET ROLE mortise_worker");
    try {
      let rounds = 0;
      let done!: () => void;
      const finished = new Promise<void>((resolve) => (done = resolve));
      const worker = await startWorker({
        pool: asRole(db.pool, "mortise_worker") as never,
        systems,
        signer,
        authorities: [],
        deliveryIntervalMs: 10,
        anchorIntervalMs: 60_000,
        operations: bridge.operations,
        onRound: () => {
          if (++rounds === 1) done();
        },
      });
      await finished;
      await worker.stop();
    } finally {
      await db.pool.query("SET ROLE mortise_app");
    }
    const synced = fake
      .calls()
      .filter((r) => r.url.endsWith("/external_instances"))
      .map((r) => JSON.parse(r.body));
    expect(synced).toMatchObject([{ instance_id: approvalId, status: "APPROVED" }]);
  } finally {
    await db.close();
  }
});
