import { html } from "hono/html";
import type { OAuthGrantInfo } from "./oauth-grants.js";
import { formatTime, page } from "./web-views.js";

export interface ConsentClient {
  clientId: string;
  clientName: string;
  redirectUri: string;
}

export interface ConsentTool {
  name: string;
  effect: "read" | "write";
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
  // Isolate directional text in a self-reported name from the trust label.
  const name = /[\p{Bidi_Control}]/u.test(clientName) ? html`<bdi>${clientName}</bdi>` : clientName;
  return {
    title: html`${name}（${verified ? `已核实：${domain}` : "自称"}）`,
    local,
    source: domain && !verified ? html`<p class="hint">说明文件来自 ${domain}</p>` : "",
  };
}

export function renderOrganization(request: string, organizations: string[]) {
  return page(
    "选择组织",
    {},
    html`<section class="card">
      <h1>选择登录的组织</h1>
      <div>
        ${organizations.map((org) => html`<a class="company" href="/oauth/authorize?request=${request}&amp;org=${encodeURIComponent(org)}">${org}</a>`)}
      </div>
    </section>`,
    "oauth",
  );
}

export function renderConsent(
  client: ConsentClient,
  tools: ConsentTool[],
  request: string,
  csrf: (decision: string) => string,
) {
  const { title, local, source } = identity(client);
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
    html`<section class="card">
      <div>
        <h1>${title}想以你的身份使用 Mortise</h1>
        ${source}
      </div>
      <div>
        <h2>授权后跳回</h2>
        <code class="redirect">${client.redirectUri}</code>
        ${local ? html`<p class="notice">跳回你这台电脑上的程序；本机任何程序都能用这个地址</p>` : ""}
      </div>
      <div>
        <h2>它能做的事</h2>
        <ul class="tools">
          ${tools.map(({ name, effect }) => html`<li>${effect === "read" ? `读：${name}` : `新增 ${name}，要审批`}</li>`)}
        </ul>
        <p class="hint">只能碰你有权限的行</p>
      </div>
      <div class="actions">${form("deny")}${form("allow")}</div>
    </section>`,
    "oauth",
  );
}

type GrantRow = OAuthGrantInfo & { csrf: string };
function grantList(items: GrantRow[], personalOnly = false) {
  if (!items.length) return personalOnly ? "" : html`<p class="empty">还没有已授权的客户端</p>`;
  return html`<ul class="card list">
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
        <p>
          授权时间 ${formatTime(item.createdAt.toISOString())} · 最近使用
          ${item.lastUsedAt ? formatTime(item.lastUsedAt.toISOString()) : "尚未使用"}
        </p>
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
    { logoutCsrf },
    html`
      <h1>已授权的客户端</h1>
      <p class="hint">时间均为北京时间。撤销后，客户端需要重新获得你的授权。</p>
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
