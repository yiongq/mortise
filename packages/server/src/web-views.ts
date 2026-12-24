import { createHash } from "node:crypto";
import type { ApprovalView } from "@mortise/core";
import { html } from "hono/html";
import type { DemoResult } from "./interactive-demo.js";
import { fullId, people, shownValue, visible } from "./text-views.js";
import { createToolTexts, type ToolTexts } from "./tool-labels.js";

// 审批台的服务端渲染模板：纯函数，只把视图数据变成 HTML。
// 不加载客户端脚本或第三方资源；插值一律经 hono/html 转义，业务参数按纯文本呈现。
// 样式只能走同源文件（CSP 为 style-src 'self'），由路由在 WEB_CSS_PATH 提供 WEB_CSS。
// 路径带内容哈希，样式一变地址就变，所以样式表可以长期缓存。

type Html = ReturnType<typeof html>;

export interface WebChrome {
  /** 已登录时传入，用于页头的退出表单；未登录页面不传。 */
  logoutCsrf?: string;
  /** The session may open the list of authorized clients. */
  grants?: boolean;
  /** The current entry when `current` does not already say it. */
  nav?: "grants";
  /** Part of authorizing a client rather than of approving. */
  oauth?: boolean;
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
  /** Which consent page the login was for, taken from the signed cookie only. */
  consent?: ConsentKind;
}

export type ConsentKind = "client" | "personal" | "grants";

/** What the approval pages need to name things; without it they show the stored names. */
export interface NamingView {
  texts?: ToolTexts;
  /** The signed-in user's full id. Display only: who may decide is settled elsewhere. */
  viewer?: string;
}

export interface PendingListView extends WebChrome, NamingView {
  now: Date;
  items: ApprovalView[];
  samples?: ApprovalView[] | null;
  exercise?: { startCsrf: string } | { approval: ApprovalView } | null;
}

export interface ApprovalDetailView extends WebChrome, NamingView {
  demo?: DemoResult;
  retryCsrf?: string;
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
  reopenId?: string;
  /** On a consent page: the one way on. Without it there is nothing left to do here. */
  link?: { href: string; text: string };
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
  oidcConsentFailed: "用公司账号登录没有完成，请回到客户端重新发起。",
  consentFailed: "请求未能完成，请回到原来的页面或客户端重新发起。",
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

const minute = 60_000;

export function formatTime(iso: string): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return iso;
  return new Date(t + 8 * 60 * minute).toISOString().slice(0, 16).replace("T", " ");
}

function time(iso: string, text = formatTime(iso)): Html {
  return html`<time datetime="${iso}">${text}</time>`;
}

function duration(minutes: number): string {
  if (minutes < 60) return `${minutes} 分钟`;
  const rest = minutes % 60;
  return `${Math.floor(minutes / 60)} 小时${rest ? ` ${rest} 分` : ""}`;
}

function createdAgo(iso: string, now: Date): string {
  const minutes = Math.floor((now.getTime() - Date.parse(iso)) / minute);
  if (!Number.isFinite(minutes)) return iso;
  return minutes < 1 ? "刚刚" : `${duration(minutes)}前`;
}

function expiry(iso: string, now: Date) {
  const ms = Date.parse(iso) - now.getTime();
  if (!Number.isFinite(ms)) return { tone: "done", text: iso };
  const tone = ms < 30 * minute ? "stop" : ms < 120 * minute ? "wait" : "done";
  const text =
    ms <= 0
      ? "已过期"
      : ms < minute
        ? "还剩不到 1 分钟"
        : `还剩 ${duration(Math.floor(ms / minute))}`;
  return { tone, text };
}

const logo = html`<svg class="logo" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
  <path fill-rule="evenodd" d="M1.5 6 6 1.5H22.5V18L18 22.5H1.5Z M6 9H13.5V19.5H6Z" />
  <path fill-opacity=".4" d="M6 9H9V16.5H13.5V19.5H6Z" />
</svg>`;

export function page(
  title: string,
  chrome: WebChrome,
  body: Html,
  current?: "pending" | "detail" | "failed" | "login" | "oauth",
): Html {
  const section = current === "oauth" || chrome.oauth ? "客户端授权" : "审批台";
  const header =
    current === "login"
      ? ""
      : html`<header>
          <div class="bar">
            <div class="brand">${logo}<b>Mortise</b><span>${section}</span></div>
            ${
              chrome.logoutCsrf === undefined
                ? ""
                : html`<nav>
                      <a
                        href="/approvals"
                        aria-current="${current === "pending" ? "page" : current === "detail" ? "location" : "false"}"
                        >待审批</a
                      >
                      <a
                        href="/deliveries/failed"
                        aria-current="${current === "failed" ? "page" : "false"}"
                        >失败写回</a
                      >
                      ${
                        !chrome.grants
                          ? ""
                          : chrome.nav === "grants"
                            ? html`<a href="/oauth/grants" aria-current="page">已授权的客户端</a>`
                            : html`<a href="/oauth/grants">已授权的客户端</a>`
                      }
                    </nav>
                    <form method="post" action="/logout" class="inline">
                      <input type="hidden" name="csrf" value="${chrome.logoutCsrf}" />
                      <button type="submit" class="link">退出</button>
                    </form>`
            }
          </div>
        </header>`;
  return html`<!doctype html>
    <html lang="zh-CN">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <meta name="referrer" content="same-origin" />
        <title>${title} · ${section}</title>
        <link rel="stylesheet" href="${WEB_CSS_PATH}" />
      </head>
      <body>
        ${header}
        <main class="${current ?? "message"}">${body}</main>
      </body>
    </html>`;
}

