import { afterAll, beforeAll, expect, test } from "vitest";
import { LEGACY_ROLES } from "../../packages/core/src/legacy-names.js";
import { createAdminPool, installForTest, Pool } from "../../packages/core/test/postgres.js";
import { assertDatabaseRole } from "../../packages/server/src/database-role.js";

let installed: Awaited<ReturnType<typeof installForTest>>;
const pool = (role: string) =>
  (installed.pools as unknown as Record<string, Pool | undefined>)[role] ??
  (() => {
    throw new Error(`no test pool for ${role}`);
  })();
type Expected = Parameters<typeof assertDatabaseRole>[1];
beforeAll(async () => {
  installed = await installForTest();
});
afterAll(async () => {
  await installed?.cleanup();
});

test("drop-biz-prefix 验收 3: 服务和后台进程只认各自的新角色", async () => {
  const roles = ["mortise_owner", "mortise_app", "mortise_worker", "mortise_importer"];
  for (const expected of ["mortise_app", "mortise_worker"]) {
    for (const role of roles)
      if (role === expected)
        await expect(assertDatabaseRole(pool(role), expected as Expected)).resolves.toBeUndefined();
      else
        await expect(assertDatabaseRole(pool(role), expected as Expected)).rejects.toThrow(
          "database role rejected",
        );
  }
  // 旧角色名：建一个同名、能登录的角色去连，也被拒
  const admin = createAdminPool();
  await admin.query(`CREATE ROLE ${LEGACY_ROLES[1]} LOGIN PASSWORD 'pre-rename'`);
  const url = new URL(process.env.TEST_DATABASE_URL!);
  url.username = LEGACY_ROLES[1];
  url.password = "pre-rename";
  const legacy = new Pool({ connectionString: url.toString(), max: 1 });
  try {
    for (const expected of ["mortise_app", "mortise_worker"])
      await expect(assertDatabaseRole(legacy, expected as Expected)).rejects.toThrow(
        "database role rejected",
      );
  } finally {
    await legacy.end();
    await admin.query(`DROP ROLE ${LEGACY_ROLES[1]}`);
    await admin.end();
  }
});
