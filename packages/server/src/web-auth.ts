import { createHash, randomBytes } from "node:crypto";
import type { Principal, WebSessionRecord, WebSessionStore } from "@mortise/core";
import type { IntegrationConfig, LoadedOAuthResource, LoadedRequestConfig } from "./config.js";
import {
  ACTOR_TOKEN_BYTES,
  actorUserId,
  object,
  decodeBase64url,
  identifier,
  roles,
  TENANT_BYTES,
  USER_BYTES,
} from "./identity.js";
import { verifyActorIdentity, type VerifiedOAuthIdToken } from "./token.js";
import { oidcOrganizations } from "./web-oidc.js";
import {
  clearWebCookie,
  equalToken,
  issueMacToken,
  parseWebForm,
  readWebCookie,
  requireWebOrigin,
  safeReturnTo,
  setWebCookie,
  verifyMacToken,
  WEB_COOKIES,
  WEB_LOGIN_COOKIE,
  WEB_OIDC_COOKIES,
  WEB_SESSION_COOKIE,
  WebAuthFailure,
} from "./web-security.js";

export {
  parseWebForm,
  requireWebOrigin,
  safeReturnTo,
  WEB_LOGIN_COOKIE,
  WEB_SESSION_COOKIE,
  WebAuthFailure,
} from "./web-security.js";

export interface WebAuthSession {
  readonly principal: Principal;
  readonly tenantId: string;
  readonly sidHash: string;
  readonly expiresAt: string;
}

function sorted(values: readonly string[]): string[] {
  return [...values].sort();
}

