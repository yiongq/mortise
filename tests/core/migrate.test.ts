import { spawnSync } from "node:child_process";
import { mkdtemp, writeFile, rm, copyFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, test } from "vitest";
import { migrate } from "../../packages/core/src/migrate.js";
import { createTestDatabase, migrationsDirectory } from "../../packages/core/test/pglite.js";

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let directory: string;
beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), "mortise-migrate-"));
  database = await createTestDatabase(directory);
  await database.pool.query("SET ROLE mortise_owner");
}, 30000);
afterAll(async () => {
  await database?.close();
  if (directory) await rm(directory, { recursive: true, force: true });
});
const put = (name: string, sql: string) => writeFile(join(directory, name), sql);
const noPendingTables = async () => {
  expect(
    (await database.pool.query("SELECT to_regclass('mortise.pending') AS t")).rows[0].t,
  ).toBeNull();
};

test("01 验收 18: 空库迁移、重跑不动、改过的迁移拒绝运行", async () => {
  await copyFile(join(migrationsDirectory, "0001_init.sql"), join(directory, "0001_init.sql"));
  expect(await migrate(database.pool, directory)).toEqual(["0001_init.sql"]);
  const before = (await database.pool.query("SELECT * FROM mortise.schema_migrations")).rows;
  expect(await migrate(database.pool, directory)).toEqual([]);
  expect((await database.pool.query("SELECT * FROM mortise.schema_migrations")).rows).toEqual(
    before,
  );
  await put("0001_init.sql", "SELECT 1;");
  await put("0002_pending.sql", "CREATE TABLE mortise.pending (id int)");
  await expect(migrate(database.pool, directory)).rejects.toThrow("0001_init.sql");
  await noPendingTables();
  await copyFile(join(migrationsDirectory, "0001_init.sql"), join(directory, "0001_init.sql"));
  await rm(join(directory, "0002_pending.sql"));
});

test("01 验收 18: 已执行文件删除或补入更早文件，整批不执行", async () => {
  await rm(join(directory, "0001_init.sql"));
  await put("0002_pending.sql", "CREATE TABLE mortise.pending (id int)");
  await expect(migrate(database.pool, directory)).rejects.toThrow("0001_init.sql");
  await noPendingTables();
  await copyFile(join(migrationsDirectory, "0001_init.sql"), join(directory, "0001_init.sql"));
  await put("0000_earlier.sql", "SELECT 1");
  await expect(migrate(database.pool, directory)).rejects.toThrow("0000_earlier.sql");
  await noPendingTables();
  await rm(join(directory, "0000_earlier.sql"));
  await rm(join(directory, "0002_pending.sql"));
});

const forbidden = [
  "BEGIN",
  "START TRANSACTION",
  "COMMIT",
  "END",
  "ROLLBACK",
  "ABORT",
  "SAVEPOINT s",
  "RELEASE s",
  "PREPARE TRANSACTION 'x'",
  "CREATE INDEX CONCURRENTLY idx ON mortise.outbox (tenant_id)",
  "-- comment\nCOMMIT",
  "-- comment\rCOMMIT",
  String.raw`SELECT E'a'
'\''; COMMIT; -- '`,
  "/* comment */ END",
  "/* outer /* inner */ tail */ ABORT",
  "SELECT '--'; COMMIT",
  "SELECT '$$'; COMMIT",
  String.raw`SELECT 'trailing\'; COMMIT`,
  String.raw`SELECT E'escaped\\'; COMMIT`,
  String.raw`SELECT E'escaped\'quote'; COMMIT`,
  'SELECT "a""b"; COMMIT',
  "SELECT 'unclosed",
  "/* unclosed",
  "DO $$ unclosed",
];
test.each(forbidden)("01 验收 18: 整批拒绝危险迁移 %s", async (sql) => {
  await put("0002_pending.sql", "CREATE TABLE mortise.pending (id int)");
  await put("0003_bad.sql", sql);
  await expect(migrate(database.pool, directory)).rejects.toThrow("0003_bad.sql");
  await noPendingTables();
  await rm(join(directory, "0002_pending.sql"));
  await rm(join(directory, "0003_bad.sql"));
});

