import { createHash } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { appendAudit, type AuditSigner } from "./audit-chain.js";
import { canonicalJson } from "./canonical-json.js";
import { maskFields, type SystemBinding } from "./guard.js";
import type { RbacConfig } from "./rbac.js";
import { withTenantTx } from "./tenant-tx.js";
import { verifyConnection } from "./tx.js";
import type { DeliveryOutcome, OutboxDelivery } from "./types.js";

export interface RetryPolicy {
  firstDelayMs: number;
  maxDelayMs: number;
  maxAttempts: number;
}
export const DEFAULT_RETRY: RetryPolicy = Object.freeze({
  firstDelayMs: 60_000,
  maxDelayMs: 3_600_000,
  maxAttempts: 10,
});
export const LEASE_MARGIN_MS = 30_000;

export function backoffMs(retry: RetryPolicy, attempt: number): number {
  const exponent = Math.max(0, attempt - 1);
  if (exponent >= Math.log2(retry.maxDelayMs / retry.firstDelayMs)) return retry.maxDelayMs;
  return Math.min(retry.maxDelayMs, retry.firstDelayMs * 2 ** exponent);
}
export function digest(value: unknown): string {
  return createHash("sha256").update(canonicalJson(value)).digest("hex");
}
export function deliveryRequest(
  m: Pick<OutboxDelivery, "operation" | "payload" | "idempotencyKey">,
) {
  return { operation: m.operation, payload: m.payload, idempotencyKey: m.idempotencyKey };
}
export function systemMask(rbac: RbacConfig): string[] {
  return [...new Set(Object.values(rbac.roles).flatMap((role) => role.mask))];
}

export interface DeliveryMessage {
  tenantId: string;
  id: string;
  system: string;
  operation: string;
  payload: unknown;
  idempotencyKey: string;
}
export interface AttemptDeliveryOptions {
  pool: Pool;
  role: "mortise_app" | "mortise_worker";
  binding: SystemBinding;
  signer: AuditSigner;
  message: DeliveryMessage;
  attempt: number;
  leaseToken: string;
  via: "inline" | "worker";
  deadline: Date;
  retry: RetryPolicy;
  now: () => Date;
}
export type AttemptDeliveryResult =
  | { kind: "delivered"; response: unknown }
  | { kind: "retried" }
  | { kind: "failed" }
  | { kind: "unknown" }
  | { kind: "stale" };
export type FailExhaustedOptions = Omit<AttemptDeliveryOptions, "binding" | "deadline" | "retry">;
type Status = "delivered" | "pending" | "failed";
type Reason = "max_attempts" | "deliver_threw";

function deliveryEvent(
  o: FailExhaustedOptions,
  outcome: DeliveryOutcome["kind"] | "unknown",
  status: Status,
  hashes: { request_hash?: string; response_hash?: string },
  reason?: Reason,
  attempt = o.attempt,
): Record<string, unknown> {
  return {
    kind: "delivery",
    ts: o.now().toISOString(),
    outbox_id: o.message.id,
    system: o.message.system,
    operation: o.message.operation,
    attempt,
    via: o.via,
    outcome,
    status_after: status,
    ...(reason ? { reason } : {}),
    ...hashes,
    idempotency_key_hash: createHash("sha256")
      .update(o.message.idempotencyKey, "utf8")
      .digest("hex"),
  };
}

