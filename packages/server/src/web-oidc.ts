import { createHash, randomBytes } from "node:crypto";
import type { LoadedOAuthResource, LoadedRequestConfig } from "./config.js";
import { decodeJsonObject } from "./identity.js";
import { IdentityFailure, verifyOAuthIdToken, type VerifiedOAuthIdToken } from "./token.js";
import {
  equalToken,
  openOidcLogin,
  type OidcLogin,
  readWebCookie,
  safeReturnTo,
  sealOidcLogin,
  setWebCookie,
  WEB_COOKIE_BYTES,
  WEB_OIDC_COOKIE,
  WEB_OIDC_COOKIES,
  WEB_OIDC_SECONDS,
  WebAuthFailure,
} from "./web-security.js";

// spec 12 §用公司账号登录: the approval web as Casdoor's public client (authorization code + PKCE
// S256 + state + nonce + iss). State lives only in the signed short-lived cookie.

export const OIDC_START_PATH = "/login/oidc/start";
export const OIDC_CALLBACK_PATH = "/login/oidc/callback";
const EXCHANGE_TIMEOUT_MS = 5000;
const EXCHANGE_RESPONSE_BYTES = 64 * 1024;
const EXCHANGES_IN_FLIGHT = 8;
/** RFC 6749 Appendix A.11: code = 1*VSCHAR; the bound only keeps the form body small. */
const CODE = /^[\u{20}-\u{7e}]{1,2048}$/u;

/** Every company-login failure but OidcNoRole looks the same to the browser: one fixed page. */
export class OidcLoginFailure extends Error {
  /** The consent request in the login cookie, once its signature has been checked. */
  consent?: string;
  constructor() {
    super("Company login failed.");
  }
}

/**
 * The one failure the browser is told apart (feishu-login §接口 2): everything else in the identity
 * token checks out, but none of its roles maps. Only that person can see it.
 */
export class OidcNoRole extends OidcLoginFailure {}

/** Open only with oauth.web and 03's web, for the organizations that have a webClientId. */
export function oidcOrganizations(config: LoadedRequestConfig): string[] {
  const oauth = config.oauth;
  if (!config.web || !oauth?.web) return [];
  return Object.keys(oauth.organizations).filter(
    (name) => oauth.organizations[name].webClientId !== undefined,
  );
}

export async function boundedBody(response: Response): Promise<Buffer> {
  const declared = response.headers.get("content-length");
  if (declared !== null && Number(declared) > EXCHANGE_RESPONSE_BYTES) {
    // Unread, the connection would stay until the timeout, past the in-flight count.
    await response.body?.cancel().catch(() => {});
    throw new OidcLoginFailure();
  }
  const reader = response.body?.getReader();
  if (!reader) return Buffer.alloc(0);
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return Buffer.concat(chunks, size);
    size += value.byteLength;
    if (size > EXCHANGE_RESPONSE_BYTES) {
      await reader.cancel().catch(() => {});
      throw new OidcLoginFailure();
    }
    chunks.push(value);
  }
}

