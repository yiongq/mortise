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
import { APPROVAL_SYNC_PREFIX } from "./approvals.js";
import type { SystemBinding } from "./guard.js";
import { withTenantTx } from "./tenant-tx.js";
import { verifyConnection } from "./tx.js";
import type { Connector, DeliveryOutcome, OutboxDelivery } from "./types.js";
export type { RetryPolicy } from "./delivery.js";

/** Delivers one kind of approval sync message; `m.payload` is the `data` given at enqueue time. */
export type OperationDeliver = (
  m: OutboxDelivery,
  o: { deadline: Date; signal: AbortSignal },
) => Promise<DeliveryOutcome>;

/** How long after an approval expires its expire message may go out; longer than a decision. */
const EXPIRE_GRACE_SECONDS = 60;

interface SyncPayload {
  approval_id: string;
  only_if_undecided: boolean;
  data: unknown;
}
function syncPayload(value: unknown): SyncPayload | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const v = value as Record<string, unknown>;
  if (typeof v.approval_id !== "string" || typeof v.only_if_undecided !== "boolean")
    return undefined;
  return { approval_id: v.approval_id, only_if_undecided: v.only_if_undecided, data: v.data };
}

export function createOutboxWorker(o: {
  pool: Pool;
  systems: SystemBinding[];
  signer: AuditSigner;
  batchSize?: number;
  leaseMs?: number;
  retry?: RetryPolicy;
  now?: () => Date;
  /** Who delivers each `approval_sync.` operation; rows with other such names are never claimed. */
  operations?: Record<string, OperationDeliver>;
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
  const operations = new Map<string, OperationDeliver>();
  for (const [name, deliver] of Object.entries(o.operations ?? {})) {
    if (!name.startsWith(APPROVAL_SYNC_PREFIX) || typeof deliver !== "function")
      throw new TypeError("invalid outbox operation");
    operations.set(name, deliver);
  }
  const now = o.now ?? (() => new Date());
  type Claimed = DeliveryMessage & { attempt: number; leaseToken: string };
  async function claim(at: Date, exhausted: boolean): Promise<Claimed[]> {
    return withTenantTx(o.pool, "", async (client) => {
      const result = await client.query<Claimed>(
        `WITH candidates AS (
           SELECT tenant_id, id FROM mortise.outbox
           WHERE status = 'pending' AND next_at <= $1
             AND (lease_until IS NULL OR lease_until <= $1)
             AND ((left(operation, $8) <> $9 AND system = ANY($2::text[]))
               OR (operation = ANY($10::text[]) AND system = ANY($11::text[])))
             AND attempts ${exhausted ? ">=" : "<"} $3
           ORDER BY next_at, id LIMIT $4 FOR UPDATE SKIP LOCKED
         )
         UPDATE mortise.outbox o SET lease_token = $5, lease_until = $6,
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
          APPROVAL_SYNC_PREFIX.length,
          APPROVAL_SYNC_PREFIX,
          [...operations.keys()],
          [...systems.keys()],
        ],
      );
      await verifyConnection(client, "", "mortise_worker");
      return result.rows;
    });
  }
  /**
   * An expire message waits until its approval's expiry plus the grace period on the database
   * clock: a decision taken just before expiry may commit after it. Returns true when deferred.
   */
  async function deferExpire(m: Claimed): Promise<boolean> {
    if (m.operation !== `${APPROVAL_SYNC_PREFIX}expire`) return false;
    const payload = syncPayload(m.payload);
    if (!payload) return false;
    return withTenantTx(o.pool, m.tenantId, async (client) => {
      const result = await client.query(
        `UPDATE mortise.outbox o SET next_at = a.expires_at + make_interval(secs => $5),
           attempts = o.attempts - 1, lease_token = NULL, lease_until = NULL
         FROM mortise.approvals a
         WHERE o.tenant_id = $1 AND o.id = $2 AND o.lease_token = $3 AND o.status = 'pending'
           AND a.tenant_id = $1 AND a.id = $4::uuid
           AND now() < a.expires_at + make_interval(secs => $5)`,
        [m.tenantId, m.id, m.leaseToken, payload.approval_id, EXPIRE_GRACE_SECONDS],
      );
      await verifyConnection(client, m.tenantId, "mortise_worker");
      return result.rowCount === 1;
    });
  }
  /** Approved or denied; a missing approval counts as decided, so nothing goes out for it. */
  async function decided(tenantId: string, approvalId: string): Promise<boolean> {
    return withTenantTx(
      o.pool,
      tenantId,
      async (client) => {
        const { rows } = await client.query<{ status: string }>(
          "SELECT status FROM mortise.approvals WHERE tenant_id = $1 AND id = $2::uuid",
          [tenantId, approvalId],
        );
        await verifyConnection(client, tenantId, "mortise_worker");
        return rows.length === 0 || rows[0]!.status === "approved" || rows[0]!.status === "denied";
      },
      { readOnly: true },
    );
  }
  /** The binding a claimed row is delivered with: its system's masks, and for sync rows the operation. */
  function bindingFor(m: Claimed): SystemBinding {
    const binding = systems.get(m.system)!;
    const deliver = operations.get(m.operation);
    if (!m.operation.startsWith(APPROVAL_SYNC_PREFIX) || !deliver) return binding;
    const connector: Connector = {
      system: binding.connector.system,
      tools: () => [],
      execute: async () => {
        throw new Error("not a tool");
      },
      async deliver(message, options) {
        const payload = syncPayload(message.payload);
        if (!payload)
          return { kind: "rejected", message: "", response: { reason: "invalid_payload" } };
        if (payload.only_if_undecided && (await decided(message.tenantId, payload.approval_id)))
          return { kind: "delivered", response: { skipped: true } };
        return deliver({ ...message, payload: payload.data }, options);
      },
    };
    return { connector, rbac: binding.rbac };
  }
  return {
    async runOnce() {
      const at = now();
      const claimed = await claim(at, false);
      const deferred = await Promise.all(claimed.map((m) => deferExpire(m).catch(() => false)));
      const messages = claimed.filter((_, i) => !deferred[i]);
      const exhausted = await claim(at, true);
      const common = {
        pool: o.pool,
        role: "mortise_worker" as const,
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
            binding: bindingFor(message),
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