/** Digest only the selected integration's effective trust, including public key bytes. */
export function webTrustDigest(
  config: LoadedRequestConfig,
  integration: IntegrationConfig,
): string {
  const issuers = config.issuers
    .filter((issuer) => integration.issuers.includes(issuer.issuer))
    .map((issuer) => [
      issuer.issuer,
      issuer.audience,
      issuer.jwks.keys
        .map((key) => [
          key.kid,
          key.algorithm,
          key.key.export({ type: "spki", format: "der" }).toString("base64url"),
        ])
        .sort((a, b) =>
          JSON.stringify(a) < JSON.stringify(b)
            ? -1
            : JSON.stringify(a) > JSON.stringify(b)
              ? 1
              : 0,
        ),
    ])
    .sort((a, b) =>
      JSON.stringify(a) < JSON.stringify(b) ? -1 : JSON.stringify(a) > JSON.stringify(b) ? 1 : 0,
    );
  const service = integration.serviceAccount;
  const value = [
    "web-trust-v1",
    integration.id,
    integration.credentialSha256,
    sorted(integration.tenantIds),
    sorted(integration.tools),
    sorted(integration.issuers),
    service === undefined
      ? null
      : [
          service.tenantId,
          service.userId,
          service.role,
          Object.entries(service.rolesBySystem ?? {}).sort(([a], [b]) =>
            a < b ? -1 : a > b ? 1 : 0,
          ),
        ],
    issuers,
  ];
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function byJson(a: unknown, b: unknown): number {
  const left = JSON.stringify(a);
  const right = JSON.stringify(b);
  return left < right ? -1 : left > right ? 1 : 0;
}

/**
 * spec 12 §用公司账号登录: what a company-login session trusts. Changing any of these (role
 * order included: it decides which role wins, D2) ends every such session; set orders do not.
 */
export function webOAuthTrustDigest(oauth: LoadedOAuthResource): string {
  const value = [
    "web-oauth-trust-v1",
    oauth.id,
    oauth.issuer,
    oauth.resource,
    oauth.jwks.keys
      .map((key) => [
        key.kid,
        key.algorithm,
        key.key.export({ type: "spki", format: "der" }).toString("base64url"),
      ])
      .sort(byJson),
    oauth.web === undefined ? null : [oauth.web.authorizationEndpoint, oauth.web.tokenEndpoint],
    Object.entries(oauth.organizations)
      .map(([name, org]) => [
        name,
        org.tenantId,
        sorted(org.clients),
        org.webClientId ?? null,
        sorted(org.kids),
        org.roles.map((m) => [
          m.casdoor,
          m.role,
          Object.entries(m.rolesBySystem ?? {}).sort(byJson),
        ]),
      ])
      .sort(byJson),
  ];
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

/** Whose rules a stored or new Principal must meet: an integration, or the OAuth resource. */
type PrincipalSource = Pick<IntegrationConfig, "id" | "tenantIds" | "issuers">;

/** A company-login Principal: via oauth.id, iss Casdoor's, tenant of an organization with web login. */
function oauthSource(config: LoadedRequestConfig, via: unknown): PrincipalSource | undefined {
  const oauth = config.oauth;
  const organizations = oidcOrganizations(config);
  if (!oauth || organizations.length === 0 || via !== oauth.id) return undefined;
  return {
    id: oauth.id,
    tenantIds: organizations.map((name) => oauth.organizations[name].tenantId),
    issuers: [oauth.issuer],
  };
}

/** Where a session cookie points: its tenant and the hash of its sid. */
export interface WebSessionLocator {
  readonly tenantId: string;
  readonly sidHash: string;
}

function parseSessionCookie(value: string): WebSessionLocator {
  const parts = value.split(".");
  if (parts.length !== 3 || parts[0] !== "v1") throw new WebAuthFailure(400);
  try {
    const tenant = decodeBase64url(parts[1]);
    const sid = decodeBase64url(parts[2]);
    const tenantId = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(tenant);
    if (
      !identifier(tenantId, TENANT_BYTES) ||
      Buffer.from(tenantId).toString("base64url") !== parts[1] ||
      sid.length !== 32
    )
      throw new Error();
    return { tenantId, sidHash: createHash("sha256").update(sid).digest("hex") };
  } catch {
    throw new WebAuthFailure(400);
  }
}

function validPrincipal(
  value: unknown,
  tenantId: string,
  integration: PrincipalSource,
): value is Principal {
  if (!object(value)) return false;
  const p = value as Record<string, unknown>;
  if (
    Object.keys(p).some(
      (key) => !["tenantId", "userId", "role", "via", "rolesBySystem"].includes(key),
    ) ||
    p.tenantId !== tenantId ||
    !identifier(p.userId, USER_BYTES) ||
    !(p.userId as string).startsWith("actor:") ||
    !identifier(p.role, USER_BYTES) ||
    p.via !== integration.id ||
    !identifier(p.via, 128) ||
    !integration.tenantIds.includes(tenantId)
  )
    return false;
  if (
    p.rolesBySystem !== undefined &&
    (!roles(p.rolesBySystem) ||
      Object.values(p.rolesBySystem).some((role) => !identifier(role, USER_BYTES)))
  )
    return false;
  if (Buffer.byteLength(JSON.stringify(p)) > ACTOR_TOKEN_BYTES) return false;
  try {
    const subject: unknown = JSON.parse(
      new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
        decodeBase64url((p.userId as string).slice(6)),
      ),
    );
    return (
      Array.isArray(subject) &&
      subject.length === 2 &&
      identifier(subject[0]) &&
      identifier(subject[1]) &&
      integration.issuers.includes(subject[0]) &&
      actorUserId(subject[0], subject[1]) === p.userId
    );
  } catch {
    return false;
  }
}

function validRecord(
  record: WebSessionRecord,
  tenantId: string,
  sidHash: string,
  config: LoadedRequestConfig,
  now: number,
): boolean {
  if (
    !object(record) ||
    Object.keys(record).some(
      (key) =>
        ![
          "tenantId",
          "sidHash",
          "principal",
          "trustDigest",
          "createdAt",
          "actorExpiresAt",
          "expiresAt",
          "revokedAt",
        ].includes(key),
    ) ||
    record.tenantId !== tenantId ||
    record.sidHash !== sidHash ||
    record.revokedAt !== undefined ||
    !/^[0-9a-f]{64}$/.test(record.trustDigest)
  )
    return false;
  const integration = config.integrations.find((i) => i.id === record.principal?.via);
  const source = integration ?? oauthSource(config, record.principal?.via);
  if (!source || !validPrincipal(record.principal, tenantId, source)) return false;
  for (const value of [record.createdAt, record.actorExpiresAt, record.expiresAt]) {
    if (
      typeof value !== "string" ||
      !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value) ||
      !Number.isFinite(Date.parse(value)) ||
      new Date(value).toISOString() !== value
    )
      return false;
  }
  const created = Date.parse(record.createdAt);
  const actorExp = Date.parse(record.actorExpiresAt);
  const expires = Date.parse(record.expiresAt);
  if (
    !Number.isFinite(created) ||
    !Number.isFinite(actorExp) ||
    !Number.isFinite(expires) ||
    created >= expires ||
    expires > actorExp ||
    expires > created + 15 * 60_000 ||
    now >= expires
  )
    return false;
  return (
    record.trustDigest ===
    (integration ? webTrustDigest(config, integration) : webOAuthTrustDigest(config.oauth!))
  );
}

