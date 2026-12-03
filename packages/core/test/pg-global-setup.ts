import { Pool } from "pg";
import { assertDisposableTestDatabase } from "./postgres.js";

/** spec §存储：生产最低 Postgres 18.6（E7），真库测试也不在更低的版本上跑。 */
export function assertSupportedServer(serverVersionNum: number) {
  if (!(serverVersionNum >= 180006)) throw new Error("test:pg requires PostgreSQL >= 18.6");
}

type VersionPool = {
  query(sql: string): Promise<{ rows: Array<Record<string, unknown>> }>;
  end(): Promise<void>;
};

/** pg 组启动时的检查：没配库、不是本机的一次性库、版本低于 18.6，都让整组失败。连接可换，好让测试走真的启动路径。 */
export async function checkTestDatabase(
  url: string | undefined,
  connect: (url: string) => VersionPool = (connectionString) =>
    new Pool({ connectionString, connectionTimeoutMillis: 5000 }),
) {
  if (!url)
    throw new Error(
      "TEST_DATABASE_URL is required. Run bash scripts/pg-test-up.sh and export its TEST_DATABASE_URL, then pnpm run test:pg.",
    );
  assertDisposableTestDatabase(url);
  const pool = connect(url);
  try {
    const result = await pool.query("SHOW server_version_num");
    assertSupportedServer(Number(result.rows[0].server_version_num));
  } finally {
    await pool.end();
  }
}

export default async function setup() {
  await checkTestDatabase(process.env.TEST_DATABASE_URL);
}
