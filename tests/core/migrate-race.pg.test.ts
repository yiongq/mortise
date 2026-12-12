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

test("01 验收 18: 两个迁移进程同时跑，同一个待执行文件只执行一次", async () => {
  // 安全评审 S3：没有会话锁时两边都会当它待执行，后到的那个报 42P07 或 23505
  const directory = await mkdtemp(join(tmpdir(), "mortise-migrate-race-"));
  const pools = [
    new Pool(installed.configs.mortise_owner),
    new Pool(installed.configs.mortise_owner),
  ];
  try {
    await cp(
      fileURLToPath(new URL("../../packages/core/migrations/", import.meta.url)),
      directory,
      { recursive: true },
    );
    await writeFile(
      join(directory, "9000_race.sql"),
      "CREATE TABLE mortise.race_probe (tenant_id text PRIMARY KEY); SELECT pg_sleep(0.5);",
    );
    const results = await Promise.all(pools.map((pool) => migrate(pool, directory)));
    expect(results.map((applied) => applied.join(",")).sort()).toEqual(["", "9000_race.sql"]);
  } finally {
    await Promise.all(pools.map((pool) => pool.end()));
    await rm(directory, { recursive: true, force: true });
  }
}, 30000);