export function createWebAuth(options: {
  config: LoadedRequestConfig;
  sessions: WebSessionStore;
  now?: () => Date;
}) {
  const { config, sessions } = options;
  if (!config.web || config.web.csrfKey.length !== 32)
    throw new Error("Web authentication disabled.");
  const { origin, csrfKey } = config.web;
  const now = options.now ?? (() => new Date());
  const seconds = () => Math.floor(now().getTime() / 1000);
  const cookies = oidcOrganizations(config).length > 0 ? WEB_OIDC_COOKIES : WEB_COOKIES;

  function sessionLocator(request: Request): WebSessionLocator | null {
    const cookie = readWebCookie(request, WEB_SESSION_COOKIE, cookies);
    return cookie === null ? null : parseSessionCookie(cookie);
  }

  async function authenticate(request: Request): Promise<WebAuthSession | null> {
    const locator = sessionLocator(request);
    return locator === null ? null : lookup(locator);
  }

  async function lookup(locator: WebSessionLocator): Promise<WebAuthSession | null> {
    let record: WebSessionRecord | null;
    try {
      record = await sessions.find(locator.tenantId, locator.sidHash);
    } catch {
      throw new WebAuthFailure(503);
    }
    if (!record || !validRecord(record, locator.tenantId, locator.sidHash, config, now().getTime()))
      return null;
    return {
      principal: record.principal,
      tenantId: locator.tenantId,
      sidHash: locator.sidHash,
      expiresAt: record.expiresAt,
    };
  }

  function issueLoginChallenge(): { csrf: string; setCookie: string } {
    const csrf = issueMacToken(csrfKey, ["login", origin], seconds() + 300);
    return { csrf, setCookie: setWebCookie(WEB_LOGIN_COOKIE, csrf, 300) };
  }

  function issueFormCsrf(session: WebAuthSession, canonicalPath: string, decision = ""): string {
    const expires = Math.min(seconds() + 300, Math.floor(Date.parse(session.expiresAt) / 1000));
    if (expires <= seconds()) throw new WebAuthFailure(401);
    return issueMacToken(
      csrfKey,
      ["web-form", origin, session.tenantId, session.sidHash, "POST", canonicalPath, decision],
      expires,
    );
  }

  function verifyFormCsrf(
    request: Request,
    session: WebAuthSession,
    canonicalPath: string,
    csrf: string,
    decision = "",
  ): void {
    requireWebOrigin(request, origin);
    if (typeof csrf !== "string") throw new WebAuthFailure(403);
    const exp = Math.min(seconds() + 300, Math.floor(Date.parse(session.expiresAt) / 1000));
    verifyMacToken(
      csrfKey,
      ["web-form", origin, session.tenantId, session.sidHash, "POST", canonicalPath, decision],
      csrf,
      seconds(),
      exp,
    );
  }

  async function login(request: Request): Promise<{
    session: WebAuthSession;
    setCookies: [string, string];
    location: string;
  }> {
    requireWebOrigin(request, origin);
    const form = await parseWebForm(request, ["integrationId", "actorToken", "csrf", "returnTo"]);
    if (
      !form.integrationId ||
      !form.actorToken ||
      !form.csrf ||
      form.returnTo === undefined ||
      Buffer.byteLength(form.actorToken) > ACTOR_TOKEN_BYTES
    )
      throw new WebAuthFailure(400);
    const challenge = readWebCookie(request, WEB_LOGIN_COOKIE, cookies);
    if (!challenge || !equalToken(challenge, form.csrf)) throw new WebAuthFailure(403);
    verifyMacToken(csrfKey, ["login", origin], challenge, seconds(), seconds() + 300);
    const integration = config.integrations.find((i) => i.id === form.integrationId);
    if (!integration) throw new WebAuthFailure(401);
    let verified;
    try {
      verified = verifyActorIdentity(config, integration, form.actorToken, seconds());
    } catch {
      throw new WebAuthFailure(401);
    }
    if (!validPrincipal(verified.principal, verified.principal.tenantId, integration))
      throw new WebAuthFailure(401);
    const fresh = await replaceSession(
      sessionLocator(request),
      verified.principal,
      new Date(verified.expiresAt * 1000),
      webTrustDigest(config, integration),
    );
    return {
      session: fresh.session,
      setCookies: [fresh.setCookie, clearWebCookie(WEB_LOGIN_COOKIE)],
      location: safeReturnTo(form.returnTo),
    };
  }

  /**
   * 03: with a verified identity in hand, revoke this browser's current session, then create a
   * fresh sid; a cookie comes only after both succeed. Expiry is min(actor exp, 15 minutes).
   * The expiry check runs before the revoke, so a login that cannot finish revokes nothing.
   */
  async function replaceSession(
    current: WebSessionLocator | null,
    principal: Principal,
    actorExpiresAt: Date,
    trustDigest: string,
  ): Promise<{ session: WebAuthSession; setCookie: string }> {
    const created = now();
    const expiresAt = new Date(Math.min(actorExpiresAt.getTime(), created.getTime() + 15 * 60_000));
    // Less than one whole second would give a cookie with Max-Age 0.
    if (expiresAt.getTime() - created.getTime() < 1000) throw new WebAuthFailure(401);
    const old = current === null ? null : await lookup(current);
    if (old) {
      try {
        await sessions.revoke(old.tenantId, old.sidHash);
      } catch {
        throw new WebAuthFailure(503);
      }
    }
    const sid = randomBytes(32);
    const sidHash = createHash("sha256").update(sid).digest("hex");
    const record: Omit<WebSessionRecord, "revokedAt"> = {
      tenantId: principal.tenantId,
      sidHash,
      principal,
      trustDigest,
      createdAt: created.toISOString(),
      actorExpiresAt: actorExpiresAt.toISOString(),
      expiresAt: expiresAt.toISOString(),
    };
    try {
      await sessions.create(record);
    } catch {
      throw new WebAuthFailure(503);
    }
    const remaining = Math.floor((expiresAt.getTime() - now().getTime()) / 1000);
    if (remaining <= 0) throw new WebAuthFailure(401);
    return {
      session: {
        principal: record.principal,
        tenantId: record.tenantId,
        sidHash,
        expiresAt: record.expiresAt,
      },
      setCookie: setWebCookie(
        WEB_SESSION_COOKIE,
        `v1.${Buffer.from(record.tenantId).toString("base64url")}.${sid.toString("base64url")}`,
        remaining,
      ),
    };
  }

  /**
   * spec 12 §用公司账号登录: the callback reads this before the code is spent. A session cookie
   * that does not parse is no session: nothing to revoke, and the new session cookie replaces it.
   */
  function oidcPreviousSession(request: Request): WebSessionLocator | null {
    const cookie = readWebCookie(request, WEB_SESSION_COOKIE, cookies);
    if (cookie === null) return null;
    try {
      return parseSessionCookie(cookie);
    } catch {
      return null;
    }
  }

  /** spec 12 §用公司账号登录（建会话）: 03's session for a verified Casdoor ID token. */
  async function loginOidc(
    previous: WebSessionLocator | null,
    verified: VerifiedOAuthIdToken,
  ): Promise<{ session: WebAuthSession; setCookie: string }> {
    const source = oauthSource(config, verified.principal.via);
    if (!source || !validPrincipal(verified.principal, verified.principal.tenantId, source))
      throw new WebAuthFailure(401);
    return replaceSession(
      previous,
      verified.principal,
      new Date(verified.expiresAt * 1000),
      webOAuthTrustDigest(config.oauth!),
    );
  }

  async function logout(request: Request): Promise<{ clearCookie: string }> {
    requireWebOrigin(request, origin);
    const form = await parseWebForm(request, ["csrf"]);
    const session = await authenticate(request);
    if (!session) throw new WebAuthFailure(401);
    verifyFormCsrf(request, session, "/logout", form.csrf);
    try {
      await sessions.revoke(session.tenantId, session.sidHash);
    } catch {
      throw new WebAuthFailure(503);
    }
    return { clearCookie: clearWebCookie(WEB_SESSION_COOKIE) };
  }

  return {
    authenticate,
    issueLoginChallenge,
    issueFormCsrf,
    verifyFormCsrf,
    login,
    oidcPreviousSession,
    loginOidc,
    logout,
  };
}
