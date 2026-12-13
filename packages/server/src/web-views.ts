import type { ApprovalView } from "@mortise/core";
import { html } from "hono/html";

// 审批台的服务端渲染模板：纯函数，只把视图数据变成 HTML。
// 不加载客户端脚本或第三方资源；插值一律经 hono/html 转义，业务参数按纯文本呈现。
// 样式只能走同源文件（CSP 为 style-src 'self'），由路由在 WEB_CSS_PATH 提供 WEB_CSS。

type Html = ReturnType<typeof html>;

export const WEB_CSS_PATH = "/assets/web.css";

export interface WebChrome {
  /** 已登录时传入，用于页头的退出表单；未登录页面不传。 */
  logoutCsrf?: string;
}

export interface LoginView {
  csrf: string;
  returnTo: string;
  /** 固定错误：坏令牌、来源不符、表单过期等都只显示一条不含细节的提示。 */
  error?: "invalid" | "stale" | "unavailable";
  traceId?: string;
  /**
   * spec 12: one company-login link per organization with a webClientId. A link, not a form:
   * the fixed CSP's form-action 'self' blocks a form's cross-origin redirect (E29).
   */
  companies?: readonly { organization: string; href: string }[];
}

export interface OidcFailureView {
  traceId: string;
  /**
   * unavailable: session storage failed, so an earlier login may already be gone (03).
   * noRole: the account is fine and has no role yet (feishu-login §接口 2).
   */
  reason?: "unavailable" | "noRole";
}

export interface PendingListView extends WebChrome {
  items: ApprovalView[];
}

export interface ApprovalDetailView extends WebChrome {
  approval: ApprovalView;
  now: Date;
  /** 当前状态允许提交决定时由路由给出两份绑定决定的表单令牌；最终权限仍由核心在提交时判断。 */
  decisionCsrf?: { approved: string; denied: string };
  notice?: string;
}

/** 与核心 FailedDeliveryView 同形：只含这五个白名单字段。 */
export interface FailedItem {
  outboxId: string;
  system: string;
  operation: string;
  attempts: number;
  createdAt: string;
}

export interface FailedListView extends WebChrome {
  items: FailedItem[];
  limit: number;
}

export interface MessageView extends WebChrome {
  title: string;
  message: string;
  traceId?: string;
}

export const WEB_TEXT = {
  emptyPending: "现在没有等你审批的单",
  emptyFailed: "最近没有失败的写回",
  notFound: "找不到这张审批单",
  loginInvalid: "登录失败，请检查集成和令牌后重试。",
  loginStale: "登录页已过期，请刷新页面后重新登录。",
  loginUnavailable: "登录没有完成；如果你之前已登录，原来的登录可能已经退出，请重新登录。",
  oidcFailed: "用公司账号登录没有完成，请回到登录页重新登录。",
  oidcNoRole: "你的账号还没有权限，请找管理员。",
  selfApproval: "这是你发起的审批单，不能自己批准或拒绝。",
  tokenSessionReadOnly:
    "用令牌登录只能查看，不能批准或拒绝。请用公司账号登录审批页，或在飞书审批里处理。",
  serviceError: "服务暂时不可用，请稍后重试。",
} as const;

const LOGIN_ERRORS: Record<NonNullable<LoginView["error"]>, string> = {
  invalid: WEB_TEXT.loginInvalid,
  stale: WEB_TEXT.loginStale,
  unavailable: WEB_TEXT.loginUnavailable,
};

export type ApprovalStage =
  | "pending"
  | "denied"
  | "expired"
  | "approved_waiting"
  | "approved_expired"
  | "executed";

/** 批准、核心已执行、外部投递成功是三件事；executed 必须同时满足 approved 与 consumedAt。 */
export function approvalStage(a: ApprovalView, now: Date): ApprovalStage {
  switch (a.status) {
    case "pending":
      return "pending";
    case "denied":
      return "denied";
    case "expired":
      return "expired";
    case "approved":
      if (a.consumedAt !== undefined) return "executed";
      return Date.parse(a.expiresAt) <= now.getTime() ? "approved_expired" : "approved_waiting";
  }
}

