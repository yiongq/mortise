import { copyFile, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { migrate } from "../../packages/core/src/migrate.js";
import { createTestDatabase, migrationsDirectory } from "../../packages/core/test/pglite.js";

let db: Awaited<ReturnType<typeof createTestDatabase>>;
let directory: string;
beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), "mortise-migrate-cleanup-"));
  await copyFile(join(migrationsDirectory, "0001_init.sql"), join(directory, "0001_init.sql"));
  db = await createTestDatabase(directory);
  await db.pool.query("SET ROLE mortise_owner");
});
afterAll(async () => {
  await db?.close();
  if (directory) await rm(directory, { recursive: true, force: true });
});

test("01 验收 18: 迁移提交和回滚后同一连接的会话租户设置清空", async () => {
  const before = (await db.pool.query("SELECT pg_backend_pid() AS pid")).rows[0].pid;
  await writeFile(
    join(directory, "0002_session.sql"),
    "SELECT set_config('app.tenant_id', 'synthetic-A', false);",
  );
  expect(await migrate(db.pool, directory)).toEqual(["0002_session.sql"]);
  expect(
    (
      await db.pool.query(
        "SELECT pg_backend_pid() AS pid, current_setting('app.tenant_id', true) AS tenant",
      )
    ).rows[0],
  ).toEqual({ pid: before, tenant: "" });
  await db.pool.query("SELECT set_config('app.tenant_id', 'synthetic-B', false)");
  await writeFile(join(directory, "0003_failure.sql"), "SELECT 1/0;");
  try {
    await expect(migrate(db.pool, directory)).rejects.toThrow("0003_failure.sql");
    expect(
      (
        await db.pool.query(
          "SELECT pg_backend_pid() AS pid, current_setting('app.tenant_id', true) AS tenant",
        )
      ).rows[0],
    ).toEqual({ pid: before, tenant: "" });
  } finally {
    await rm(join(directory, "0003_failure.sql"));
    await db.pool.query("RESET ALL");
  }
});

test.each(["RESET ALL", "pg_advisory_unlock"])(
  "01 验收 26: 迁移 %s 失败销毁连接并尝试另一项清理",
  async (failure) => {
    const client = await db.pool.connect();
    const query = client.query.bind(client);
    const spy = vi.spyOn(client, "query").mockImplementation((async (
      sql: string,
      values?: unknown[],
    ) => {
      if (sql.includes(failure)) {
        // Release the real test lock before simulating a lost acknowledgement.
        if (failure === "pg_advisory_unlock") await query(sql, values);
        throw new Error("synthetic cleanup failure");
      }
      return query(sql, values);
    }) as typeof client.query);
    const release = vi.spyOn(client, "release").mockImplementation(() => {});
    const pool = { connect: async () => client } as typeof db.pool;
    try {
      expect(await migrate(pool, directory)).toEqual([]);
      expect(spy.mock.calls.some(([sql]) => sql === "RESET ALL")).toBe(true);
      expect(
        spy.mock.calls.some(
          ([sql]) => typeof sql === "string" && sql.includes("pg_advisory_unlock"),
        ),
      ).toBe(true);
      expect(release).toHaveBeenCalledWith(true);
    } finally {
      spy.mockRestore();
      release.mockRestore();
      await client.query("RESET ALL");
      client.release();
    }
  },
);

test("01 验收 26: 迁移拿锁报错后仍清空同一连接的租户和等锁设置", async () => {
  const client = await db.pool.connect();
  const query = client.query.bind(client);
  const before = (
    await query("SELECT pg_backend_pid() AS pid, current_setting('lock_timeout') AS timeout")
  ).rows[0];
  await query(
    "SELECT set_config('app.tenant_id', 'synthetic-A', false), set_config('lock_timeout', '50ms', false)",
  );
  const lockError = Object.assign(new Error("synthetic lock timeout"), { code: "55P03" });
  // PGlite has one backend: inject only the competing session's lock failure; cleanup uses real SQL.
  const spy = vi.spyOn(client, "query").mockImplementation((async (
    sql: string,
    values?: unknown[],
  ) => {
    if (sql === "SELECT pg_advisory_lock($1::bigint)") throw lockError;
    return query(sql, values);
  }) as typeof client.query);
  client.release();
  try {
    await expect(migrate(db.pool, directory)).rejects.toBe(lockError);
    spy.mockRestore();
    expect(
      (
        await db.pool.query(
          "SELECT pg_backend_pid() AS pid, current_setting('app.tenant_id', true) AS tenant, current_setting('lock_timeout') AS timeout",
        )
      ).rows[0],
    ).toEqual({ ...before, tenant: "" });
  } finally {
    spy.mockRestore();
    await db.pool.query("RESET ALL");
  }
});
