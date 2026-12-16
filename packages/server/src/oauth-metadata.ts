import type { Pool } from "pg";
import { object } from "./identity.js";
import { findOAuthClient, validClientName, validRedirectUri } from "./oauth-registration.js";

export type Authorization = {
  clientId: string;
  redirectUri: string;
  state: string;
  codeChallenge: string;
  valid: boolean;
  clientName?: string;
};

/** Verify exact membership before redirecting even an invalid_request. CIMD waits for login. */
export async function authorization(
  pool: Pool,
  query: URLSearchParams,
  resource: string,
): Promise<Authorization | undefined> {
  const one = (key: string) => {
    const values = query.getAll(key);
    return values.length === 1 ? values[0] : "";
  };
  const clientId = one("client_id");
  const redirectUri = one("redirect_uri");
  if (!validRedirectUri(redirectUri)) return;
  let clientName: string | undefined;
  if (clientId.startsWith("https://")) {
    if (!validRedirectUri(clientId)) return;
  } else {
    if (!/^[a-f0-9-]{36}$/.test(clientId)) return;
    const registration = await findOAuthClient(pool, clientId);
    if (!registration?.redirect_uris.includes(redirectUri)) return;
    clientName = registration.client_name;
  }
  const codeChallenge = one("code_challenge");
  const state = one("state");
  return {
    clientId,
    redirectUri,
    clientName,
    codeChallenge,
    state,
    valid:
      !!state &&
      one("response_type") === "code" &&
      one("resource") === resource &&
      one("code_challenge_method") === "S256" &&
      /^[a-zA-Z0-9_-]{43}$/.test(codeChallenge),
  };
}

/** A missing or malformed document is distinct from a valid document disallowing this redirect. */
export async function metadataClient(
  request: Authorization,
  fetchMetadata: (url: string) => Promise<unknown>,
): Promise<string | undefined> {
  const document = await fetchMetadata(request.clientId);
  if (
    !object(document) ||
    document.client_id !== request.clientId ||
    !validClientName(document.client_name) ||
    !Array.isArray(document.redirect_uris) ||
    !document.redirect_uris.length ||
    !document.redirect_uris.every(validRedirectUri) ||
    (document.token_endpoint_auth_method !== undefined &&
      document.token_endpoint_auth_method !== "none")
  )
    throw new Error("Invalid client metadata.");
  return document.redirect_uris.includes(request.redirectUri) ? document.client_name : undefined;
}

export function clientLocation(
  request: Authorization,
  result: { code: string } | { error: "access_denied" | "invalid_request" },
) {
  const url = new URL(request.redirectUri);
  for (const name of ["code", "state", "error"]) url.searchParams.delete(name);
  if ("code" in result) url.searchParams.set("code", result.code);
  else url.searchParams.set("error", result.error);
  if (request.state) url.searchParams.set("state", request.state);
  return url.href;
}
