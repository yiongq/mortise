import { cp, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, expect, test } from "vitest";
import { migrate } from "../../packages/core/src/migrate.js";
import { installForTest, Pool } from "../../packages/core/test/postgres.js";

let installed: Awaited<ReturnType<typeof installForTest>>;
beforeAll(async () => {
  installed = await installForTest();
});
afterAll(async () => {
  await installed?.cleanup();
});

test("01 验收 18: 前一份迁移改掉 client_encoding，后一份藏的 COMMIT 照样提交不了", async () => {
  // 突变复审 N1：词法器按 UTF-8 读文件；库要是按 GBK 读，U+0801 的最后一个字节会吞掉后面的反斜杠，
  // `E'…\'` 在库里提前结束，后面的 COMMIT 真的执行。PGlite 不支持 GBK，所以放真库
  const directory = await mkdtemp(join(tmpdir(), "mortise-migrate-encoding-"));
  const pool = new Pool(installed.configs.mortise_owner);
  try {
    await cp(
      fileURLToPath(new URL("../../packages/core/migrations/", import.meta.url)),
      directory,
      { recursive: true },
    );
    await writeFile(join(directory, "9000_enc.sql"), "SET client_encoding = 'GBK';");
    await writeFile(
      join(directory, "9001_bypass.sql"),
      "CREATE TABLE mortise.enc_before(id int);\nSELECT E'ࠁ\\'; COMMIT; -- ';\nCREATE TABLE mortise.enc_after(id int); SELECT 1/0;\n",
      "utf8",
    );
    await expect(migrate(pool, directory)).rejects.toThrow("9001_bypass.sql");
    const owner = installed.pools.mortise_owner;
    for (const table of ["mortise.enc_before", "mortise.enc_after"])
      expect(
        (await owner.query("SELECT to_regclass($1) AS t", [table])).rows[0].t,
        table,
      ).toBeNull();
    expect(
      (await owner.query("SELECT name FROM mortise.schema_migrations ORDER BY name")).rows.map(
        (row) => row.name,
      ),
    ).toEqual([
      "0001_init.sql",
      "0002_web_sessions.sql",
      "0003_worker_approval_status.sql",
      "0004_oauth_clients.sql",
      "0005_oauth_grants.sql",
      "9000_enc.sql",
    ]);
  } finally {
    await pool.end();
    await rm(directory, { recursive: true, force: true });
  }
}, 30000);

test("01 验收 18: 每份迁移固定 UTF8，非 ASCII 字面量原样读回", async () => {
  const directory = await mkdtemp(join(tmpdir(), "mortise-migrate-utf8-"));
  const pool = new Pool(installed.configs.mortise_owner);
  try {
    await cp(
      fileURLToPath(new URL("../../packages/core/migrations/", import.meta.url)),
      directory,
      { recursive: true },
    );
    // 前一测试已应用的迁移必须原样出现；新迁移必须覆盖会话残留的 GBK。
    await writeFile(join(directory, "9000_enc.sql"), "SET client_encoding = 'GBK';");
    await writeFile(
      join(directory, "9001_utf8.sql"),
      "CREATE TABLE mortise.utf8_probe (value text); INSERT INTO mortise.utf8_probe VALUES ('审计链 café');",
    );
    await migrate(pool, directory);
    // 用独立连接读，防止错误编码在写入和读出时互相抵消。
    expect(
      (await installed.pools.mortise_owner.query("SELECT value FROM mortise.utf8_probe")).rows,
    ).toEqual([{ value: "审计链 café" }]);
  } finally {
    await pool.end();
    await rm(directory, { recursive: true, force: true });
  }
}, 30000);
