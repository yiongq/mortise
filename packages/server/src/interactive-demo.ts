import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { ApprovalDesk, ApprovalView, Connector, Governance, Principal } from "@mortise/core";
import type { Pool } from "pg";
import { argsHash } from "../../core/src/approvals.js";
import { withTenantTx } from "../../core/src/tenant-tx.js";

const requester: Principal = {
  tenantId: "tenant-casdoor-a",
  userId: "interactive-requester",
  role: "requester",
  via: "interactive-demo",
};
const samples = [
  { id: "WO-1001", value: "检查 3 号线真空泵" },
  { id: "WO-1002", value: "更换 2 号线过滤器" },
];
type RecordValue = (typeof samples)[number];
type Sample = { args: RecordValue; idempotencyKey: string };
type Summary = { seq: string; ts: string; action: string };
export type DemoResult =
  | { kind: "unavailable" }
  | { kind: "verified"; row?: RecordValue; events: Summary[] };

export interface InteractiveDemo {
  eligible(p: Principal): boolean;
  list(p: Principal): Promise<ApprovalView[]>;
  detail(p: Principal, approval: ApprovalView): Promise<DemoResult | undefined>;
  afterApproval(p: Principal, approval: ApprovalView): Promise<void>;
}

const unavailable = { kind: "unavailable" } as const;

// One snapshot for the approved request, stored record and bounded event set. Do not select
// the business secret, audit payloads or signatures. A changed approval fails closed.
async function readResult(pool: Pool, a: ApprovalView, args: RecordValue): Promise<DemoResult> {
  return withTenantTx(
    pool,
    requester.tenantId,
    async (client) => {
      await client.query("SET LOCAL statement_timeout = '2s'");
      const { rows } = await client.query<{
        id: string | null;
        value: string | null;
        owned: boolean;
        seq: string;
        ts: string;
        kind: string;
        decision: string;
        matches: boolean;
      }>(
        `SELECT d.id, d.value, d.owner = a.initiator_id AS owned,
              r.seq::text, r.event->>'ts' AS ts, r.event->>'kind' AS kind,
              r.event->>'decision' AS decision,
              (r.event->>'system' = a.system AND r.event->>'tool' = a.tool
               AND r.event->>'args_hash' = a.args_hash AND
               CASE WHEN r.event->>'kind' = 'tool_call' THEN r.event->>'user_id' = a.initiator_id
               ELSE r.event->>'initiator_id' = a.initiator_id AND r.event->>'approver_id' = a.approver_id END) AS matches
       FROM mortise.approvals a
       JOIN mortise.audit_records r ON r.tenant_id = a.tenant_id AND r.event->>'approval_id' = a.id::text
       LEFT JOIN demo.records d ON d.tenant_id = a.tenant_id AND d.id = $3
       WHERE a.tenant_id = $1 AND a.id = $2 AND a.initiator_id = $4 AND a.args = $5::jsonb
         AND a.system = 'demo' AND a.tool = 'demo_write' AND a.args_hash = $6
         AND (a.status = $7 OR ($7 = 'expired' AND a.status = 'pending'))
         AND a.approver_id IS NOT DISTINCT FROM $8 AND (a.consumed_at IS NOT NULL) = $9
         AND ((r.event->>'kind' = 'tool_call' AND r.event->>'decision' IN ('PENDING','ALLOW'))
           OR (r.event->>'kind' = 'approval_decision' AND r.event->>'decision' IN ('approved','denied')))
       ORDER BY r.seq LIMIT 4`,
        [
          requester.tenantId,
          a.id,
          args.id,
          requester.userId,
          JSON.stringify(args),
          argsHash(args),
          a.status,
          a.approverId ?? null,
          a.consumedAt !== undefined,
        ],
      );
      const expected = [["PENDING", "发起申请"]];
      if (a.status === "approved") expected.push(["approved", "批准"]);
      if (a.status === "denied") expected.push(["denied", "拒绝"]);
      const written = a.status === "approved" && a.consumedAt !== undefined;
      if (written) expected.push(["ALLOW", "写入成功"]);
      if (rows.length !== expected.length) return unavailable;
      const events: Summary[] = [];
      for (const [i, r] of rows.entries()) {
        if (
          !r.matches ||
          r.decision !== expected[i][0] ||
          !r.ts ||
          !Number.isFinite(Date.parse(r.ts))
        )
          return unavailable;
        events.push({ seq: r.seq, ts: r.ts, action: expected[i][1] });
      }
      const { id, value, owned } = rows[0];
      if (!written)
        return id === null && a.consumedAt === undefined
          ? { kind: "verified", events }
          : unavailable;
      if (!owned || id !== args.id || value !== args.value) return unavailable;
      return { kind: "verified", row: { id, value }, events };
    },
    { readOnly: true },
  );
}

export async function startInteractiveDemo(o: {
  pool: Pool;
  governance: Governance & ApprovalDesk;
  connector: Connector;
  reviewerId: string;
  now?: () => Date;
}): Promise<InteractiveDemo> {
  const { pool, governance, connector, reviewerId } = o;
  const now = o.now ?? (() => new Date());
  if (connector.system !== "demo" || !reviewerId) throw new Error("invalid demo binding");
  await withTenantTx(
    pool,
    requester.tenantId,
    async (client) => {
      const result = await client.query(
        "SELECT EXISTS (SELECT FROM mortise.approvals) OR EXISTS (SELECT FROM demo.records) AS populated",
      );
      if (result.rows[0].populated) throw new Error("demo requires an empty database");
    },
    { readOnly: true },
  );

  const requests = new Map<string, Sample>();
  const submit = ({ args, idempotencyKey }: Sample) =>
    governance.invoke(connector, requester, {
      tool: "demo_write",
      args: { ...args },
      idempotencyKey,
      traceId: randomUUID(),
    });
  for (const args of samples) {
    const sample = { args, idempotencyKey: randomUUID() };
    const result = await submit(sample);
    if (result.kind !== "pending" || requests.has(result.approvalId))
      throw new Error("demo request not pending");
    requests.set(result.approvalId, sample);
  }

  const eligible = (p: Principal) =>
    p.via === "casdoor-mcp" &&
    p.tenantId === requester.tenantId &&
    p.role === "reviewer" &&
    p.userId === reviewerId;
  function match(p: Principal, a: ApprovalView) {
    if (
      !eligible(p) ||
      a.initiatorId !== requester.userId ||
      a.system !== "demo" ||
      a.tool !== "demo_write"
    )
      return;
    const sample = requests.get(a.id);
    return sample && isDeepStrictEqual(sample.args, a.args) ? sample : undefined;
  }
  return {
    eligible,
    async list(p) {
      const visible: ApprovalView[] = [];
      if (!eligible(p)) return visible;
      for (const id of requests.keys()) {
        const a = await governance.getApproval(p, id, { approversOnly: true });
        if (a && match(p, a)) visible.push(a);
      }
      return visible;
    },
    async detail(p, a) {
      const sample = match(p, a);
      if (!sample) return;
      return readResult(pool, a, sample.args).catch(() => unavailable);
    },
    async afterApproval(p, a) {
      const sample = match(p, a);
      if (
        !sample ||
        a.status !== "approved" ||
        a.approverId !== p.userId ||
        a.consumedAt ||
        Date.parse(a.expiresAt) <= now().getTime()
      )
        return;
      // Only the winning decision reaches here. Even if the reply is lost, the next GET
      // reconciles the stored outcome. Never resubmit from a read or a failed response.
      await submit(sample).catch(() => undefined);
    },
  };
}
