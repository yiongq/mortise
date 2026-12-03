import type { Pool, PoolClient } from "pg";

/** Owns the transaction and returns only a reset, usable connection to the pool. */
export async function withTenantTx<T>(
  pool: Pool,
  tenantId: string,
  fn: (client: PoolClient) => Promise<T>,
  o: { readOnly?: boolean; lockTimeoutMs?: number } = {},
): Promise<T> {
  const client = await pool.connect();
  let destroy = false;
  try {
    await client.query(
      `BEGIN ISOLATION LEVEL READ COMMITTED ${o.readOnly ? "READ ONLY" : "READ WRITE"}`,
    );
    await client.query(
      "SELECT set_config('app.tenant_id', $1, true), set_config('lock_timeout', $2, true)",
      [tenantId, `${o.lockTimeoutMs ?? 5000}ms`],
    );
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch {
      destroy = true;
    }
    throw error;
  } finally {
    try {
      await client.query("RESET ALL");
    } catch {
      destroy = true;
    }
    client.release(destroy);
  }
}
