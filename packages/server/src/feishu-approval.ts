import { timingSafeEqual } from "node:crypto";
import {
  type FeishuCallback,
  feishuTaskId,
  type NotifyData,
  type ResultData,
  type SummaryItem,
  type SyncInstance,
  taskContext,
  taskSignature,
} from "../../connectors/src/feishu-approval.js";
import type { ApprovalDesk, ApprovalView } from "../../core/src/approvals.js";
import type { SystemBinding } from "../../core/src/guard.js";
import type { ApprovalSync, ApprovalSyncMessage } from "../../core/src/types.js";
import type { FeishuApprovalConfig, FeishuApprover } from "./feishu-approval-config.js";

export { taskContext };

/** What a masked value shows in Feishu. */
export const HIDDEN = "已隐藏";
const SUMMARY_ITEMS = 5;
const SUMMARY_CHARS = 100;
/** How long after expiry the expire message waits; matches the worker's check on the DB clock. */
const EXPIRE_GRACE_MS = 60_000;

/**
 * Like the core's `maskFields`, by key name at any depth, but a masked key stays and its value
 * becomes HIDDEN, so the approver sees that something was there.
 */
export function maskKeepingKeys(value: unknown, fields: ReadonlySet<string>): unknown {
  if (Array.isArray(value)) return value.map((item) => maskKeepingKeys(item, fields));
  if (typeof value === "object" && value !== null)
    return Object.fromEntries(
      Object.entries(value).map(([key, nested]) => [
        key,
        fields.has(key) ? HIDDEN : maskKeepingKeys(nested, fields),
      ]),
    );
  return value;
}

function oneLine(text: string): string {
  const flat = text.replace(/\r\n|[\r\n\u2028\u2029]/g, " ");
  const points = [...flat];
  return points.length > SUMMARY_CHARS ? `${points.slice(0, SUMMARY_CHARS - 1).join("")}…` : flat;
}

/**
 * The only summary that goes to Feishu: mask with every role's mask of the system, take the first
 * five top-level keys in key order, one line each, at most 100 code points. Not escaped: each
 * Feishu field escapes in its own way.
 */
export function argumentSummary(
  args: Record<string, unknown>,
  masks: ReadonlySet<string>,
): SummaryItem[] {
  const masked = maskKeepingKeys(args, masks) as Record<string, unknown>;
  return Object.keys(masked)
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    .slice(0, SUMMARY_ITEMS)
    .map((key) => {
      const value = masked[key];
      const text = typeof value === "string" ? value : (JSON.stringify(value) ?? "null");
      return { key: oneLine(key), value: oneLine(text) };
    });
}

/** The detail page of one approval: the base URL without its trailing slashes, then the id. */
export function detailUrl(approvalBaseUrl: string, approvalId: string): string {
  return `${approvalBaseUrl.replace(/\/+$/, "")}/${approvalId}`;
}
/** Where Feishu posts quick approve and reject: the origin of the approval base URL. */
export function callbackUrl(approvalBaseUrl: string): string {
  return `${new URL(approvalBaseUrl).origin}/feishu/approval/callback`;
}