test("01 验收 18: 函数体允许 begin/end，执行失败回滚且释放连接与锁", async () => {
  await put(
    "0002_functions.sql",
    `CREATE FUNCTION mortise.fn1() RETURNS int LANGUAGE plpgsql AS $$
    BEGIN RETURN 1; END $$;
    CREATE FUNCTION mortise.fn2() RETURNS int LANGUAGE plpgsql AS $body$ BEGIN RETURN 2; END $body$;`,
  );
  expect(await migrate(database.pool, directory)).toEqual(["0002_functions.sql"]);
  await put("0003_failure.sql", "CREATE TABLE mortise.pending(id int); SELECT 1/0;");
  await expect(migrate(database.pool, directory)).rejects.toThrow("0003_failure.sql");
  await noPendingTables();
  expect(
    (
      await database.pool.query(
        "SELECT name FROM mortise.schema_migrations WHERE name='0003_failure.sql'",
      )
    ).rowCount,
  ).toBe(0);
  expect(
    (await database.pool.query("SELECT count(*)::int AS n FROM pg_locks WHERE locktype='advisory'"))
      .rows[0].n,
  ).toBe(0);
  await put("0003_failure.sql", "SELECT 1;");
  expect(await migrate(database.pool, directory)).toEqual(["0003_failure.sql"]);
});

test("01 验收 18: 前一份迁移关掉 standard_conforming_strings，后一份藏的 COMMIT 照样提交不了", async () => {
  // 安全评审 S1 的复现：词法器按 on 读，库要是按 off 读，`'\''` 之后的 COMMIT 就会真的执行，留下半份迁移
  await put("0004_mode.sql", "SET standard_conforming_strings = off;");
  await put(
    "0005_escape.sql",
    String.raw`CREATE TABLE mortise.sec_before(id int);
SELECT '\''; COMMIT; -- '
CREATE TABLE mortise.sec_after(id int); SELECT 1/0;`,
  );
  try {
    await expect(migrate(database.pool, directory)).rejects.toThrow("0005_escape.sql");
    for (const table of ["mortise.sec_before", "mortise.sec_after"])
      expect(
        (await database.pool.query("SELECT to_regclass($1) AS t", [table])).rows[0].t,
      ).toBeNull();
    expect(
      (
        await database.pool.query(
          "SELECT name FROM mortise.schema_migrations WHERE name = '0005_escape.sql'",
        )
      ).rowCount,
    ).toBe(0);
  } finally {
    await rm(join(directory, "0005_escape.sql"));
    await database.pool.query("RESET standard_conforming_strings");
  }
});

test("01 验收 18: 已执行多个文件时，补进排在最后一个已执行文件之前的新文件被拒绝", async () => {
  // 对照 spec 评审 M51：只有一个已执行文件时，取第一个和取最后一个已执行文件没有区别
  expect(
    (await database.pool.query("SELECT count(*)::int AS n FROM mortise.schema_migrations")).rows[0]
      .n,
  ).toBeGreaterThanOrEqual(3);
  // 对照 spec 复审 M137：新文件要放在最后两个已执行文件之间，才分得出「最后一个」和「倒数第二个」
  for (const late of ["0002_zz_late.sql", "0003_zz_late.sql"]) {
    await put(late, "CREATE TABLE mortise.pending (id int)");
    try {
      await expect(migrate(database.pool, directory)).rejects.toThrow(late);
      await noPendingTables();
    } finally {
      await rm(join(directory, late));
    }
  }
});

