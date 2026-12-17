// 来源：mcp-foundry · packages/server/src/token.ts · 5a53f06
// Copyright (c) 2026 yiongq. MIT License; full notice in NOTICE.
// 改动：移除HS256与可选绑定；严格解码/声明/时钟/算法，统一配置绑定和D23映射；加 Casdoor 访问令牌和 ID 令牌验证（spec 12）。
import { createPrivateKey, createPublicKey, sign, timingSafeEqual, verify } from "node:crypto";
import type { Principal } from "@mortise/core";
import type {
  IdentityConfig,
  IntegrationConfig,
  LoadedOAuthResource,
  TrustedIssuer,
} from "./config.js";
import {
  ACTOR_TOKEN_BYTES,
  actorUserId,
  assertIdentifier,
  decodeBase64url,
  decodeJsonObject,
  identifier,
  object,
  roles,
  SCOPE_TOKEN,
  TENANT_BYTES,
} from "./identity.js";

export const TENANT_CLAIM = "urn:mortise:tenant";
export const ROLE_CLAIM = "urn:mortise:role";
export const ROLES_CLAIM = "urn:mortise:roles";
export interface ActorClaims {
  iss: string;
  aud: string;
  sub: string;
  iat: number;
  exp: number;
  nbf?: number;
  jti: string;
  client_id: string;
  [TENANT_CLAIM]: string;
  [ROLE_CLAIM]: string;
  [ROLES_CLAIM]?: Record<string, string>;
}

export class IdentityFailure extends Error {
  constructor(readonly status: 401 | 403 = 401) {
    super(status === 401 ? "认证失败" : "访问被拒绝");
  }
}

/**
 * The one failure a caller may tell apart from the others: a valid OAuth access token that
 * lacks `requiredScope`, so /mcp can answer `error="insufficient_scope"` (spec 12 §PRM 和 401).
 * It is still an IdentityFailure(403) with the same message as a role mismatch, and carries no
 * claim, scope or reason text. Every 401 is a plain IdentityFailure(), whatever the cause.
 */
export class InsufficientScope extends IdentityFailure {
  constructor() {
    super(403);
  }
}

/** Called after verification, or before signing; returns only the validated claims. */
export function validateActorClaims(
  value: unknown,
  integration: IntegrationConfig,
  issuer: TrustedIssuer,
  now: number,
): ActorClaims {
  if (!object(value) || !Number.isSafeInteger(now)) throw new IdentityFailure();
  for (const key of ["iss", "aud", "sub", "jti", "client_id", TENANT_CLAIM, ROLE_CLAIM])
    if (!identifier(value[key], key === TENANT_CLAIM ? TENANT_BYTES : Infinity))
      throw new IdentityFailure();
  if (
    value.iss !== issuer.issuer ||
    value.aud !== issuer.audience ||
    !integration.issuers.includes(issuer.issuer) ||
    value.client_id !== integration.id
  )
    throw new IdentityFailure();
  const { iat, exp, nbf } = value;
  if (
    typeof iat !== "number" ||
    !Number.isSafeInteger(iat) ||
    typeof exp !== "number" ||
    !Number.isSafeInteger(exp) ||
    exp - iat <= 0 ||
    exp - iat > 3600 ||
    iat > now + 30 ||
    now >= exp ||
    (nbf !== undefined &&
      (typeof nbf !== "number" ||
        !Number.isSafeInteger(nbf) ||
        nbf < iat ||
        nbf > exp ||
        nbf > now + 30))
  )
    throw new IdentityFailure();
  if (value[ROLES_CLAIM] !== undefined && !roles(value[ROLES_CLAIM])) throw new IdentityFailure();
  try {
    actorUserId(value.iss as string, value.sub as string);
  } catch {
    throw new IdentityFailure();
  }
  // A 403 can only be produced after all signature-independent claims are valid.
  if (!integration.tenantIds.includes(value[TENANT_CLAIM] as string))
    throw new IdentityFailure(403);
  return {
    iss: value.iss as string,
    aud: value.aud as string,
    sub: value.sub as string,
    iat,
    exp,
    ...(nbf === undefined ? {} : { nbf: nbf as number }),
    jti: value.jti as string,
    client_id: value.client_id as string,
    [TENANT_CLAIM]: value[TENANT_CLAIM] as string,
    [ROLE_CLAIM]: value[ROLE_CLAIM] as string,
    ...(value[ROLES_CLAIM] === undefined
      ? {}
      : { [ROLES_CLAIM]: { ...(value[ROLES_CLAIM] as Record<string, string>) } }),
  };
}

