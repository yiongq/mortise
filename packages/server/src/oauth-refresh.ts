import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import type { Principal } from "@mortise/core";
import type { LoadedOAuthResource } from "./config.js";
import { decodeJsonObject, identifier } from "./identity.js";
import { verifyOAuthRefreshAccess } from "./token.js";
import { boundedBody } from "./web-oidc.js";

interface Grant {
  id: string;
  organization: string;
  principal: Principal;
}

function associatedData({ id, organization, principal }: Grant) {
  return Buffer.from(JSON.stringify([id, organization, principal.tenantId, principal.userId]));
}

export function sealRefresh(key: Buffer, grant: Grant, token: string) {
  if (!identifier(token)) throw new Error("Missing upstream refresh token.");
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(associatedData(grant));
  return Buffer.concat([iv, cipher.update(token, "utf8"), cipher.final(), cipher.getAuthTag()]);
}

function openRefresh(key: Buffer, grant: Grant, sealed: Buffer) {
  const decipher = createDecipheriv("aes-256-gcm", key, sealed.subarray(0, 12));
  decipher.setAAD(associatedData(grant));
  decipher.setAuthTag(sealed.subarray(-16));
  return Buffer.concat([decipher.update(sealed.subarray(12, -16)), decipher.final()]).toString(
    "utf8",
  );
}

export type Renewal = "unavailable" | "denied" | { principal: Principal; sealed: Buffer };

/** Never send the upstream reply or its error details back to the client. */
export async function refreshAccount(
  oauth: LoadedOAuthResource,
  grant: Grant & { encrypted_refresh: Buffer },
  now: () => Date,
): Promise<Renewal> {
  const { organization, principal } = grant;
  const org = Object.hasOwn(oauth.organizations, organization)
    ? oauth.organizations[organization]
    : undefined;
  if (!oauth.web || !org?.webClientId || org.tenantId !== principal.tenantId) return "denied";
  const key = oauth.authorizationServer!.grantKey;
  let token;
  try {
    token = openRefresh(key, grant, grant.encrypted_refresh);
  } catch {
    return "denied";
  }
  let bytes: Buffer;
  try {
    const response = await fetch(oauth.web.tokenEndpoint, {
      method: "POST",
      redirect: "manual",
      signal: AbortSignal.timeout(5000),
      headers: { accept: "application/json" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        client_id: org.webClientId,
        refresh_token: token,
      }),
    });
    if (response.status !== 200) {
      await response.body?.cancel().catch(() => {});
      return response.status >= 500 || response.status === 429 ? "unavailable" : "denied";
    }
    bytes = await boundedBody(response);
  } catch {
    return "unavailable";
  }
  try {
    const { access_token, refresh_token } = decodeJsonObject(bytes);
    if (!identifier(access_token) || !identifier(refresh_token)) return "denied";
    const fresh = verifyOAuthRefreshAccess(
      oauth,
      access_token,
      organization,
      Math.floor(now().getTime() / 1000),
    );
    if (fresh.tenantId !== principal.tenantId || fresh.userId !== principal.userId) return "denied";
    return { principal: fresh, sealed: sealRefresh(key, grant, refresh_token) };
  } catch {
    return "denied";
  }
}
