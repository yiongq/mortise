// 来源：mcp-foundry · packages/core/src/audit-chain.ts · 5a53f06
import { createHash, sign, type KeyObject } from "node:crypto";
import type { PoolClient } from "pg";
import { canonicalJson } from "./canonical-json.js";

export interface AuditSigner {
  keyId: string;
  privateKey: KeyObject;
}
export interface AuditRecord {
  seq: number;
  prev_hash: string;
  hash: string;
  key_id: string;
  sig: string;
  event: Record<string, unknown>;
}
export const GENESIS = "0".repeat(64);

export function auditHash(event: Record<string, unknown>, seq: number, prevHash: string): string {
  // 这两个键由链维护；拒绝覆盖事件字段，保证事件的每个字段都进摘要。
  if (Object.hasOwn(event, "seq") || Object.hasOwn(event, "prev_hash"))
    throw new TypeError("reserved audit event field");
  return createHash("sha256")
    .update(canonicalJson({ ...event, seq, prev_hash: prevHash }))
    .digest("hex");
}

export function auditSequence(value: unknown): number {
  if (typeof value !== "number" && (typeof value !== "string" || !/^\d+$/.test(value)))
    throw new TypeError("invalid audit seq");
  const seq = Number(value);
  if (!Number.isSafeInteger(seq) || seq < 0) throw new TypeError("unsafe audit seq");
  return seq;
}

/** 调用方拥有事务及租户设置；本函数不提交、不回滚、不改租户。 */
export async function appendAudit(
  client: Pick<PoolClient, "query">,
  tenantId: string,
  signer: AuditSigner,
  event: Record<string, unknown>,
): Promise<AuditRecord> {
  canonicalJson(event);
  if (!event || Array.isArray(event) || typeof event !== "object")
    throw new TypeError("audit event must be an object");
  if (
    !tenantId ||
    !signer.keyId ||
    signer.privateKey.type !== "private" ||
    signer.privateKey.asymmetricKeyType !== "ed25519"
  )
    throw new TypeError("audit requires tenant, keyId and Ed25519 private key");
  if (
    (Object.hasOwn(event, "tenant_id") && event.tenant_id !== tenantId) ||
    (Object.hasOwn(event, "v") && event.v !== 1)
  )
    throw new TypeError("audit event tenant_id or v mismatch");
  const storedEvent = { ...event, tenant_id: tenantId, v: 1 };
  await client.query(
    "INSERT INTO mortise.audit_heads (tenant_id, seq, hash) VALUES ($1, 0, $2) ON CONFLICT DO NOTHING",
    [tenantId, GENESIS],
  );
  const {
    rows: [head],
  } = await client.query(
    "SELECT seq, hash FROM mortise.audit_heads WHERE tenant_id = $1 FOR UPDATE",
    [tenantId],
  );
  if (!head) throw new Error("audit head unavailable");
  const seq = auditSequence(auditSequence(head.seq) + 1);
  const hash = auditHash(storedEvent, seq, head.hash);
  const sig = sign(null, Buffer.from(hash, "hex"), signer.privateKey).toString("base64");
  const record = {
    seq,
    prev_hash: head.hash as string,
    hash,
    key_id: signer.keyId,
    sig,
    event: storedEvent,
  };
  await client.query(
    "INSERT INTO mortise.audit_records (tenant_id, seq, prev_hash, hash, key_id, sig, event) VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb)",
    [tenantId, seq, record.prev_hash, hash, signer.keyId, sig, canonicalJson(storedEvent)],
  );
  await client.query("UPDATE mortise.audit_heads SET seq = $2, hash = $3 WHERE tenant_id = $1", [
    tenantId,
    seq,
    hash,
  ]);
  return record;
}
