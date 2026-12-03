import { Pool, type PoolConfig } from "pg";

/**
 * The one place server commands open a database pool. pg reports a broken idle connection on the
 * pool, and a connection that is checked out (mid-transaction, the backend terminated, the
 * network gone) on the client itself, where the pool no longer listens. An `error` event without
 * a listener ends the process with the driver's message and stack. Every connection therefore
 * gets a listener for its whole life, attached when the pool opens it; the pool's own event is
 * covered by that same listener, so it only needs a no-op one.
 *
 * The listener only calls `onConnectionError`, with no argument: the driver error can carry the
 * host and user name. The statement in flight on that connection, or the next one, fails with the
 * error and its owner reports that in its own fixed output; the broken connection is not reused
 * (core's withTenantTx releases it destroyed when the rollback fails).
 */
export function createDatabasePool(config: PoolConfig, onConnectionError: () => void): Pool {
  const pool = new Pool(config);
  pool.on("error", () => {});
  pool.on("connect", (client) =>
    client.on("error", () => {
      try {
        onConnectionError();
      } catch {
        // Reporting a lost connection never ends the process either.
      }
    }),
  );
  return pool;
}
