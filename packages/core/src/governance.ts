import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { appendAudit, type AuditSigner } from "./audit-chain.js";
import {
  APPROVAL_SYNC_PREFIX,
  approvalGate,
  consumeApproval,
  createApprovalDesk,
  insertApprovalSync,
  type ApprovalDesk,
  type ApprovalView,
} from "./approvals.js";
import { CallAuditError, callAuditEvent, classifyError, errorMessage } from "./call-audit.js";
import { canonicalJson } from "./canonical-json.js";
import {
  attemptDelivery,
  DEFAULT_RETRY,
  LEASE_MARGIN_MS,
  systemMask,
  type DeliveryMessage,
} from "./delivery.js";
import {
  allowedTools,
  authorizeTool,
  checkPreimage,
  filterResult,
  filterWriteResult,
  indexTools,
  maskFields,
  needsApproval,
  writeApprovalMode,
  type ApprovalPolicy,
  type SystemBinding,
} from "./guard.js";
import {
  claimKey,
  deriveKey,
  IdempotencyConflictError,
  lookupRecord,
  requestDigest,
  storeResult,
  storeWrites,
} from "./idempotency.js";
import { checkInFlightLimits, createInFlightLimiter, type InFlightLimits } from "./in-flight.js";
import { roleHasApprovalRule, roleHasGradedRule, withSystemRole, type RoleRule } from "./rbac.js";
import { withTenantTx } from "./tenant-tx.js";
import { createTx, TxStatementError, verifyConnection } from "./tx.js";
import type {
  ApprovalSync,
  Connector,
  Governance,
  Principal,
  ToolCall,
  ToolResult,
  Tx,
} from "./types.js";

export { IdempotencyConflictError } from "./idempotency.js";
export { loadRbacConfig } from "./rbac.js";
export type { InFlightLimits } from "./in-flight.js";
export interface GovernanceOptions {
  pool: Pool;
  systems: SystemBinding[];
  signer: AuditSigner;
  approvalBaseUrl: string;
  approvalTtlMs?: number;
  idempotencyTtlMs?: number;
  inlineDeliveryTimeoutMs?: number;
  lockTimeoutMs?: number;
  /**
   * Tool calls in flight, global 1..64 (default 6) and per principal 1..global (default 3).
   * Keep global well below the pool size: each call holds up to one connection at a time.
   */
  inFlight?: Partial<InFlightLimits>;
  now?: () => Date;
  /** Mirrors new and decided approvals elsewhere through the outbox; leave out to mirror nothing. */
  approvalSync?: ApprovalSync;
}
type Refusal = Extract<ToolResult, { kind: "refusal" }>;
type Ok = Extract<ToolResult, { kind: "ok" }>;
type Write = NonNullable<Ok["writes"]>[number];
interface QueuedMessage extends DeliveryMessage {
  leaseToken: string;
  leaseUntil: Date;
}
interface CommittedWrite {
  result: Ok;
  messages: QueuedMessage[];
}
interface CallContext {
  connector: Connector;
  principal: Principal;
  call: ToolCall;
  role: RoleRule;
  effect: "read" | "write";
  key?: string;
}
interface WriteContext extends CallContext {
  key: string;
  requestHash: string;
}
// Two-int4 advisory locks occupy a separate key space from bigint migration/anchor locks.
const GRADED_APPROVAL_LOCK_NAMESPACE = 0x42495a01;
type ApprovalGateOutcome =
  | { kind: "execute"; approval?: ApprovalView }
  | { kind: "result"; result: Extract<ToolResult, { kind: "pending" | "refusal" }> };
// Only the core lookup can create this private provenance marker.
class CoreIdempotencyConflict extends Error {
  readonly conflict = new IdempotencyConflictError();
}
class ClaimLost extends Error {}
class ApprovalRetry extends Error {
  constructor(readonly forceRequired: boolean) {
    super("审批需要重判");
  }
}
class OwnershipChanged extends Error {
  constructor(readonly refusal: Refusal) {
    super("归属校验失败");
  }
}

