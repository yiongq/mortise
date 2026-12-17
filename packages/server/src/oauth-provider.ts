import { AsyncLocalStorage } from "node:async_hooks";
import { createPublicKey, randomBytes, verify } from "node:crypto";
import { IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import type { Principal } from "@mortise/core";
import Provider, { type Adapter, type AdapterPayload } from "oidc-provider";
import type { LoadedOAuthResource } from "./config.js";
import {
  ACTOR_TOKEN_BYTES,
  decodeBase64url,
  decodeJsonObject,
  identifier,
  object,
  roles,
  TENANT_BYTES,
} from "./identity.js";
import type { Renewal } from "./oauth-refresh.js";
import { ROLE_CLAIM, ROLES_CLAIM, TENANT_CLAIM } from "./token.js";

interface Source {
  grantId: string;
  clientId: string;
  principal: Principal;
  redirectUri: string;
  codeChallenge?: string;
}

interface Exchange extends Source {
  source?: string;
  renew?: () => Promise<Renewal>;
  renewal?: Renewal;
  consumed?: boolean;
  issued?: string;
  body?: unknown;
}

const unsupported = async () => {
  throw new Error("Unexpected OAuth adapter operation.");
};

/** Only one grant and one credential are visible to the library at a time. The caller
 * holds the database row lock and commits the adapter's changes before replying.
 * Reconstructing the models from columns avoids persisting opaque bearer values as jti. */
export function createOAuthProvider(oauth: LoadedOAuthResource, now: () => Date) {
  const config = oauth.authorizationServer!;
  const { resource, requiredScope: scope } = oauth;
  const { signingKey, accessTokenSeconds } = config;
  const publicKey = createPublicKey(signingKey);
  const issuer = new URL(resource).origin;
  const requests = new AsyncLocalStorage<Exchange>();
  const current = () => requests.getStore()!;
  const seconds = () => Math.floor(now().getTime() / 1000);

  const adapter = (name: string): Adapter => ({
    async find(id): Promise<AdapterPayload | undefined> {
      const { grantId, principal, clientId, redirectUri, codeChallenge, source } = current();
      if (name === "Client" && id === clientId) {
        return {
          client_id: id,
          redirect_uris: [redirectUri],
          token_endpoint_auth_method: "none",
          grant_types: ["authorization_code", "refresh_token"],
          response_types: ["code"],
        };
      }
      const base = { kind: name, jti: id, clientId, accountId: principal.userId };
      if (name === "Grant" && id === grantId) {
        return { ...base, resources: { [resource]: scope } };
      }
      // Expiration and replay checks run under the grant lock, using the service clock.
      if (id !== source) return;
      const common = { ...base, grantId, resource, scope, gty: "authorization_code" };
      if (name === "AuthorizationCode" && codeChallenge) {
        return { ...common, redirectUri, codeChallenge, codeChallengeMethod: "S256" };
      }
      if (name === "RefreshToken" && !codeChallenge) return common;
    },
    async consume(id) {
      const tx = current();
      if (id !== tx.source || tx.consumed) return unsupported();
      tx.consumed = true;
    },
    async upsert(id, payload) {
      const tx = current();
      if (
        payload.grantId !== tx.grantId ||
        tx.issued ||
        name !== (tx.source === undefined ? "AuthorizationCode" : "RefreshToken")
      )
        return unsupported();
      tx.issued = id;
    },
    destroy: unsupported,
    revokeByGrantId: unsupported,
    findByUserCode: unsupported,
    findByUid: unsupported,
  });

  const provider = new Provider(issuer, {
    adapter,
    jwks: { keys: [{ ...signingKey.export({ format: "jwk" }), alg: "EdDSA", use: "sig" }] },
    cookies: { keys: [randomBytes(32).toString("base64url")] },
    clientDefaults: { id_token_signed_response_alg: "EdDSA" },
    responseTypes: ["code"],
    clientAuthMethods: ["none"],
    issueRefreshToken: () => true,
    rotateRefreshToken: true,
    ttl: {
      AccessToken: accessTokenSeconds,
      AuthorizationCode: 60,
      RefreshToken: config.refreshTokenDays * 86400,
    },
    async findAccount(_ctx, sub) {
      const tx = current();
      if (sub !== tx.principal.userId) return;
      // Only contact Casdoor once the provider has checked the request, public
      // client, scope and grant. Do not write the new credential until signing succeeds.
      if (tx.renew) {
        tx.renewal ??= await tx.renew();
        if (typeof tx.renewal === "string") return;
        tx.principal = tx.renewal.principal;
      }
      return { accountId: sub, claims: () => ({ sub }) };
    },
    features: {
      devInteractions: { enabled: false },
      userinfo: { enabled: false },
      resourceIndicators: {
        enabled: true,
        getResourceServerInfo: () => ({
          scope,
          audience: resource,
          accessTokenTTL: accessTokenSeconds,
          accessTokenFormat: "jwt",
          jwt: { sign: { alg: "EdDSA" } },
        }),
      },
    },
    formats: {
      bitsOfOpaqueRandomness: 256,
      customizers: {
        jwt(_ctx, _token, { payload }) {
          const { grantId, principal } = current();
          const iat = seconds();
          Object.assign(payload, {
            iat,
            exp: iat + accessTokenSeconds,
            grant_id: grantId,
            [TENANT_CLAIM]: principal.tenantId,
            [ROLE_CLAIM]: principal.role,
            [ROLES_CLAIM]: principal.rolesBySystem,
          });
        },
      },
    },
  });

  // Run only the token endpoint in-process. No listener, cookies, external headers
  // or other provider endpoints are exposed through the Hono server.
  provider.silent = true;
  provider.use(async (ctx, next) => {
    ctx.respond = false;
    await next();
    current().body = ctx.body;
  });
  const handle = provider.callback();

  async function issue(input: Source) {
    const tx: Exchange = { ...input };
    return requests.run(tx, async () => {
      const client = await provider.Client.find(tx.clientId);
      if (!client) throw new Error("OAuth client unavailable.");
      const code = await new provider.AuthorizationCode({
        client,
        accountId: tx.principal.userId,
        grantId: tx.grantId,
        redirectUri: tx.redirectUri,
        codeChallenge: tx.codeChallenge,
        codeChallengeMethod: "S256",
        resource,
        scope,
        gty: "authorization_code",
      }).save();
      if (tx.issued !== code) throw new Error("OAuth code unavailable.");
      return code;
    });
  }

  async function exchange(
    input: Source,
    source: string,
    params: URLSearchParams,
    renew?: () => Promise<Renewal>,
  ) {
    const tx: Exchange = { ...input, source, renew };
    return requests.run(tx, async () => {
      const form = Buffer.from(params.toString());
      const req = new IncomingMessage(new Socket());
      req.method = "POST";
      req.url = provider.pathFor("token");
      req.headers = {
        host: new URL(issuer).host,
        "content-type": "application/x-www-form-urlencoded",
        "content-length": String(form.length),
      };
      req.push(form);
      req.push(null);
      const res = new ServerResponse(req);
      try {
        await handle(req, res);
        const body = tx.body;
        if (typeof tx.renewal === "string") return tx.renewal;
        if (
          res.statusCode === 200 &&
          (!renew || tx.renewal) &&
          tx.consumed &&
          tx.issued &&
          object(body) &&
          body.refresh_token === tx.issued &&
          typeof body.access_token === "string"
        ) {
          return { accessToken: body.access_token, refreshToken: tx.issued, renewal: tx.renewal };
        }
        // If Casdoor already rotated but local issuance failed, the two sides
        // can no longer agree on a usable credential. Fail closed.
        return tx.renewal ? ("denied" as const) : undefined;
      } finally {
        req.socket.destroy();
      }
    });
  }

  function read(token: string) {
    try {
      if (Buffer.byteLength(token) > ACTOR_TOKEN_BYTES) return;
      const parts = token.split(".");
      if (parts.length !== 3) return;
      const [head, body, signature] = parts;
      const header = decodeJsonObject(decodeBase64url(head));
      if (
        header.alg !== "EdDSA" ||
        header.typ !== "at+jwt" ||
        Object.hasOwn(header, "crit") ||
        Object.hasOwn(header, "b64") ||
        !verify(null, Buffer.from(`${head}.${body}`), publicKey, decodeBase64url(signature))
      )
        return;
      const claims = decodeJsonObject(decodeBase64url(body));
      const {
        iat,
        exp,
        sub,
        client_id,
        grant_id,
        [TENANT_CLAIM]: tenantId,
        [ROLE_CLAIM]: role,
        [ROLES_CLAIM]: rolesBySystem,
      } = claims;
      const at = seconds();
      if (
        claims.iss !== issuer ||
        claims.aud !== resource ||
        typeof iat !== "number" ||
        !Number.isSafeInteger(iat) ||
        at < iat ||
        typeof exp !== "number" ||
        !Number.isSafeInteger(exp) ||
        at >= exp ||
        exp - iat > accessTokenSeconds ||
        !identifier(sub) ||
        !identifier(grant_id) ||
        !identifier(client_id) ||
        client_id === "personal" ||
        !identifier(tenantId, TENANT_BYTES) ||
        !identifier(role) ||
        (rolesBySystem !== undefined && !roles(rolesBySystem))
      )
        return;
      return {
        grantId: grant_id,
        clientId: client_id,
        principal: {
          tenantId,
          userId: sub,
          role,
          via: oauth.id,
          ...(rolesBySystem === undefined ? {} : { rolesBySystem }),
        },
      };
    } catch {
      return undefined;
    }
  }

  return { issue, exchange, read };
}
