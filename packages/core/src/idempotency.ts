import { createHash } from "node:crypto";
import type { PoolClient } from "pg";
import { canonicalJson } from "./canonical-json.js";

type Client = Pick<PoolClient, "query">;
type Identity = { tenantId: string; callerId: string; key: string };
export class IdempotencyConflictError extends Error {
  readonly code = "idempotency_conflict";
  constructor() {
    super("幂等请求冲突");
    this.name = "IdempotencyConflictError";
  }
}
export function requestDigest(tool: string, args: Record<string, unknown>): string {
  return createHash("sha256").update(canonicalJson({ tool, args })).digest("hex");
}
export function deriveKey(
  tenantId: string,
  callerId: string,
  tool: string,
  args: Record<string, unknown>,
): string {
  return createHash("sha256")
    .update(canonicalJson({ tenantId, callerId, tool, args }))
    .digest("hex");
}
export async function lookupRecord(
  client: Client,
  o: Identity & { notBefore: Date },
): Promise<
  | {
      requestHash: string;
      tool: string;
      result: unknown;
      createdAt: Date;
      writes?: Array<{
        outboxId: string;
        system: string;
        status: "delivered" | "queued" | "failed";
        response?: unknown;
      }>;
    }
  | undefined
> {
  const {
    rows: [row],
  } = await client.query(
    `SELECT request_hash, tool, result, created_at, writes FROM mortise.idempotency_records
     WHERE tenant_id = $1 AND caller_id = $2 AND key = $3 AND created_at > $4`,
    [o.tenantId, o.callerId, o.key, o.notBefore],
  );
  return row
    ? {
        requestHash: row.request_hash,
        tool: row.tool,
        result: row.result,
        createdAt: row.created_at,
        writes: row.writes ?? undefined,
      }
    : undefined;
}
export async function claimKey(
  client: Client,
  o: Identity & {
    tool: string;
    requestHash: string;
    now: Date;
    notBefore: Date;
  },
): Promise<boolean> {
  const result = await client.query(
    `INSERT INTO mortise.idempotency_records (tenant_id, caller_id, key, tool, request_hash, created_at)
     VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (tenant_id, caller_id, key) DO UPDATE SET
       tool = EXCLUDED.tool, request_hash = EXCLUDED.request_hash, result = NULL, writes = NULL,
       created_at = EXCLUDED.created_at
     WHERE mortise.idempotency_records.created_at <= $7 RETURNING key`,
    [o.tenantId, o.callerId, o.key, o.tool, o.requestHash, o.now, o.notBefore],
  );
  return result.rows.length === 1;
}
export async function storeResult(
  client: Client,
  o: Identity & { result: unknown },
): Promise<void> {
  const result = await client.query(
    "UPDATE mortise.idempotency_records SET result = $4::jsonb WHERE tenant_id = $1 AND caller_id = $2 AND key = $3",
    [o.tenantId, o.callerId, o.key, JSON.stringify(o.result)],
  );
  if (result.rowCount !== 1) throw new Error("幂等结果写入失败");
}

export async function storeWrites(
  client: Client,
  o: Identity & {
    writes: Array<{
      outboxId: string;
      system: string;
      status: "delivered" | "queued" | "failed";
      response?: unknown;
    }>;
  },
): Promise<void> {
  const result = await client.query(
    "UPDATE mortise.idempotency_records SET writes = $4::jsonb WHERE tenant_id = $1 AND caller_id = $2 AND key = $3",
    [o.tenantId, o.callerId, o.key, JSON.stringify(o.writes)],
  );
  if (result.rowCount !== 1) throw new Error("外部写入结果保存失败");
}
