import { html } from "hono/html";
import { APPROVAL_STATUS_TOOL_NAME } from "./config.js";
import type { OAuthGrantInfo } from "./oauth-grants.js";
import { visible } from "./text-views.js";
import { formatTime, page } from "./web-views.js";

export interface ConsentClient {
  clientId: string;
  clientName: string;
  redirectUri: string;
}

export interface ConsentTool {
  name: string;
  /** What the systems file calls it; the tool's own name is shown when there is none. */
  label?: string;
  effect: "read" | "write";
  approvalMode?: "required" | "conditional" | "none";
}

function identity({ clientId, clientName, redirectUri }: ConsentClient) {
  const domain = clientId.startsWith("https://") ? new URL(clientId).hostname : undefined;
  const url = new URL(redirectUri);
  const host = url.hostname.replace(/\.$/, "");
  const local =
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host === "[::1]" ||
    /^127\.\d+\.\d+\.\d+$/.test(host) ||
    /^\[::ffff:7f[\da-f]{2}:/.test(host);
  const verified = domain && url.protocol === "https:" && !local;
  // Keep the client-supplied name separate from the server's domain label.
  const badge = verified ? html`<span class="verified-source">（已核实：${domain}）</span>` : "";
  return {
    title: html`<bdi>${clientName}</bdi>${badge}`,
    local,
    explanation: verified
      ? "已核对客户端说明文件与跳回地址。请确认你信任该来源。"
      : "名称由客户端填写，请确认是你刚发起的连接。",
    source: domain && !verified ? html`<p class="hint">说明文件来自 ${domain}</p>` : "",
  };
}

export function renderOrganization(organizations: { name: string; href: string }[]) {
  return page(
    "选择组织",
    {},
    html`<section class="card">
      <h1>选择登录的组织</h1>
      <div>
        ${organizations.map((org) => html`<a class="company" href="${org.href}">${org.name}</a>`)}
      </div>
    </section>`,
    "oauth",
  );
}

const approvalLabels = {
  required: "需审批",
  conditional: "按条件审批",
  none: "无需审批",
  unknown: "审批规则未知",
};

/** Kinds of data named before the rest go behind a fold. Writes always all show. */
const READS_SHOWN = 4;

function scope(tools: ConsentTool[], grant?: { personal: boolean }) {
  const showStatus = !grant?.personal;
  if (!tools.length && !showStatus) return html`<p class="hint">暂无可用工具</p>`;
  const reads = tools.filter((t) => t.effect === "read");
  const writes = tools.filter((t) => t.effect === "write");
  const title = ({ name, label }: ConsentTool) => html`<bdi>${visible(label ?? name)}</bdi>`;
  const names = (items: ConsentTool[]) =>
    items.map((tool, index) => html`${index ? "、" : ""}${title(tool)}`);
  const statusText = tools.length ? "查询审批进度" : "仅可查询审批状态";
  const body = html`<div class="scope-content">
    ${
      reads.length
        ? html`<div class="scope-item">
            <p>
              <strong>读取 ${reads.length} 类数据</strong>
              ${names(reads.slice(0, READS_SHOWN))}${reads.length > READS_SHOWN ? " 等" : ""}
            </p>
            ${
              reads.length > READS_SHOWN
                ? html`<details>
                    <summary>查看全部 ${reads.length} 类</summary>
                    <p>${names(reads)}</p>
                  </details>`
                : ""
            }
          </div>`
        : ""
    }
    ${
      writes.length
        ? html`<div class="scope-item scope-write">
            <p><strong>写入 ${writes.length} 项</strong></p>
            ${writes.map(
              (tool) =>
                html`<p>
                  ${title(tool)}<span>${approvalLabels[tool.approvalMode ?? "unknown"]}</span>
                </p>`,
            )}
          </div>`
        : ""
    }
    ${
      showStatus
        ? html`<div class="scope-item">
            <p><strong>${statusText}</strong> 不能批准或拒绝</p>
          </div>`
        : ""
    }
    <div class="scope-item"><p>只能碰你有权限的行</p></div>
    <details class="tool-names">
      <summary>查看工具名称</summary>
      ${tools.map(({ name, effect, approvalMode }) => html`<div>${effect === "read" ? "读：" : "写："}<code>${name}</code>${effect === "write" ? `（${approvalLabels[approvalMode ?? "unknown"]}）` : ""}</div>`)}
      ${showStatus ? html`<div>审批状态查询：<code>${APPROVAL_STATUS_TOOL_NAME}</code></div>` : ""}
    </details>
  </div>`;
  if (!grant)
    return html`<div class="consent-scope">
      <h2>能做什么</h2>
      ${body}
    </div>`;
  const counts = [
    reads.length ? `读取 ${reads.length} 类` : "",
    writes.length ? `写入 ${writes.length} 项` : "",
  ].filter(Boolean);
  return html`<details class="grant-scope">
    <summary>权限范围 <span>${counts.join(" · ") || statusText}</span></summary>
    ${body}
  </details>`;
}

export function renderConsent(
  client: ConsentClient,
  tools: ConsentTool[],
  request: string,
  csrf: (decision: string) => string,
) {
  const { title, local, source, explanation } = identity(client);
  const form = (decision: "allow" | "deny") =>
    html`<form method="post" action="/oauth/authorize">
      <input type="hidden" name="request" value="${request}" />
      <input type="hidden" name="csrf" value="${csrf(decision)}" />
      <button
        type="submit"
        class="${decision === "allow" ? "primary" : "danger"}"
        name="decision"
        value="${decision}"
      >
        ${decision === "allow" ? "允许" : "拒绝"}
      </button>
    </form>`;
  return page(
    "确认授权",
    {},
    html`<section class="card consent">
      <div class="consent-intro">
        <div class="consent-mark" aria-hidden="true">
          <svg
            viewBox="0 0 24 24"
            width="25"
            height="25"
            fill="none"
            stroke="currentColor"
            stroke-width="1.7"
            stroke-linecap="round"
            stroke-linejoin="round"
          >
            <rect x="3" y="4" width="18" height="14" rx="3" />
            <path d="m7 8 3 3-3 3m6 0h4M9 21h6" />
          </svg>
        </div>
        <div>
          <h1>${title} 想以你的身份使用 Mortise</h1>
          <p class="hint">${explanation}</p>
          ${source}
        </div>
      </div>
      ${scope(tools)}
      <div class="callback">
        <h2>授权后跳回</h2>
        <code class="redirect">${client.redirectUri}</code>
        ${local ? html`<p class="notice">跳回你这台电脑上的程序；本机任何程序都能用这个地址</p>` : ""}
      </div>
      <div class="consent-footer">
        <div class="actions">${form("deny")}${form("allow")}</div>
      </div>
    </section>`,
    "oauth",
  );
}

type GrantRow = OAuthGrantInfo & { csrf: string; tools: ConsentTool[] };
function grantList(items: GrantRow[], personalOnly = false) {
  if (!items.length) return personalOnly ? "" : html`<p class="empty">还没有已授权的客户端</p>`;
  return html`<ul class="card list grants">
    ${items.map((item) => {
      const client =
        item.personal || item.redirectUri === null
          ? undefined
          : identity({ ...item, redirectUri: item.redirectUri });
      return html`<li class="row">
        <div>
          <h2>${client?.title ?? "个人取数令牌"}</h2>
          ${client?.source ?? ""}
        </div>
        ${item.redirectUri ? html`<code class="redirect">${item.redirectUri}</code>` : ""}
        <p class="grant-times">
          <span>授权时间 ${formatTime(item.createdAt.toISOString())}</span>
          <span
            >最近使用
            ${item.lastUsedAt ? formatTime(item.lastUsedAt.toISOString()) : "尚未使用"}</span
          >
        </p>
        ${scope(item.tools, item)}
        <form
          method="post"
          action="${personalOnly ? "/oauth/personal-token/revoke" : `/oauth/grants/${item.id}/revoke`}"
        >
          <input type="hidden" name="csrf" value="${item.csrf}" />
          ${personalOnly ? html`<input type="hidden" name="id" value="${item.id}" />` : ""}
          <button type="submit" class="danger">${personalOnly ? "作废" : "撤销"}</button>
        </form>
      </li>`;
    })}
  </ul>`;
}

export function renderGrants(items: GrantRow[], logoutCsrf: string) {
  return page(
    "已授权的客户端",
    { logoutCsrf, grants: true, nav: "grants" },
    html`
      <div class="heading">
        <h1>已授权的客户端</h1>
        <span>${items.length} 条授权</span>
      </div>
      <p class="hint">
        权限按每条授权最近核对的角色和当前配置展示。撤销后，客户端需要重新获得你的授权。
      </p>
      <p class="grant-zone">时间均为北京时间。</p>
      ${grantList(items)}
      <p class="back"><a href="/oauth/personal-token">管理个人取数令牌</a> · 需要重新登录</p>
    `,
    "oauth",
  );
}

export function renderPersonalToken(
  days: number,
  items: GrantRow[],
  action: { request: string; csrf: string } | { token: string },
) {
  return page(
    "个人取数令牌",
    {},
    html`<section class="card">
        <div>
          <h1>个人取数令牌</h1>
          <p class="hint">供取数脚本读取你有权限的数据，有效期 ${days} 天。不能写入或审批。</p>
        </div>
        ${
          "token" in action
            ? html`<div>
                <p class="notice">
                  令牌只显示一次。请复制后保存在客户端的环境变量 MORTISE_PERSONAL_TOKEN
                  中，不要发给他人。
                </p>
                <code class="token">${action.token}</code>
              </div>`
            : html`<form class="actions" method="post" action="/oauth/personal-token">
                <input type="hidden" name="request" value="${action.request}" />
                <input type="hidden" name="csrf" value="${action.csrf}" />
                <button class="primary" type="submit">生成令牌</button>
              </form>`
        }
      </section>
      ${
        items.length
          ? html`<p class="hint">时间均为北京时间。</p>
              ${grantList(items, true)}`
          : ""
      }
      <p class="back"><a href="/oauth/grants">已授权的客户端</a></p>`,
    "oauth",
  );
}
