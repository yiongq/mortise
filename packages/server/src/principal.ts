import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { Principal } from "@mortise/core";
import type { IdentityConfig, IntegrationConfig } from "./config.js";
import { serviceUserId } from "./identity.js";
import { IdentityFailure, verifyIdentityTokenJwks } from "./token.js";

export function generateCredential(): { credential: string; credentialSha256: string } {
  const credential = randomBytes(32).toString("base64url");
  return { credential, credentialSha256: createHash("sha256").update(credential).digest("hex") };
}

export interface AuthenticatedRequest {
  principal: Principal;
  integration: IntegrationConfig;
}

/** The b64token of a well-formed `Bearer` Authorization value (RFC 6750 §2.1), if there is one. */
export function bearerToken(authorization: string | string[] | undefined): string | undefined {
  if (typeof authorization !== "string") return undefined;
  return /^Bearer ([A-Za-z0-9._~+/-]+=*)$/i.exec(authorization)?.[1];
}

export function authenticatePlatform(
  config: IdentityConfig,
  authorization: string | string[] | undefined,
): IntegrationConfig {
  const token = bearerToken(authorization);
  if (token === undefined) throw new IdentityFailure();
  const digest = createHash("sha256").update(token).digest();
  const matches = config.integrations.filter((integration) =>
    timingSafeEqual(digest, Buffer.from(integration.credentialSha256, "hex")),
  );
  if (matches.length !== 1) throw new IdentityFailure();
  return matches[0];
}

/**
 * Called only AFTER the Node rawHeaders boundary rejects duplicate identity headers,
 * Host/Origin and size violations. Values here are Node's parsed (OWS-trimmed) values.
 * Arrays are also rejected, for callers that retain duplicates instead of merging them.
 */
export function authenticateRequest(
  config: IdentityConfig,
  headers: { authorization?: string | string[]; actorToken?: string | string[] },
  now = Math.floor(Date.now() / 1000),
): AuthenticatedRequest {
  const { authorization, actorToken } = headers;
  if (
    typeof authorization !== "string" ||
    (actorToken !== undefined && typeof actorToken !== "string")
  )
    throw new IdentityFailure();
  const integration = authenticatePlatform(config, authorization);
  let principal: Principal;
  if (actorToken !== undefined && actorToken !== "") {
    principal = verifyIdentityTokenJwks(config, integration, actorToken, now);
  } else {
    const service = integration.serviceAccount;
    if (!service) throw new IdentityFailure();
    principal = {
      tenantId: service.tenantId,
      userId: serviceUserId(integration.id, service.userId),
      role: service.role,
      via: integration.id,
      ...(service.rolesBySystem === undefined
        ? {}
        : { rolesBySystem: { ...service.rolesBySystem } }),
    };
  }
  return { principal, integration };
}
