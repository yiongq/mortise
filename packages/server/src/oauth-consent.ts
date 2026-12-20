import { randomBytes } from "node:crypto";
import type { Principal } from "@mortise/core";
import type { Context, Hono } from "hono";
import type { Pool } from "pg";
import type { LoadedOAuthResource } from "./config.js";
import type { HttpEnv } from "./http.js";
import { fetchOAuthMetadata } from "./oauth-fetch.js";
import type { OAuthGrants } from "./oauth-grants.js";
import {
  authorization,
  clientLocation,
  metadataClient,
  type Authorization,
} from "./oauth-metadata.js";
import {
  renderConsent,
  renderGrants,
  renderOrganization,
  renderPersonalToken,
  type ConsentTool,
} from "./oauth-views.js";
import type { createWebAuth, WebAuthSession } from "./web-auth.js";
import type { createWebOidc } from "./web-oidc.js";
import {
  equalToken,
  parseWebForm,
  readWebCookie,
  WEB_LOGIN_COOKIE,
  WEB_OIDC_COOKIES,
  WebAuthFailure,
} from "./web-security.js";
import { renderMessage } from "./web-views.js";

export interface OAuthConsentDependencies {
  pool: Pool;
  grants: OAuthGrants;
  allowedTools: (principal: Principal) => ConsentTool[];
  metadata?: (url: string) => Promise<unknown>;
}

const AUTHORIZE = "/oauth/authorize";
const CONTINUE = "/oauth/continue";
const GRANTS = "/oauth/grants";
const REVOKE = "/oauth/grants/{id}/revoke";
const PERSONAL = "/oauth/personal-token";
const VOID = "/oauth/personal-token/revoke";

export function consentRoute(path: string) {
  if ([AUTHORIZE, CONTINUE, GRANTS, PERSONAL, VOID].includes(path)) return path;
  if (/^\/oauth\/grants\/[^/]+\/revoke$/.test(path)) return REVOKE;
}

type Target =
  | { kind: "client"; request: Authorization }
  | { kind: "personal" }
  | { kind: "grants" };
type Binding = { checkedAt: Date; sidHash: string; organization: string; refreshToken: string };
type Entry = { target: Target; expires: number } & (
  | { stage: "choose"; challenge: string }
  | { stage: "login" }
  | { stage: "continue" | "submit"; binding: Binding }
);

type CompanyLogin = ReturnType<typeof createWebOidc>;
type CompanyAuth = ReturnType<typeof createWebAuth>;