const STAGE_TEXT: Record<ApprovalStage, { label: string; note: string; tone: string }> = {
  pending: {
    label: "等待审批",
    note: "批准后不会自动执行，需要原发起人再次发起同一操作。",
    tone: "wait",
  },
  denied: { label: "已拒绝", note: "这张审批单已被拒绝，对应操作不会执行。", tone: "stop" },
  expired: { label: "已过期", note: "审批单在有效期内没有被处理，需要重新申请。", tone: "stop" },
  approved_waiting: {
    label: "已批准，等待原发起人重试",
    note: "核心还没有执行这项操作；原发起人在有效期内用相同参数重试后才会执行。",
    tone: "ok",
  },
  approved_expired: {
    label: "已批准但已过期，需要重新申请",
    note: "批准后原发起人没有在有效期内重试，不能再用这张单执行。",
    tone: "stop",
  },
  executed: {
    label: "核心已执行，投递结果另查",
    note: "核心已经执行过这项操作；写回业务系统是否成功请看失败写回列表。",
    tone: "done",
  },
};

export function formatTime(iso: string): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return iso;
  return `${new Date(t).toISOString().slice(0, 19).replace("T", " ")} UTC`;
}

function time(iso: string): Html {
  return html`<time datetime="${iso}">${formatTime(iso)}</time>`;
}

function page(title: string, chrome: WebChrome, body: Html): Html {
  return html`<!doctype html>
    <html lang="zh-CN">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <meta name="referrer" content="same-origin" />
        <title>${title} · 审批台</title>
        <link rel="stylesheet" href="${WEB_CSS_PATH}" />
      </head>
      <body>
        <header class="bar">
          <span class="brand">审批台</span>
          ${
            chrome.logoutCsrf === undefined
              ? ""
              : html`<nav>
                  <a href="/approvals">待审批</a>
                  <a href="/deliveries/failed">失败写回</a>
                  <form method="post" action="/logout" class="inline">
                    <input type="hidden" name="csrf" value="${chrome.logoutCsrf}" />
                    <button type="submit" class="link">退出</button>
                  </form>
                </nav>`
          }
        </header>
        <main>${body}</main>
      </body>
    </html>`;
}

export function renderLogin(v: LoginView): Html {
  const error =
    v.error === undefined ? "" : html`<p class="alert" role="alert">${LOGIN_ERRORS[v.error]}</p>`;
  return page(
    "登录",
    {},
    html`<h1>登录审批台</h1>
      ${error}
      ${v.traceId === undefined ? "" : html`<p class="hint">追踪编号：<code>${v.traceId}</code></p>`}
      <form method="post" action="/login" class="card stack" autocomplete="off">
        <input type="hidden" name="csrf" value="${v.csrf}" />
        <input type="hidden" name="returnTo" value="${v.returnTo}" />
        <label
          >集成
          <input name="integrationId" required spellcheck="false" autocapitalize="off" />
        </label>
        <label
          >用户令牌
          <input
            name="actorToken"
            type="password"
            required
            spellcheck="false"
            autocapitalize="off"
          />
        </label>
        <button type="submit">登录</button>
        <p class="hint">令牌由所在平台签发，最长 15 分钟有效；退出或到期后需要重新登录。</p>
      </form>
      ${companyLogin(v.companies ?? [])}`,
  );
}

function companyLogin(companies: readonly { organization: string; href: string }[]): Html | "" {
  if (companies.length === 0) return "";
  return html`<section class="card stack">
    <h2>用公司账号登录</h2>
    ${companies.map((c) => html`<a href="${c.href}">用公司账号登录 · ${c.organization}</a>`)}
    <p class="hint">在公司登录页登录后回到这里，最长 15 分钟有效。</p>
  </section>`;
}

/** The page every company-login failure gets; apart from the two reasons it says nothing more. */
export function renderOidcFailure(v: OidcFailureView): Html {
  const text = { unavailable: WEB_TEXT.loginUnavailable, noRole: WEB_TEXT.oidcNoRole };
  return page(
    "登录失败",
    {},
    html`<h1>登录失败</h1>
      <p class="alert" role="alert">${v.reason ? text[v.reason] : WEB_TEXT.oidcFailed}</p>
      <p class="hint">追踪编号：<code>${v.traceId}</code></p>
      <p><a href="/login">回到登录页</a></p>`,
  );
}