function principal(claims: ActorClaims, via: string): Principal {
  return {
    tenantId: claims[TENANT_CLAIM],
    userId: actorUserId(claims.iss, claims.sub),
    role: claims[ROLE_CLAIM],
    via,
    ...(claims[ROLES_CLAIM] === undefined ? {} : { rolesBySystem: { ...claims[ROLES_CLAIM] } }),
  };
}

export interface VerifiedActorIdentity {
  readonly principal: Principal;
  readonly expiresAt: number;
  readonly issuer: string;
  readonly audience: string;
}

/** Return identity and expiry from the same signature and claims validation. */
export function verifyActorIdentity(
  config: IdentityConfig,
  integration: IntegrationConfig,
  token: string,
  now = Math.floor(Date.now() / 1000),
): VerifiedActorIdentity {
  try {
    if (Buffer.byteLength(token) > ACTOR_TOKEN_BYTES) throw new IdentityFailure();
    const parts = token.split(".");
    if (parts.length !== 3) throw new IdentityFailure();
    const [headerPart, payloadPart, signaturePart] = parts;
    const header = decodeJsonObject(decodeBase64url(headerPart));
    const payloadBytes = decodeBase64url(payloadPart);
    const signature = decodeBase64url(signaturePart);
    if (
      header.typ !== "mortise-actor+jwt" ||
      !identifier(header.kid) ||
      Object.hasOwn(header, "crit") ||
      Object.hasOwn(header, "zip") ||
      Object.hasOwn(header, "b64")
    )
      throw new IdentityFailure();
    // This one parse is retained through binding and Principal construction.
    // Unverified iss only selects from the current integration's static trust set.
    const claims = decodeJsonObject(payloadBytes);
    const issuer = config.issuers.find(
      (i) => i.issuer === claims.iss && integration.issuers.includes(i.issuer),
    );
    const key = issuer?.jwks.keys.find((k) => k.kid === header.kid);
    if (!issuer || !key || header.alg !== key.algorithm) throw new IdentityFailure();
    if (key.algorithm === "ES256" && signature.length !== 64) throw new IdentityFailure();
    const valid = verify(
      "sha256",
      Buffer.from(`${headerPart}.${payloadPart}`),
      key.algorithm === "ES256" ? { key: key.key, dsaEncoding: "ieee-p1363" } : key.key,
      signature,
    );
    if (!valid) throw new IdentityFailure();
    const validated = validateActorClaims(claims, integration, issuer, now);
    return {
      principal: principal(validated, integration.id),
      expiresAt: validated.exp,
      issuer: validated.iss,
      audience: validated.aud,
    };
  } catch (error) {
    if (error instanceof IdentityFailure) throw error;
    throw new IdentityFailure();
  }
}

export interface VerifiedOAuthAccess {
  readonly principal: Principal;
  readonly expiresAt: number;
  readonly scope: readonly string[];
}

/** Casdoor role objects carry more fields (createdTime, displayName, ...); only these are read. */
interface CasdoorRole {
  owner: string;
  name: string;
  isEnabled: boolean;
}
function casdoorRoles(value: unknown): CasdoorRole[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new IdentityFailure();
  return value.map((role) => {
    if (
      !object(role) ||
      !identifier(role.owner) ||
      !identifier(role.name) ||
      typeof role.isEnabled !== "boolean"
    )
      throw new IdentityFailure();
    return { owner: role.owner, name: role.name, isEnabled: role.isEnabled };
  });
}