/** Sent is committed before calling a connector; neither waiting nor delivery holds a connection. */
async function callDeliver(
  o: AttemptDeliveryOptions,
): Promise<{ outcome: DeliveryOutcome; reason?: "deliver_threw" } | undefined> {
  const deliver = o.binding.connector.deliver;
  if (!deliver) throw new TypeError("connector.deliver is required");
  const remaining = o.deadline.getTime() - o.now().getTime();
  if (remaining <= 0) return undefined;
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let expired = false;
  const started = performance.now();
  const timeout = new Promise<undefined>((resolve) => {
    const schedule = () => {
      const left = remaining - (performance.now() - started);
      if (left > 0) {
        timer = setTimeout(schedule, Math.min(left, 2_147_483_647));
      } else {
        expired = true;
        resolve(undefined);
        controller.abort();
      }
    };
    schedule();
  });
  try {
    const result = Promise.resolve().then(async () => {
      try {
        const m = o.message;
        const outcome = await deliver.call(
          o.binding.connector,
          {
            outboxId: m.id,
            tenantId: m.tenantId,
            system: m.system,
            operation: m.operation,
            payload: m.payload,
            idempotencyKey: m.idempotencyKey,
            attempt: o.attempt,
          },
          { deadline: o.deadline, signal: controller.signal },
        );
        return { outcome };
      } catch {
        return {
          outcome: { kind: "retryable", message: "" } as const,
          reason: "deliver_threw" as const,
        };
      }
    });
    const resultOrTimeout = await Promise.race([timeout, result]);
    // Also reject late resolutions when synchronous connector work delayed the timer callback.
    if (expired || performance.now() - started >= remaining) {
      controller.abort();
      return undefined;
    }
    return resultOrTimeout;
  } finally {
    clearTimeout(timer);
  }
}

function jsonResponse(value: unknown, fields: string[]): unknown {
  try {
    const normalized: unknown = value === undefined ? null : JSON.parse(JSON.stringify(value));
    const masked = maskFields(normalized, fields);
    canonicalJson(masked);
    return masked;
  } catch {
    return null;
  }
}
class StaleLease extends Error {}

async function appendUnknownAudit(
  client: PoolClient,
  o: FailExhaustedOptions,
  beforeAttempt: number,
): Promise<void> {
  const m = o.message;
  const previous = await client.query(
    `SELECT sent.attempt, sent.request_hash FROM mortise.outbox_attempts sent
         WHERE sent.tenant_id = $1 AND sent.outbox_id = $2 AND sent.attempt < $3 AND sent.phase = 'sent'
         AND NOT EXISTS (SELECT 1 FROM mortise.outbox_attempts result
           WHERE result.tenant_id = sent.tenant_id AND result.outbox_id = sent.outbox_id
           AND result.attempt = sent.attempt AND result.phase = 'result')
         AND NOT EXISTS (SELECT 1 FROM mortise.outbox_attempts later
           WHERE later.tenant_id = sent.tenant_id AND later.outbox_id = sent.outbox_id
           AND later.phase = 'sent' AND later.attempt > sent.attempt AND later.attempt < $3)`,
    [m.tenantId, m.id, beforeAttempt],
  );
  if (previous.rowCount)
    await appendAudit(
      client,
      m.tenantId,
      o.signer,
      deliveryEvent(
        o,
        "unknown",
        "pending",
        {
          request_hash: previous.rows[0].request_hash,
        },
        undefined,
        previous.rows[0].attempt,
      ),
    );
}

