import { cp, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";
import { MIGRATION_LOCK, migrate } from "../../packages/core/src/migrate.js";
import { installForTest, Pool } from "../../packages/core/test/postgres.js";

test("01 验收 26: 真库迁移提交和回滚后同一连接的租户设置清空", async () => {
  const installed = await installForTest();
  const directory = await mkdtemp(join(tmpdir(), "mortise-migrate-reset-pg-"));
  const pool = installed.pools.mortise_owner; // installForTest configures max: 1.
  try {
    await cp(
      fileURLToPath(new URL("../../packages/core/migrations/", import.meta.url)),
      directory,
      { recursive: true },
    );
    const before = (await pool.query("SELECT pg_backend_pid() AS pid")).rows[0].pid;
    await writeFile(
      join(directory, "9000_session.sql"),
      "SELECT set_config('app.tenant_id', 'synthetic-A', false);",
    );
    expect(await migrate(pool, directory)).toEqual(["9000_session.sql"]);
    expect(
      (
        await pool.query(
          "SELECT pg_backend_pid() AS pid, current_setting('app.tenant_id', true) AS tenant",
        )
      ).rows[0],
    ).toEqual({ pid: before, tenant: "" });
    await pool.query("SELECT set_config('app.tenant_id', 'synthetic-B', false)");
    await writeFile(join(directory, "9001_failure.sql"), "SELECT 1/0;");
    await expect(migrate(pool, directory)).rejects.toThrow("9001_failure.sql");
    expect(
      (
        await pool.query(
          "SELECT pg_backend_pid() AS pid, current_setting('app.tenant_id', true) AS tenant",
        )
      ).rows[0],
    ).toEqual({ pid: before, tenant: "" });
  } finally {
    await rm(directory, { recursive: true, force: true });
    await installed.cleanup();
  }
});

test("01 验收 26: 真库迁移等锁失败后同一连接的租户和等锁设置清空", async () => {
  const installed = await installForTest();
  const pool = installed.pools.mortise_owner; // max: 1 ensures the next borrower gets the same connection.
  const blocker = new Pool(installed.configs.mortise_owner);
  try {
    await blocker.query("SELECT pg_advisory_lock($1::bigint)", [MIGRATION_LOCK]);
    const before = (
      await pool.query("SELECT pg_backend_pid() AS pid, current_setting('lock_timeout') AS timeout")
    ).rows[0];
    await pool.query(
      "SELECT set_config('app.tenant_id', 'synthetic-A', false), set_config('lock_timeout', '50ms', false)",
    );
    await expect(
      migrate(pool, fileURLToPath(new URL("../../packages/core/migrations/", import.meta.url))),
    ).rejects.toMatchObject({ code: "55P03" });
    expect(
      (
        await pool.query(
          "SELECT pg_backend_pid() AS pid, current_setting('app.tenant_id', true) AS tenant, current_setting('lock_timeout') AS timeout",
        )
      ).rows[0],
    ).toEqual({ ...before, tenant: "" });
  } finally {
    try {
      await blocker.query("SELECT pg_advisory_unlock($1::bigint)", [MIGRATION_LOCK]);
    } finally {
      await blocker.end();
      await installed.cleanup();
    }
  }
});