function companyLogin(companies: NonNullable<LoginView["companies"]>): Html | "" {
  if (!companies.length) return "";
  return html`${companies.map(
      (c) =>
        html`<a class="company" href="${c.href}">
          <svg class="icon" viewBox="0 0 24 24" aria-hidden="true">
            <path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4M10 17l5-5-5-5M15 12H3" />
          </svg>
          用公司账号登录 <span>· ${c.organization}</span>
        </a>`,
    )}
    <p class="company-hint">在公司登录页登录后回到这里，最长 15 分钟有效。</p>`;
}

export function renderLogin(v: LoginView): Html {
  const companies = v.companies ?? [];
  const showToken = companies.length === 0 || v.error !== undefined;
  const error =
    v.error === undefined ? "" : html`<p class="alert" role="alert">${LOGIN_ERRORS[v.error]}</p>`;
  return page(
    "登录",
    {},
    html`<section class="signin">
        <div class="brand">${logo}Mortise</div>
        <div class="login-center">
          <div>
            <h1>登录审批台</h1>
            <p class="intro">处理 AI 发起的写操作：看清要改什么，再决定批准或拒绝。</p>
            ${companyLogin(companies)}
            <div class="divider">接入方调试</div>
            <details${showToken ? " open" : ""}>
              <summary>用集成令牌登录（只能查看）</summary>
              ${error}
              ${v.traceId === undefined ? "" : html`<p class="hint">追踪编号：<code>${v.traceId}</code></p>`}
              <form method="post" action="/login" class="stack" autocomplete="off">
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
            </details>
          </div>
        </div>
        <p class="privacy">Mortise 只记录员工编号，不记录姓名、邮箱和手机号。</p>
      </section>`,
    "login",
  );
}

/** The page every company-login failure gets; apart from the two reasons it says nothing more. */
export function renderOidcFailure(v: OidcFailureView): Html {
  const text = { unavailable: WEB_TEXT.loginUnavailable, noRole: WEB_TEXT.oidcNoRole };
  const noRole = v.reason === "noRole";
  const title = noRole ? "还没有权限" : "登录失败";
  const client = v.consent === "client";
  const next = client
    ? v.reason
      ? html`<p>${noRole ? "分配好以后，回到客户端重新发起。" : "回到客户端重新发起。"}</p>`
      : ""
    : v.consent
      ? html`<p>
          <a href="${v.consent === "grants" ? "/oauth/grants" : "/oauth/personal-token"}"
            >重新打开</a
          >
        </p>`
      : html`<p><a href="/login">${noRole ? "换个账号登录" : "回到登录页"}</a></p>`;
  return page(
    title,
    { oauth: v.consent !== undefined },
    html`<section class="card">
      <h1>${title}</h1>
      <p class="alert" role="alert">
        ${v.reason ? text[v.reason] : client ? WEB_TEXT.oidcConsentFailed : WEB_TEXT.oidcFailed}
      </p>
      <p class="hint">追踪编号：<code>${v.traceId}</code></p>
      ${next}
    </section>`,
  );
}

function empty(text: string): Html {
  return html`<div class="empty">
    <svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M20 6L9 17l-5-5" /></svg>
    ${text}
  </div>`;
}

function initiator(a: ApprovalView, who: Html, age: string): Html {
  return html`<span>由 ${who} 发起 · ${time(a.createdAt, age)}</span>`;
}

const noTexts = createToolTexts();
const toolTitle = (a: ApprovalView, texts: ToolTexts): Html =>
  visible(texts.name(a.system, a.tool) ?? a.tool);

// A sample may have expired while the additional reads were in flight.
function demoStage(a: ApprovalView, now: Date): ApprovalStage {
  return a.status === "pending" && Date.parse(a.expiresAt) <= now.getTime()
    ? "expired"
    : approvalStage(a, now);
}

function sampleList(samples: ApprovalView[] | null, now: Date): Html {
  const title = html`<div class="section-title">
    <h2>本轮演示</h2>
    <span>合成数据 · 仅本机</span>
  </div>`;
  return html`<section class="card list demo-list" aria-label="本轮演示">
    ${title}
    ${
      samples === null
        ? html`<p class="demo-outcome">暂时无法核实，请<a href="/approvals">刷新</a></p>`
        : html`<ul>
            ${samples.map((a) => {
              const stage = demoStage(a, now);
              const { tone, label } = STAGE_TEXT[stage];
              return html`<li class="row">
                <div>
                  <div class="row-title">
                    <a class="title" href="/approvals/${a.id}"
                      >${String(a.args.id)} · ${String(a.args.value)}</a
                    >
                  </div>
                  ${stage === "pending" ? html`<span>等待决定 · ${expiry(a.expiresAt, now).text}</span>` : "查看写入结果和审计摘要"}
                </div>
                <span class="status ${a.status === "approved" ? "ok" : tone}"
                  >${a.status === "approved" ? "已批准" : label}</span
                >
                <span aria-hidden="true" class="arrow">›</span>
              </li>`;
            })}
          </ul>`
    }
  </section>`;
}

function exerciseCard(exercise: PendingListView["exercise"], now: Date): Html | string {
  if (exercise === undefined) return "";
  const approval = exercise && "approval" in exercise ? exercise.approval : undefined;
  const pending = approval && demoStage(approval, now) === "pending";
  return html`<section class="card exercise" aria-label="交互演示台">
    <div>
      <h2>
        <svg class="icon" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M5 4h14v16H5zM8 9l3 3-3 3m5 0h4" stroke-linejoin="round" /></svg
        >交互演示台
      </h2>
      ${
        exercise === null
          ? html`<p>
              本轮无法核实练习单。请先<a href="/approvals">刷新</a
              >，仍无法继续时按终端提示清理并重新启动 pnpm demo:web。
            </p>`
          : html`<strong>校准 1 号线温度传感器</strong>
              <p>
                ${
                  approval
                    ? pending
                      ? "申请已发起。打开练习单，决定是否写入。"
                      : "已结束审批。打开练习单，查看写入结果和审计记录。"
                    : "发起一张独立练习单，亲自审批。写入后可以重试，看看记录会不会重复。"
                }
              </p>`
      }
    </div>
    ${
      exercise && "startCsrf" in exercise
        ? html`<form method="post" action="/approvals/demo/start">
            <input type="hidden" name="csrf" value="${exercise.startCsrf}" />
            <button type="submit" class="primary exercise-button">发起申请</button>
          </form>`
        : approval
          ? html`<a class="exercise-button" href="/approvals/${approval.id}"
              >打开 WO-1003 <span aria-hidden="true">→</span></a
            >`
          : ""
    }
  </section>`;
}

