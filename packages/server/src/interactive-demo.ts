import { createHash, randomUUID } from "node:crypto";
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
type Retry =
  | { state: "running" | "failed" | "inconsistent" }
  | { state: "replayed"; traceId: string };
export type DemoResult = (
  | { kind: "unavailable" }
  | { kind: "verified"; row?: RecordValue; events: Summary[] }
) & { exercise?: "locked" | "ready" | "running" | "failed" | "replayed" };

export interface InteractiveDemo {
  eligible(p: Principal): boolean;
  list(p: Principal): Promise<ApprovalView[]>;
  exercise(p: Principal): Promise<ApprovalView | null | undefined>;
  startExercise(p: Principal): Promise<string | undefined>;
  retryExercise(p: Principal, id: string): Promise<void>;
  detail(p: Principal, approval: ApprovalView): Promise<DemoResult | undefined>;
  afterApproval(p: Principal, approval: ApprovalView): Promise<void>;
}

const unavailable = { kind: "unavailable" } as const;

// One snapshot for the approved request, stored record and bounded event set. Do not select
// the business secret, audit payloads or signatures. A changed approval fails closed.
async function readResult(
  pool: Pool,
  a: ApprovalView,
  { args, idempotencyKey }: Sample,
  replayTrace?: string,
): Promise<DemoResult> {
  return withTenantTx(
    pool,
    requester.tenantId,
    async (client) => {
      await client.query("SET LOCAL statement_timeout = '2s'");
      const original = {
        text: `SELECT d.id, d.value, d.owner = a.initiator_id AS owned,
              r.seq::text, r.event->>'ts' AS ts, r.event->>'kind' AS kind,
              r.event->>'decision' AS decision,
              (r.event->>'system' = a.system AND r.event->>'tool' = a.tool
               AND r.event->>'tenant_id' = a.tenant_id AND r.event->>'args_hash' = a.args_hash AND
               CASE WHEN r.event->>'kind' = 'tool_call' THEN r.event->>'user_id' = a.initiator_id
                 AND r.event->>'idempotency_key_hash' = $10
               ELSE r.event->>'initiator_id' = a.initiator_id AND r.event->>'approver_id' = a.approver_id END) AS matches
       FROM mortise.approvals a
       JOIN mortise.audit_records r ON r.tenant_id = a.tenant_id AND r.event->>'approval_id' = a.id::text
       LEFT JOIN demo.records d ON d.tenant_id = a.tenant_id AND d.id = $3
       WHERE a.tenant_id = $1 AND a.id = $2 AND a.initiator_id = $4 AND a.args = $5::jsonb
         AND a.system = 'demo' AND a.tool = 'demo_write' AND a.args_hash = $6
         AND (a.status = $7 OR ($7 = 'expired' AND a.status = 'pending'))
         AND a.approver_id IS NOT DISTINCT FROM $8 AND (a.consumed_at IS NOT NULL) = $9
         AND a.expires_at = $11
         AND ((r.event->>'kind' = 'tool_call' AND r.event->>'decision' IN ('PENDING','ALLOW'))
           OR (r.event->>'kind' = 'approval_decision' AND r.event->>'decision' IN ('approved','denied')))
       ORDER BY r.seq LIMIT 4`,
        values: [
          requester.tenantId,
          a.id,
          args.id,
          requester.userId,
          JSON.stringify(args),
          argsHash(args),
          a.status,
          a.approverId ?? null,
          a.consumedAt !== undefined,
          createHash("sha256").update(idempotencyKey).digest("hex"),
          a.expiresAt,
        ],
      };
      // A replay has no approval id. Include every event with our fresh trace, even a
      // contradictory one, so an extra event cannot silently pass as a unique match.
      const query = replayTrace
        ? {
            text: `SELECT * FROM (
              (${original.text})
              UNION ALL
              SELECT NULL, NULL, NULL, r.seq::text, r.event->>'ts', r.event->>'kind',
                     r.event->>'decision',
                     (r.event->>'kind' = 'tool_call' AND r.event->>'decision' = 'REPLAYED'
                      AND NOT (r.event ? 'approval_id') AND r.event->>'tenant_id' = $1
                      AND r.event->>'user_id' = $4 AND r.event->>'system' = 'demo'
                      AND r.event->>'tool' = 'demo_write' AND r.event->>'args_hash' = $6
                      AND r.event->>'idempotency_key_hash' = $10)
              FROM mortise.audit_records r
              WHERE r.tenant_id = $1 AND r.event->>'trace_id' = $12
            ) timeline ORDER BY timeline.seq::bigint LIMIT 5`,
            values: [...original.values, replayTrace],
          }
        : original;
      const { rows } = await client.query<{
        id: string | null;
        value: string | null;
        owned: boolean | null;
        seq: string;
        ts: string;
        decision: string;
        matches: boolean;
      }>(query);
      const expected = [["PENDING", "发起申请"]];
      if (a.status === "approved") expected.push(["approved", "批准"]);
      if (a.status === "denied") expected.push(["denied", "拒绝"]);
      const written = a.status === "approved" && a.consumedAt !== undefined;
      if (written) expected.push(["ALLOW", "写入成功"]);
      if (replayTrace) {
        if (!written) return unavailable;
        expected.push(["REPLAYED", "重试复用结果"]);
      }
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
  const submit = ({ args, idempotencyKey }: Sample, traceId = randomUUID()) =>
    governance.invoke(connector, requester, {
      tool: "demo_write",
      args: { ...args },
      idempotencyKey,
      traceId,
    });
  const practice: Sample = {
    args: { id: "WO-1003", value: "校准 1 号线温度传感器" },
    idempotencyKey: randomUUID(),
  };
  // A lost reply can hide a committed approval. Only the original invocation's
  // PENDING event can identify it. Matching the work order text alone is unsafe.
  async function recoverPractice(traceId: string) {
    return withTenantTx(
      pool,
      requester.tenantId,
      async (client) => {
        await client.query("SET LOCAL statement_timeout = '2s'");
        const { rows } = await client.query<{ id: string }>(
          `SELECT a.id FROM mortise.audit_records r
           JOIN mortise.approvals a ON a.tenant_id = r.tenant_id AND a.id::text = r.event->>'approval_id'
           WHERE r.tenant_id = $1 AND r.event->>'tenant_id' = $1 AND r.event->>'trace_id' = $2
             AND r.event->>'kind' = 'tool_call' AND r.event->>'decision' = 'PENDING'
             AND a.system = 'demo' AND a.tool = 'demo_write'
             AND r.event->>'system' = a.system AND r.event->>'tool' = a.tool
             AND a.initiator_id = $3 AND r.event->>'user_id' = a.initiator_id
             AND a.args_hash = $4 AND r.event->>'args_hash' = a.args_hash
             AND r.event->>'idempotency_key_hash' = $5 AND a.args = $6::jsonb LIMIT 2`,
          [
            requester.tenantId,
            traceId,
            requester.userId,
            argsHash(practice.args),
            createHash("sha256").update(practice.idempotencyKey).digest("hex"),
            JSON.stringify(practice.args),
          ],
        );
        return rows.length === 1 ? rows[0].id : undefined;
      },
      { readOnly: true },
    );
  }
  async function register(sample: Sample) {
    const traceId = randomUUID();
    const result = await submit(sample, traceId).catch(() => undefined);
    const id =
      result?.kind === "pending"
        ? result.approvalId
        : sample === practice
          ? await recoverPractice(traceId)
          : undefined;
    if (!id || requests.has(id)) throw new Error("demo request not pending");
    requests.set(id, sample);
    return id;
  }
  for (const args of samples) await register({ args, idempotencyKey: randomUUID() });
  const presetIds = [...requests.keys()];
  let started: Promise<string | null> | undefined;
  let retry: Retry | undefined;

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
  async function exercise(p: Principal) {
    if (!eligible(p)) return null;
    if (!started) return;
    const id = await started;
    if (!id) return null;
    const a = await governance.getApproval(p, id, { approversOnly: true }).catch(() => null);
    return a && match(p, a) === practice ? a : null;
  }
  function ready(p: Principal, a: ApprovalView, result: DemoResult) {
    return (
      result.kind === "verified" &&
      result.row !== undefined &&
      a.approverId === p.userId &&
      Date.parse(a.expiresAt) > now().getTime()
    );
  }
  return {
    eligible,
    exercise,
    async startExercise(p) {
      if (!eligible(p)) return;
      // Keep even a failed attempt. A lost reply may already have created the approval.
      started ??= register(practice).catch(() => null);
      return (await exercise(p))?.id;
    },
    async retryExercise(p, id) {
      if (retry || requests.get(id) !== practice) return;
      const a = await exercise(p);
      if (!a) return;
      const result = await readResult(pool, a, practice).catch(() => unavailable);
      // Another POST may have won during either read. Claim the only retry before yielding.
      if (retry || !ready(p, a, result)) return;
      const traceId = randomUUID();
      retry = { state: "running" };
      const reply = await submit(practice, traceId).catch(() => undefined);
      if (reply?.kind !== "replayed") {
        retry = { state: "failed" };
        return;
      }
      const data = reply.data;
      retry =
        data &&
        typeof data === "object" &&
        "id" in data &&
        data.id === practice.args.id &&
        "owner" in data &&
        data.owner === requester.userId &&
        "value" in data &&
        data.value === practice.args.value
          ? { state: "replayed", traceId }
          : { state: "inconsistent" };
    },
    async list(p) {
      const visible: ApprovalView[] = [];
      if (!eligible(p)) return visible;
      for (const id of presetIds) {
        const a = await governance.getApproval(p, id, { approversOnly: true });
        if (a && match(p, a)) visible.push(a);
      }
      return visible;
    },
    async detail(p, a) {
      const sample = match(p, a);
      if (!sample) return;
      if (sample !== practice) return readResult(pool, a, sample).catch(() => unavailable);
      const attempt = retry;
      if (attempt?.state === "inconsistent" || (attempt && a.approverId !== p.userId))
        return { ...unavailable, exercise: "locked" };
      const trace = attempt?.state === "replayed" ? attempt.traceId : undefined;
      const result = await readResult(pool, a, sample, trace).catch(() => unavailable);
      if (result.kind === "unavailable") return { ...result, exercise: "locked" };
      return {
        ...result,
        exercise: attempt?.state ?? (ready(p, a, result) ? "ready" : "locked"),
      };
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
