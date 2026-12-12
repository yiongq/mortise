import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, expect, test } from "vitest";
import { LEGACY_ROLES, LEGACY_SCHEMA } from "../../packages/core/src/legacy-names.js";
import { migrate } from "../../packages/core/src/migrate.js";
import { createAdminPool, installForTest, Pool } from "../../packages/core/test/postgres.js";

const migrations = fileURLToPath(new URL("../../packages/core/migrations/", import.meta.url));
const PRE_RENAME = /^Pre-rename database or roles found/;
let installed: Awaited<ReturnType<typeof installForTest>>;
let admin: ReturnType<typeof createAdminPool>;
const pool = (role: string) =>
  (installed.pools as unknown as Record<string, Pool | undefined>)[role] ??
  (() => {
    throw new Error(`no test pool for ${role}`);
  })();
const objects = async () =>
  (
    await admin.query(
      "SELECT n.nspname || '.' || c.relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname NOT IN ('pg_catalog', 'information_schema', 'pg_toast') ORDER BY 1",
    )
  ).rows.map((r) => r.name as string);
/** 回到「刚跑完建角色脚本、还没迁移」的样子：mortise 模式在、是空的，授权照建角色脚本。 */
async function emptySchema() {
  await admin.query(
    "DROP SCHEMA mortise CASCADE; CREATE SCHEMA mortise AUTHORIZATION mortise_owner; GRANT USAGE ON SCHEMA mortise TO mortise_app, mortise_worker, mortise_importer",
  );
}
async function expectRefused(run: () => Promise<unknown>) {
  const before = await objects();
  await expect(run()).rejects.toThrow(PRE_RENAME);
  expect(await objects()).toEqual(before);
  expect(
    (await admin.query("SELECT to_regclass('mortise.schema_migrations') AS t")).rows[0].t,
  ).toBe(null);
}

beforeAll(async () => {
  installed = await installForTest();
  admin = createAdminPool();
});
afterAll(async () => {
  await admin?.query(`DROP SCHEMA IF EXISTS ${LEGACY_SCHEMA} CASCADE`);
  for (const role of LEGACY_ROLES) await admin?.query(`DROP ROLE IF EXISTS ${role}`);
  await admin?.end();
  await installed?.cleanup();
});

test("drop-biz-prefix 验收 8: 迁移运行器拒绝改名前的旧库", async () => {
  await emptySchema();
  // (a) 当前库里有旧模式
  await admin.query(`CREATE SCHEMA ${LEGACY_SCHEMA}`);
  try {
    await expectRefused(() => migrate(pool("mortise_owner"), migrations));
    // 命令行（db:migrate 跑的就是这一条）原样打印、退出码非 0
    const before = await objects();
    const cli = spawnSync(process.execPath, ["--import", "tsx", "src/cli/migrate.ts"], {
      cwd: fileURLToPath(new URL("../../packages/core/", import.meta.url)),
      encoding: "utf8",
      env: {
        ...process.env,
        MIGRATION_DATABASE_URL: installed.configs.mortise_owner.connectionString,
      },
    });
    expect(cli.status).not.toBe(0);
    expect(cli.stderr).toMatch(PRE_RENAME);
    expect(await objects()).toEqual(before);
  } finally {
    await admin.query(`DROP SCHEMA ${LEGACY_SCHEMA}`);
  }
  // (b) 库里没有旧模式，实例里只剩一个能登录的旧角色
  await admin.query(`CREATE ROLE ${LEGACY_ROLES[1]} LOGIN`);
  try {
    await expectRefused(() => migrate(pool("mortise_owner"), migrations));
  } finally {
    await admin.query(`DROP ROLE ${LEGACY_ROLES[1]}`);
  }
  // (c) 只剩能登录的旧属主角色，用它连：先报旧库，不报角色不对
  await admin.query(`CREATE ROLE ${LEGACY_ROLES[0]} LOGIN PASSWORD 'pre-rename'`);
  const url = new URL(process.env.TEST_DATABASE_URL!);
  url.username = LEGACY_ROLES[0];
  url.password = "pre-rename";
  const legacy = new Pool({ connectionString: url.toString(), max: 1 });
  try {
    await expectRefused(() => migrate(legacy, migrations));
  } finally {
    await legacy.end();
    await admin.query(`DROP ROLE ${LEGACY_ROLES[0]}`);
  }
  // 没有旧库时，别的角色照旧报角色不对
  await expect(migrate(pool("mortise_app"), migrations)).rejects.toThrow(
    "Migrations require current_user mortise_owner",
  );
  await expect(migrate(pool("mortise_owner"), migrations)).resolves.toHaveLength(3);
});