export function renderPendingList(v: PendingListView): Html {
  // In the demo each sample already links to its detail, including after it leaves the queue.
  const linked = [...(v.samples ?? [])];
  if (v.exercise && "approval" in v.exercise) linked.push(v.exercise.approval);
  const rest = v.items.filter((item) => !linked.some((sample) => sample.id === item.id));
  const texts = v.texts ?? noTexts;
  const person = people(
    rest.map((a) => a.initiatorId),
    v.viewer,
  );
  const count = rest.length + linked.filter((a) => demoStage(a, v.now) === "pending").length;
  const body =
    count === 0
      ? empty(WEB_TEXT.emptyPending)
      : !rest.length
        ? ""
        : html`<ul class="card list">
            ${rest.map((a) => {
              const left = expiry(a.expiresAt, v.now);
              const summary = texts.summary(a.system, a.tool, a.args);
              return html`<li class="row">
                <div>
                  <div class="row-title">
                    <a href="/approvals/${a.id}" class="title">${toolTitle(a, texts)}</a>
                    <span class="tag">${a.system}</span>
                  </div>
                  ${
                    summary.length
                      ? html`<dl class="summary">
                          ${summary.map(
                            ({ key, name, value }) =>
                              html`<div>
                                <dt>${visible(name ?? key)}：</dt>
                                <dd>${shownValue(value, 30)}</dd>
                              </div>`,
                          )}
                        </dl>`
                      : ""
                  }
                  ${initiator(a, person(a.initiatorId), createdAgo(a.createdAt, v.now))}
                </div>
                <span class="status ${left.tone}">${time(a.expiresAt, left.text)}</span>
              </li>`;
            })}
          </ul>`;
  return page(
    "待审批",
    v,
    html`<div class="heading">
        <h1>待审批</h1>
        ${count ? html`<span>${count} 张等你处理</span>` : ""}
      </div>
      <p class="hint">时间均为北京时间。</p>
      ${exerciseCard(v.exercise, v.now)}
      ${v.samples === undefined || v.samples?.length === 0 ? "" : sampleList(v.samples, v.now)}
      ${body}`,
    "pending",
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

function changes(a: ApprovalView, texts: ToolTexts, demo = false): Html {
  return html`<section class="card changes">
    <div class="section-title">
      <h2>${demo ? "申请内容" : "要做的改动"}</h2>
      <span>系统 ${a.system}</span>
    </div>
    <table>
      <thead>
        <tr>
          <th scope="col">字段</th>
          <th scope="col">值</th>
        </tr>
      </thead>
      <tbody>
        ${texts.args(a.system, a.tool, a.args).map(
          ({ key, name, value }) =>
            html`<tr>
              <th scope="row">${name === undefined ? "" : name}<code>${visible(key)}</code></th>
              <td>${shownValue(value)}</td>
            </tr>`,
        )}
      </tbody>
    </table>
  </section>`;
}

/** For checking against logs and the audit trail; nothing a decision needs is only in here. */
function technical(a: ApprovalView, stage: ApprovalStage, demo: boolean): Html {
  const item = (label: string, value: Html | string) =>
    html`<div>
      <dt>${label}</dt>
      <dd>${value}</dd>
    </div>`;
  return html`<details class="card technical">
    <summary>技术信息</summary>
    <dl>
      ${item("单号", html`<code>${a.id}</code>`)} ${item("工具", fullId(a.tool))}
      ${item("发起人", fullId(a.initiatorId))}
      ${a.approverId === undefined ? "" : item("决定人", fullId(a.approverId))}
      ${item("创建时间", time(a.createdAt))}
      ${a.decidedAt === undefined ? "" : item("决定时间", time(a.decidedAt))}
      ${
        // In the demo only the verified outcome may say whether anything ran.
        a.consumedAt === undefined || demo
          ? ""
          : item(stage === "executed" ? "核心执行时间" : "发起人重试时间", time(a.consumedAt))
      }
    </dl>
    <p>参数原文（JSON）</p>
    <pre class="args" tabindex="0">${visible(JSON.stringify(a.args, null, 2))}</pre>
    <p>时间均为北京时间</p>
  </details>`;
}

const demoStatus: Record<ApprovalStage, string> = {
  pending: "等待审批，未写入",
  denied: "已拒绝，未写入",
  expired: "已过期，未写入",
  approved_waiting: "已批准，尚未确认写入",
  approved_expired: "已批准但已过期，未写入",
  executed: "已写入",
};

function retryOutcome(
  a: ApprovalView,
  result: Extract<DemoResult, { kind: "verified" }>,
  csrf?: string,
): Html | string {
  if (!result.exercise) return "";
  const count = result.row ? 1 : 0;
  const action = () => {
    switch (result.exercise) {
      case "ready":
        if (csrf && result.row)
          return html`<form method="post" action="/approvals/${a.id}/retry">
            <div>
              <strong>如果再发一次呢？</strong>
              <p>用相同的请求重试一次，对照行数和审计摘要。</p>
            </div>
            <input type="hidden" name="csrf" value="${csrf}" />
            <button type="submit" class="primary exercise-button">重试同一请求</button>
          </form>`;
        return "";
      case "replayed":
        return html`<p class="replayed">
          <code>replayed</code> 重试返回了首次结果，没有新增记录。
        </p>`;
      case "running":
        return html`<p>正在核实重试结果，请稍后刷新。</p>`;
      case "failed":
        return html`<p role="alert">重试结果未确认。本轮不会再次发送请求。</p>`;
      case "locked":
        return result.row ? html`<p>本单不再接受重试。</p>` : "";
    }
  };
  return html`<div class="exercise-result">
    <div>本单实际写入 <strong>${count} 行</strong></div>
    ${action()}
  </div>`;
}

function demoOutcome(
  a: ApprovalView,
  stage: ApprovalStage,
  result: DemoResult,
  retryCsrf?: string,
): Html {
  return html`<section class="card" aria-label="写入结果">
    <div class="section-title">
      <h2>写入结果</h2>
      <a href="/approvals/${a.id}">刷新</a>
    </div>
    ${
      result.kind === "unavailable"
        ? html`<p class="demo-outcome" role="alert">暂时无法核实，请刷新</p>`
        : html`<div class="demo-outcome">
            <strong class="${result.row ? "ok" : STAGE_TEXT[stage].tone}"
              >${demoStatus[stage]}</strong
            >
            ${result.row ? html`<p><code>${result.row.id}</code> · ${result.row.value}</p>` : ""}
            ${retryOutcome(a, result, retryCsrf)}
          </div>`
    }
  </section>`;
}

function demoAudit(result: DemoResult): Html | string {
  if (result.kind === "unavailable") return "";
  return html`<section class="card demo-audit" aria-label="审计摘要">
    <div class="section-title">
      <h2>审计摘要</h2>
      <span>北京时间</span>
    </div>
    <ol>
      ${result.events.map(
        (e) =>
          html`<li>
            <strong>${e.action}</strong><code>#${e.seq}</code>
            ${time(e.ts, formatTime(e.ts) + e.ts.slice(16, 19))}
          </li>`,
      )}
    </ol>
    <p>
      ${result.exercise ? "仅列出本单已核实的操作。" : "仅列出本单的申请、决定和写入记录。"}此处未校验签名。
    </p>
  </section>`;
}

export function renderApprovalDetail(v: ApprovalDetailView): Html {
  const a = v.approval;
  const stage = v.demo ? demoStage(a, v.now) : approvalStage(a, v.now);
  const s =
    v.demo && a.status === "approved"
      ? { tone: "ok", label: "已批准", note: "" }
      : STAGE_TEXT[stage];
  // Time left matters only while someone can still act on the request.
  const open = stage === "pending" || stage === "approved_waiting";
  const texts = v.texts ?? noTexts;
  const ids = [a.initiatorId, ...(a.approverId === undefined ? [] : [a.approverId])];
  const person = people(ids, v.viewer);
  const age = createdAgo(a.createdAt, v.now);
  const left = expiry(a.expiresAt, v.now);
  const actions =
    stage === "pending" && v.decisionCsrf !== undefined
      ? html`<section class="card decision">
          <div>
            <h2>${v.demo ? "你的决定" : "批准这次写入？"}</h2>
            ${
              v.demo
                ? html`<p>批准后，原发起程序会自动再提交一次。拒绝后不会写入。</p>
                    <p>表单最多有效 5 分钟。停留过久，请先刷新详情。</p>`
                : ""
            }
          </div>
          <div class="actions">
            ${decisionForm(a.id, "denied", v.decisionCsrf.denied)}
            ${decisionForm(a.id, "approved", v.decisionCsrf.approved)}
          </div>
        </section>`
      : "";
  return page(
    "审批详情",
    v,
    html`<div class="crumb"><a href="/approvals">待审批</a> <span>/</span> 审批详情</div>
      <div class="heading">
        <h1>${v.demo ? "新增维修记录 · " + String(a.args.id) : toolTitle(a, texts)}</h1>
        <strong class="status ${s.tone}">${s.label}</strong>
      </div>
      <div class="meta">
        ${v.demo ? html`<code class="tag">合成数据 · ${a.tool}</code>` : html`<span>写到 <span class="tag">${a.system}</span></span>`}
        ${initiator(a, person(a.initiatorId), age)}
        ${
          a.approverId === undefined || v.demo
            ? ""
            : html`<span
                >由 ${person(a.approverId)} ${a.status === "denied" ? "拒绝" : "批准"}</span
              >`
        }
        ${
          v.demo
            ? stage === "pending"
              ? html`<span class="${left.tone}">${left.text}</span>`
              : ""
            : open
              ? html`<span
                  ><span class="${left.tone}">${left.text}</span> · ${time(a.expiresAt)}
                  过期（北京时间）</span
                >`
              : html`<span>有效期至 ${time(a.expiresAt)}（北京时间）</span>`
        }
      </div>
      ${
        v.demo
          ? html`<div class="demo-layout">
              <div class="review">
                ${changes(a, texts, true)} ${actions} ${demoOutcome(a, stage, v.demo, v.retryCsrf)}
              </div>
              ${demoAudit(v.demo)}
            </div>`
          : html`<div class="review">
              <div class="note">
                <svg class="icon" viewBox="0 0 24 24" aria-hidden="true">
                  <circle cx="12" cy="12" r="9" />
                  <path d="M12 11v5M12 8h.01" />
                </svg>
                ${s.note}
              </div>
              ${v.notice === undefined ? "" : html`<p class="alert" role="alert">${v.notice}</p>`}
              ${changes(a, texts)} ${actions}
            </div>`
      }
      ${technical(a, stage, v.demo !== undefined)}
      <p class="back"><a href="/approvals">返回待审批列表</a></p>`,
    "detail",
  );
}

export function renderFailedList(v: FailedListView): Html {
  const body =
    v.items.length === 0
      ? empty(WEB_TEXT.emptyFailed)
      : html`<ul class="card list">
          ${v.items.map(
            (d) =>
              html`<li class="row">
                <span class="title">${d.operation}</span>
                <dl>
                  <div>
                    <dt>系统</dt>
                    <dd>${d.system}</dd>
                  </div>
                  <div>
                    <dt>尝试次数</dt>
                    <dd>${d.attempts}</dd>
                  </div>
                  <div>
                    <dt>创建时间</dt>
                    <dd>${time(d.createdAt)}</dd>
                  </div>
                  <div>
                    <dt>消息编号</dt>
                    <dd><code>${d.outboxId}</code></dd>
                  </div>
                </dl>
              </li>`,
          )}
        </ul>`;
  return page(
    "失败写回",
    v,
    html`<h1>失败写回</h1>
      <p class="hint">
        ${v.items.length ? html`仅显示最近 ${v.limit} 条，按创建时间从新到旧排列；此页只读，不提供重试。` : ""}时间均为北京时间。
      </p>
      ${body}`,
    "failed",
  );
}

export function renderMessage(v: MessageView): Html {
  return page(
    v.title,
    v,
    html`<section class="card">
      <h1>${v.title}</h1>
      <p class="alert" role="alert">${v.message}</p>
      ${v.traceId === undefined ? "" : html`<p class="hint">追踪编号：<code>${v.traceId}</code></p>`}
      ${v.reopenId ? html`<p><a href="/approvals/${v.reopenId}">重新打开审批单</a></p>` : ""}
      <p>
        ${
          v.link
            ? html`<a href="${v.link.href}">${v.link.text}</a>`
            : v.oauth
              ? "可以关掉这个页面。"
              : html`<a href="/approvals">返回待审批列表</a>`
        }
      </p>
    </section>`,
  );
}

export const WEB_CSS = `:root{
  color-scheme:dark;
  --bg:#121212;--card:#1A1A1A;--hover:#171717;--line:#2E2E2E;--inner:#242424;--input:#3A3A3A;
  --fg:#EDEDED;--soft:#D4D4D4;--sub:#BDBDBD;--muted:#A1A1A1;--dim:#8C8C8C;--gray:#262626;
  --accent:#3ECF8E;--highlight:#7EE2B0;--green-bg:rgba(62,207,142,.14);--ink:#0A0A0A;
  --wait:#F2C46D;--wait-bg:#3A2A0B;--danger:#FF8A80;--danger-bg:#3D1715;--danger-line:#5C2A27;
  --note-bg:rgba(255,255,255,.04);--stop-dot:#FF6B5E;
  --demo-bg:#1B2B23;--demo-line:#355143;--replay-bg:#263143;--replay:#B1CDFF;
  --mono:ui-monospace,SFMono-Regular,Menlo,monospace;
}
@media(prefers-color-scheme:light){:root{
  color-scheme:light;
  --bg:#F6F7F6;--card:#FFFFFF;--hover:#F0F2F1;--line:#DCE0DE;--inner:#E8EBE9;--input:#B9C0BC;
  --fg:#17201C;--soft:#2F3A35;--sub:#46524C;--muted:#56625C;--dim:#5F6B65;--gray:#E9ECEA;
  --accent:#0F7A52;--highlight:#0B6342;--green-bg:rgba(15,122,82,.1);--ink:#FFFFFF;
  --wait:#7A4B00;--wait-bg:#FDF0D5;--danger:#B3261E;--danger-bg:#FDECEA;--danger-line:#F0B8B3;
  --note-bg:rgba(23,32,28,.04);--stop-dot:#D43D32;
  --demo-bg:#E3F3EA;--demo-line:#A9D3BD;--replay-bg:#E4ECFB;--replay:#1F4E9E;
}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--fg);font:14px/1.5 -apple-system,"PingFang SC","Microsoft YaHei",system-ui,sans-serif;overflow-wrap:anywhere}
h1,h2,p,dl,dd,ul,pre{margin:0}
ul{padding:0;list-style:none}
h1{font-size:26px;line-height:1.3;font-weight:650;letter-spacing:-.01em}
h2{font-size:15px;font-weight:600}
code,pre{font-family:var(--mono);font-size:13px}
a{color:var(--accent);text-decoration:none}
a:hover{color:var(--highlight);text-decoration:underline}
:focus-visible{outline:2px solid var(--accent);outline-offset:3px}
button,input{font:inherit;border:1px solid var(--input);background:var(--card);border-radius:8px;color:var(--fg)}
button,summary{cursor:pointer}
summary{list-style:none;color:var(--sub)}
summary::-webkit-details-marker{display:none}
summary:hover{color:var(--fg)}
.icon,.logo{flex:none;width:18px;height:18px;color:var(--accent)}
.icon{fill:none;stroke:currentColor;stroke-width:2}
.logo{width:22px;height:22px}
header{background:var(--card);border-bottom:1px solid var(--line)}
.bar,main{max-width:1120px;margin:0 auto;padding:0 24px}
.bar,.brand,nav,.heading,.row-title,.meta,.section-title,.decision,.actions{display:flex;align-items:center}
.bar{height:56px;gap:24px}
.brand{flex:none;gap:8px;font-size:16px;font-weight:650;letter-spacing:-.01em}
.brand b{font-weight:inherit}
.brand span{color:var(--muted);font-size:14px;font-weight:400;letter-spacing:normal}
nav{gap:4px;flex:auto;min-width:0;overflow-x:auto;scrollbar-width:none}
nav a{flex:none;padding:6px 12px;color:var(--sub);border-radius:8px;white-space:nowrap}
nav a:focus-visible{outline-offset:-2px}
.bar form{flex:none}
nav a:hover,.link:hover{background:var(--hover);color:var(--fg);text-decoration:none}
nav a[aria-current="page"],nav a[aria-current="location"]{background:var(--green-bg);color:var(--highlight);font-weight:600}
.link{padding:6px 10px;border-color:var(--line);font-size:13px;color:var(--soft)}
main{padding-block:32px 48px}
.card,.note,.alert,.empty{border:1px solid var(--line);border-radius:12px;background:var(--card)}
.heading{gap:12px;flex-wrap:wrap;color:var(--muted)}
.heading h1{color:var(--fg)}
.hint{color:var(--muted);margin:4px 0 20px}
.wait{color:var(--wait);--tint:var(--wait-bg)}
.stop{color:var(--danger);--tint:var(--danger-bg)}
.ok{color:var(--accent);--tint:var(--green-bg)}
.done{color:var(--sub);--tint:var(--gray)}
.status{display:inline-flex;align-items:center;gap:6px;padding:3px 10px;border-radius:999px;background:var(--tint);font-size:13px;font-weight:600}
.status.ok{color:var(--highlight)}
.status::before{content:"";flex:none;width:7px;height:7px;border-radius:50%;background:currentColor}
.status.done::before{background:var(--dim)}
.status.stop::before{background:var(--stop-dot)}
.empty{margin-top:32px;text-align:center;padding:40px 24px;border:1px dashed var(--input);background:none;color:var(--soft);font-size:15px;font-weight:600}
.empty svg{display:block;width:28px;height:28px;color:var(--dim);margin:0 auto 8px;stroke-width:1.8}

/* 单据列表 */
.list{overflow:clip}
.row{padding:16px 20px;font-size:13px;color:var(--muted)}
.row+.row{border-top:1px solid var(--inner)}
.pending .row{display:flex;flex-wrap:wrap;align-items:center;gap:8px 24px;position:relative;overflow:clip}
.pending .row:hover,.pending .row:focus-within{background:var(--hover)}
.pending .row>div{flex:1 1 420px;min-width:0}
.row-title{gap:10px;flex-wrap:wrap;margin-bottom:4px}
.title{font-size:16px;font-weight:600;color:var(--fg)}
.row a::after{content:"";position:absolute;inset:0}
.row:hover a{color:var(--highlight)}
.tag{padding:1px 8px;background:var(--gray);color:var(--sub);border-radius:6px;font-size:12px}
.row .status{margin-left:auto}
/* 一项一个框，折下来的行往里缩，画到框外的字裁掉：值里写什么，都装不成另一项 */
.summary{display:flex;flex-wrap:wrap;gap:4px 6px;margin-bottom:6px;font-size:14px;color:var(--soft)}
.summary div{max-width:100%;padding:0 7px 0 calc(7px + 1.5em);text-indent:-1.5em;border:1px solid var(--line);border-radius:6px;overflow:clip}
.summary dt,.summary dd{display:inline}
.summary dt{color:var(--muted)}
.hidden-char{padding:0 3px;border-radius:4px;background:var(--wait-bg);color:var(--wait);font-family:var(--mono);font-size:.9em}
.mark{color:var(--muted);font-size:12px}
.failed dl,.failed dl div{display:flex;flex-wrap:wrap;gap:4px 16px}
.failed dl{margin-top:4px}
.failed dl div{gap:6px}
.failed dd{color:var(--soft);min-width:0}

/* 审批详情 */
.detail{padding-top:24px;max-width:920px}
.detail:has(.demo-layout){max-width:1120px}
.crumb,.back{font-size:13px;color:var(--muted)}
.crumb{margin-bottom:16px}
.crumb span{margin:0 6px}
.back{margin-top:20px}
.meta{flex-wrap:wrap;gap:6px 16px;margin-top:8px;color:var(--sub)}
.meta .tag{font-size:13px;color:var(--soft);padding-inline:6px}
.review{display:grid;grid-template-columns:minmax(0,1fr);gap:16px}
.meta+.review{margin-top:24px}
.note,.alert{display:flex;gap:10px;padding:12px 16px;color:var(--soft);line-height:1.6;background:var(--note-bg)}
.note .icon{margin-top:2px}
.alert{color:var(--danger);background:var(--danger-bg);border-color:var(--danger-line)}
.section-title{padding:14px 16px;border-bottom:1px solid var(--line);justify-content:space-between;gap:12px;font-size:13px;color:var(--muted)}
.section-title h2{color:var(--fg);flex:none}
table{width:100%;table-layout:fixed;border-spacing:0}
th,td{padding:12px 16px;text-align:left;vertical-align:top;line-height:1.6;border-bottom:1px solid var(--inner);white-space:pre-wrap;overflow-wrap:anywhere;overflow:clip}
th{font-weight:500;color:var(--sub)}
thead th{font-size:13px;background:var(--hover);color:var(--muted)}
thead th:first-child{width:28%}
tbody th{color:var(--soft)}
tbody th code{display:block;color:var(--muted);font-size:12px}
tbody tr:last-child>*{border:0}
.technical{margin-top:16px}
.technical summary{padding:12px 16px;font-size:13px}
.technical summary::before{content:"▸";display:inline-block;margin-right:6px}
.technical[open] summary::before{transform:rotate(90deg)}
.technical dl,.technical>p{padding:0 16px 12px;font-size:13px}
.technical dl div{display:flex;flex-wrap:wrap;gap:2px 12px;padding:6px 0}
.technical dt,.technical>p{color:var(--muted)}
.technical dt{width:92px;flex:none}
.technical dd{flex:1 1 220px;min-width:0}
.args{margin:0 16px 16px;padding:14px;border-radius:8px;border:1px solid var(--inner);background:var(--bg);font-size:12.5px;line-height:1.6;overflow-x:auto;color:var(--soft)}
.decision{padding:16px;justify-content:space-between;gap:16px}
.decision p{font-size:13px;color:var(--muted);margin-top:2px}
.actions{gap:12px}
.actions button{font-size:15px;font-weight:600;width:112px;height:44px;border-radius:10px}
.danger{border:1px solid var(--danger-line);color:var(--danger)}
button.danger:hover{background:var(--danger-bg)}
.primary,.company{background:var(--accent);color:var(--ink);border-color:var(--accent)}
button.primary:hover,.company:hover{background:var(--highlight);color:var(--ink);text-decoration:none}
.message .card{display:grid;grid-template-columns:minmax(0,1fr);gap:16px;padding:24px;max-width:520px;margin:48px auto}
.message .hint{margin:0;font-size:13px}

/* 客户端授权 */
.oauth{max-width:684px}
.oauth .card:not(.list){display:grid;grid-template-columns:minmax(0,1fr);gap:20px;padding:24px}
.oauth .hint{margin:6px 0 0}
.oauth .row{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:8px 16px;align-items:center}
.oauth .row h2,.oauth code{color:var(--fg)}
.oauth .row form{grid-area:1/2/4}
.oauth .row button{padding:7px 14px}
.oauth .actions{justify-content:end}
.oauth .redirect,.oauth .token{display:block;padding:12px 14px;border:1px solid var(--line);border-radius:8px;background:var(--bg)}
.oauth .redirect{direction:ltr;unicode-bidi:isolate;white-space:pre-wrap}
.oauth .token{user-select:all}
.oauth .notice{margin-top:8px;color:var(--wait)}
.oauth h1,.oauth h2{unicode-bidi:isolate}
.oauth .list,.oauth .empty{margin-top:16px}
.oauth .consent-intro,.oauth .consent-footer,.oauth .grant-scope>summary{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.oauth .consent-intro{align-items:flex-start;flex-wrap:nowrap;gap:14px}
.oauth .consent-intro>div:last-child{min-width:0}
.oauth .consent-mark{display:grid;place-items:center;flex:none;width:46px;height:46px;background:var(--green-bg);border-radius:13px;color:var(--accent)}
.oauth .consent h1{font-size:22px;line-height:1.4}
.oauth .consent .hint,.oauth .notice,.oauth .grant-zone{font-size:13px;line-height:1.6}
.oauth .callback .redirect{margin-top:9px}
.oauth .redirect{font-size:12px;color:var(--soft)}
.oauth .notice{display:flex;gap:7px;align-items:baseline}
.oauth .notice::before{content:"!";font:bold 11px/14px var(--mono);text-align:center;border:1px solid;border-radius:50%;width:14px;flex:none}
.oauth .consent-scope,.oauth .consent-footer{border-top:1px solid var(--line);padding-top:18px}
.oauth .consent-footer{justify-content:end}
.oauth .verified-source{color:var(--highlight);font-size:14px;font-weight:550;unicode-bidi:isolate}
.oauth .scope-content{line-height:1.7}
.oauth .scope-item{padding:10px 0;border-bottom:1px solid var(--inner)}
.oauth .scope-item strong{margin-right:8px;font-weight:600}
.oauth .scope-item details p{padding-bottom:4px;color:var(--sub)}
.oauth .scope-write p{display:flex;justify-content:space-between;gap:4px 16px}
.oauth .scope-write strong,.oauth .scope-write span{color:var(--wait)}
.oauth .scope-write span{flex:none;font-size:13px}
.oauth .tool-names{font-size:13px}
.oauth summary{padding-block:9px}
.oauth summary::after{display:inline-block;content:"";width:6px;height:6px;border:solid currentColor;border-width:0 1.5px 1.5px 0;transform:translateY(-2px) rotate(45deg);margin-left:10px;flex:none}
.oauth details[open]>summary::after{transform:translateY(1px) rotate(225deg)}
.oauth .tool-names div{padding-block:4px;color:var(--muted)}
.oauth .tool-names code{font-size:12px;color:var(--soft)}
.oauth .grant-zone{color:var(--muted)}
.oauth .consent .danger{border-color:var(--input);color:var(--fg)}
.oauth .consent .danger:hover{background:var(--gray)}
.oauth .grants .row{gap:12px 18px;padding:22px}
.oauth .grants .row+.row{border-color:var(--line)}
.oauth .grants .row h2{font-size:17px}
.oauth .grants .row form{grid-area:1/2;align-self:start}
.oauth .grants .row button{min-height:40px}
.oauth .grants .row>:not(:first-child,form){grid-column:1/-1}
.oauth .grant-scope{border-top:1px solid var(--line);padding-top:6px}
.oauth .grant-scope>summary{color:var(--fg);font-size:14px;font-weight:550}
.oauth .grant-scope>summary span{color:var(--sub);font-weight:400}
.oauth .grant-scope>summary::after{margin-left:auto}
.oauth .grants .hint{line-height:1.6}
.oauth .grant-times{display:flex;flex-wrap:wrap;gap:4px 20px;font-variant-numeric:tabular-nums}
@media(max-width:600px){
  .oauth .card.consent:not(.list),.oauth .grants .row{padding:16px;gap:16px}
  .oauth .consent h1{font-size:19px}
  .oauth .consent-mark{width:34px;height:34px;border-radius:9px}
  .oauth .consent-intro{gap:10px}
  .oauth .consent-mark svg{width:20px;height:20px}
  .oauth .actions{width:100%}
  .oauth .grants .row button{min-height:44px}
  .oauth .tool-names summary{min-height:44px;padding-block:12px}
}

/* 本轮演示 */
.exercise{display:flex;align-items:center;justify-content:space-between;gap:22px;padding:24px;margin-bottom:20px;border-color:var(--demo-line);background:linear-gradient(110deg,var(--demo-bg),var(--card) 80%)}
.exercise h2{display:flex;align-items:center;gap:7px;color:var(--highlight);margin-bottom:10px;font-size:14px}
.exercise strong{font-size:21px;letter-spacing:-.02em}
.exercise p,.exercise-result p{color:var(--sub);margin-top:5px}
.exercise-button{display:inline-flex;align-items:center;justify-content:center;gap:10px;min-height:44px;padding:10px 22px;font-size:15px;font-weight:600;white-space:nowrap;border-radius:9px}
.exercise a.exercise-button{border:1px solid var(--demo-line);background:var(--green-bg);color:var(--highlight)}
.exercise a.exercise-button:hover{border-color:var(--accent);text-decoration:none}
.exercise-result{margin-top:16px;padding-top:16px;border-top:1px solid var(--line);color:var(--soft)}
.exercise-result>div strong{margin-left:6px;color:var(--fg);font-size:18px}
.exercise-result form{display:flex;justify-content:space-between;align-items:center;gap:16px;margin-top:18px}
.exercise-result form p{font-size:13px}
.exercise-result .replayed{margin-top:14px;color:var(--soft)}
.replayed code{display:inline-block;padding:3px 8px;margin-right:6px;border-radius:6px;background:var(--replay-bg);color:var(--replay)}
@media(max-width:650px){
  .exercise{padding:18px}
  .exercise,.exercise-result form{flex-direction:column;align-items:stretch;gap:14px}
  .exercise-button{width:100%}
  .exercise strong{font-size:18px}
}

.demo-list{margin-bottom:20px}
.demo-list .arrow{color:var(--sub);font-size:22px}
.demo-layout{display:grid;grid-template-columns:minmax(0,1fr) 300px;gap:20px;align-items:start;margin-top:24px}
.demo-outcome{padding:16px}
.demo-outcome p{margin-top:6px;color:var(--sub)}
.demo-audit ol{list-style:none;margin:0;padding:22px 16px}
.demo-audit li{display:grid;position:relative;padding-left:24px;grid-template-columns:1fr auto;gap:3px}
.demo-audit li:not(:last-child){padding-bottom:24px}
.demo-audit li:not(:last-child)::before{content:"";position:absolute;top:12px;bottom:-12px;left:5px;border-left:1px solid var(--input)}
.demo-audit li::after{content:"";position:absolute;top:6px;left:1px;width:7px;height:7px;border-radius:50%;border:1px solid var(--accent);background:var(--card)}
.demo-audit li:last-child::after{background:var(--accent)}
.demo-audit code,.demo-audit time,.demo-audit p{color:var(--muted);font-size:13px}
.demo-audit time{grid-column:1/-1;font-variant-numeric:tabular-nums}
.demo-audit p{border-top:1px solid var(--line);padding:12px 16px}
@media(max-width:900px){.demo-layout{grid-template-columns:minmax(0,1fr);gap:16px}}
@media(max-width:600px){.demo-list .arrow{display:none}.demo-list .row .status{margin-left:0}}

/* 登录 */
.login{max-width:none;padding:0;min-height:100vh;display:flex}
.signin{flex:1;display:flex;flex-direction:column;padding:32px 40px}
.signin .brand{gap:10px;font-size:17px}
.signin .logo{width:24px;height:24px}
.login-center{display:flex;justify-content:center;align-items:center}
.login-center{flex:1;padding:48px 0}
.login-center>div{width:100%;max-width:360px;min-width:0}
.signin h1{font-size:28px;line-height:1.25}
.intro{margin:10px 0 32px;font-size:15px;line-height:1.6;color:var(--muted)}
.company{display:flex;align-items:center;justify-content:center;flex-wrap:wrap;gap:4px 10px;min-height:48px;padding:8px 12px;border-radius:10px;font-size:15px;font-weight:650}
.company+.company{margin-top:10px}
.company .icon{color:inherit;stroke-width:2.2}
.company span{font-weight:500}
.company-hint{margin-top:12px;font-size:13px;color:var(--muted);text-align:center}
.divider,.privacy{font-size:12px;color:var(--dim)}
.divider{display:flex;align-items:center;gap:12px;margin:32px 0 8px}
.divider::before,.divider::after{content:"";flex:1;height:1px;background:var(--line)}
.signin summary{padding:8px 0;text-align:center}
.signin .alert{margin-top:12px}
.stack,label{display:flex;flex-direction:column}
.stack{gap:14px;margin-top:12px}
label{gap:6px;font-size:13px;color:var(--soft)}
input{height:40px;width:100%;min-width:0;font-size:14px;padding:0 12px}
.stack button{height:40px;font-weight:600;background:var(--inner)}
.stack button:hover{background:var(--line)}
.stack .hint{margin:0;font-size:12px}

@media(max-width:900px){
  .signin{padding-inline:24px}
}
@media(max-width:600px){
  .bar,main{padding-inline:16px}
  .bar{height:52px;gap:4px}
  nav~form,.bar:has(nav) .brand{flex:none}
  .bar:has(nav) .brand b{display:none}
  .brand{font-size:15px;gap:8px}
  .brand span{display:none}
  .logo{width:20px;height:20px}
  nav{gap:2px;font-size:13px}
  nav a,.link{padding:6px 8px}
  main,.detail{padding-block:16px 32px}
  h1{font-size:22px}
  h2{font-size:14px}
  .heading{gap:10px}
  .status{padding:2px 9px;font-size:12px}
  .status::before{width:6px;height:6px}
  .row{padding:14px}
  .meta{display:block;line-height:1.7;font-size:13px;color:var(--muted)}
  .meta .tag{font-size:12px}
  .meta>*{display:block}
  .meta+.review{margin-top:16px}
  .note,.alert,.section-title,th,td,.technical summary{padding:12px 14px}
  .note{font-size:13px}
  .note .icon{width:16px;height:16px;margin-top:3px}
  .section-title span{display:none}
  .demo-audit .section-title span,.demo-list .section-title span{display:inline}
  thead th{font-size:12px}
  thead th:first-child{width:32%}
  .decision{display:block;padding:14px}
  .decision p{font-size:12px;margin:4px 0 14px;line-height:1.6}
  .decision h2:only-child{margin-bottom:12px}
  .actions form{flex:1}
  .actions button{width:100%;height:46px}
}
`;

export const WEB_CSS_PATH = `/assets/web.${createHash("sha256").update(WEB_CSS).digest("hex").slice(0, 12)}.css`;
