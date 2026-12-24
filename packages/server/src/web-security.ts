import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { ACTOR_TOKEN_BYTES, decodeBase64url, identifier } from "./identity.js";

export const WEB_SESSION_COOKIE = "__Host-mortise-session";
export const WEB_LOGIN_COOKIE = "__Host-mortise-login";
/** spec 12 §用公司账号登录: carries state, nonce and the PKCE verifier from start to callback. */
export const WEB_OIDC_COOKIE = "__Host-mortise-oidc";
export const WEB_OIDC_SECONDS = 600;
/** A browser drops a cookie whose name, `=` and value exceed this, without telling anyone. */
export const WEB_COOKIE_BYTES = 4096;
/** 03's fixed cookie names; with company login on, spec 12 adds `__Host-mortise-oidc`. */
export const WEB_COOKIES: readonly string[] = [WEB_SESSION_COOKIE, WEB_LOGIN_COOKIE];
export const WEB_OIDC_COOKIES: readonly string[] = [...WEB_COOKIES, WEB_OIDC_COOKIE];
const FORM_LIMIT = 32 * 1024;

export class WebAuthFailure extends Error {
  constructor(readonly status: 400 | 401 | 403 | 413 | 415 | 503) {
    super(status === 503 ? "Web authentication unavailable." : "Invalid web request.");
  }
}

export function requireWebOrigin(request: Request, origin: string): void {
  if (
    request.method !== "POST" ||
    request.headers.get("origin") !== origin ||
    (request.headers.has("sec-fetch-site") &&
      request.headers.get("sec-fetch-site") !== "same-origin")
  )
    throw new WebAuthFailure(403);
}

function decodePart(input: string): string {
  if (/%(?![0-9a-fA-F]{2})/.test(input)) throw new WebAuthFailure(400);
  const bytes: number[] = [];
  for (let i = 0; i < input.length; i++) {
    if (input[i] === "%") {
      bytes.push(Number.parseInt(input.slice(i + 1, i + 3), 16));
      i += 2;
    } else if (input[i] === "+") bytes.push(32);
    else {
      const code = input.charCodeAt(i);
      if (code > 127) throw new WebAuthFailure(400);
      bytes.push(code);
    }
  }
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
      Uint8Array.from(bytes),
    );
  } catch {
    throw new WebAuthFailure(400);
  }
}

/** Parse the actual stream, without URLSearchParams' replacement of invalid UTF-8. */
export async function parseWebForm(
  request: Request,
  allowedFields: readonly string[],
): Promise<Record<string, string>> {
  const contentType = request.headers.get("content-type");
  if (
    !contentType ||
    !/^application\/x-www-form-urlencoded(?:\s*;\s*charset\s*=\s*(?:utf-8|"utf-8"))?\s*$/i.test(
      contentType,
    )
  )
    throw new WebAuthFailure(415);
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = request.body?.getReader();
  if (reader) {
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > FORM_LIMIT) {
          void reader.cancel().catch(() => {});
          throw new WebAuthFailure(413);
        }
        chunks.push(value);
      }
    } catch (error) {
      if (error instanceof WebAuthFailure) throw error;
      throw new WebAuthFailure(400);
    } finally {
      reader.releaseLock();
    }
  }
  const body = Buffer.concat(chunks, size);
  if (body.some((byte) => byte > 127)) throw new WebAuthFailure(400);
  const text = body.toString("ascii");
  const result: Record<string, string> = Object.create(null);
  if (text === "") return result;
  for (const pair of text.split("&")) {
    const eq = pair.indexOf("=");
    if (eq < 0) throw new WebAuthFailure(400);
    const key = decodePart(pair.slice(0, eq));
    if (!allowedFields.includes(key) || Object.hasOwn(result, key)) throw new WebAuthFailure(400);
    result[key] = decodePart(pair.slice(eq + 1));
    if (key === "actorToken" && Buffer.byteLength(result[key]) > ACTOR_TOKEN_BYTES)
      throw new WebAuthFailure(400);
  }
  return result;
}

/** Duplicates or a non-canonical value of any fixed name fail the read of every name. */
export function readWebCookie(
  request: Request,
  name: string,
  fixed: readonly string[] = WEB_COOKIES,
): string | null {
  const header = request.headers.get("cookie");
  if (!header) return null;
  const cookies = new Map<string, string>();
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    const key = (eq < 0 ? part : part.slice(0, eq)).trim();
    if (!fixed.includes(key)) continue;
    if (eq < 0 || cookies.has(key)) throw new WebAuthFailure(400);
    const value = part.slice(eq + 1).trim();
    if (!/^[A-Za-z0-9._-]+$/.test(value)) throw new WebAuthFailure(400);
    cookies.set(key, value);
  }
  return cookies.get(name) ?? null;
}

export function setWebCookie(name: string, value: string, maxAge: number): string {
  return `${name}=${value}; Max-Age=${maxAge}; Path=/; Secure; HttpOnly; SameSite=Lax`;
}
export function clearWebCookie(name: string): string {
  return `${name}=; Max-Age=0; Path=/; Secure; HttpOnly; SameSite=Lax`;
}

