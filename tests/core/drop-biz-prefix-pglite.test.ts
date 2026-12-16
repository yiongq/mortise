// 和 drop-biz-prefix 的真库测试守同几条验收，改在 pglite 上跑，CI 的 spec-check 不用数据库就能重放这些突变。
import { readFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, expect, test, vi } from "vitest";
import { LEGACY_ROLES, LEGACY_SCHEMA } from "../../packages/core/src/legacy-names.js";
import { migrate } from "../../packages/core/src/migrate.js";
import { createTestDatabase, migrationsDirectory } from "../../packages/core/test/pglite.js";
import { assertDatabaseRole } from "../../packages/server/src/database-role.js";
import { privilegeSnapshot, type PrivilegeSnapshot } from "../support/privilege-snapshot.js";
import {
  fixture,
  NEW_ROLES,
  renamed,
  sorted,
  withoutOAuthRegistry,
} from "../support/rename-map.js";

const PRE_RENAME = /^Pre-rename database or roles found/;
let db: Awaited<ReturnType<typeof createTestDatabase>>;
/** 这个池只有一条连接：SET ROLE 对后面的查询一直有效，RESET ROLE 回到测试管理员。 */
const sql = (text: string, values?: unknown[]) => db.pool.query(text, values);
const applied = async () =>
  (await sql("SELECT name, sha256 FROM mortise.schema_migrations ORDER BY name")).rows;

beforeAll(async () => {
  db = await createTestDatabase();
  await sql("RESET ROLE");
  await sql(
    readFileSync(new URL("../../packages/server/demo/install.sql", import.meta.url), "utf8"),
  );
}, 30_000);
afterEach(async () => {
  await sql("RESET ROLE");
  await sql(`DROP SCHEMA IF EXISTS ${LEGACY_SCHEMA}`);
  for (const role of LEGACY_ROLES) await sql(`DROP ROLE IF EXISTS ${role}`);
});
afterAll(async () => {
  await db?.close();
});

test("drop-biz-prefix 验收 2: pglite 上授权和行级策略等于改名前快照", async () => {
  const before = JSON.parse(fixture("privileges.json")) as PrivilegeSnapshot;
  const after = await privilegeSnapshot(db.pool, {
    schemas: ["mortise", "demo"],
    roles: NEW_ROLES,
  });
  expect(sorted(withoutOAuthRegistry(after))).toEqual(sorted(renamed(before) as PrivilegeSnapshot));
});

test("drop-biz-prefix 验收 3: pglite 上别的角色当服务角色用会被拒", async () => {
  for (const [role, expected] of [
    ["mortise_owner", "mortise_app"],
    ["mortise_worker", "mortise_app"],
    ["mortise_importer", "mortise_app"],
    ["mortise_app", "mortise_worker"],
    ["mortise_owner", "mortise_worker"],
  ] as const) {
    await sql(`SET ROLE ${role}`);
    await expect(assertDatabaseRole(db.pool, expected), `${role} as ${expected}`).rejects.toThrow(
      "database role rejected",
    );
    await sql("RESET ROLE");
  }
});

test("drop-biz-prefix 验收 8: pglite 上迁移运行器拒绝改名前的旧库", async () => {
  const before = await applied();
  const refused = async (role: string) => {
    await sql(`SET ROLE ${role}`);
    await expect(migrate(db.pool, migrationsDirectory)).rejects.toThrow(PRE_RENAME);
    await sql("RESET ROLE");
    expect(await applied()).toEqual(before);
  };
  // (a) 当前库里有旧模式
  await sql(`CREATE SCHEMA ${LEGACY_SCHEMA}`);
  await refused("mortise_owner");
  await sql(`DROP SCHEMA ${LEGACY_SCHEMA}`);
  // (b) 实例里只剩任一个旧角色
  for (const role of LEGACY_ROLES) {
    await sql(`CREATE ROLE ${role} LOGIN`);
    await refused("mortise_owner");
    await sql(`DROP ROLE ${role}`);
  }
  // (c) 只剩旧属主角色，用它跑：先报旧库，不报角色不对
  await sql(`CREATE ROLE ${LEGACY_ROLES[0]} LOGIN`);
  await refused(LEGACY_ROLES[0]);
  await sql(`DROP ROLE ${LEGACY_ROLES[0]}`);
  // 没有旧库时，别的角色照旧报角色不对，属主跑得通
  await sql("SET ROLE mortise_app");
  await expect(migrate(db.pool, migrationsDirectory)).rejects.toThrow(
    "Migrations require current_user mortise_owner",
  );
  await sql("SET ROLE mortise_owner");
  await expect(migrate(db.pool, migrationsDirectory)).resolves.toEqual([]);
});

test("drop-biz-prefix 验收 8: db:migrate 命令碰到旧库原样打印、退出码非 0", async () => {
  await sql(`CREATE SCHEMA ${LEGACY_SCHEMA}`);
  await sql("SET ROLE mortise_owner");
  // 命令行自己 new Pool；这里把 pg 换成同一个 pglite 库上的池，别的照原样跑。
  const pg = realpathSync(
    fileURLToPath(new URL("../../packages/core/node_modules/pg/esm/index.mjs", import.meta.url)),
  );
  const shared = db.pool;
  vi.doMock(pg, () => ({
    Pool: class {
      on() {
        return this;
      }
      connect() {
        return shared.connect();
      }
      query(text: string, values?: unknown[]) {
        return shared.query(text, values);
      }
      async end() {}
    },
  }));
  const errors: string[] = [];
  const spy = vi.spyOn(console, "error").mockImplementation((line: unknown) => {
    errors.push(String(line));
  });
  const exitCode = process.exitCode;
  vi.stubEnv("MIGRATION_DATABASE_URL", "postgresql://pglite.invalid/test");
  try {
    await import("../../packages/core/src/cli/migrate.js");
    expect(process.exitCode).toBe(1);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(PRE_RENAME);
  } finally {
    process.exitCode = exitCode;
    spy.mockRestore();
    vi.unstubAllEnvs();
    vi.doUnmock(pg);
  }
});
