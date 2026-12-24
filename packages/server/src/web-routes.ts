import type { ApprovalDesk, FailedDeliveryReader, WebSessionStore } from "@mortise/core";
import { Hono, type Context, type MiddlewareHandler } from "hono";
import type { LoadedRequestConfig } from "./config.js";
import type { InteractiveDemo } from "./interactive-demo.js";
import type { HttpEnv } from "./http.js";
import {
  consentKind,
  consentRoute,
  mountOAuthConsent,
  type OAuthConsentDependencies,
} from "./oauth-consent.js";
import { freshTraceId } from "./safe-log.js";
import type { Telemetry } from "./telemetry.js";
import type { ToolTexts } from "./tool-labels.js";
import { createWebAuth, type WebAuthSession } from "./web-auth.js";
import {
  createWebOidc,
  OIDC_CALLBACK_PATH,
  OIDC_START_PATH,
  oidcOrganizations,
  OidcLoginFailure,
  OidcNoRole,
} from "./web-oidc.js";
import {
  clearWebCookie,
  parseWebForm,
  requireWebOrigin,
  safeReturnTo,
  WEB_OIDC_COOKIE,
  WebAuthFailure,
} from "./web-security.js";
import {
  type OidcFailureView,
  type PendingListView,
  renderLogin,
  renderOidcFailure,
  renderPendingList,
  renderApprovalDetail,
  renderFailedList,
  renderMessage,
  WEB_TEXT,
  WEB_CSS,
  WEB_CSS_PATH,
} from "./web-views.js";

export interface WebRouteDependencies {
  interactiveDemo?: InteractiveDemo;
  sessions: WebSessionStore;
  failedDeliveries: FailedDeliveryReader;
  now?: () => Date;
}

export const WEB_HEADERS = {
  "content-security-policy":
    "default-src 'none'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'; style-src 'self'",
  "cache-control": "no-store",
  "referrer-policy": "same-origin",
  "x-content-type-options": "nosniff",
} as const;

export const WEB_CSS_CACHE = "public, max-age=31536000, immutable";
const EXERCISE_START = "/approvals/demo/start";

/** Which optional pages this process serves. Named, so that no two of them can be swapped. */
export interface WebFeatures {
  readonly oidc?: boolean;
  readonly consent?: boolean;
  readonly interactive?: boolean;
}