/** Accept an already once-decoded URL query/form value; never decode again here. */
export function safeReturnTo(value: string | null | undefined): string {
  if (value === "/approvals" || value === "/deliveries/failed") return value;
  if (
    /^\/approvals\/[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      value ?? "",
    )
  )
    return value!;
  return "/approvals";
}

function parseMacToken(value: string): { exp: number; nonce: string; mac: Buffer } {
  const parts = value.split(".");
  if (parts.length !== 4 || parts[0] !== "v1" || !/^[1-9][0-9]*$/.test(parts[1]))
    throw new WebAuthFailure(403);
  const exp = Number(parts[1]);
  if (!Number.isSafeInteger(exp)) throw new WebAuthFailure(403);
  try {
    const nonce = decodeBase64url(parts[2]);
    const mac = decodeBase64url(parts[3]);
    if (nonce.length !== 32 || mac.length !== 32) throw new Error();
    return { exp, nonce: parts[2], mac };
  } catch {
    throw new WebAuthFailure(403);
  }
}

function digest(key: Buffer, fields: readonly (string | number)[]): Buffer {
  return createHmac("sha256", key).update(JSON.stringify(fields)).digest();
}
function equal(left: Buffer, right: Buffer): boolean {
  return left.length === right.length && timingSafeEqual(left, right);
}

export function issueMacToken(
  key: Buffer,
  fields: readonly (string | number)[],
  exp: number,
): string {
  const nonce = randomBytes(32).toString("base64url");
  return `v1.${exp}.${nonce}.${digest(key, [...fields, exp, nonce]).toString("base64url")}`;
}

export function verifyMacToken(
  key: Buffer,
  fields: readonly (string | number)[],
  value: string,
  now: number,
  maxExp: number,
): void {
  const parsed = parseMacToken(value);
  if (now >= parsed.exp || parsed.exp > maxExp) throw new WebAuthFailure(403);
  if (!equal(parsed.mac, digest(key, [...fields, parsed.exp, parsed.nonce])))
    throw new WebAuthFailure(403);
}

export function equalToken(a: string, b: string): boolean {
  return equal(Buffer.from(a), Buffer.from(b));
}

/** What `__Host-mortise-oidc` binds; state, nonce and verifier are base64url of 32 random bytes. */
export interface OidcLogin {
  readonly exp: number;
  readonly organization: string;
  readonly state: string;
  readonly nonce: string;
  readonly verifier: string;
  readonly returnTo: string;
  /** The authorization request this login is for, opaque here; the public login form never sets it. */
  readonly consent?: string;
}

function oidcMac(key: Buffer, origin: string, login: OidcLogin): Buffer {
  const { exp, organization, state, nonce, verifier, returnTo, consent } = login;
  const fields = ["oidc", origin, exp, organization, state, nonce, verifier, returnTo];
  return digest(key, consent === undefined ? fields : [...fields, consent]);
}

/**
 * `v1.<exp>.<organization>.<state>.<nonce>.<verifier>.<returnTo>[.<consent>].<mac>`, all canonical
 * base64url but exp. Signed, not encrypted: consent is the request the browser itself sent plus the
 * client's registered name, no secret.
 */
export function sealOidcLogin(key: Buffer, origin: string, login: OidcLogin): string {
  const text = (value: string) => Buffer.from(value, "utf8").toString("base64url");
  return [
    "v1",
    String(login.exp),
    text(login.organization),
    login.state,
    login.nonce,
    login.verifier,
    text(login.returnTo),
    ...(login.consent === undefined ? [] : [text(login.consent)]),
    oidcMac(key, origin, login).toString("base64url"),
  ].join(".");
}

/** Reverse of sealOidcLogin; any version, encoding, expiry or MAC fault is WebAuthFailure(403). */
export function openOidcLogin(key: Buffer, origin: string, value: string, now: number): OidcLogin {
  const parts = value.split(".");
  if (![8, 9].includes(parts.length) || parts[0] !== "v1" || !/^[1-9][0-9]*$/.test(parts[1]))
    throw new WebAuthFailure(403);
  const exp = Number(parts[1]);
  if (!Number.isSafeInteger(exp) || now >= exp || exp > now + WEB_OIDC_SECONDS)
    throw new WebAuthFailure(403);
  let login: OidcLogin;
  let mac: Buffer;
  try {
    const text = (part: string) =>
      new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(decodeBase64url(part));
    const random = (part: string) => {
      if (decodeBase64url(part).length !== 32) throw new Error();
      return part;
    };
    login = {
      exp,
      organization: text(parts[2]),
      state: random(parts[3]),
      nonce: random(parts[4]),
      verifier: random(parts[5]),
      returnTo: text(parts[6]),
      ...(parts.length === 9 ? { consent: text(parts[7]) } : {}),
    };
    mac = decodeBase64url(parts[parts.length - 1]);
  } catch {
    throw new WebAuthFailure(403);
  }
  if (
    !identifier(login.organization) ||
    safeReturnTo(login.returnTo) !== login.returnTo ||
    !equal(mac, oidcMac(key, origin, login))
  )
    throw new WebAuthFailure(403);
  return login;
}
