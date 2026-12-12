import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { Pool } from "pg";
export type { PoolClient } from "pg";
// tests/ 下没有声明 pg 依赖，要新开连接池的用例从这里拿
export { Pool };
import { LEGACY_ROLES, LEGACY_SCHEMA } from "../src/legacy-names.js";
import { migrate } from "../src/migrate.js";

const roles = ["mortise_app", "mortise_worker", "mortise_owner", "mortise_importer"] as const;
export type TestRole = (typeof roles)[number];
const identifier = (value: string) => '"' + value.replaceAll('"', '""') + '"';

/** 这些辅助会删 schema 和整个集群里的 mortise_* 角色，只许连本机起的一次性测试库（AGENTS.md「线上操作」）。 */
export function assertDisposableTestDatabase(url: string | undefined): asserts url is string {
  if (!url) throw new Error("TEST_DATABASE_URL is required");
  const parsed = new URL(url);
  // pg 会用查询参数里的 host、hostaddr 盖掉 URL 里的主机（安全复审），所以只放行不改连接目标的几个参数
  const allowed = new Set(["sslmode", "application_name", "connect_timeout"]);
  for (const key of parsed.searchParams.keys())
    if (!allowed.has(key)) throw new Error(`TEST_DATABASE_URL must not set query parameter ${key}`);
  const host = parsed.hostname;
  if (!["127.0.0.1", "localhost", "[::1]", "::1"].includes(host))
    throw new Error("TEST_DATABASE_URL must point at a disposable database on this machine");
}

export function createAdminPool() {
  assertDisposableTestDatabase(process.env.TEST_DATABASE_URL);
  return new Pool({
    connectionString: process.env.TEST_DATABASE_URL,
    max: 1,
    connectionTimeoutMillis: 5000,
  });
}

export async function installForTest(
  directory = fileURLToPath(new URL("../migrations/", import.meta.url)),
) {
  assertDisposableTestDatabase(process.env.TEST_DATABASE_URL);
  const admin = new Pool({
    connectionString: process.env.TEST_DATABASE_URL,
    max: 1,
    connectionTimeoutMillis: 5000,
  });
  const {
    rows: [before],
  } = await admin.query(
    "SELECT current_database() AS db, has_database_privilege('public', current_database(), 'TEMP') AS temp",
  );
  const configs = {} as Record<
    TestRole,
    { connectionString: string; max: number; connectionTimeoutMillis: number }
  >;
  const pools = {} as Record<TestRole, Pool>;
  async function removeRoles(names: readonly string[] = roles) {
    const existing = await admin.query("SELECT rolname FROM pg_roles WHERE rolname = ANY($1)", [
      names,
    ]);
    for (const { rolname } of existing.rows)
      await admin.query(`DROP OWNED BY ${identifier(rolname)}`);
    for (const { rolname } of existing.rows) await admin.query(`DROP ROLE ${identifier(rolname)}`);
  }
  let closed = false;
  async function cleanup() {
    if (closed) return;
    closed = true;
    try {
      if (pools.mortise_owner)
        await pools.mortise_owner.query("DROP SCHEMA IF EXISTS mortise CASCADE");
      else await admin.query("DROP SCHEMA IF EXISTS mortise CASCADE");
      for (const pool of Object.values(pools)) await pool.end();
      await removeRoles();
    } finally {
      try {
        await admin.query(
          `${before.temp ? "GRANT" : "REVOKE"} TEMP ON DATABASE ${identifier(before.db)} ${before.temp ? "TO" : "FROM"} PUBLIC`,
        );
      } finally {
        await admin.end();
      }
    }
  }
  try {
    // This helper is only for the dedicated test database/cluster.
    // 旧代码留下的模式和角色会让新的 migrate 停下（drop-biz-prefix「接口」第 4 节），先清掉。
    await admin.query(`DROP SCHEMA IF EXISTS ${identifier(LEGACY_SCHEMA)} CASCADE`);
    await removeRoles(LEGACY_ROLES);
    const staleOwner = await admin.query("SELECT 1 FROM pg_roles WHERE rolname = 'mortise_owner'");
    if (staleOwner.rowCount) {
      await admin.query("SET ROLE mortise_owner");
      try {
        await admin.query("DROP SCHEMA IF EXISTS mortise CASCADE");
      } finally {
        await admin.query("RESET ROLE");
      }
    } else await admin.query("DROP SCHEMA IF EXISTS mortise CASCADE");
    await removeRoles();
    await admin.query(
      await readFile(new URL("../sql/bootstrap-roles.sql", import.meta.url), "utf8"),
    );
    for (const role of roles) {
      const password = randomBytes(32).toString("hex");
      await admin.query(`ALTER ROLE ${role} PASSWORD '${password}'`);
      const url = new URL(process.env.TEST_DATABASE_URL);
      url.username = role;
      url.password = password;
      // URL query parameters must not override the new login identity.
      url.searchParams.delete("user");
      url.searchParams.delete("password");
      configs[role] = { connectionString: url.toString(), max: 1, connectionTimeoutMillis: 5000 };
      pools[role] = new Pool(configs[role]);
    }
    await migrate(pools.mortise_owner, directory);
    return { pools, configs, publicTempBefore: before.temp as boolean, cleanup };
  } catch (error) {
    await cleanup();
    throw error;
  }
}
