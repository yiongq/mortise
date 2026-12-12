// 装机和升级时手动跑一次（compose.deploy.yaml 的 migrate）：角色没有就建，密码按 setup 给的设，再跑迁移。
// 重跑没有副作用。
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { Pool } from "pg";
import { migrate, MigrationError } from "../../core/src/migrate.ts";

const { ADMIN_DATABASE_URL, OWNER_DATABASE_URL } = process.env;
const passwords = {
  mortise_owner: process.env.OWNER_DB_PASSWORD,
  mortise_app: process.env.APP_DB_PASSWORD,
  mortise_worker: process.env.WORKER_DB_PASSWORD,
};
// 密码要拼进 ALTER ROLE，只认 setup 生成的样子。
if (
  !ADMIN_DATABASE_URL ||
  !OWNER_DATABASE_URL ||
  !Object.values(passwords).every((value) => /^[0-9a-f]{64}$/.test(value ?? ""))
) {
  process.stderr.write("migrate configuration rejected\n");
  process.exit(1);
}

const admin = new Pool({ connectionString: ADMIN_DATABASE_URL, max: 1 });
const owner = new Pool({ connectionString: OWNER_DATABASE_URL, max: 1 });
try {
  const installed = await admin.query("SELECT 1 FROM pg_roles WHERE rolname = 'mortise_owner'");
  if (!installed.rowCount)
    await admin.query(
      await readFile(new URL("../../core/sql/bootstrap-roles.sql", import.meta.url), "utf8"),
    );
  for (const [role, password] of Object.entries(passwords))
    await admin.query(`ALTER ROLE ${role} PASSWORD '${password}'`);
  const applied = await migrate(
    owner,
    fileURLToPath(new URL("../../core/migrations/", import.meta.url)),
  );
  process.stdout.write(`migrations applied: ${applied.length}\n`);
} catch (error) {
  const reason = error instanceof MigrationError ? error.message : "database unavailable";
  process.stderr.write(`migrate failed: ${reason}\n`);
  process.exitCode = 1;
} finally {
  await Promise.allSettled([admin.end(), owner.end()]);
}
