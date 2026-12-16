import {
  buildOAuthProtectedResourceMetadata,
  getOAuthProtectedResourceMetadataUrl,
  type OAuthMetadata,
} from "@modelcontextprotocol/server";
import type { Principal } from "@mortise/core";
import type { IdentityConfig, LoadedOAuthResource } from "./config.js";
import { authenticateRequest, bearerToken } from "./principal.js";
import { IdentityFailure, InsufficientScope, verifyOAuthAccessToken } from "./token.js";

/** RFC 9728 locations of the one OAuth resource; config fixes its path to /mcp. */
export const PRM_PATH = "/.well-known/oauth-protected-resource/mcp";
export const PRM_ROOT_PATH = "/.well-known/oauth-protected-resource";

/** Startup-built protected resource metadata and the challenges that point at it. */
export interface ProtectedResource {
  readonly oauth: LoadedOAuthResource;
  /** The JSON document, from configuration only, never from request headers. */
  readonly document: string;
  /** 401 on /mcp without Authorization. */
  readonly missing: string;
  /** 401 on /mcp for a three-segment Bearer that fails verification. */
  readonly invalid: string;
  /** 403 on /mcp for a valid token without requiredScope. */
  readonly insufficientScope: string;
}

/** spec 12 §PRM 和 401; throws at startup if the SDK disagrees with the configured resource. */
export function protectedResource(oauth: LoadedOAuthResource): ProtectedResource {
  const resource = new URL(oauth.resource);
  const metadata = buildOAuthProtectedResourceMetadata({
    // The SDK reads only `issuer` here (evidence E6); Casdoor's own metadata is never fetched.
    oauthMetadata: {
      issuer: oauth.authorizationServer ? resource.origin : oauth.issuer,
    } as OAuthMetadata,
    resourceServerUrl: resource,
    scopesSupported: [oauth.requiredScope],
    resourceName: "mortise",
  });
  const metadataUrl = getOAuthProtectedResourceMetadataUrl(resource);
  if (metadata.resource !== oauth.resource || metadataUrl !== resource.origin + PRM_PATH)
    throw new Error("Invalid OAuth resource.");
  const document = JSON.stringify({
    resource: metadata.resource,
    authorization_servers: metadata.authorization_servers,
    scopes_supported: metadata.scopes_supported,
    bearer_methods_supported: ["header"],
    resource_name: metadata.resource_name,
  });
  // A scope-token and a canonical origin never contain `"` or `\`, so neither needs escaping.
  const pointer = `resource_metadata="${metadataUrl}"`;
  const scope = `scope="${oauth.requiredScope}"`;
  return {
    oauth,
    document,
    missing: `Bearer ${pointer}, ${scope}`,
    invalid: `Bearer ${pointer}, ${scope}, error="invalid_token"`,
    insufficientScope: `Bearer error="insufficient_scope", ${scope}, ${pointer}`,
  };
}

/** A failure on /mcp whose WWW-Authenticate points at the protected resource metadata. */
export class ChallengedFailure extends IdentityFailure {
  constructor(
    status: 401 | 403,
    readonly challenge: string,
  ) {
    super(status);
  }
}

export interface McpIdentity {
  readonly principal: Principal;
  /** Intersected with the core's allowedTools for tools/list and tools/call alike. */
  readonly tools: readonly string[];
  /** Principal.via, and the request log's integrationId. */
  readonly integrationId: string;
}

/**
 * spec 12 §身份分流, for /mcp only. Called after the raw boundary (duplicate headers, Host,
 * Origin, sizes). Every other route keeps 02's authenticateRequest, where a three-segment Bearer
 * is just a platform credential that does not match. Throws IdentityFailure (plain `Bearer`
 * challenge, as 02) or ChallengedFailure.
 */
export function authenticateMcp(
  config: IdentityConfig,
  resource: ProtectedResource | undefined,
  headers: { authorization?: string; actorToken?: string },
): McpIdentity {
  if (resource) {
    if (headers.authorization === undefined) throw new ChallengedFailure(401, resource.missing);
    const token = bearerToken(headers.authorization);
    if (token !== undefined && token.split(".").length === 3) {
      // OAuth only: never compared with platform credentials, never a service account, and
      // never alongside an actor header, whatever its value. Rejected before verification, so
      // the answer does not depend on the token.
      if (headers.actorToken !== undefined) throw new IdentityFailure();
      let principal: Principal;
      try {
        principal = verifyOAuthAccessToken(resource.oauth, token).principal;
      } catch (error) {
        if (error instanceof InsufficientScope)
          throw new ChallengedFailure(403, resource.insufficientScope);
        // No role maps: a new token cannot help, so 02's plain 403 without a challenge.
        if (error instanceof IdentityFailure && error.status === 403) throw error;
        throw new ChallengedFailure(401, resource.invalid);
      }
      return { principal, tools: resource.oauth.tools, integrationId: resource.oauth.id };
    }
  }
  const { principal, integration } = authenticateRequest(config, headers);
  return { principal, tools: integration.tools, integrationId: integration.id };
}