type CasdoorKey = LoadedOAuthResource["jwks"]["keys"][number];

/**
 * spec 12 §访问令牌验证 rules that access tokens and ID tokens share: encoding, header and
 * signature (static keys, picked by kid only), `iss`, no `act` or `cnf`, `sub` and `jti`
 * identifiers, and the time rules. Throws IdentityFailure() alike for every failure; returns the
 * only parse of the payload, the key that verified it, and `exp`.
 */
function verifyCasdoorJwt(
  config: LoadedOAuthResource,
  token: string,
  now: number,
): { claims: Record<string, unknown>; key: CasdoorKey; exp: number } {
  try {
    if (!Number.isSafeInteger(now) || Buffer.byteLength(token) > ACTOR_TOKEN_BYTES)
      throw new IdentityFailure();
    const parts = token.split(".");
    if (parts.length !== 3) throw new IdentityFailure();
    const [headerPart, payloadPart, signaturePart] = parts;
    const header = decodeJsonObject(decodeBase64url(headerPart));
    const payloadBytes = decodeBase64url(payloadPart);
    const signature = decodeBase64url(signaturePart);
    // Casdoor signs access tokens with typ "JWT" (not at+jwt), so typ cannot tell token kinds
    // apart; tokenType does, in each caller. Its refresh tokens carry no kid and stop here.
    if (
      header.typ !== "JWT" ||
      !identifier(header.kid) ||
      Object.hasOwn(header, "crit") ||
      Object.hasOwn(header, "zip") ||
      Object.hasOwn(header, "b64")
    )
      throw new IdentityFailure();
    const key = config.jwks.keys.find((k) => k.kid === header.kid);
    if (!key || header.alg !== key.algorithm) throw new IdentityFailure();
    if (key.algorithm === "ES256" && signature.length !== 64) throw new IdentityFailure();
    const valid = verify(
      "sha256",
      Buffer.from(`${headerPart}.${payloadPart}`),
      key.algorithm === "ES256" ? { key: key.key, dsaEncoding: "ieee-p1363" } : key.key,
      signature,
    );
    if (!valid) throw new IdentityFailure();
    // The only parse of the payload; every check and the Principal read this one value.
    const claims = decodeJsonObject(payloadBytes);
    const { iat, exp, nbf } = claims;
    if (
      claims.iss !== config.issuer ||
      Object.hasOwn(claims, "act") ||
      Object.hasOwn(claims, "cnf") ||
      !identifier(claims.sub) ||
      !identifier(claims.jti)
    )
      throw new IdentityFailure();
    if (
      typeof iat !== "number" ||
      !Number.isSafeInteger(iat) ||
      typeof exp !== "number" ||
      !Number.isSafeInteger(exp) ||
      exp - iat <= 0 ||
      exp - iat > config.maxTokenLifetimeSeconds ||
      iat > now + 30 ||
      now >= exp ||
      (nbf !== undefined &&
        (typeof nbf !== "number" ||
          !Number.isSafeInteger(nbf) ||
          nbf < iat ||
          nbf > exp ||
          nbf > now + 30))
    )
      throw new IdentityFailure();
    return { claims, key, exp };
  } catch (error) {
    if (error instanceof IdentityFailure) throw error;
    throw new IdentityFailure();
  }
}

/**
 * D2 for both token kinds. 401 for a malformed `roles` claim or a subject over 512 bytes (the
 * caller's catch turns actorUserId's plain Error into one); IdentityFailure(403) when no role maps.
 */