export async function attemptDelivery(o: AttemptDeliveryOptions): Promise<AttemptDeliveryResult> {
  if (!o.binding.connector.deliver) throw new TypeError("connector.deliver is required");
  const { message: m } = o;
  const request = deliveryRequest(m);
  const requestHash = digest(request);
  const started = await withTenantTx(o.pool, m.tenantId, async (client) => {
    const row = await client.query(
      `SELECT id FROM mortise.outbox WHERE tenant_id = $1 AND id = $2 AND lease_token = $3
       AND status = 'pending' AND lease_until > $4 FOR UPDATE`,
      [m.tenantId, m.id, o.leaseToken, o.now()],
    );
    if (!row.rowCount) return false;
    if (o.attempt > 1) await appendUnknownAudit(client, o, o.attempt);
    await client.query(
      `INSERT INTO mortise.outbox_attempts
       (tenant_id, outbox_id, attempt, phase, request, request_hash, created_at)
       VALUES ($1, $2, $3, 'sent', $4::jsonb, $5, $6)`,
      [m.tenantId, m.id, o.attempt, canonicalJson(request), requestHash, o.now()],
    );
    await verifyConnection(client, m.tenantId, o.role);
    return true;
  });
  if (!started) return { kind: "stale" };
  const delivered = await callDeliver(o);
  if (!delivered) return { kind: "unknown" };
  const { outcome } = delivered;
  const response = jsonResponse(outcome.response, systemMask(o.binding.rbac));
  const responseHash = digest(response);
  const exhausted = outcome.kind === "retryable" && o.attempt >= o.retry.maxAttempts;
  const status: Status =
    outcome.kind === "delivered"
      ? "delivered"
      : outcome.kind === "rejected" || exhausted
        ? "failed"
        : "pending";
  const reason = exhausted ? "max_attempts" : delivered.reason;
  try {
    await withTenantTx(o.pool, m.tenantId, async (client) => {
      const at = o.now();
      const nextAt = new Date(
        at.getTime() + (status === "pending" ? backoffMs(o.retry, o.attempt) : 0),
      );
      const updated = await client.query(
        `UPDATE mortise.outbox SET status = $4, next_at = CASE WHEN $4 = 'pending' THEN $5 ELSE next_at END,
         lease_token = NULL, lease_until = NULL
         WHERE tenant_id = $1 AND id = $2 AND lease_token = $3 AND status = 'pending' AND lease_until > $6`,
        [m.tenantId, m.id, o.leaseToken, status, nextAt, at],
      );
      if (!updated.rowCount) throw new StaleLease();
      await client.query(
        `INSERT INTO mortise.outbox_attempts
         (tenant_id, outbox_id, attempt, phase, outcome, response, response_hash, created_at)
         VALUES ($1, $2, $3, 'result', $4, $5::jsonb, $6, $7)`,
        [m.tenantId, m.id, o.attempt, outcome.kind, canonicalJson(response), responseHash, at],
      );
      await appendAudit(
        client,
        m.tenantId,
        o.signer,
        deliveryEvent(
          o,
          outcome.kind,
          status,
          { request_hash: requestHash, response_hash: responseHash },
          reason,
        ),
      );
      await verifyConnection(client, m.tenantId, o.role);
    });
  } catch (error) {
    if (error instanceof StaleLease) return { kind: "stale" };
    throw error;
  }
  return status === "delivered"
    ? { kind: "delivered", response }
    : { kind: status === "failed" ? "failed" : "retried" };
}

/** The worker already claimed this exhausted row without incrementing attempts. */
export async function failExhausted(
  o: FailExhaustedOptions,
): Promise<{ kind: "failed" | "stale" }> {
  const m = o.message;
  try {
    await withTenantTx(o.pool, m.tenantId, async (client) => {
      const at = o.now();
      const updated = await client.query(
        `UPDATE mortise.outbox SET status = 'failed', lease_token = NULL, lease_until = NULL
         WHERE tenant_id = $1 AND id = $2 AND lease_token = $3 AND status = 'pending' AND lease_until > $4`,
        [m.tenantId, m.id, o.leaseToken, at],
      );
      if (!updated.rowCount) throw new StaleLease();
      // Exhausted claims do not increment attempts, so include the current counter.
      await appendUnknownAudit(client, o, o.attempt + 1);
      const sent = await client.query(
        `SELECT request_hash FROM mortise.outbox_attempts WHERE tenant_id = $1 AND outbox_id = $2
         AND phase = 'sent' ORDER BY attempt DESC LIMIT 1`,
        [m.tenantId, m.id],
      );
      await appendAudit(
        client,
        m.tenantId,
        o.signer,
        deliveryEvent(
          o,
          "unknown",
          "failed",
          sent.rowCount ? { request_hash: sent.rows[0].request_hash } : {},
          "max_attempts",
        ),
      );
      await verifyConnection(client, m.tenantId, o.role);
    });
    return { kind: "failed" };
  } catch (error) {
    if (error instanceof StaleLease) return { kind: "stale" };
    throw error;
  }
}
