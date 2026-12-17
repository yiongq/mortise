import { mkdtemp, copyFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { migrate } from "../../packages/core/src/migrate.js";
import { approvalGate, createApprovalDesk } from "../../packages/core/src/approvals.js";
import { withTenantTx } from "../../packages/core/src/tenant-tx.js";
import { installForTest } from "../../packages/core/test/postgres.js";
import { gateInput, now, principal, signer, systems } from "./approvals-fixture.js";

const directory = fileURLToPath(new URL("../../packages/core/migrations/", import.meta.url));

describe("03 验收 13: 迁移回退兼容与浏览器门禁（核心迁移部分）", () => {
  test("已有0001业务数据上执行0002，旧API、角色和业务权限完全保留，旧访问无需删除新表", async () => {
    const oldDirectory = await mkdtemp(join(tmpdir(), "mortise-old-migration-"));
    let installed: Awaited<ReturnType<typeof installForTest>> | undefined;
    try {
      await copyFile(join(directory, "0001_init.sql"), join(oldDirectory, "0001_init.sql"));
      installed = await installForTest(oldDirectory);
      const { mortise_app: app, mortise_owner: owner, mortise_worker: worker } = installed.pools;
      const g = gateInput("migration-compat");
      const ticket = await withTenantTx(app, g.tenantId, (c) => approvalGate(c, g));
      const desk = createApprovalDesk({ pool: app, systems: systems(), signer, now: () => now });
      const boss = principal(g.tenantId, "boss", "boss");
      await desk.decide(boss, ticket.approval.id, "approved");
      await withTenantTx(app, g.tenantId, async (c) => {
        await c.query(
          `INSERT INTO mortise.outbox (tenant_id,system,operation,payload,idempotency_key,status,next_at,created_at)
          VALUES ($1,'crm','synthetic-write','{"kept":true}','migration-key','pending',$2,$2)`,
          [g.tenantId, now],
        );
        await c.query(
          `INSERT INTO mortise.idempotency_records (tenant_id,caller_id,key,tool,request_hash,result,created_at)
          VALUES ($1,'initiator','legacy-key','refund','hash','{"kind":"ok"}',$2)`,
          [g.tenantId, now],
        );
      });
      const business = () =>
        withTenantTx(app, g.tenantId, async (c) => ({
          approvals: (await c.query("SELECT * FROM mortise.approvals ORDER BY id")).rows,
          idempotency: (await c.query("SELECT * FROM mortise.idempotency_records ORDER BY key"))
            .rows,
          outbox: (await c.query("SELECT * FROM mortise.outbox ORDER BY id")).rows,
          attempts: (await c.query("SELECT * FROM mortise.outbox_attempts ORDER BY outbox_id"))
            .rows,
          audit: (await c.query("SELECT * FROM mortise.audit_records ORDER BY seq")).rows,
          heads: (await c.query("SELECT * FROM mortise.audit_heads")).rows,
          anchors: (await c.query("SELECT * FROM mortise.audit_anchors ORDER BY seq")).rows,
        }));
      // Compare the existing tables' permissions across the full forward migration.
      const permissions = async () => ({
        tables: (
          await owner.query(`SELECT relname, relowner, relacl, relrowsecurity, relforcerowsecurity
          FROM pg_class WHERE relnamespace='mortise'::regnamespace AND relkind='r'
          AND relname NOT IN ('web_sessions','schema_migrations','oauth_clients','oauth_authorization_codes','oauth_grants','oauth_personal_tokens','oauth_refresh_tokens') ORDER BY relname`)
        ).rows,
        policies: (
          await owner.query(`SELECT * FROM pg_policies WHERE schemaname='mortise'
          AND tablename NOT IN ('web_sessions','oauth_clients','oauth_authorization_codes','oauth_grants','oauth_personal_tokens','oauth_refresh_tokens') ORDER BY tablename,policyname`)
        ).rows,
        roles: (
          await owner.query(`SELECT rolname,rolsuper,rolcreaterole,rolcreatedb,rolcanlogin,rolbypassrls
          FROM pg_roles WHERE rolname IN ('mortise_app','mortise_owner','mortise_worker') ORDER BY rolname`)
        ).rows,
      });
      const before = await business();
      const access = await permissions();
      const legacy = await desk.getApproval(principal(g.tenantId), ticket.approval.id);
      expect(await migrate(owner, directory)).toEqual([
        "0002_web_sessions.sql",
        "0003_worker_approval_status.sql",
        "0004_oauth_clients.sql",
        "0005_oauth_grants.sql",
      ]);
      expect(await migrate(owner, directory)).toEqual([]);
      expect(await business()).toEqual(before);
      expect(await permissions()).toEqual(access);
      expect(await desk.getApproval(principal(g.tenantId), ticket.approval.id)).toEqual(legacy);
      const next = await withTenantTx(app, g.tenantId, (c) =>
        approvalGate(c, { ...g, args: { amount: 200 } }),
      );
      expect(await desk.listPending(principal(g.tenantId))).toEqual([next.approval]);
      expect((await desk.decide(boss, next.approval.id, "denied")).kind).toBe("decided");
      expect((await worker.query("SELECT tenant_id FROM mortise.outbox")).rows).toEqual([
        { tenant_id: g.tenantId },
      ]);
      await expect(worker.query("SELECT * FROM mortise.web_sessions")).rejects.toMatchObject({
        code: "42501",
      });
      expect(
        (await owner.query("SELECT to_regclass('mortise.web_sessions') AS name")).rows,
      ).toEqual([{ name: "mortise.web_sessions" }]);
    } finally {
      await installed?.cleanup();
      await rm(oldDirectory, { recursive: true, force: true });
    }
  });
});