function casdoorPrincipal(
  config: LoadedOAuthResource,
  owner: string,
  claims: Record<string, unknown>,
): Principal {
  const held = casdoorRoles(claims.roles);
  const userId = actorUserId(config.issuer, claims.sub as string);
  // 403 only from here on. Another organization's admin can attach this user to a role of
  // theirs (E28), so only enabled roles owned by the token's organization count.
  const organization = config.organizations[owner];
  const names = held.filter((r) => r.owner === owner && r.isEnabled).map((r) => r.name);
  const mapping = organization.roles.find((m) => names.includes(m.casdoor));
  if (!mapping) throw new IdentityFailure(403);
  return {
    tenantId: organization.tenantId,
    userId,
    role: mapping.role,
    via: config.id,
    ...(mapping.rolesBySystem === undefined ? {} : { rolesBySystem: { ...mapping.rolesBySystem } }),
  };
}

/**
 * spec 12 §访问令牌验证. Throws IdentityFailure(401) for every encoding, header, signature and
 * claim failure alike; only after all of those pass can it throw IdentityFailure(403) (no role
 * of the token's own organization maps) or InsufficientScope (403). Local keys only: no network,
 * no introspection, no cache; the token text is never kept.
 */
export function verifyOAuthAccessToken(
  config: LoadedOAuthResource,
  token: string,
  now = Math.floor(Date.now() / 1000),
): VerifiedOAuthAccess {
  try {
    const { claims, key, exp } = verifyCasdoorJwt(config, token, now);
    const { aud, owner, azp, scope } = claims;
    if (
      claims.tokenType !== "access-token" ||
      typeof owner !== "string" ||
      !Object.hasOwn(config.organizations, owner) ||
      // A key signs only for the organization that lists its kid (D17).
      !config.organizations[owner].kids.includes(key.kid) ||
      typeof azp !== "string" ||
      !config.organizations[owner].clients.includes(azp) ||
      !(
        aud === config.resource ||
        (Array.isArray(aud) && aud.length === 1 && aud[0] === config.resource)
      )
    )
      throw new IdentityFailure();
    if (typeof scope !== "string") throw new IdentityFailure();
    const scopes = scope === "" ? [] : scope.split(" ");
    if (!scopes.every((s) => SCOPE_TOKEN.test(s))) throw new IdentityFailure();
    const principal = casdoorPrincipal(config, owner, claims);
    if (!scopes.includes(config.requiredScope)) throw new InsufficientScope();
    return { principal, expiresAt: exp, scope: Object.freeze(scopes) };
  } catch (error) {
    if (error instanceof IdentityFailure) throw error;
    throw new IdentityFailure();
  }
}

/** mcp-consent §4. This path only accepts credentials of the web client used for
 * this grant. It grants no access to /mcp with the upstream web token itself. */
export function verifyOAuthRefreshAccess(
  config: LoadedOAuthResource,
  token: string,
  organization: string,
  now: number,
): Principal {
  const { claims, key } = verifyCasdoorJwt(config, token, now);
  const org = Object.hasOwn(config.organizations, organization)
    ? config.organizations[organization]
    : undefined;
  const client = org?.webClientId;
  const { aud } = claims;
  if (
    !client ||
    !org.kids.includes(key.kid) ||
    claims.tokenType !== "access-token" ||
    claims.owner !== organization ||
    claims.azp !== client ||
    (claims.client_id !== undefined && claims.client_id !== client) ||
    !(aud === client || (Array.isArray(aud) && aud.length === 1 && aud[0] === client))
  )
    throw new IdentityFailure();
  return casdoorPrincipal(config, organization, claims);
}

export interface VerifiedOAuthIdToken {
  readonly principal: Principal;
  readonly expiresAt: number;
}