export function renderPendingList(v: PendingListView): Html {
  const body =
    v.items.length === 0
      ? html`<p class="empty">${WEB_TEXT.emptyPending}</p>`
      : html`<ul class="list">
          ${v.items.map(
            (a) =>
              html`<li class="card">
                <a href="/approvals/${a.id}" class="title">${a.tool}</a>
                <dl class="meta">
                  <dt>系统</dt>
                  <dd>${a.system}</dd>
                  <dt>发起人</dt>
                  <dd>${a.initiatorId}</dd>
                  <dt>创建时间</dt>
                  <dd>${time(a.createdAt)}</dd>
                  <dt>有效期至</dt>
                  <dd>${time(a.expiresAt)}</dd>
                </dl>
              </li>`,
          )}
        </ul>`;
  return page(
    "待审批",
    v,
    html`<h1>待审批</h1>
      ${body}`,
  );
}

function decisionForm(id: string, decision: "approved" | "denied", csrf: string): Html {
  const label = decision === "approved" ? "批准" : "拒绝";
  return html`<form method="post" action="/approvals/${id}/decision" class="inline">
    <input type="hidden" name="csrf" value="${csrf}" />
    <input type="hidden" name="decision" value="${decision}" />
    <button type="submit" class="${decision === "approved" ? "primary" : "danger"}">
      ${label}
    </button>
  </form>`;
}

export function renderApprovalDetail(v: ApprovalDetailView): Html {
  const a = v.approval;
  const stage = approvalStage(a, v.now);
  const s = STAGE_TEXT[stage];
  const actions =
    stage === "pending" && v.decisionCsrf !== undefined
      ? html`<div class="actions">
          ${decisionForm(a.id, "approved", v.decisionCsrf.approved)}
          ${decisionForm(a.id, "denied", v.decisionCsrf.denied)}
        </div>`
      : "";
  return page(
    "审批详情",
    v,
    html`<h1>${a.tool}</h1>
      <section class="status ${s.tone}">
        <strong>${s.label}</strong>
        <p>${s.note}</p>
      </section>
      ${v.notice === undefined ? "" : html`<p class="alert" role="alert">${v.notice}</p>`}
      ${actions}
      <dl class="fields card">
        <dt>系统</dt>
        <dd>${a.system}</dd>
        <dt>工具</dt>
        <dd><code>${a.tool}</code></dd>
        <dt>发起人</dt>
        <dd>${a.initiatorId}</dd>
        <dt>创建时间</dt>
        <dd>${time(a.createdAt)}</dd>
        <dt>有效期至</dt>
        <dd>${time(a.expiresAt)}</dd>
        ${
          a.decidedAt === undefined
            ? ""
            : html`<dt>决定时间</dt>
                <dd>${time(a.decidedAt)}</dd>`
        }
        ${
          a.approverId === undefined
            ? ""
            : html`<dt>决定人</dt>
                <dd>${a.approverId}</dd>`
        }
        ${
          a.consumedAt === undefined
            ? ""
            : html`<dt>${stage === "executed" ? "核心执行时间" : "发起人重试时间"}</dt>
                <dd>${time(a.consumedAt)}</dd>`
        }
      </dl>
      <h2>参数原文</h2>
      <pre class="args">${JSON.stringify(a.args, null, 2)}</pre>
      <p><a href="/approvals">返回待审批列表</a></p>`,
  );
}

export function renderFailedList(v: FailedListView): Html {
  const body =
    v.items.length === 0
      ? html`<p class="empty">${WEB_TEXT.emptyFailed}</p>`
      : html`<p class="hint">
            仅显示最近 ${v.limit} 条，按创建时间从新到旧排列；此页只读，不提供重试。
          </p>
          <ul class="list">
            ${v.items.map(
              (d) =>
                html`<li class="card">
                  <span class="title">${d.operation}</span>
                  <dl class="meta">
                    <dt>系统</dt>
                    <dd>${d.system}</dd>
                    <dt>尝试次数</dt>
                    <dd>${d.attempts}</dd>
                    <dt>创建时间</dt>
                    <dd>${time(d.createdAt)}</dd>
                    <dt>消息编号</dt>
                    <dd><code>${d.outboxId}</code></dd>
                  </dl>
                </li>`,
            )}
          </ul>`;
  return page(
    "失败写回",
    v,
    html`<h1>失败写回</h1>
      ${body}`,
  );
}

