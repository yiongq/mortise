import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import type { AuditSigner } from "./audit-chain.js";
import {
  attemptDelivery,
  failExhausted,
  DEFAULT_RETRY,
  type DeliveryMessage,
  type RetryPolicy,
} from "./delivery.js";
import type { SystemBinding } from "./guard.js";
import { withTenantTx } from "./tenant-tx.js";
import { verifyConnection } from "./tx.js";
export type { RetryPolicy } from "./delivery.js";

export function createOutboxWorker(o: {
  pool: Pool;
  systems: SystemBinding[];
  signer: AuditSigner;
  batchSize?: number;
  leaseMs?: number;
  retry?: RetryPolicy;
  now?: () => Date;
}): { runOnce(): Promise<{ delivered: number; retried: number; failed: number }> } {
  const batchSize = o.batchSize === undefined ? 10 : o.batchSize;
  const leaseMs = o.leaseMs === undefined ? 60_000 : o.leaseMs;
  const retry = { ...(o.retry === undefined ? DEFAULT_RETRY : o.retry) };
  for (const value of [batchSize, leaseMs, retry.firstDelayMs, retry.maxDelayMs, retry.maxAttempts])
    if (!Number.isSafeInteger(value) || value <= 0) throw new TypeError("invalid outbox option");
  if (retry.firstDelayMs > retry.maxDelayMs) throw new TypeError("invalid retry delays");
  const systems = new Map<string, SystemBinding>();
  for (const binding of o.systems) {
    if (systems.has(binding.connector.system)) throw new TypeError("duplicate outbox system");
    systems.set(binding.connector.system, binding);
  }
  const deliverable = [...systems].filter(([, b]) => b.connector.deliver).map(([name]) => name);
  const now = o.now ?? (() => new Date());
  type Claimed = DeliveryMessage & { attempt: number; leaseToken: string };
  async function claim(at: Date, exhausted: boolean): Promise<Claimed[]> {
    return withTenantTx(o.pool, "", async (client) => {
      const result = await client.query<Claimed>(
        `WITH candidates AS (
           SELECT tenant_id, id FROM biz.outbox
           WHERE status = 'pending' AND next_at <= $1
             AND (lease_until IS NULL OR lease_until <= $1)
             AND system = ANY($2::text[]) AND attempts ${exhausted ? ">=" : "<"} $3
           ORDER BY next_at, id LIMIT $4 FOR UPDATE SKIP LOCKED
         )
         UPDATE biz.outbox o SET lease_token = $5, lease_until = $6,
           attempts = o.attempts + $7
         FROM candidates c WHERE o.tenant_id = c.tenant_id AND o.id = c.id
         RETURNING o.tenant_id AS "tenantId", o.id, o.system, o.operation, o.payload,
           o.idempotency_key AS "idempotencyKey", o.attempts AS attempt, o.lease_token AS "leaseToken"`,
        [
          at,
          deliverable,
          retry.maxAttempts,
          batchSize,
          randomUUID(),
          new Date(at.getTime() + leaseMs),
          exhausted ? 0 : 1,
        ],
      );
      await verifyConnection(client, "", "biz_worker");
      return result.rows;
    });
  }
  return {
    async runOnce() {
      const at = now();
      const messages = await claim(at, false);
      const exhausted = await claim(at, true);
      const common = {
        pool: o.pool,
        role: "biz_worker" as const,
        signer: o.signer,
        via: "worker" as const,
        now,
      };
      const results = await Promise.allSettled([
        ...messages.map((message) =>
          attemptDelivery({
            ...common,
            message,
            attempt: message.attempt,
            leaseToken: message.leaseToken,
            binding: systems.get(message.system)!,
            retry,
            deadline: new Date(at.getTime() + Math.floor(leaseMs / 2)),
          }),
        ),
        ...exhausted.map((message) =>
          failExhausted({
            ...common,
            message,
            attempt: message.attempt,
            leaseToken: message.leaseToken,
          }),
        ),
      ]);
      const counts = { delivered: 0, retried: 0, failed: 0 };
      for (const result of results) {
        if (result.status === "fulfilled") {
          const kind = result.value.kind;
          if (kind === "delivered" || kind === "retried" || kind === "failed") counts[kind]++;
        }
      }
      return counts;
    },
  };
}