/** What the server tells the core to mirror. Reads configuration and permission tables only. */
export function createApprovalSync(o: {
  config: FeishuApprovalConfig;
  systems: readonly SystemBinding[];
  approvalBaseUrl: string;
}): ApprovalSync {
  const bindings = new Map(o.systems.map((b) => [b.connector.system, b]));
  const pageOnly = new Set(o.config.pageOnly.map((e) => JSON.stringify([e.system, e.tool])));
  const callback = callbackUrl(o.approvalBaseUrl);

  /** Listed people of this tenant whose role in the system approves, minus the initiator. */
  function approversOf(tenantId: string, a: ApprovalView): FeishuApprover[] {
    const binding = bindings.get(a.system);
    if (!binding) return [];
    return o.config.approvers.filter((person) => {
      if (person.tenant !== tenantId || person.principal.userId === a.initiatorId) return false;
      if (!Object.hasOwn(person.roles, a.system)) return false;
      const role = person.roles[a.system]!;
      return Object.hasOwn(binding.rbac.roles, role) && binding.rbac.roles[role]?.approver === true;
    });
  }
  function instance(a: ApprovalView, approvers: FeishuApprover[]): SyncInstance {
    const binding = bindings.get(a.system)!;
    const masks = new Set(Object.values(binding.rbac.roles).flatMap((role) => role.mask));
    return {
      approvalId: a.id,
      system: a.system,
      tool: a.tool,
      createdAt: Date.parse(a.createdAt),
      expiresAt: Date.parse(a.expiresAt),
      detailUrl: detailUrl(o.approvalBaseUrl, a.id),
      callbackUrl: callback,
      quick: !pageOnly.has(JSON.stringify([a.system, a.tool])),
      summary: argumentSummary(a.args, masks),
      approvers: approvers.map((person) => ({
        feishuUserId: person.feishuUserId,
        taskId: feishuTaskId(a.id, person.feishuUserId),
      })),
    };
  }
  return {
    onPending(tenantId, a) {
      const approvers = approversOf(tenantId, a);
      if (approvers.length === 0) return [];
      const data = instance(a, approvers);
      return [
        { operation: "approval_sync.open", key: "open", payload: data, onlyIfUndecided: true },
        ...approvers.map((person): ApprovalSyncMessage => ({
          operation: "approval_sync.notify",
          key: `notify:${person.feishuUserId}`,
          payload: { ...data, to: person.feishuUserId } satisfies NotifyData,
          onlyIfUndecided: true,
        })),
        {
          operation: "approval_sync.expire",
          key: "expire",
          payload: data,
          notBefore: new Date(data.expiresAt + EXPIRE_GRACE_MS),
          onlyIfUndecided: true,
        },
      ];
    },
    onDecided(tenantId, a) {
      const approvers = approversOf(tenantId, a);
      if (approvers.length === 0) return [];
      if (a.status !== "approved" && a.status !== "denied") return [];
      const decider = o.config.approvers.find(
        (person) => person.tenant === tenantId && person.principal.userId === a.approverId,
      );
      const data: ResultData = {
        ...instance(a, approvers),
        decision: a.status,
        decidedAt: Date.parse(a.decidedAt ?? a.createdAt),
        decidedBy: decider?.feishuUserId ?? null,
      };
      return [{ operation: "approval_sync.result", key: "result", payload: data }];
    },
  };
}

/** Every 400 before the task signature checks out says the same, so the list cannot be probed. */
export const CALLBACK_UNUSABLE = "这张单没法在飞书里处理，请到审批页";
export type CallbackReason =
  | "decided"
  | "invalid"
  | "unknown_user"
  | "bad_task"
  | "bad_signature"
  | "page_only"
  | "not_pending"
  | "expired"
  | "refused";
export interface CallbackAnswer {
  status: 200 | 400;
  body: Record<string, unknown>;
  /** A reason word for the log; nothing from the request. */
  reason: CallbackReason;
}

/**
 * One quick approve or reject from Feishu: checked by the bridge (size, decryption, token, shape),
 * then the list, the task id, the task signature and `pageOnly`, and decided only through
 * `ApprovalDesk.decide` as the listed person.
 */
export function createFeishuCallback(o: {
  readCallback(body: Uint8Array): FeishuCallback | { kind: "invalid"; reason: string };
  config: FeishuApprovalConfig;
  contextKey: string;
  approvals: ApprovalDesk;
}): (body: Uint8Array) => Promise<CallbackAnswer> {
  const pageOnly = new Set(o.config.pageOnly.map((e) => JSON.stringify([e.system, e.tool])));
  const no = (reason: CallbackReason, message = CALLBACK_UNUSABLE): CallbackAnswer => ({
    status: 400,
    body: { message, without_prefix: true },
    reason,
  });
  const cannot = "你不能批这张单";
  return async (body) => {
    const callback = o.readCallback(body);
    if (callback.kind !== "action") return no("invalid");
    const person = o.config.approvers.find(
      (p) => p.tenant === callback.tenantId && p.feishuUserId === callback.feishuUserId,
    );
    if (!person) return no("unknown_user");
    if (callback.taskId !== feishuTaskId(callback.approvalId, person.feishuUserId))
      return no("bad_task");
    const expected = Buffer.from(
      taskSignature(o.contextKey, {
        tenantId: person.tenant,
        approvalId: callback.approvalId,
        taskId: callback.taskId,
        feishuUserId: person.feishuUserId,
      }),
    );
    const given = Buffer.from(callback.signature);
    if (given.length !== expected.length || !timingSafeEqual(given, expected))
      return no("bad_signature");
    // From here on the caller holds this task's context, so the specific reason may be told.
    const view = await o.approvals.getApproval(person.principal, callback.approvalId);
    if (!view) return no("refused", cannot);
    if (pageOnly.has(JSON.stringify([view.system, view.tool])))
      return no("page_only", "这张单要在审批页批");
    const result = await o.approvals.decide(person.principal, callback.approvalId, callback.action);
    if (result.kind === "decided") return { status: 200, body: { code: 0 }, reason: "decided" };
    if (result.reason === "not_pending") return no("not_pending", "这张单已经处理过了");
    if (result.reason === "expired") return no("expired", "这张单已经过期了");
    return no("refused", cannot);
  };
}