test("01 验收 18: 每份迁移的事务都设了 lock_timeout", async () => {
  // 对照 spec 评审 M57：一直要成立的规矩要求所有事务都设 lock_timeout
  await put(
    "0005_timeout.sql",
    `DO $$ BEGIN
      IF current_setting('lock_timeout') <> '1234ms' THEN
        RAISE EXCEPTION 'lock_timeout is %', current_setting('lock_timeout');
      END IF;
      -- 突变评审 M19：迁移事务也要 READ COMMITTED
      IF current_setting('transaction_isolation') <> 'read committed' THEN
        RAISE EXCEPTION 'isolation is %', current_setting('transaction_isolation');
      END IF;
    END $$;`,
  );
  // 突变复审 N2：0 会让 lock_timeout 不限时，小数会拼进 SQL
  for (const lockTimeoutMs of [0, -1, 1.5])
    await expect(migrate(database.pool, directory, { lockTimeoutMs })).rejects.toThrow(
      "lockTimeoutMs",
    );
  // 对照 spec 复审 M136：会话默认隔离级别不是 read committed 时，迁移事务也要显式用 READ COMMITTED
  await database.pool.query("SET default_transaction_isolation = 'repeatable read'");
  try {
    expect(await migrate(database.pool, directory, { lockTimeoutMs: 1234 })).toEqual([
      "0005_timeout.sql",
    ]);
  } finally {
    await database.pool.query("RESET default_transaction_isolation");
  }
});

test("01 验收 18: 多个待执行文件按文件名顺序执行", async () => {
  // 突变评审 M21：0007 依赖 0006 建的表，倒过来执行会失败
  await put("0007_b.sql", "INSERT INTO mortise.order_probe VALUES (1);");
  await put("0006_a.sql", "CREATE TABLE mortise.order_probe (id int);");
  expect(await migrate(database.pool, directory)).toEqual(["0006_a.sql", "0007_b.sql"]);
});

test("01 验收 27: db:migrate 没设 MIGRATION_DATABASE_URL 时退出码非 0", () => {
  const env = { ...process.env };
  delete env.MIGRATION_DATABASE_URL;
  const result = spawnSync("pnpm", ["--filter", "@mortise/core", "run", "db:migrate"], {
    encoding: "utf8",
    env,
  });
  expect(result.status).not.toBe(0);
  expect(result.stderr).toContain("MIGRATION_DATABASE_URL");
}, 30000);

test("01 验收 18: 时间列无 date/timestamp，非属主和非标准字符串设置拒绝迁移", async () => {
  expect(
    (
      await database.pool.query(`SELECT column_name FROM information_schema.columns
    WHERE table_schema='mortise' AND data_type IN ('date', 'timestamp without time zone')`)
    ).rowCount,
  ).toBe(0);
  await database.pool.query("SET standard_conforming_strings = off");
  await expect(migrate(database.pool, directory)).rejects.toThrow("standard_conforming_strings=on");
  await database.pool.query("RESET standard_conforming_strings");
  await database.pool.query("SET ROLE mortise_app");
  await expect(migrate(database.pool, directory)).rejects.toThrow("mortise_owner");
});

test("PGlite 冒烟：应用角色租户隔离且 RESET ALL 不撤销角色", async () => {
  const pool = database.pool;
  await pool.query("SELECT set_config('app.tenant_id', 'A', false)");
  await pool.query("INSERT INTO mortise.audit_heads VALUES ('A', 0, 'genesis')");
  await pool.query("SELECT set_config('app.tenant_id', 'B', false)");
  await pool.query("INSERT INTO mortise.audit_heads VALUES ('B', 0, 'genesis')");
  await pool.query("SELECT set_config('app.tenant_id', 'A', false)");
  expect((await pool.query("SELECT tenant_id FROM mortise.audit_heads")).rows).toEqual([
    { tenant_id: "A" },
  ]);
  await expect(
    pool.query("INSERT INTO mortise.audit_heads VALUES ('C', 0, 'genesis')"),
  ).rejects.toMatchObject({ code: "42501" });
  await pool.query("RESET ALL");
  expect((await pool.query("SELECT current_user AS role")).rows[0].role).toBe("mortise_app");
  expect((await pool.query("SELECT * FROM mortise.audit_heads")).rowCount).toBe(0);
});