/** Only fixed route labels may enter tracing; IDs and query strings never do. */
export function webRoute(
  path: string,
  { oidc, consent, interactive }: WebFeatures,
): string | undefined {
  path = path.split("?", 1)[0];
  if (["/login", "/logout", "/approvals", "/deliveries/failed", WEB_CSS_PATH].includes(path))
    return path;
  // spec 12's two routes exist only while company login is on.
  if (oidc && (path === OIDC_START_PATH || path === OIDC_CALLBACK_PATH)) return path;
  if (interactive && path === EXERCISE_START) return path;
  if (interactive && /^\/approvals\/[^/]+\/retry$/.test(path)) return "/approvals/{id}/retry";
  if (/^\/approvals\/[^/]+\/decision$/.test(path)) return "/approvals/{id}/decision";
  if (/^\/approvals\/[^/]+$/.test(path)) return "/approvals/{id}";
  return consent ? consentRoute(path) : undefined;
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function webErrorResponse(
  status: number,
  traceId: string,
  target: { path?: string; demoPost?: boolean } = {},
): Promise<Response> {
  // 来源检查可能在路由前就拒绝请求。只用路径中的合法单号构造普通详情链接。
  const requested = target.path?.split("?", 1)[0];
  const oauth = requested !== undefined && consentRoute(requested) !== undefined;
  const path = target.demoPost ? requested : undefined;
  const action = path?.match(/^\/approvals\/([^/]+)\/(?:decision|retry)$/);
  const reopenId = action && uuid.test(action[1]) ? action[1].toLowerCase() : undefined;
  let message =
    status === 503
      ? WEB_TEXT.serviceError
      : oauth
        ? WEB_TEXT.consentFailed
        : "请求未能完成，请刷新页面后重试。";
  if (action || path === EXERCISE_START) {
    const reason = status === 403 ? "表单可能已过期。" : "请求未能完成。";
    message = reason + (reopenId ? "请先核对审批单的最新状态。" : "请返回待审批列表核对最新状态。");
  }
  return new Response(
    String(await renderMessage({ title: "请求失败", message, traceId, reopenId, oauth })),
    {
      status,
      headers: {
        ...WEB_HEADERS,
        "content-type": "text/html; charset=utf-8",
        "x-trace-id": traceId,
      },
    },
  );
}

/** Runs before shared HTTP boundaries so early errors also have web headers and safe HTML. */
export function webResponseBoundary(
  telemetry: Telemetry,
  features: WebFeatures,
): MiddlewareHandler<HttpEnv> {
  return async (c, next) => {
    const route = webRoute(c.req.path, features);
    if (!route) return next();
    const span = telemetry.startRequest(route, c.req.header("traceparent"));
    c.set("traceId", span.spanContext().traceId);
    try {
      await next();
      if (c.res.status >= 400 && !c.res.headers.get("content-type")?.startsWith("text/html")) {
        c.res = await webErrorResponse(
          c.res.status >= 500 ? 503 : c.res.status,
          c.get("traceId")!,
          { path: c.req.path, demoPost: features.interactive && c.req.method === "POST" },
        );
      }
      for (const [name, value] of Object.entries(WEB_HEADERS)) {
        // Only the consent page may add the verified redirect origin to form-action.
        if (
          route === "/oauth/continue" &&
          name === "content-security-policy" &&
          c.res.headers.has(name)
        )
          continue;
        c.header(name, value);
      }
      // The stylesheet path carries a content hash, so a successful response never goes stale.
      if (route === WEB_CSS_PATH && c.res.status === 200) c.header("cache-control", WEB_CSS_CACHE);
      c.header("x-trace-id", c.get("traceId")!);
    } finally {
      span.setAttribute("http.status_code", c.res.status);
      span.end();
    }
  };
}

export function createWebRoutes(options: {
  config: LoadedRequestConfig;
  approvals: ApprovalDesk;
  web: WebRouteDependencies;
  oauthConsent?: OAuthConsentDependencies;
  texts?: ToolTexts;
}): Hono<HttpEnv> {
  const { config, approvals, web } = options;
  const demo = web.interactiveDemo;
  const auth = createWebAuth({ config, sessions: web.sessions, now: web.now });
  const now = web.now ?? (() => new Date());
  const app = new Hono<HttpEnv>();
  const loginLocation = (path: string) =>
    `/login?returnTo=${encodeURIComponent(safeReturnTo(path))}`;
  const oidc = oidcOrganizations(config).length > 0 ? createWebOidc({ config, now }) : undefined;
  const consent =
    options.oauthConsent && oidc && config.oauth?.authorizationServer
      ? mountOAuthConsent(app, {
          dependencies: options.oauthConsent,
          resource: config.oauth,
          auth,
          oidc,
          now,
          csp: WEB_HEADERS["content-security-policy"],
        })
      : undefined;
  // A company-login session is the only kind that decides (approval-decision-channel): the
  // principal came from this OAuth resource's ID token. Token-login sessions only look.
  const companyResource = oidc ? config.oauth?.id : undefined;
  const canDecide = (principal: { via?: string }) =>
    companyResource !== undefined && principal.via === companyResource;
  const chrome = (session: WebAuthSession) => ({
    logoutCsrf: auth.issueFormCsrf(session, "/logout"),
    grants: !!consent && canDecide(session.principal),
  });
  const companies = (returnTo: string) =>
    (oidc?.organizations ?? []).map((organization) => ({
      organization,
      href: `${OIDC_START_PATH}?${new URLSearchParams({ org: organization, returnTo }).toString()}`,
    }));

  app.onError((error, c) => {
    const status = error instanceof WebAuthFailure ? error.status : 503;
    if (status === 401) {
      const path = c.req.path.replace(/\/(?:decision|retry)$/, "");
      return c.redirect(loginLocation(path), 303);
    }
    return webErrorResponse(status, c.get("traceId") ?? freshTraceId(), {
      path: c.req.path,
      demoPost: !!demo && c.req.method === "POST",
    });
  });

  app.get("/login", (c) => {
    // Hono dispatches HEAD through GET handlers: do not mint even a pre-auth nonce.
    if (c.req.method === "HEAD") return c.body(null, 200);
    const challenge = auth.issueLoginChallenge();
    c.header("set-cookie", challenge.setCookie);
    const returnTo = safeReturnTo(c.req.query("returnTo"));
    return c.html(renderLogin({ csrf: challenge.csrf, returnTo, companies: companies(returnTo) }));
  });
  app.post("/login", async (c) => {
    let returnTo = "/approvals";
    try {
      // The browser contract treats missing/empty CSRF as 403. Keep the shared
      // identity protocol unchanged and use its bounded parser for this precheck.
      requireWebOrigin(c.req.raw, config.web!.origin);
      const form = await parseWebForm(c.req.raw.clone(), [
        "integrationId",
        "actorToken",
        "csrf",
        "returnTo",
      ]);
      returnTo = safeReturnTo(form.returnTo);
      if (!form.csrf) throw new WebAuthFailure(403);
      const result = await auth.login(c.req.raw);
      for (const cookie of result.setCookies) c.header("set-cookie", cookie, { append: true });
      return c.redirect(result.location, 303);
    } catch (error) {
      const status = error instanceof WebAuthFailure ? error.status : 503;
      const challenge = auth.issueLoginChallenge();
      c.header("set-cookie", challenge.setCookie);
      return c.html(
        renderLogin({
          csrf: challenge.csrf,
          returnTo,
          companies: companies(returnTo),
          error: status === 503 ? "unavailable" : status === 403 ? "stale" : "invalid",
          ...(status === 503 ? { traceId: c.get("traceId") ?? freshTraceId() } : {}),
        }),
        status,
      );
    }
  });
  app.post("/logout", async (c) => {
    const result = await auth.logout(c.req.raw);
    c.header("set-cookie", result.clearCookie);
    return c.redirect("/login", 303);
  });
  app.get("/approvals", async (c) => {
    const session = await auth.authenticate(c.req.raw);
    if (!session) return c.redirect(loginLocation("/approvals"), 303);
    const items = await approvals.listPending(session.principal, { approversOnly: true });
    let samples: PendingListView["samples"];
    let exercise: PendingListView["exercise"];
    if (demo?.eligible(session.principal) && canDecide(session.principal)) {
      samples = await demo.list(session.principal).catch(() => null);
      if (samples) {
        const approval = await demo.exercise(session.principal).catch(() => null);
        exercise =
          approval === undefined
            ? { startCsrf: auth.issueFormCsrf(session, EXERCISE_START) }
            : approval && { approval };
      }
    }
    return c.html(
      renderPendingList({
        items,
        texts: options.texts,
        viewer: session.principal.userId,
        samples,
        exercise,
        now: now(),
        ...chrome(session),
      }),
    );
  });
  app.get("/approvals/:id", async (c) => {
    const session = await auth.authenticate(c.req.raw);
    if (!session) return c.redirect(loginLocation(c.req.path), 303);
    const id = c.req.param("id").toLowerCase();
    const approval = uuid.test(id)
      ? await approvals.getApproval(session.principal, id, { approversOnly: true })
      : null;
    if (!approval)
      return c.html(
        renderMessage({ title: WEB_TEXT.notFound, message: WEB_TEXT.notFound, ...chrome(session) }),
        404,
      );
    const path = `/approvals/${id}/decision`;
    const selfApproval = session.principal.userId === approval.initiatorId;
    const readOnly =
      !selfApproval && approval.status === "pending" && !canDecide(session.principal);
    const result = await demo?.detail(session.principal, approval);
    const current = now();
    return c.html(
      renderApprovalDetail({
        approval,
        texts: options.texts,
        viewer: session.principal.userId,
        demo: result,
        retryCsrf:
          result?.kind === "verified" &&
          result.exercise === "ready" &&
          Date.parse(approval.expiresAt) > current.getTime()
            ? auth.issueFormCsrf(session, `/approvals/${id}/retry`)
            : undefined,
        now: current,
        ...chrome(session),
        ...(selfApproval ? { notice: WEB_TEXT.selfApproval } : {}),
        ...(readOnly ? { notice: WEB_TEXT.tokenSessionReadOnly } : {}),
        ...(approval.status === "pending" && !selfApproval && !readOnly
          ? {
              decisionCsrf: {
                approved: auth.issueFormCsrf(session, path, "approved"),
                denied: auth.issueFormCsrf(session, path, "denied"),
              },
            }
          : {}),
      }),
    );
  });
  app.get("/deliveries/failed", async (c) => {
    const session = await auth.authenticate(c.req.raw);
    if (!session) return c.redirect(loginLocation("/deliveries/failed"), 303);
    const items = await web.failedDeliveries.listFailed(session.principal);
    return c.html(renderFailedList({ items, limit: 100, ...chrome(session) }));
  });
  app.post("/approvals/:id/decision", async (c) => {
    const session = await auth.authenticate(c.req.raw);
    if (!session) return c.redirect(loginLocation(c.req.path.replace(/\/decision$/, "")), 303);
    const form = await parseWebForm(c.req.raw, ["decision", "csrf"]);
    requireWebOrigin(c.req.raw, config.web!.origin);
    if (!canDecide(session.principal)) throw new WebAuthFailure(403);
    const id = c.req.param("id").toLowerCase();
    if (!uuid.test(id) || (form.decision !== "approved" && form.decision !== "denied"))
      throw new WebAuthFailure(400);
    const path = `/approvals/${id}`;
    auth.verifyFormCsrf(c.req.raw, session, `${path}/decision`, form.csrf, form.decision);
    const result = await approvals.decide(session.principal, id, form.decision);
    if (result.kind === "decided" && result.approval.status === "approved")
      await demo?.afterApproval(session.principal, result.approval);
    return c.redirect(path, 303);
  });
  if (demo) {
    const exercisePrincipal = async (c: Context<HttpEnv>, canonicalPath: string) => {
      const session = await auth.authenticate(c.req.raw);
      if (!session) throw new WebAuthFailure(401);
      if (!canDecide(session.principal) || !demo.eligible(session.principal))
        throw new WebAuthFailure(403);
      if (new URL(c.req.url).search) throw new WebAuthFailure(400);
      const form = await parseWebForm(c.req.raw, ["csrf"]);
      auth.verifyFormCsrf(c.req.raw, session, canonicalPath, form.csrf);
      return session.principal;
    };
    app.post(EXERCISE_START, async (c) => {
      const principal = await exercisePrincipal(c, EXERCISE_START);
      const id = await demo.startExercise(principal);
      if (!id || !uuid.test(id)) throw new WebAuthFailure(503);
      return c.redirect(`/approvals/${id}`, 303);
    });
    app.post("/approvals/:id/retry", async (c) => {
      const id = c.req.param("id").toLowerCase();
      if (!uuid.test(id)) throw new WebAuthFailure(400);
      const principal = await exercisePrincipal(c, `/approvals/${id}/retry`);
      await demo.retryExercise(principal, id);
      return c.redirect(`/approvals/${id}`, 303);
    });
  }
  if (oidc) {
    // spec 12 §用公司账号登录. Every failure: the same page, the oidc cookie cleared, no session
    // created or revoked; 503 only when session storage failed after the old one may be gone, 403
    // with its own sentence when the account is fine but has no role (feishu-login §接口 2).
    const failed = (c: Context<HttpEnv>, reason?: OidcFailureView["reason"], request?: string) => {
      c.header("set-cookie", clearWebCookie(WEB_OIDC_COOKIE));
      const traceId = c.get("traceId") ?? freshTraceId();
      const status = reason === "unavailable" ? 503 : reason === "noRole" ? 403 : 401;
      return c.html(
        renderOidcFailure({
          traceId,
          ...(reason ? { reason } : {}),
          ...(consent && request !== undefined ? { consent: consentKind(request) } : {}),
        }),
        status,
      );
    };
    const notAllowed = async (c: Context<HttpEnv>) => {
      const response = await webErrorResponse(405, c.get("traceId") ?? freshTraceId());
      response.headers.set("allow", "GET");
      return response;
    };
    app.all(OIDC_START_PATH, (c) => {
      // HEAD included: under app.get, Hono would have answered it as a GET.
      if (c.req.method !== "GET") return notAllowed(c);
      try {
        const orgs = c.req.queries("org");
        const result = oidc.start(
          orgs?.length === 1 ? orgs[0] : undefined,
          c.req.query("returnTo"),
        );
        c.header("set-cookie", result.setCookie);
        return c.redirect(result.location, 303);
      } catch {
        return failed(c);
      }
    });
    app.all(OIDC_CALLBACK_PATH, async (c) => {
      if (c.req.method !== "GET") return notAllowed(c);
      let previous;
      let result;
      let resume;
      try {
        // Before the code is spent: a session cookie that does not parse is no session.
        previous = auth.oidcPreviousSession(c.req.raw);
        result = await oidc.callback(c.req.raw);
        if (result.consent) {
          if (!consent) return failed(c);
          resume = consent.resume(result.consent);
        }
      } catch (error) {
        return failed(
          c,
          error instanceof OidcNoRole ? "noRole" : undefined,
          error instanceof OidcLoginFailure ? error.consent : result?.consent?.request,
        );
      }
      try {
        const login = await auth.loginOidc(previous, result.verified);
        const next = resume?.(login.session) ?? result.returnTo;
        c.header("set-cookie", clearWebCookie(WEB_OIDC_COOKIE));
        c.header("set-cookie", login.setCookie, { append: true });
        return c.redirect(next, 303);
      } catch (error) {
        const unavailable = error instanceof WebAuthFailure && error.status === 503;
        return failed(c, unavailable ? "unavailable" : undefined, result.consent?.request);
      }
    });
  }
  app.get(WEB_CSS_PATH, (c) => {
    c.header("content-type", "text/css; charset=utf-8");
    return c.body(WEB_CSS);
  });
  return app;
}
