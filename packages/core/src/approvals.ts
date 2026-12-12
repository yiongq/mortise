// 来源：mcp-foundry · packages/core/src/approvals.ts · 5a53f06
import { createHash } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { appendAudit, type AuditSigner } from "./audit-chain.js";
import { canonicalJson } from "./canonical-json.js";
import type { SystemBinding } from "./guard.js";
import { roleForSystem } from "./rbac.js";
import { withTenantTx } from "./tenant-tx.js";
import type { ApprovalSync, ApprovalSyncMessage, Principal } from "./types.js";

/** Operation names that only the core writes, for messages that mirror an approval elsewhere. */
export const APPROVAL_SYNC_PREFIX = "approval_sync.";

export interface ApprovalDesk {
  getApproval(
    p: Principal,
    id: string,
    options?: { approversOnly?: boolean },
  ): Promise<ApprovalView | null>;
  listPending(p: Principal, options?: { approversOnly?: boolean }): Promise<ApprovalView[]>;
  decide(p: Principal, id: string, decision: "approved" | "denied"): Promise<DecideResult>;
}
export interface ApprovalView {
  id: string;
  system: string;
  tool: string;
  args: Record<string, unknown>;
  initiatorId: string;
  status: "pending" | "approved" | "denied" | "expired";
  createdAt: string;
  expiresAt: string;
  decidedAt?: string;
  approverId?: string;
  consumedAt?: string;
}
export type DecideResult =
  | { kind: "decided"; approval: ApprovalView }
  | {
      kind: "refusal";
      reason: "not_found" | "not_approver" | "self_approval" | "not_pending" | "expired";
    };

type Client = Pick<PoolClient, "query">;
interface ApprovalRow {
  id: string;
  system: string;
  tool: string;
  args: Record<string, unknown>;
  args_hash: string;
  initiator_id: string;
  status: ApprovalView["status"];
  created_at: Date;
  expires_at: Date;
  decided_at: Date | null;
  approver_id: string | null;
  consumed_at: Date | null;
}

function view(row: ApprovalRow, now: Date): ApprovalView {
  return {
    id: row.id,
    system: row.system,
    tool: row.tool,
    args: row.args,
    initiatorId: row.initiator_id,
    status: row.status === "pending" && row.expires_at <= now ? "expired" : row.status,
    createdAt: row.created_at.toISOString(),
    expiresAt: row.expires_at.toISOString(),
    ...(row.decided_at === null ? {} : { decidedAt: row.decided_at.toISOString() }),
    ...(row.approver_id === null ? {} : { approverId: row.approver_id }),
    ...(row.consumed_at === null ? {} : { consumedAt: row.consumed_at.toISOString() }),
  };
}

export function argsHash(args: Record<string, unknown>): string {
  return createHash("sha256").update(canonicalJson(args)).digest("hex");
}