export function createWebOidc(options: { config: LoadedRequestConfig; now: () => Date }) {
  const { web, oauth } = options.config;
  const endpoints = oauth?.web;
  const organizations = oidcOrganizations(options.config);
  if (!web || !oauth || !endpoints || organizations.length === 0)
    throw new Error("Company login disabled.");
  const resource: LoadedOAuthResource = oauth;
  const { origin, csrfKey } = web;
  const { authorizationEndpoint, tokenEndpoint, providerHint } = endpoints;
  const redirectUri = `${origin}${OIDC_CALLBACK_PATH}`;
  const seconds = () => Math.floor(options.now().getTime() / 1000);
  const client = (organization: string): string => {
    const id = resource.organizations[organization].webClientId;
    if (id === undefined) throw new OidcLoginFailure();
    return id;
  };
  let inFlight = 0;

  /**
   * No session is created or revoked here; the cookie and the 303 are all it gives. `consent` rides
   * in that cookie. A client chooses its length, so one that no browser would keep is refused.
   */
  function start(
    organization: string | undefined,
    returnTo: string | undefined,
    consent?: string,
  ): { location: string; setCookie: string } {
    if (organization === undefined || !organizations.includes(organization))
      throw new OidcLoginFailure();
    const random = () => randomBytes(32).toString("base64url");
    const login = {
      exp: seconds() + WEB_OIDC_SECONDS,
      organization,
      state: random(),
      nonce: random(),
      verifier: random(),
      returnTo: safeReturnTo(returnTo),
      ...(consent === undefined ? {} : { consent }),
    };
    const sealed = sealOidcLogin(csrfKey, origin, login);
    if (WEB_OIDC_COOKIE.length + 1 + sealed.length > WEB_COOKIE_BYTES)
      throw new WebAuthFailure(400);
    const query = new URLSearchParams({
      response_type: "code",
      client_id: client(organization),
      redirect_uri: redirectUri,
      scope: "openid",
      state: login.state,
      nonce: login.nonce,
      code_challenge: createHash("sha256").update(login.verifier).digest("base64url"),
      code_challenge_method: "S256",
      prompt: "login",
    });
    // Skips Casdoor's sign-in page; Casdoor falls back to it when the name does not match.
    if (providerHint !== undefined) query.set("provider_hint", providerHint);
    return {
      location: `${authorizationEndpoint}?${query.toString()}`,
      setCookie: setWebCookie(WEB_OIDC_COOKIE, sealed, WEB_OIDC_SECONDS),
    };
  }

  /**
   * The one request this process starts on its own: a POST to the configured tokenEndpoint only.
   * Five seconds, no redirects, at most 64 KiB, at most eight at once (the ninth fails at once).
   * Only a new consent flow keeps the upstream refresh token until the employee decides.
   */
  async function exchange(organization: string, code: string, verifier: string, consent: boolean) {
    if (inFlight >= EXCHANGES_IN_FLIGHT) throw new OidcLoginFailure();
    inFlight++;
    try {
      const response = await fetch(tokenEndpoint, {
        method: "POST",
        headers: { accept: "application/json" },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code,
          client_id: client(organization),
          code_verifier: verifier,
          redirect_uri: redirectUri,
        }),
        redirect: "manual",
        signal: AbortSignal.timeout(EXCHANGE_TIMEOUT_MS),
      });
      if (response.status !== 200) {
        await response.body?.cancel().catch(() => {});
        throw new OidcLoginFailure();
      }
      const body = decodeJsonObject(await boundedBody(response));
      if (typeof body.id_token !== "string") throw new OidcLoginFailure();
      const refreshToken = consent ? body.refresh_token : undefined;
      return {
        idToken: body.id_token,
        refreshToken: typeof refreshToken === "string" ? refreshToken : undefined,
      };
    } catch {
      // Casdoor's error text is never echoed or kept.
      throw new OidcLoginFailure();
    } finally {
      inFlight--;
    }
  }

  /** Checks the cookie and the query before any request leaves; never touches sessions. */
  async function callback(request: Request) {
    let login: OidcLogin;
    try {
      const cookie = readWebCookie(request, WEB_OIDC_COOKIE, WEB_OIDC_COOKIES);
      if (cookie === null) throw new OidcLoginFailure();
      login = openOidcLogin(csrfKey, origin, cookie, seconds());
    } catch {
      throw new OidcLoginFailure();
    }
    try {
      return await finish(request, login);
    } catch (error) {
      if (error instanceof OidcLoginFailure) error.consent = login.consent;
      throw error;
    }
  }

  async function finish(
    request: Request,
    login: OidcLogin,
  ): Promise<{
    verified: VerifiedOAuthIdToken;
    returnTo: string;
    consent?: { request: string; expires: number; organization: string; refreshToken?: string };
  }> {
    const query = new URL(request.url).searchParams;
    const one = (name: string) => {
      const values = query.getAll(name);
      return values.length === 1 ? values[0] : undefined;
    };
    const state = one("state");
    const code = one("code");
    if (
      !organizations.includes(login.organization) ||
      state === undefined ||
      !equalToken(state, login.state) ||
      query.has("error") ||
      one("iss") !== resource.issuer ||
      code === undefined ||
      !CODE.test(code)
    )
      throw new OidcLoginFailure();
    const { idToken, refreshToken } = await exchange(
      login.organization,
      code,
      login.verifier,
      login.consent !== undefined,
    );
    try {
      return {
        verified: verifyOAuthIdToken(
          resource,
          idToken,
          { ...login, startedAt: login.exp - WEB_OIDC_SECONDS },
          seconds(),
        ),
        returnTo: login.returnTo,
        ...(login.consent === undefined
          ? {}
          : {
              consent: {
                request: login.consent,
                expires: login.exp * 1000,
                organization: login.organization,
                refreshToken,
              },
            }),
      };
    } catch (error) {
      // 403 is thrown only after every other check has passed (verifyOAuthIdToken).
      if (error instanceof IdentityFailure && error.status === 403) throw new OidcNoRole();
      throw new OidcLoginFailure();
    }
  }

  return { organizations, start, callback };
}