function sameText(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

/** How far auth_time may sit before the login started or after now. */
const AUTH_TIME_SKEW_SECONDS = 30;

/**
 * spec 12 §用公司账号登录（验 ID 令牌）: verifyOAuthAccessToken's rules with five swapped. `aud`
 * (a string or a one-item array) and `azp` are the login organization's webClientId, `tokenType`
 * is id-token, and `nonce` and `owner` are the ones the login cookie holds. The kid must still be
 * that organization's (D17); no scope is required. The Principal is the same as on /mcp. 401 for
 * every failure alike, 403 when no role maps; the token text is never kept. `auth_time` must be a
 * positive integer no earlier than the login's start and no later than now, 30 s either way.
 */
export function verifyOAuthIdToken(
  config: LoadedOAuthResource,
  token: string,
  login: { readonly organization: string; readonly nonce: string; readonly startedAt: number },
  now = Math.floor(Date.now() / 1000),
): VerifiedOAuthIdToken {
  try {
    const { claims, key, exp } = verifyCasdoorJwt(config, token, now);
    const { aud, azp, nonce, auth_time: authTime } = claims;
    const { organization } = login;
    const client = Object.hasOwn(config.organizations, organization)
      ? config.organizations[organization].webClientId
      : undefined;
    if (
      client === undefined ||
      claims.owner !== organization ||
      !config.organizations[organization].kids.includes(key.kid) ||
      claims.tokenType !== "id-token" ||
      azp !== client ||
      !(aud === client || (Array.isArray(aud) && aud.length === 1 && aud[0] === client)) ||
      typeof nonce !== "string" ||
      !sameText(nonce, login.nonce) ||
      // Casdoor sets auth_time only for a sign-in with credentials; a code an access token got
      // carries none (approval-decision-channel §接口 3).
      typeof authTime !== "number" ||
      !Number.isSafeInteger(authTime) ||
      authTime <= 0 ||
      authTime < login.startedAt - AUTH_TIME_SKEW_SECONDS ||
      authTime > now + AUTH_TIME_SKEW_SECONDS
    )
      throw new IdentityFailure();
    return { principal: casdoorPrincipal(config, organization, claims), expiresAt: exp };
  } catch (error) {
    if (error instanceof IdentityFailure) throw error;
    throw new IdentityFailure();
  }
}

export function verifyIdentityTokenJwks(
  config: IdentityConfig,
  integration: IntegrationConfig,
  token: string,
  now = Math.floor(Date.now() / 1000),
): Principal {
  return verifyActorIdentity(config, integration, token, now).principal;
}

export function mintIdentityTokenEs256(
  config: IdentityConfig,
  privateKeyPem: string,
  kid: string,
  input: unknown,
  now = Math.floor(Date.now() / 1000),
): string {
  try {
    assertIdentifier(kid);
    if (!object(input)) throw new IdentityFailure();
    const integration = config.integrations.find((i) => i.id === input.client_id);
    const issuer = config.issuers.find((i) => i.issuer === input.iss);
    if (!integration || !issuer) throw new IdentityFailure();
    const claims = validateActorClaims(input, integration, issuer, now);
    const key = createPrivateKey(privateKeyPem);
    if (key.asymmetricKeyType !== "ec" || key.asymmetricKeyDetails?.namedCurve !== "prime256v1")
      throw new IdentityFailure();
    const trusted = issuer.jwks.keys.find((k) => k.kid === kid && k.algorithm === "ES256");
    if (
      !trusted ||
      !createPublicKey(key)
        .export({ type: "spki", format: "der" })
        .equals(trusted.key.export({ type: "spki", format: "der" }))
    )
      throw new IdentityFailure();
    const header = Buffer.from(
      JSON.stringify({ alg: "ES256", typ: "mortise-actor+jwt", kid }),
    ).toString("base64url");
    const payload = Buffer.from(JSON.stringify(claims)).toString("base64url");
    const signingInput = `${header}.${payload}`;
    const signature = sign("sha256", Buffer.from(signingInput), { key, dsaEncoding: "ieee-p1363" });
    const token = `${signingInput}.${signature.toString("base64url")}`;
    if (Buffer.byteLength(token) > ACTOR_TOKEN_BYTES) throw new IdentityFailure();
    return token;
  } catch {
    throw new Error("Token signing failed.");
  }
}