export function createGovernance(o: GovernanceOptions): Governance & ApprovalDesk & ApprovalPolicy {
  const options = {
    ...o,
    approvalTtlMs: o.approvalTtlMs === undefined ? 86_400_000 : o.approvalTtlMs,
    idempotencyTtlMs: o.idempotencyTtlMs === undefined ? 86_400_000 : o.idempotencyTtlMs,
    inlineDeliveryTimeoutMs:
      o.inlineDeliveryTimeoutMs === undefined ? 10_000 : o.inlineDeliveryTimeoutMs,
    lockTimeoutMs: o.lockTimeoutMs === undefined ? 5000 : o.lockTimeoutMs,
    now: o.now ?? (() => new Date()),
  };
  for (const value of [
    options.approvalTtlMs,
    options.idempotencyTtlMs,
    options.inlineDeliveryTimeoutMs,
    options.lockTimeoutMs,
  ]) {
    if (!Number.isSafeInteger(value) || value <= 0)
      throw new TypeError("invalid governance duration");
  }
  if (typeof options.approvalBaseUrl !== "string" || !options.approvalBaseUrl.trim())
    throw new TypeError("invalid approval base URL");
  const inFlight = createInFlightLimiter(checkInFlightLimits(o.inFlight));
  const toolIndex = indexTools(options.systems);
  const effects = new Map(
    options.systems.flatMap(({ connector }) =>
      connector.tools().map((tool) => [tool.name, tool.effect] as const),
    ),
  );
  const bindings = new Map<string, SystemBinding>();
  for (const binding of options.systems) {
    if (bindings.has(binding.connector.system)) throw new TypeError("duplicate connector system");
    bindings.set(binding.connector.system, binding);
  }
  function bindingFor(c: Connector): SystemBinding {
    const binding = bindings.get(c.system);
    if (!binding || binding.connector !== c) throw new TypeError("unregistered connector");
    return binding;
  }
  type AuditContext = Pick<CallContext, "principal" | "call" | "connector"> &
    Partial<Pick<CallContext, "effect" | "key">>;
  type AuditOutcome = Pick<
    Parameters<typeof callAuditEvent>[0],
    "decision" | "reason" | "rule" | "error" | "approvalId"
  >;
  async function auditIn(
    client: Pick<PoolClient, "query">,
    ctx: AuditContext & { now: Date },
    outcome: AuditOutcome,
  ): Promise<void> {
    try {
      await appendAudit(
        client,
        ctx.principal.tenantId,
        options.signer,
        callAuditEvent({
          ...ctx,
          ...outcome,
          system: ctx.connector.system,
        }),
      );
    } catch (error) {
      throw new CallAuditError("audit_failed", error);
    }
  }
  async function audit(ctx: AuditContext, outcome: AuditOutcome): Promise<void> {
    try {
      await withTenantTx(
        options.pool,
        ctx.principal.tenantId,
        (client) => auditIn(client, { ...ctx, now: options.now() }, outcome),
        { lockTimeoutMs: options.lockTimeoutMs },
      );
    } catch (error) {
      if (error instanceof CallAuditError) throw error;
      throw new CallAuditError("audit_failed", error);
    }
  }
  async function failed(ctx: AuditContext, error: unknown): Promise<ToolResult> {
    const classified = classifyError(error);
    // Called only after the original transaction has released its connection.
    try {
      await audit(ctx, { decision: "ERROR", error: classified });
    } catch {
      /* best effort */
    }
    return { kind: "error", message: errorMessage(classified.category), traceId: ctx.call.traceId };
  }
  /**
   * Over the in-flight limit: refused at once, before any transaction, idempotency claim or
   * connector call. Same shape as a lock timeout (nothing ran, the caller may retry); the audit
   * tells the two apart by the reason and the missing SQLSTATE.
   */
  async function busy(ctx: AuditContext): Promise<ToolResult> {
    try {
      await audit(ctx, {
        decision: "ERROR",
        reason: "in_flight_limit",
        error: { category: "lock_timeout" },
      });
    } catch {
      /* best effort, as for every other error */
    }
    return { kind: "error", message: errorMessage("lock_timeout"), traceId: ctx.call.traceId };
  }
  async function denied(ctx: AuditContext, refusal: Refusal): Promise<Refusal> {
    await audit(ctx, { decision: "DENY", reason: refusal.reason, rule: refusal.rule });
    return refusal;
  }
  function callContent(call: ToolCall): string {
    return canonicalJson([call.tool, call.args]);
  }
  function assertCallContent(call: ToolCall, expected: string): void {
    if (callContent(call) !== expected) throw new TxStatementError();
  }
  async function connectorTx<T>(
    ctx: CallContext,
    readOnly: boolean,
    fn: (client: PoolClient, tx: Tx, now: Date, messages: QueuedMessage[]) => Promise<T>,
  ): Promise<T> {
    let handle: ReturnType<typeof createTx> | undefined;
    let active: PoolClient | undefined;
    const onError = () => {
      /* The pending query/commit reports connection loss. */
    };
    try {
      return await withTenantTx(
        options.pool,
        ctx.principal.tenantId,
        async (client) => {
          const expectedCall = callContent(ctx.call);
          const now = options.now();
          active = client;
          client.on("error", onError);
          const messages: QueuedMessage[] = [];
          const leaseToken = readOnly ? undefined : randomUUID();
          let enqueueFailed = false;
          const enqueue = async (m: Parameters<Tx["enqueue"]>[0]) => {
            try {
              if (
                !m ||
                m.system !== ctx.connector.system ||
                !ctx.connector.deliver ||
                typeof m.operation !== "string" ||
                !m.operation.trim() ||
                m.operation.startsWith(APPROVAL_SYNC_PREFIX)
              )
                throw new TxStatementError();
              const payloadJson = canonicalJson(m.payload);
              const payload: unknown = JSON.parse(payloadJson);
              const idempotencyKey = randomUUID();
              const leaseUntil = new Date(
                now.getTime() + options.inlineDeliveryTimeoutMs + LEASE_MARGIN_MS,
              );
              const {
                rows: [row],
              } = await client.query<{ id: string }>(
                `INSERT INTO mortise.outbox
                 (tenant_id, system, operation, payload, idempotency_key, status, attempts,
                  next_at, lease_token, lease_until, created_at)
                 VALUES ($1,$2,$3,$4::jsonb,$5,'pending',1,$6,$7,$8,$6) RETURNING id`,
                [
                  ctx.principal.tenantId,
                  m.system,
                  m.operation,
                  payloadJson,
                  idempotencyKey,
                  now,
                  leaseToken,
                  leaseUntil,
                ],
              );
              if (!row) throw new TxStatementError();
              messages.push({
                tenantId: ctx.principal.tenantId,
                id: row.id,
                system: m.system,
                operation: m.operation,
                payload,
                idempotencyKey,
                leaseToken: leaseToken!,
                leaseUntil,
              });
              return { outboxId: row.id };
            } catch {
              enqueueFailed = true;
              throw new TxStatementError();
            }
          };
          handle = createTx(client, {
            tenantId: ctx.principal.tenantId,
            readOnly,
            ...(readOnly ? {} : { enqueue }),
          });
          const result = await fn(client, handle.tx, now, messages);
          assertCallContent(ctx.call, expectedCall);
          if (enqueueFailed || handle.violations() !== 0) throw new TxStatementError();
          await verifyConnection(client, ctx.principal.tenantId);
          return result;
        },
        { readOnly, lockTimeoutMs: options.lockTimeoutMs },
      );
    } finally {
      handle?.close();
      active?.removeListener("error", onError);
    }
  }
  async function invokeRead(ctx: CallContext): Promise<ToolResult> {
    const data = await connectorTx(
      ctx,
      true,
      async (_client, tx) => (await ctx.connector.execute(ctx.call, ctx.principal, tx)).data,
    );
    const result = filterResult(data, ctx.role, ctx.principal, false);
    if (result.kind === "refusal") return denied(ctx, result);
    await audit(ctx, { decision: "ALLOW" });
    return result;
  }
  async function lookupWrite(ctx: WriteContext): Promise<ToolResult | undefined> {
    const record = await withTenantTx(
      options.pool,
      ctx.principal.tenantId,
      async (client) => {
        const now = options.now();
        const found = await lookupRecord(client, {
          tenantId: ctx.principal.tenantId,
          callerId: ctx.principal.userId,
          key: ctx.key,
          notBefore: new Date(now.getTime() - options.idempotencyTtlMs),
        });
        // The worker settles a queued delivery on the outbox row only; read it here, store nothing.
        const queued = found?.writes?.filter((write) => write.status === "queued") ?? [];
        if (!found?.writes || !queued.length) return found;
        const { rows } = await client.query<{
          id: string;
          status: "pending" | "delivered" | "failed";
          response: unknown;
        }>(
          `SELECT o.id, o.status,
             (SELECT a.response FROM mortise.outbox_attempts a
              WHERE a.tenant_id = o.tenant_id AND a.outbox_id = o.id
                AND a.phase = 'result' AND a.outcome = 'delivered'
              ORDER BY a.attempt DESC LIMIT 1) AS response
           FROM mortise.outbox o WHERE o.tenant_id = $1 AND o.id = ANY($2::uuid[])`,
          [ctx.principal.tenantId, queued.map((write) => write.outboxId)],
        );
        const current = new Map(rows.map((row) => [row.id, row]));
        return {
          ...found,
          writes: found.writes.map((write) => {
            const row = write.status === "queued" ? current.get(write.outboxId) : undefined;
            if (!row || row.status === "pending") return write;
            return {
              outboxId: write.outboxId,
              system: write.system,
              status: row.status,
              ...(row.status === "delivered" && row.response !== null
                ? { response: row.response }
                : {}),
            };
          }),
        };
      },
      { readOnly: true, lockTimeoutMs: options.lockTimeoutMs },
    );
    if (!record) return undefined;
    if (record.requestHash !== ctx.requestHash) {
      await audit(ctx, { decision: "CONFLICT", reason: "idempotency_conflict" });
      throw new CoreIdempotencyConflict();
    }
    await audit(ctx, { decision: "REPLAYED" });
    return {
      kind: "replayed",
      data: maskFields(record.result, ctx.role.mask),
      firstSeenAt: record.createdAt.toISOString(),
      ...(record.writes?.length
        ? {
            writes: record.writes.map((write) => ({
              ...write,
              ...(write.response === undefined
                ? {}
                : {
                    response: maskFields(
                      write.response,
                      systemMask(bindingFor(ctx.connector).rbac),
                    ),
                  }),
            })),
          }
        : {}),
    };
  }
  function checksOwnership(ctx: CallContext): boolean {
    return !!ctx.connector.preimage;
  }
  async function preflightWrite(ctx: WriteContext): Promise<Refusal | undefined> {
    if (!checksOwnership(ctx)) return undefined;
    const checked = await connectorTx(ctx, true, async (_client, tx) =>
      checkPreimage(
        await ctx.connector.preimage!(ctx.call, ctx.principal, tx),
        ctx.role,
        ctx.principal,
      ),
    );
    if (checked.kind === "refusal") return denied(ctx, checked);
    return undefined;
  }
  async function gateWrite(ctx: WriteContext, forceRequired = false): Promise<ApprovalGateOutcome> {
    if (!forceRequired) {
      if (!roleHasApprovalRule(ctx.role, ctx.call.tool)) return { kind: "execute" };
      const signals = ctx.connector.approvalSignals
        ? await connectorTx(ctx, true, async (_client, tx) =>
            ctx.connector.approvalSignals!(ctx.call, ctx.principal, tx),
          )
        : {};
      if (!needsApproval(ctx.role, ctx.call, signals)) return { kind: "execute" };
    }
    return withTenantTx(
      options.pool,
      ctx.principal.tenantId,
      async (client) => {
        const now = options.now();
        const gate = await approvalGate(client, {
          tenantId: ctx.principal.tenantId,
          system: ctx.connector.system,
          tool: ctx.call.tool,
          args: ctx.call.args,
          initiatorId: ctx.principal.userId,
          ttlMs: options.approvalTtlMs,
          now,
        });
        if (gate.kind === "approved") return { kind: "execute", approval: gate.approval };
        const id = gate.approval.id;
        if (gate.kind === "pending") {
          if (options.approvalSync)
            await insertApprovalSync(
              client,
              ctx.principal.tenantId,
              gate.approval,
              options.approvalSync.onPending(ctx.principal.tenantId, gate.approval),
              now,
            );
          await auditIn(
            client,
            { ...ctx, now },
            {
              decision: "PENDING",
              reason: "approval_required",
              approvalId: id,
            },
          );
          return {
            kind: "result",
            result: {
              kind: "pending",
              reason: "approval_required",
              approvalId: id,
              approvalUrl: `${options.approvalBaseUrl}/${id}`,
              expiresAt: gate.approval.expiresAt,
            },
          };
        }
        const refusal: Refusal = {
          kind: "refusal",
          reason: "approval_denied",
          rule: `approval:${id}`,
        };
        await auditIn(
          client,
          { ...ctx, now },
          {
            decision: "DENY",
            reason: refusal.reason,
            rule: refusal.rule,
            approvalId: id,
          },
        );
        return { kind: "result", result: refusal };
      },
      { lockTimeoutMs: options.lockTimeoutMs },
    );
  }
  async function executeWriteTransaction(
    ctx: WriteContext,
    approval?: ApprovalView,
  ): Promise<CommittedWrite> {
    return connectorTx(ctx, false, async (client, tx, now, messages) => {
      if (
        !(await claimKey(client, {
          tenantId: ctx.principal.tenantId,
          callerId: ctx.principal.userId,
          key: ctx.key,
          tool: ctx.call.tool,
          requestHash: ctx.requestHash,
          now,
          notBefore: new Date(now.getTime() - options.idempotencyTtlMs),
        }))
      )
        throw new ClaimLost();
      if (roleHasGradedRule(ctx.role, ctx.call.tool)) {
        await client.query("SELECT pg_advisory_xact_lock($1::integer, hashtext($2))", [
          GRADED_APPROVAL_LOCK_NAMESPACE,
          canonicalJson([ctx.principal.tenantId, ctx.principal.userId, ctx.call.tool]),
        ]);
        const signals = ctx.connector.approvalSignals
          ? await ctx.connector.approvalSignals(ctx.call, ctx.principal, tx)
          : {};
        if (needsApproval(ctx.role, ctx.call, signals) && !approval) throw new ApprovalRetry(true);
      }
      const expectedCall = callContent(ctx.call);
      if (
        approval &&
        !(await consumeApproval(client, {
          tenantId: ctx.principal.tenantId,
          id: approval.id,
          args: ctx.call.args,
          now: options.now(),
        }))
      )
        throw new ApprovalRetry(false);
      // Consumption still retries on a changed approval before this point. From here on,
      // both the consumed arguments and the claimed request digest must stay bound to execution.
      if (requestDigest(ctx.call.tool, ctx.call.args) !== ctx.requestHash)
        throw new TxStatementError();
      assertCallContent(ctx.call, expectedCall);
      let ownershipPreVerified = false;
      if (checksOwnership(ctx)) {
        const preimage = await ctx.connector.preimage!(ctx.call, ctx.principal, tx);
        assertCallContent(ctx.call, expectedCall);
        const checked = checkPreimage(preimage, ctx.role, ctx.principal);
        if (checked.kind === "refusal") throw new OwnershipChanged(checked);
        ownershipPreVerified = checked.ownershipPreVerified;
      }
      assertCallContent(ctx.call, expectedCall);
      const executed = await ctx.connector.execute(ctx.call, ctx.principal, tx);
      assertCallContent(ctx.call, expectedCall);
      const data = executed.data === undefined ? null : executed.data;
      canonicalJson(data);
      const result = filterWriteResult(data, ctx.role, ctx.principal, ownershipPreVerified);
      if (result.kind === "refusal") throw new OwnershipChanged(result);
      await storeResult(client, {
        tenantId: ctx.principal.tenantId,
        callerId: ctx.principal.userId,
        key: ctx.key,
        result: result.data,
      });
      if (messages.length)
        await storeWrites(client, {
          tenantId: ctx.principal.tenantId,
          callerId: ctx.principal.userId,
          key: ctx.key,
          writes: messages.map((m) => ({ outboxId: m.id, system: m.system, status: "queued" })),
        });
      await auditIn(client, { ...ctx, now }, { decision: "ALLOW", approvalId: approval?.id });
      // connectorTx checks violations and connection identity after this callback.
      return { result, messages };
    });
  }
  async function afterWriteCommit(ctx: WriteContext, committed: CommittedWrite): Promise<Ok> {
    const { result, messages } = committed;
    if (!messages.length)
      return { kind: "ok", data: result.data, maskedFields: result.maskedFields };
    const queuedWrites: Write[] = messages.map((m) => ({
      outboxId: m.id,
      system: m.system,
      status: "queued",
    }));
    const writes = [...queuedWrites];
    let persisted = false;
    try {
      const start = options.now();
      const deadline = new Date(
        Math.min(
          start.getTime() + options.inlineDeliveryTimeoutMs,
          ...messages.map((m) => m.leaseUntil.getTime() - 1),
        ),
      );
      const binding = bindingFor(ctx.connector);
      for (const [i, message] of messages.entries()) {
        if (options.now().getTime() >= deadline.getTime()) break;
        try {
          const outcome = await attemptDelivery({
            pool: options.pool,
            role: "mortise_app",
            binding,
            signer: options.signer,
            message,
            attempt: 1,
            leaseToken: message.leaseToken,
            via: "inline",
            deadline,
            retry: DEFAULT_RETRY,
            now: options.now,
          });
          if (outcome.kind === "delivered")
            writes[i] = {
              outboxId: message.id,
              system: message.system,
              status: "delivered",
              ...(outcome.response === null
                ? {}
                : { response: maskFields(outcome.response, systemMask(binding.rbac)) }),
            };
          else if (outcome.kind === "failed")
            writes[i] = { outboxId: message.id, system: message.system, status: "failed" };
        } catch {
          // The business transaction committed; an uncertain delivery stays queued.
        }
      }
      if (writes.some((write) => write.status !== "queued")) {
        persisted = await withTenantTx(
          options.pool,
          ctx.principal.tenantId,
          async (client) => {
            // An expired key may have been reclaimed while this delivery was in flight.
            const {
              rows: [current],
            } = await client.query<{ writes: Write[] | null }>(
              `SELECT writes FROM mortise.idempotency_records
               WHERE tenant_id = $1 AND caller_id = $2 AND key = $3 FOR UPDATE`,
              [ctx.principal.tenantId, ctx.principal.userId, ctx.key],
            );
            if (
              !current?.writes ||
              current.writes.length !== messages.length ||
              !current.writes.every((write, i) => write.outboxId === messages[i]!.id)
            ) {
              await verifyConnection(client, ctx.principal.tenantId);
              return false;
            }
            await storeWrites(client, {
              tenantId: ctx.principal.tenantId,
              callerId: ctx.principal.userId,
              key: ctx.key,
              writes,
            });
            await verifyConnection(client, ctx.principal.tenantId);
            return true;
          },
          { lockTimeoutMs: options.lockTimeoutMs },
        );
      }
    } catch {
      // Post-commit clock, delivery and persistence failures cannot undo a successful call.
    }
    return {
      kind: "ok",
      data: result.data,
      maskedFields: result.maskedFields,
      writes: persisted ? writes : queuedWrites,
    };
  }
  async function invokeWrite(ctx: WriteContext): Promise<ToolResult> {
    let claimRetries = 0;
    let approvalRetries = 0;
    let recheckKey = true;
    let forceRequired = false;
    for (;;) {
      if (recheckKey) {
        const replay = await lookupWrite(ctx);
        if (replay) return replay;
        const refusal = await preflightWrite(ctx);
        if (refusal) return refusal;
        recheckKey = false;
      }
      const gate = await gateWrite(ctx, forceRequired);
      forceRequired = false;
      if (gate.kind === "result") return gate.result;
      try {
        const result = await executeWriteTransaction(ctx, gate.approval);
        return afterWriteCommit(ctx, result);
      } catch (error) {
        if (error instanceof ClaimLost && claimRetries++ === 0) {
          recheckKey = true;
          continue;
        }
        if (error instanceof ApprovalRetry && approvalRetries++ === 0) {
          forceRequired = error.forceRequired;
          continue;
        }
        if (error instanceof OwnershipChanged) return denied(ctx, error.refusal);
        throw error;
      }
    }
  }
  return {
    ...createApprovalDesk({
      pool: options.pool,
      systems: options.systems,
      signer: options.signer,
      now: options.now,
      lockTimeoutMs: options.lockTimeoutMs,
      ...(options.approvalSync ? { approvalSync: options.approvalSync } : {}),
    }),
    allowedTools(c, p) {
      const binding = bindings.get(c.system);
      return binding ? allowedTools(binding, p) : [];
    },
    approvalMode(c, p, tool) {
      const binding = bindings.get(c.system);
      if (!binding?.connector.tools().some((t) => t.name === tool && t.effect === "write"))
        return undefined;
      return writeApprovalMode(binding, p, tool);
    },
    async invoke(c, p, call) {
      const binding = bindingFor(c);
      if (
        [p.tenantId, p.userId, p.role].some(
          (value) => typeof value !== "string" || value.trim() === "",
        )
      )
        throw new TypeError("invalid principal");
      canonicalJson(call.args);
      const effect = toolIndex.get(call.tool) === binding ? effects.get(call.tool) : undefined;
      const key =
        effect === "write"
          ? typeof call.idempotencyKey === "string" && call.idempotencyKey.length > 0
            ? call.idempotencyKey
            : deriveKey(p.tenantId, p.userId, call.tool, call.args)
          : undefined;
      const base: AuditContext = {
        effect,
        key,
        connector: c,
        principal: withSystemRole(p, c.system),
        call: { ...call, args: JSON.parse(canonicalJson(call.args)) },
      };
      // Before any database work: a denial or an error audit also takes a connection.
      const release = inFlight.tryAcquire(canonicalJson([p.tenantId, p.userId]));
      if (!release) return busy(base);
      try {
        const authorized = authorizeTool(binding, p, call.tool);
        if (authorized.kind === "refusal") return await denied(base, authorized);
        const tool = c.tools().find((tool) => tool.name === call.tool);
        if (!tool) throw new CallAuditError("unknown_tool");
        const ctx: CallContext = {
          ...base,
          call,
          principal: authorized.principal,
          role: authorized.role,
          effect: tool.effect,
        };
        base.effect = tool.effect;
        if (tool.effect === "read") return await invokeRead(ctx);
        const key =
          typeof call.idempotencyKey === "string" && call.idempotencyKey.length > 0
            ? call.idempotencyKey
            : deriveKey(p.tenantId, p.userId, call.tool, call.args);
        base.key = key;
        return await invokeWrite({
          ...ctx,
          key,
          requestHash: requestDigest(call.tool, call.args),
        });
      } catch (error) {
        if (error instanceof CoreIdempotencyConflict) throw error.conflict;
        return await failed(base, error);
      } finally {
        release();
      }
    },
  };
}