export function renderMessage(v: MessageView): Html {
  return page(
    v.title,
    v,
    html`<h1>${v.title}</h1>
      <p class="alert" role="alert">${v.message}</p>
      ${v.traceId === undefined ? "" : html`<p class="hint">追踪编号：<code>${v.traceId}</code></p>`}
      <p><a href="/approvals">返回待审批列表</a></p>`,
  );
}

export const WEB_CSS = `:root{color-scheme:light dark;--bg:#f6f7f9;--fg:#1c1f24;--muted:#5d6570;--card:#fff;--line:#dde1e6;--accent:#1f5fbf;--ok:#1d7a46;--stop:#b3261e;--wait:#8a5a00;--done:#4a4f57}
@media (prefers-color-scheme:dark){:root{--bg:#121417;--fg:#e8eaed;--muted:#a0a7b1;--card:#1b1e22;--line:#2e333a;--accent:#7fb0ff;--ok:#6fd39b;--stop:#ff8a80;--wait:#f2c46d;--done:#c3c8cf}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.6 system-ui,-apple-system,"PingFang SC","Microsoft YaHei",sans-serif}
.bar{display:flex;flex-wrap:wrap;gap:8px 16px;align-items:center;justify-content:space-between;padding:12px 16px;border-bottom:1px solid var(--line);background:var(--card)}
.brand{font-weight:600}
nav{display:flex;flex-wrap:wrap;gap:4px 16px;align-items:center}
a{color:var(--accent)}
main{max-width:760px;margin:0 auto;padding:16px}
h1{font-size:1.4rem;margin:8px 0 16px;overflow-wrap:anywhere}
h2{font-size:1.05rem;margin:24px 0 8px}
.card{background:var(--card);border:1px solid var(--line);border-radius:8px;padding:12px 16px}
.list{list-style:none;margin:0;padding:0;display:grid;gap:12px}
.title{font-weight:600;overflow-wrap:anywhere}
.meta,.fields{display:grid;grid-template-columns:max-content 1fr;gap:4px 16px;margin:8px 0 0}
.meta dt,.fields dt{color:var(--muted)}
.meta dd,.fields dd{margin:0;overflow-wrap:anywhere}
.stack{display:grid;gap:12px;max-width:420px}
label{display:grid;gap:4px;color:var(--muted)}
input{font:inherit;padding:8px 10px;border:1px solid var(--line);border-radius:6px;background:var(--bg);color:var(--fg)}
button{font:inherit;padding:8px 18px;border-radius:6px;border:1px solid var(--line);background:var(--card);color:var(--fg);cursor:pointer}
button.primary,.stack button{background:var(--accent);border-color:var(--accent);color:#fff}
button.danger{border-color:var(--stop);color:var(--stop)}
button.link{border:0;background:none;padding:0;color:var(--accent);text-decoration:underline}
form.inline{display:inline}
.actions{display:flex;gap:12px;margin:0 0 16px}
.status{border-left:4px solid var(--done);padding:8px 12px;margin:0 0 16px;background:var(--card);border-radius:0 8px 8px 0}
.status p{margin:4px 0 0;color:var(--muted)}
.status.ok{border-color:var(--ok)}.status.stop{border-color:var(--stop)}.status.wait{border-color:var(--wait)}
.alert{border-left:4px solid var(--stop);padding:8px 12px;background:var(--card);border-radius:0 8px 8px 0}
.empty,.hint{color:var(--muted)}
.args{background:var(--card);border:1px solid var(--line);border-radius:8px;padding:12px;overflow-x:auto;white-space:pre-wrap;overflow-wrap:anywhere;font-size:.9rem}
code{font-size:.9em}
@media (max-width:480px){.meta,.fields{grid-template-columns:1fr;gap:0}.meta dd,.fields dd{margin-bottom:6px}}
`;