/** No durable request or browser copy. A restart fails closed, so one flow stays on one process. */
export function mountOAuthConsent(
  app: Hono<HttpEnv>,
  options: {
    dependencies: OAuthConsentDependencies;
    resource: LoadedOAuthResource;
    auth: CompanyAuth;
    oidc: CompanyLogin;
    now: () => Date;
    csp: string;
  },
) {
  const { resource, auth, oidc, csp } = options;
  const { pool, grants, allowedTools, metadata = fetchOAuthMetadata } = options.dependencies;
  const { readTools, personalTokenDays } = resource.authorizationServer!;
  const now = () => options.now().getTime();
  const entries = new Map<string, { entry: Entry; timer: NodeJS.Timeout }>();
  const invalid = (c: Context<HttpEnv>) =>
    c.html(
      renderMessage({
        title: "无法确认授权",
        message: "授权请求无效或已过期，请回到客户端重新发起授权。",
      }),
      400,
    );
  function remove(id: string) {
    clearTimeout(entries.get(id)?.timer);
    entries.delete(id);
  }
  function store(entry: Entry, id = randomBytes(32).toString("base64url")) {
    const remaining = entry.expires - now();
    if (remaining <= 0) throw new WebAuthFailure(400);
    if (entries.size >= 512) {
      for (const [id, current] of entries) if (current.entry.expires <= now()) remove(id);
      if (entries.size >= 512) throw new WebAuthFailure(503);
    }
    const timer = setTimeout(() => entries.delete(id), remaining).unref();
    entries.set(id, { entry, timer });
    return id;
  }
  function get(id: string) {
    const entry = entries.get(id)?.entry;
    if (!entry || entry.expires <= now()) throw new WebAuthFailure(400);
    return entry;
  }
  function begin(c: Context<HttpEnv>, target: Target, expires = now() + 600_000, org?: string) {
    if (!org && oidc.organizations.length > 1) {
      const challenge = auth.issueLoginChallenge();
      const id = store({ stage: "choose", target, expires, challenge: challenge.csrf });
      c.header("set-cookie", challenge.setCookie);
      return c.html(renderOrganization(id, oidc.organizations));
    }
    const id = store({ stage: "login", target, expires });
    const login = oidc.start(org ?? oidc.organizations[0], `${CONTINUE}?request=${id}`, true);
    c.header("set-cookie", login.setCookie);
    return c.redirect(login.location, 303);
  }

  /** Called only after verification of the signed login cookie, state, nonce and fresh auth_time. */
  function resume(login: NonNullable<Awaited<ReturnType<CompanyLogin["callback"]>>["consent"]>) {
    const { requestId, organization, refreshToken } = login;
    const entry = get(requestId);
    if (entry.stage !== "login" || (entry.target.kind !== "grants" && !refreshToken))
      throw new WebAuthFailure(400);
    remove(requestId);
    const checkedAt = options.now();
    return (session: WebAuthSession) => {
      const binding = {
        checkedAt,
        sidHash: session.sidHash,
        organization,
        refreshToken: entry.target.kind === "grants" ? "" : refreshToken!,
      };
      store({ ...entry, stage: "continue", binding }, requestId);
    };
  }

  async function company(request: Request) {
    const session = await auth.authenticate(request);
    return session?.principal.via === resource.id ? session : null;
  }
  async function requiredSession(request: Request) {
    const session = await company(request);
    if (!session) throw new WebAuthFailure(403);
    return session;
  }
  function consume(id: string, stage: "continue" | "submit", session: WebAuthSession) {
    const entry = get(id);
    if (entry.stage !== stage || entry.binding.sidHash !== session.sidHash)
      throw new WebAuthFailure(400);
    remove(id);
    return entry;
  }
  async function rows(session: WebAuthSession, personal = false) {
    const list = await grants.list(session.principal);
    return list
      .filter((item) => !personal || item.personal)
      .map(({ principal, ...item }) => {
        // 各连接独立续期，不能用本次网页登录的角色代替授权记录里的角色。
        const tools = allowedTools(principal);
        return {
          ...item,
          tools: item.personal
            ? tools.filter((tool) => tool.effect === "read" && readTools.includes(tool.name))
            : tools,
          csrf: auth.issueFormCsrf(session, personal ? VOID : REVOKE),
        };
      });
  }

  app.get(AUTHORIZE, async (c) => {
    if (c.req.method !== "GET") return c.body(null, 405);
    const query = new URL(c.req.url).searchParams;
    if (query.has("request")) {
      const id = query.get("request")!;
      const org = query.get("org");
      const entry = get(id);
      const cookie = readWebCookie(c.req.raw, WEB_LOGIN_COOKIE, WEB_OIDC_COOKIES);
      if (
        entry.stage !== "choose" ||
        !org ||
        !oidc.organizations.includes(org) ||
        !cookie ||
        !equalToken(cookie, entry.challenge)
      )
        throw new WebAuthFailure(400);
      remove(id);
      return begin(c, entry.target, entry.expires, org);
    }
    const request = await authorization(pool, query, resource.resource);
    if (!request) return invalid(c);
    if (request.clientName && !request.valid)
      return c.redirect(clientLocation(request, { error: "invalid_request" }), 303);
    return begin(c, { kind: "client", request });
  });

  app.get(CONTINUE, async (c) => {
    if (c.req.method !== "GET") return c.body(null, 405);
    const ids = c.req.queries("request");
    const session = await company(c.req.raw);
    if (!session || ids?.length !== 1) return invalid(c);
    const entry = consume(ids[0], "continue", session);
    const { target } = entry;
    if (target.kind === "grants") return c.redirect(GRANTS, 303);
    if (target.kind === "personal") {
      if (!readTools.length)
        return c.html(renderMessage({ title: "个人取数令牌", message: "现在没有可读的工具" }));
      const request = store({ ...entry, stage: "submit" });
      return c.html(
        renderPersonalToken(personalTokenDays, await rows(session, true), {
          request,
          csrf: auth.issueFormCsrf(session, PERSONAL, request),
        }),
      );
    }
    const { request } = target;
    if (!request.clientName) {
      try {
        request.clientName = await metadataClient(request, metadata);
      } catch {
        return c.html(
          renderMessage({ title: "无法确认授权", message: "取不到这个客户端的说明文件" }),
          400,
        );
      }
      if (!request.clientName) return invalid(c);
    }
    if (!request.valid)
      return c.redirect(clientLocation(request, { error: "invalid_request" }), 303);
    const tools = allowedTools(session.principal);
    if (!tools.length)
      return c.html(
        renderMessage({ title: "暂无可用工具", message: "你的账号还没有可用的工具，请找管理员" }),
      );
    const id = store({ ...entry, stage: "submit" });
    const origin = new URL(request.redirectUri).origin;
    c.header(
      "content-security-policy",
      csp.replace("form-action 'self'", `form-action 'self' ${origin}`),
    );
    return c.html(
      renderConsent({ ...request, clientName: request.clientName }, tools, id, (decision) =>
        auth.issueFormCsrf(session, AUTHORIZE, `${id}:${decision}`),
      ),
    );
  });

  app.post(AUTHORIZE, async (c) => {
    const session = await requiredSession(c.req.raw);
    const form = await parseWebForm(c.req.raw, ["csrf", "request", "decision"]);
    auth.verifyFormCsrf(
      c.req.raw,
      session,
      AUTHORIZE,
      form.csrf,
      `${form.request}:${form.decision}`,
    );
    const { binding, target } = consume(form.request, "submit", session);
    if (target.kind !== "client") return invalid(c);
    const { request } = target;
    if (form.decision === "deny")
      return c.redirect(clientLocation(request, { error: "access_denied" }), 303);
    if (form.decision !== "allow" || !request.clientName) return invalid(c);
    const code = await grants.issue({
      principal: session.principal,
      organization: binding.organization,
      refreshToken: binding.refreshToken,
      checkedAt: binding.checkedAt,
      clientId: request.clientId,
      clientName: request.clientName,
      redirectUri: request.redirectUri,
      codeChallenge: request.codeChallenge,
    });
    if (!code) return invalid(c);
    return c.redirect(clientLocation(request, { code }), 303);
  });

  app.get(GRANTS, async (c) => {
    if (c.req.method !== "GET") return c.body(null, 405);
    const session = await company(c.req.raw);
    if (!session) return begin(c, { kind: "grants" });
    return c.html(renderGrants(await rows(session), auth.issueFormCsrf(session, "/logout")));
  });
  app.get(PERSONAL, (c) => {
    if (c.req.method !== "GET") return c.body(null, 405);
    return begin(c, { kind: "personal" });
  });
  app.post(PERSONAL, async (c) => {
    const session = await requiredSession(c.req.raw);
    const form = await parseWebForm(c.req.raw, ["csrf", "request"]);
    auth.verifyFormCsrf(c.req.raw, session, PERSONAL, form.csrf, form.request);
    const { binding, target } = consume(form.request, "submit", session);
    if (target.kind !== "personal" || !readTools.length) return invalid(c);
    const token = await grants.issuePersonal({
      principal: session.principal,
      organization: binding.organization,
      refreshToken: binding.refreshToken,
      checkedAt: binding.checkedAt,
    });
    return c.html(renderPersonalToken(personalTokenDays, await rows(session, true), { token }));
  });
  async function revoke(c: Context<HttpEnv>, grantId?: string) {
    const session = await requiredSession(c.req.raw);
    const personal = grantId === undefined;
    const form = await parseWebForm(c.req.raw, personal ? ["csrf", "id"] : ["csrf"]);
    auth.verifyFormCsrf(c.req.raw, session, personal ? VOID : REVOKE, form.csrf);
    const id = grantId ?? form.id;
    if (
      !id ||
      !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id) ||
      !(await grants.revoke(session.principal, id, personal))
    )
      return c.html(renderMessage({ title: "找不到授权", message: "找不到这条授权。" }), 404);
    return c.redirect(GRANTS, 303);
  }
  app.post("/oauth/grants/:id/revoke", (c) => revoke(c, c.req.param("id")));
  app.post(VOID, (c) => revoke(c));

  return { resume };
}
