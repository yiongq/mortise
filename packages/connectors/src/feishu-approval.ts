import { createHash, createHmac } from "node:crypto";

/** One line of the argument summary, already masked, cut and on one line, but not escaped. */
export interface SummaryItem {
  key: string;
  value: string;
}
/** What every approval sync message carries: enough to write the whole Feishu instance. */
export interface SyncInstance {
  approvalId: string;
  system: string;
  tool: string;
  /** Milliseconds since the epoch. */
  createdAt: number;
  expiresAt: number;
  detailUrl: string;
  callbackUrl: string;
  /** False for tools listed in `pageOnly`: no quick approve or reject anywhere in Feishu. */
  quick: boolean;
  summary: SummaryItem[];
  approvers: { feishuUserId: string; taskId: string }[];
}
export type OpenData = SyncInstance;
export type ExpireData = SyncInstance;
export interface NotifyData extends SyncInstance {
  /** The approver this card goes to. */
  to: string;
}
export interface ResultData extends SyncInstance {
  decision: "approved" | "denied";
  decidedAt: number;
  /** The decider's Feishu user id, or null when they are not on the list (decided on the web). */
  decidedBy: string | null;
}

/** The task id of one approver on one approval: the first 32 hex digits of a SHA-256. */
export function feishuTaskId(approvalId: string, feishuUserId: string): string {
  return createHash("sha256")
    .update(`${approvalId}\n${feishuUserId}`, "utf8")
    .digest("hex")
    .slice(0, 32);
}

/** HMAC-SHA256 over tenant, approval, task and user with the key only Mortise holds, base64url. */
export function taskSignature(
  contextKey: string,
  o: { tenantId: string; approvalId: string; taskId: string; feishuUserId: string },
): string {
  return createHmac("sha256", Buffer.from(contextKey, "utf8"))
    .update(`${o.tenantId}\n${o.approvalId}\n${o.taskId}\n${o.feishuUserId}`, "utf8")
    .digest("base64url");
}

/** `v1.<tenant as base64url>.<approval id>.<task id>.<signature>`, what goes into `action_context`. */
export function taskContext(o: {
  tenantId: string;
  approvalId: string;
  taskId: string;
  signature: string;
}): string {
  const tenant = Buffer.from(o.tenantId, "utf8").toString("base64url");
  return `v1.${tenant}.${o.approvalId}.${o.taskId}.${o.signature}`;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const TASK_ID = /^[0-9a-f]{32}$/;
const SIGNATURE = /^[A-Za-z0-9_-]{43}$/;
const BASE64URL = /^[A-Za-z0-9_-]{1,64}$/;

/** The parts of a task context, or undefined when it does not have exactly that shape. */
export function parseTaskContext(
  value: unknown,
): { tenantId: string; approvalId: string; taskId: string; signature: string } | undefined {
  if (typeof value !== "string" || value.length > 200) return undefined;
  const parts = value.split(".");
  if (parts.length !== 5 || parts[0] !== "v1") return undefined;
  const [, tenant, approvalId, taskId, signature] = parts as [
    string,
    string,
    string,
    string,
    string,
  ];
  if (!BASE64URL.test(tenant) || !UUID.test(approvalId) || !TASK_ID.test(taskId)) return undefined;
  if (!SIGNATURE.test(signature)) return undefined;
  const bytes = Buffer.from(tenant, "base64url");
  if (bytes.toString("base64url") !== tenant) return undefined;
  let tenantId: string;
  try {
    tenantId = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return undefined;
  }
  if (tenantId === "" || tenantId.includes("\0")) return undefined;
  return { tenantId, approvalId, taskId, signature };
}
