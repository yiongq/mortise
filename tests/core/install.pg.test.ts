import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, expect, test } from "vitest";
import { createAdminPool } from "../../packages/core/test/postgres.js";
import { installForTest } from "../../packages/core/test/postgres.js";

let installed: Awaited<ReturnType<typeof installForTest>>;
beforeAll(async () => {
  installed = await installForTest();
});
afterAll(async () => {
  await installed?.cleanup();
});

const dbMigrate = (url: string) =>
  spawnSync("pnpm", ["--filter", "@mortise/core", "run", "db:migrate"], {
    encoding: "utf8",
    env: { ...process.env, MIGRATION_DATABASE_URL: url },
  });

test("01 验收 27: db:migrate 命令以 mortise_owner 跑通，连不上库时不打印连接信息", () => {
  const ok = dbMigrate(installed.configs.mortise_owner.connectionString);
  expect(ok.status, ok.stderr).toBe(0);
  expect(ok.stdout).toContain("No pending migrations.");
  // 用不存在的角色触发连库失败（CI 的库是 trust 认证，错口令照样连得上）
  const url = new URL(installed.configs.mortise_owner.connectionString);
  url.username = `mortise_missing_${randomBytes(6).toString("hex")}`;
  url.password = `secret-${randomBytes(12).toString("hex")}`;
  const failed = dbMigrate(url.toString());
  expect(failed.status).not.toBe(0);
  expect(failed.stderr).toContain("Migration failed before running any file");
  for (const leaked of [url.password, url.username, url.toString()])
    expect(failed.stdout + failed.stderr).not.toContain(leaked);
}, 60000);

test("01 验收 27: 只跑过 bootstrap 后以 mortise_owner 迁移成功，回退删干净", async () => {
  const owner = installed.pools.mortise_owner;
  expect((await owner.query("SELECT current_user AS role")).rows[0].role).toBe("mortise_owner");
  expect((await owner.query("SELECT name FROM mortise.schema_migrations")).rows).toEqual([
    { name: "0001_init.sql" },
    { name: "0002_web_sessions.sql" },
    { name: "0003_worker_approval_status.sql" },
    { name: "0004_oauth_clients.sql" },
    { name: "0005_oauth_grants.sql" },
  ]);
  const before = installed.publicTempBefore;
  await installed.cleanup();
  const admin = createAdminPool();
  try {
    expect((await admin.query("SELECT * FROM pg_namespace WHERE nspname='mortise'")).rowCount).toBe(
      0,
    );
    expect(
      (
        await admin.query(
          "SELECT * FROM pg_roles WHERE rolname IN ('mortise_owner','mortise_app','mortise_worker','mortise_importer')",
        )
      ).rowCount,
    ).toBe(0);
    expect(
      (
        await admin.query(
          "SELECT has_database_privilege('public', current_database(), 'TEMP') AS temp",
        )
      ).rows[0].temp,
    ).toBe(before);
  } finally {
    await admin.end();
  }
});

test("01 验收 27: 装机前 PUBLIC 没有 TEMP，回退也不授予 TEMP", async () => {
  await installed.cleanup();
  const admin = createAdminPool();
  const {
    rows: [state],
  } = await admin.query(
    "SELECT current_database() AS db, has_database_privilege('public',current_database(),'TEMP') AS temp",
  );
  const db = '"' + state.db.replaceAll('"', '""') + '"';
  try {
    await admin.query(`REVOKE TEMP ON DATABASE ${db} FROM PUBLIC`);
    installed = await installForTest();
    expect(installed.publicTempBefore).toBe(false);
    await installed.cleanup();
    expect(
      (
        await admin.query(
          "SELECT has_database_privilege('public',current_database(),'TEMP') AS temp",
        )
      ).rows[0].temp,
    ).toBe(false);
  } finally {
    await installed.cleanup();
    if (state.temp) await admin.query(`GRANT TEMP ON DATABASE ${db} TO PUBLIC`);
    await admin.end();
  }
});
