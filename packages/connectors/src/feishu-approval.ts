import { createDecipheriv, createHash, createHmac, timingSafeEqual } from "node:crypto";
import type { OperationDeliver } from "../../core/src/outbox.js";
import type { DeliveryOutcome, OutboxDelivery } from "../../core/src/types.js";
import {
  createFeishuTransport,
  failureOf,
  FeishuError,
  MAX_TIMER_MS,
  type Reason,
  type Reply,
  undelivered,
} from "./feishu.js";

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

const OPEN_API = "https://open.feishu.cn/open-apis";
const DEFINITION_URL = `${OPEN_API}/approval/v4/external_approvals`;
const INSTANCE_URL = `${OPEN_API}/approval/v4/external_instances`;
const MESSAGE_URL = `${OPEN_API}/approval/v1/message/send`;
/** Feishu matches a definition by this code given in the request, and updates it when found. */
export const DEFINITION_CODE = "mortise_write_approval";
const REQUEST_LIMIT_MS = 10_000;
const MAX_CALLBACK_BYTES = 64 * 1024;
const INITIATOR = "AI 技能（经 Mortise）";
const NONE = "（无）";

export type FeishuCallback = {
  kind: "action";
  action: "approved" | "denied";
  feishuUserId: string;
  tenantId: string;
  approvalId: string;
  taskId: string;
  signature: string;
};