/** Whitelisted event fields: no raw arguments or exception data. */
export function approvalDecisionEvent(o: {
  now: Date;
  system: string;
  tool: string;
  approvalId: string;
  argsHash: string;
  initiatorId: string;
  approverId: string;
  decision: "approved" | "denied";
}): Record<string, unknown> {
  return {
    kind: "approval_decision",
    ts: o.now.toISOString(),
    system: o.system,
    tool: o.tool,
    approval_id: o.approvalId,
    args_hash: o.argsHash,
    initiator_id: o.initiatorId,
    approver_id: o.approverId,
    decision: o.decision,
  };
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
async function getRow(client: Client, tenantId: string, id: string) {
  return (
    await client.query<ApprovalRow>(
      "SELECT * FROM mortise.approvals WHERE tenant_id = $1 AND id = $2",
      [tenantId, id],
    )
  ).rows[0];
}

/**
 * Write what `sync` returns into the outbox inside the caller's tenant transaction. Nothing is
 * delivered here; a repeated call for the same approval and key inserts nothing.
 */
export async function insertApprovalSync(
  client: Client,
  tenantId: string,
  approval: Pick<ApprovalView, "id" | "system">,
  messages: readonly ApprovalSyncMessage[],
  now: Date,
): Promise<void> {
  for (const m of messages) {
    if (
      typeof m.operation !== "string" ||
      !m.operation.startsWith(APPROVAL_SYNC_PREFIX) ||
      m.operation.length === APPROVAL_SYNC_PREFIX.length ||
      typeof m.key !== "string" ||
      m.key === "" ||
      (m.notBefore !== undefined && !(m.notBefore instanceof Date && !isNaN(m.notBefore.getTime())))
    )
      throw new TypeError("invalid approval sync message");
    const payload = canonicalJson({
      approval_id: approval.id,
      only_if_undecided: m.onlyIfUndecided === true,
      data: m.payload,
    });
    await client.query(
      `INSERT INTO mortise.outbox
       (tenant_id, system, operation, payload, idempotency_key, status, attempts, next_at, created_at)
       VALUES ($1,$2,$3,$4::jsonb,$5,'pending',0,$6,$7)
       ON CONFLICT (tenant_id, idempotency_key) DO NOTHING`,
      [
        tenantId,
        approval.system,
        m.operation,
        payload,
        `approval_sync:${approval.id}:${m.key}`,
        m.notBefore ?? now,
        now,
      ],
    );
  }
}

export function createApprovalDesk(o: {
  pool: Pool;
  systems: SystemBinding[];
  signer: AuditSigner;
  now?: () => Date;
  lockTimeoutMs?: number;
  approvalSync?: ApprovalSync;
}): ApprovalDesk {
  const clock = o.now ?? (() => new Date());
  function canApprove(p: Principal, system: string): boolean {
    const binding = o.systems.find((s) => s.connector.system === system);
    if (!binding) return false;
    const role = roleForSystem(p, system);
    return Object.hasOwn(binding.rbac.roles, role) && binding.rbac.roles[role]?.approver === true;
  }
  function visible(p: Principal, row: ApprovalRow, approversOnly = false): boolean {
    return canApprove(p, row.system) || (!approversOnly && p.userId === row.initiator_id);
  }
  function refusal(
    p: Principal,
    row: ApprovalRow | undefined,
    now: Date,
  ): DecideResult | undefined {
    if (!row || !visible(p, row)) return { kind: "refusal", reason: "not_found" };
    if (!canApprove(p, row.system)) return { kind: "refusal", reason: "not_approver" };
    if (p.userId === row.initiator_id) return { kind: "refusal", reason: "self_approval" };
    if (row.expires_at <= now) return { kind: "refusal", reason: "expired" };
    if (row.status !== "pending") return { kind: "refusal", reason: "not_pending" };
    return undefined;
  }
  return {
    async getApproval(p, id, options) {
      if (!uuid.test(id)) return null;
      return withTenantTx(
        o.pool,
        p.tenantId,
        async (client) => {
          const row = await getRow(client, p.tenantId, id);
          return row && visible(p, row, options?.approversOnly) ? view(row, clock()) : null;
        },
        { readOnly: true, lockTimeoutMs: o.lockTimeoutMs },
      );
    },
    async listPending(p, options) {
      return withTenantTx(
        o.pool,
        p.tenantId,
        async (client) => {
          const now = clock();
          const { rows } = await client.query<ApprovalRow>(
            "SELECT * FROM mortise.approvals WHERE tenant_id = $1 AND status = 'pending' AND expires_at > $2 ORDER BY created_at, id",
            [p.tenantId, now],
          );
          return rows
            .filter((row) => visible(p, row, options?.approversOnly))
            .map((row) => view(row, now));
        },
        { readOnly: true, lockTimeoutMs: o.lockTimeoutMs },
      );
    },
    async decide(p, id, decision) {
      if (decision !== "approved" && decision !== "denied")
        throw new TypeError("invalid approval decision");
      if (!uuid.test(id)) return { kind: "refusal", reason: "not_found" };
      return withTenantTx(
        o.pool,
        p.tenantId,
        async (client) => {
          const now = clock();
          const rejected = refusal(p, await getRow(client, p.tenantId, id), now);
          if (rejected) return rejected;
          const {
            rows: [row],
          } = await client.query<ApprovalRow>(
            "UPDATE mortise.approvals SET status = $3, approver_id = $4, decided_at = $5 WHERE tenant_id = $1 AND id = $2 AND status = 'pending' AND expires_at > $5 RETURNING *",
            [p.tenantId, id, decision, p.userId, now],
          );
          if (!row) {
            const lost = refusal(p, await getRow(client, p.tenantId, id), now);
            if (lost) return lost;
            throw new Error("approval decision unavailable");
          }
          await appendAudit(
            client,
            p.tenantId,
            o.signer,
            approvalDecisionEvent({
              now,
              system: row.system,
              tool: row.tool,
              approvalId: row.id,
              argsHash: row.args_hash,
              initiatorId: row.initiator_id,
              approverId: p.userId,
              decision,
            }),
          );
          const decided = view(row, now);
          if (o.approvalSync)
            await insertApprovalSync(
              client,
              p.tenantId,
              decided,
              o.approvalSync.onDecided(p.tenantId, decided),
              now,
            );
          return { kind: "decided", approval: decided };
        },
        { lockTimeoutMs: o.lockTimeoutMs },
      );
    },
  };
}

export interface ApprovalGateInput {
  tenantId: string;
  system: string;
  tool: string;
  args: Record<string, unknown>;
  initiatorId: string;
  ttlMs: number;
  now: Date;
}
export type ApprovalGateResult =
  | { kind: "pending"; approval: ApprovalView }
  | { kind: "approved"; approval: ApprovalView }
  | { kind: "denied"; approval: ApprovalView };

/** Caller owns the tenant transaction; approved tickets are consumed by the execution transaction. */
export async function approvalGate(
  client: Client,
  g: ApprovalGateInput,
): Promise<ApprovalGateResult> {
  const json = canonicalJson(g.args);
  const hash = argsHash(g.args);
  const key = [g.tenantId, g.initiatorId, g.system, g.tool, hash, g.now];
  await client.query(
    "UPDATE mortise.approvals SET status = 'expired' WHERE tenant_id = $1 AND initiator_id = $2 AND system = $3 AND tool = $4 AND args_hash = $5 AND status = 'pending' AND expires_at <= $6",
    key,
  );
  async function find() {
    return (
      await client.query<ApprovalRow>(
        "SELECT * FROM mortise.approvals WHERE tenant_id = $1 AND initiator_id = $2 AND system = $3 AND tool = $4 AND args_hash = $5 AND expires_at > $6 AND consumed_at IS NULL AND args = $7::jsonb AND status IN ('approved', 'denied', 'pending') ORDER BY (status <> 'pending') DESC, created_at DESC, id DESC LIMIT 1",
        [...key, json],
      )
    ).rows[0];
  }
  async function findOrCreate() {
    const found = await find();
    if (found) return found;
    const {
      rows: [created],
    } = await client.query<ApprovalRow>(
      "INSERT INTO mortise.approvals (tenant_id, initiator_id, system, tool, args_hash, created_at, args, expires_at, status) VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,'pending') ON CONFLICT DO NOTHING RETURNING *",
      [...key, json, new Date(g.now.getTime() + g.ttlMs)],
    );
    const row = created ?? (await find());
    if (!row) throw new Error("approval unavailable after conflict");
    return row;
  }
  // A competing retry may consume a denied ticket first. Re-evaluate once, never deny twice.
  for (let attempt = 0; attempt < 2; attempt++) {
    const row = await findOrCreate();
    if (row.status === "pending" || row.status === "approved")
      return { kind: row.status, approval: view(row, g.now) };
    if (
      row.status === "denied" &&
      (await consumeApproval(client, {
        tenantId: g.tenantId,
        id: row.id,
        args: g.args,
        now: g.now,
      }))
    )
      return { kind: "denied", approval: view({ ...row, consumed_at: g.now }, g.now) };
  }
  throw new Error("approval unavailable after consumption race");
}

export async function consumeApproval(
  client: Client,
  o: {
    tenantId: string;
    id: string;
    args: Record<string, unknown>;
    now: Date;
  },
): Promise<boolean> {
  const result = await client.query(
    "UPDATE mortise.approvals SET consumed_at = $3 WHERE tenant_id = $1 AND id = $2 AND status IN ('approved', 'denied') AND consumed_at IS NULL AND expires_at > $3 AND args = $4::jsonb",
    [o.tenantId, o.id, o.now, canonicalJson(o.args)],
  );
  return result.rowCount === 1;
}