/** Markdown symbols are escaped and `://` broken, so bot card summaries stay plain text (P4). */
export function markdownText(text: string): string {
  return text.replace(/[\\*_[\]()#>~|`]/g, (c) => `\\${c}`).replaceAll("://", "：//");
}
/** Beijing time, `YYYY-MM-DD HH:mm`, seconds dropped. */
export function beijingMinute(ms: number): string {
  return new Date(ms + 8 * 3_600_000).toISOString().slice(0, 16).replace("T", " ");
}
const title = (d: SyncInstance) => `${d.system} · ${d.tool}`;

function plainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
const isText = (v: unknown): v is string => typeof v === "string" && v !== "";
const isTime = (v: unknown): v is number =>
  typeof v === "number" && Number.isSafeInteger(v) && v > 0;

/** The payload read back from the outbox, checked field by field; undefined when it is not one. */
function instanceOf(value: unknown): SyncInstance | undefined {
  if (!plainObject(value)) return undefined;
  const v = value;
  if (
    !isText(v.approvalId) ||
    !isText(v.system) ||
    !isText(v.tool) ||
    !isTime(v.createdAt) ||
    !isTime(v.expiresAt) ||
    !isText(v.detailUrl) ||
    !isText(v.callbackUrl) ||
    typeof v.quick !== "boolean" ||
    !Array.isArray(v.summary) ||
    !v.summary.every(
      (i) => plainObject(i) && typeof i.key === "string" && typeof i.value === "string",
    ) ||
    !Array.isArray(v.approvers) ||
    v.approvers.length === 0 ||
    v.approvers.length > 300 ||
    !v.approvers.every((a) => plainObject(a) && isText(a.feishuUserId) && isText(a.taskId))
  )
    return undefined;
  for (const url of [v.detailUrl, v.callbackUrl]) if (!/^https?:\/\//.test(url)) return undefined;
  return value as unknown as SyncInstance;
}

/**
 * Everything Mortise says to Feishu's approval center, and the one door back in. Builds nothing
 * and sends nothing until called; reads its secrets from `env` when a call needs them.
 */
export function createFeishuApprovalBridge(options: {
  appId: string;
  approvalCode?: string;
  /** Reads FEISHU_APP_SECRET, FEISHU_APPROVAL_CALLBACK_TOKEN, FEISHU_APPROVAL_CALLBACK_KEY, FEISHU_APPROVAL_CONTEXT_KEY. */
  env: NodeJS.ProcessEnv;
  fetch?: typeof fetch;
  now?: () => number;
}): {
  operations: Record<`approval_sync.${"open" | "notify" | "result" | "expire"}`, OperationDeliver>;
  setup(callbackUrl: string): Promise<{ approvalCode: string }>;
  readCallback(body: Uint8Array): FeishuCallback | { kind: "invalid"; reason: string };
} {
  const env = options.env;
  const { call } = createFeishuTransport({
    appId: options.appId,
    secret: env.FEISHU_APP_SECRET,
    ...(options.fetch ? { fetch: options.fetch } : {}),
    ...(options.now ? { now: options.now } : {}),
  });

  /** One request within the deadline, the worker's abort and 10 seconds, whichever ends first. */
  async function send(
    url: string,
    body: unknown,
    limits: { deadline: Date; signal: AbortSignal },
  ): Promise<Reply> {
    const controller = new AbortController();
    const stop = (): void => controller.abort();
    if (limits.signal.aborted) stop();
    else limits.signal.addEventListener("abort", stop, { once: true });
    const timer = setTimeout(
      stop,
      Math.min(Math.max(limits.deadline.getTime() - Date.now(), 0), REQUEST_LIMIT_MS, MAX_TIMER_MS),
    );
    try {
      return await call(url, JSON.stringify(body), controller.signal);
    } finally {
      clearTimeout(timer);
      limits.signal.removeEventListener("abort", stop);
    }
  }
  /** Delivered with exactly `success`; otherwise the connector's reason words and nothing Feishu wrote. */
  async function outcome(
    run: () => Promise<Reply>,
    success: (reply: Reply) => Record<string, unknown>,
  ): Promise<DeliveryOutcome> {
    try {
      const reply = await run();
      const failed = failureOf(reply);
      if (failed) return undelivered(failed, reply.code, reply.logId);
      return { kind: "delivered", response: success(reply) };
    } catch (error) {
      if (error instanceof FeishuError) return undelivered(error.reason);
      throw error;
    }
  }
  const invalid = (reason: Reason = "feishu_invalid_input"): Promise<DeliveryOutcome> =>
    Promise.resolve(undelivered(reason));

  function contextOf(m: OutboxDelivery, d: SyncInstance, feishuUserId: string, taskId: string) {
    const key = env.FEISHU_APPROVAL_CONTEXT_KEY;
    if (!key) throw new FeishuError("feishu_auth_failed");
    const parts = { tenantId: m.tenantId, approvalId: d.approvalId, taskId };
    return taskContext({ ...parts, signature: taskSignature(key, { ...parts, feishuUserId }) });
  }

  type TaskStatus = "PENDING" | "APPROVED" | "REJECTED" | "DONE";
  function instanceBody(
    m: OutboxDelivery,
    d: SyncInstance,
    state: {
      status: "PENDING" | "APPROVED" | "REJECTED" | "TERMINATED";
      at: number;
      task(feishuUserId: string): TaskStatus;
    },
  ) {
    const links = { pc_link: d.detailUrl, mobile_link: d.detailUrl };
    const args = d.summary.map((i) => `${i.key}：${i.value}`).join("；") || NONE;
    const open = state.status === "PENDING";
    return {
      approval_code: options.approvalCode,
      instance_id: d.approvalId,
      status: state.status,
      links,
      title: "@i18n@title",
      form: [
        { name: "@i18n@f_expires", value: "@i18n@v_expires" },
        { name: "@i18n@f_args", value: "@i18n@v_args" },
      ],
      user_name: "@i18n@initiator",
      start_time: String(d.createdAt),
      end_time: open ? "0" : String(state.at),
      update_time: String(state.at),
      display_method: "SIDEBAR",
      update_mode: "UPDATE",
      task_list: d.approvers.map((a) => {
        const status = state.task(a.feishuUserId);
        return {
          task_id: a.taskId,
          user_id: a.feishuUserId,
          title: "@i18n@title",
          links,
          status,
          create_time: String(d.createdAt),
          end_time: status === "PENDING" ? "0" : String(state.at),
          update_time: String(state.at),
          display_method: "SIDEBAR",
          ...(open && d.quick
            ? {
                action_configs: [
                  { action_type: "APPROVE", is_need_reason: false },
                  { action_type: "REJECT", is_need_reason: false },
                ],
                action_context: contextOf(m, d, a.feishuUserId, a.taskId),
              }
            : {}),
        };
      }),
      i18n_resources: [
        {
          locale: "zh-CN",
          is_default: true,
          texts: [
            { key: "@i18n@title", value: title(d) },
            { key: "@i18n@f_expires", value: "过期时间" },
            { key: "@i18n@v_expires", value: beijingMinute(d.expiresAt) },
            { key: "@i18n@f_args", value: "参数" },
            { key: "@i18n@v_args", value: args },
            { key: "@i18n@initiator", value: INITIATOR },
          ],
        },
      ],
    };
  }
  function syncInstance(
    m: OutboxDelivery,
    limits: { deadline: Date; signal: AbortSignal },
    state: (d: SyncInstance) => Parameters<typeof instanceBody>[2],
    extra?: (payload: Record<string, unknown>) => boolean,
  ): Promise<DeliveryOutcome> {
    const d = instanceOf(m.payload);
    if (!d || (extra && !extra(m.payload as Record<string, unknown>))) return invalid();
    if (!options.approvalCode) return invalid();
    let body: ReturnType<typeof instanceBody>;
    try {
      body = instanceBody(m, d, state(d));
    } catch (error) {
      if (error instanceof FeishuError) return invalid(error.reason);
      throw error;
    }
    return outcome(
      () => send(INSTANCE_URL, body, limits),
      () => ({}),
    );
  }

  const operations = {
    "approval_sync.open": (m, limits) =>
      syncInstance(m, limits, (d) => ({
        status: "PENDING",
        at: d.createdAt,
        task: () => "PENDING",
      })),
    "approval_sync.result": (m, limits) =>
      syncInstance(
        m,
        limits,
        (d) => {
          const r = d as ResultData;
          const status = r.decision === "approved" ? "APPROVED" : "REJECTED";
          return {
            status,
            // Later than the creation, so a late `open` retry never overwrites it (P2).
            at: Math.max(r.decidedAt, d.createdAt + 1),
            task: (id) => (id === r.decidedBy ? status : "DONE"),
          };
        },
        (p) =>
          (p.decision === "approved" || p.decision === "denied") &&
          isTime(p.decidedAt) &&
          (p.decidedBy === null || isText(p.decidedBy)),
      ),
    "approval_sync.expire": (m, limits) =>
      syncInstance(m, limits, (d) => ({
        status: "TERMINATED",
        at: d.expiresAt,
        task: () => "DONE",
      })),
    async "approval_sync.notify"(m, limits) {
      const d = instanceOf(m.payload);
      const to = plainObject(m.payload) ? m.payload.to : undefined;
      const approver = d?.approvers.find((a) => a.feishuUserId === to);
      if (!d || !approver) return invalid();
      const token = env.FEISHU_APPROVAL_CALLBACK_TOKEN;
      const key = env.FEISHU_APPROVAL_CALLBACK_KEY;
      let quick: Record<string, unknown> = {};
      if (d.quick) {
        if (!token || !key) return invalid("feishu_auth_failed");
        let context: string;
        try {
          context = contextOf(m, d, approver.feishuUserId, approver.taskId);
        } catch (error) {
          if (error instanceof FeishuError) return invalid(error.reason);
          throw error;
        }
        quick = {
          action_configs: [
            { action_type: "APPROVE", is_need_reason: false, next_status: "APPROVED" },
            { action_type: "REJECT", is_need_reason: false, next_status: "REJECTED" },
          ],
          action_callback: {
            action_callback_url: d.callbackUrl,
            action_callback_token: token,
            action_callback_key: key,
            action_context: context,
          },
        };
      }
      const items = d.summary.length > 0 ? d.summary : [{ key: "参数", value: NONE }];
      const texts: Record<string, string> = {
        "@i18n@name": title(d),
        "@i18n@note": `过期时间 ${beijingMinute(d.expiresAt)}`,
      };
      items.forEach((item, i) => {
        texts[`@i18n@s${i}`] = `${markdownText(item.key)}：${markdownText(item.value)}`;
      });
      const body = {
        template_id: "1028",
        user_id: approver.feishuUserId,
        // Feishu drops a second message with the same uuid whoever it is for, so it is per approver.
        uuid: createHash("sha256").update(m.idempotencyKey, "utf8").digest("hex").slice(0, 32),
        approval_name: "@i18n@name",
        content: { summaries: items.map((_, i) => ({ summary: `@i18n@s${i}` })) },
        note: "@i18n@note",
        actions: [
          {
            action_name: "DETAIL",
            url: d.detailUrl,
            android_url: d.detailUrl,
            ios_url: d.detailUrl,
            pc_url: d.detailUrl,
          },
        ],
        ...quick,
        i18n_resources: [{ locale: "zh-CN", is_default: true, texts }],
      };
      return outcome(
        () => send(MESSAGE_URL, body, limits),
        (reply) => {
          const id = plainObject(reply.data) ? reply.data.message_id : undefined;
          return typeof id === "string" ? { message_id: id } : {};
        },
      );
    },
  } satisfies Record<string, OperationDeliver>;

  async function setup(callbackUrl: string): Promise<{ approvalCode: string }> {
    const token = env.FEISHU_APPROVAL_CALLBACK_TOKEN;
    const key = env.FEISHU_APPROVAL_CALLBACK_KEY;
    if (!token || !key) throw new FeishuError("feishu_auth_failed");
    const home = `${new URL(callbackUrl).origin}/approvals`;
    const body = {
      approval_name: "@i18n@name",
      approval_code: DEFINITION_CODE,
      group_code: "mortise",
      group_name: "@i18n@group",
      description: "@i18n@desc",
      external: {
        biz_name: "@i18n@biz",
        biz_type: "mortise",
        create_link_pc: home,
        create_link_mobile: home,
        support_pc: true,
        support_mobile: true,
        support_batch_read: false,
        enable_mark_readed: false,
        enable_quick_operate: true,
        action_callback_url: callbackUrl,
        action_callback_token: token,
        action_callback_key: key,
        allow_batch_operate: false,
      },
      viewers: [{ viewer_type: "NONE" }],
      i18n_resources: [
        {
          locale: "zh-CN",
          is_default: true,
          texts: [
            { key: "@i18n@name", value: "Mortise 写操作审批" },
            { key: "@i18n@group", value: "Mortise" },
            { key: "@i18n@desc", value: "AI 技能经 Mortise 发起的写操作" },
            { key: "@i18n@biz", value: "Mortise" },
          ],
        },
      ],
    };
    const controller = new AbortController();
    const reply = await send(DEFINITION_URL, body, {
      deadline: new Date(Date.now() + REQUEST_LIMIT_MS),
      signal: controller.signal,
    }).catch((error: unknown) => {
      throw error instanceof FeishuError ? error : new FeishuError("feishu_unreachable");
    });
    const failed = failureOf(reply);
    if (failed) throw new FeishuError(failed, reply.code);
    const code = plainObject(reply.data) ? reply.data.approval_code : undefined;
    if (typeof code !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(code))
      throw new FeishuError("feishu_bad_value");
    return { approvalCode: code };
  }

  const digest = (text: string) => createHash("sha256").update(text, "utf8").digest();
  function readCallback(body: Uint8Array): FeishuCallback | { kind: "invalid"; reason: string } {
    const no = (reason: string) => ({ kind: "invalid" as const, reason });
    if (body.byteLength > MAX_CALLBACK_BYTES) return no("too_large");
    const token = env.FEISHU_APPROVAL_CALLBACK_TOKEN;
    const key = env.FEISHU_APPROVAL_CALLBACK_KEY;
    if (!token || !key) return no("not_configured");
    let outer: unknown;
    try {
      outer = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body));
    } catch {
      return no("invalid_json");
    }
    if (!plainObject(outer) || typeof outer.encrypt !== "string") return no("not_encrypted");
    let inner: unknown;
    try {
      const sealed = Buffer.from(outer.encrypt, "base64");
      if (sealed.length < 32 || sealed.length % 16 !== 0) return no("decrypt_failed");
      const decipher = createDecipheriv("aes-256-cbc", digest(key), sealed.subarray(0, 16));
      const plain = Buffer.concat([decipher.update(sealed.subarray(16)), decipher.final()]);
      inner = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(plain));
    } catch {
      return no("decrypt_failed");
    }
    if (!plainObject(inner)) return no("decrypt_failed");
    if (typeof inner.token !== "string" || !timingSafeEqual(digest(inner.token), digest(token)))
      return no("bad_token");
    const action =
      inner.action_type === "APPROVE"
        ? "approved"
        : inner.action_type === "REJECT"
          ? "denied"
          : undefined;
    if (!action) return no("bad_action");
    const context = parseTaskContext(inner.action_context);
    if (!context) return no("bad_context");
    if (!isText(inner.user_id) || inner.user_id.length > 64) return no("bad_user");
    if (Object.hasOwn(inner, "instance_id")) {
      if (
        typeof inner.approval_code !== "string" ||
        typeof inner.instance_id !== "string" ||
        typeof inner.task_id !== "string"
      )
        return no("bad_task");
      if (inner.approval_code !== options.approvalCode) return no("bad_approval_code");
      if (inner.instance_id !== context.approvalId || inner.task_id !== context.taskId)
        return no("bad_task");
    } else if (
      Object.hasOwn(inner, "approval_code") &&
      inner.approval_code !== options.approvalCode
    )
      return no("bad_approval_code");
    return { kind: "action", action, feishuUserId: inner.user_id, ...context };
  }

  return { operations, setup, readCallback };
}
