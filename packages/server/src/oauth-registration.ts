import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { withTenantTx } from "../../core/src/tenant-tx.js";
import { decodeJsonObject } from "./identity.js";

// Registrations precede employee login. They belong to the issuer, never the caller's tenant.
const registry = "mortise:oauth:registry";
export const DISCOVERY = "/.well-known/oauth-authorization-server";
export const REGISTER = "/oauth/register";

export function discovery(resource: string) {
  const issuer = new URL(resource).origin;
  return {
    issuer,
    registration_endpoint: issuer + REGISTER,
    authorization_endpoint: issuer + "/oauth/authorize",
    token_endpoint: issuer + "/oauth/token",
    response_types_supported: ["code"],
    token_endpoint_auth_methods_supported: ["none"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    client_id_metadata_document_supported: true,
  };
}

export function validClientName(name: unknown): name is string {
  return (
    typeof name === "string" &&
    name.length > 0 &&
    [...name].length <= 100 &&
    !/[\p{Cc}\p{Cs}]/u.test(name)
  );
}

export function validRedirectUri(value: unknown): value is string {
  if (typeof value !== "string" || /[\s\\#\p{Cc}\p{Cs}]/u.test(value)) return false;
  const raw = /^(https?):\/\/([^/?]+)/i.exec(value);
  if (!raw || raw[2].includes("@")) return false;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.username || url.password || !/^(?:[a-z0-9._-]+|\[[a-f0-9:]+\])$/i.test(url.hostname))
    return false;
  // URL normalizes shortened IPv4 addresses. The exception is for these spellings only.
  return (
    url.protocol === "https:" || /^(?:localhost|127\.0\.0\.1|\[::1\])(?::[0-9]+)?$/i.test(raw[2])
  );
}

export async function registerOAuthClient(pool: Pool, bytes: Uint8Array, contentType?: string) {
  const invalid = () => Response.json({ error: "invalid_client_metadata" }, { status: 400 });
  if (contentType?.split(";")[0].trim().toLowerCase() !== "application/json") return invalid();
  let data;
  try {
    data = decodeJsonObject(Buffer.from(bytes));
  } catch {
    return invalid();
  }
  const { client_name, redirect_uris, token_endpoint_auth_method = "none" } = data;
  if (
    !validClientName(client_name) ||
    token_endpoint_auth_method !== "none" ||
    !Array.isArray(redirect_uris) ||
    redirect_uris.length < 1 ||
    redirect_uris.length > 5
  )
    return invalid();
  if (!redirect_uris.every(validRedirectUri))
    return Response.json({ error: "invalid_redirect_uri" }, { status: 400 });
  const clientId = randomUUID();
  const created = await withTenantTx(pool, registry, async (client) => {
    // Take the issuer-wide lock *before* taking the READ COMMITTED quota snapshot.
    await client.query("SELECT pg_advisory_xact_lock(hashtext('mortise.oauth_clients'))");
    const result = await client.query(
      "INSERT INTO mortise.oauth_clients(tenant_id,id,client_name,redirect_uris) " +
        "SELECT $1, $2, $3, $4::text[] WHERE " +
        "(SELECT count(*) FROM mortise.oauth_clients WHERE authorized_at IS NULL) < 500 AND " +
        "(SELECT count(*) FROM mortise.oauth_clients WHERE created_at > clock_timestamp() - interval '60 minutes' AND id NOT LIKE 'https://%' AND id <> 'personal') < 60",
      [registry, clientId, client_name, redirect_uris],
    );
    return result.rowCount === 1;
  });
  return created
    ? Response.json(
        { client_id: clientId, client_name, redirect_uris, token_endpoint_auth_method },
        { status: 201 },
      )
    : Response.json({ error: "temporarily_unavailable" }, { status: 429 });
}

export function findOAuthClient(pool: Pool, id: string) {
  return withTenantTx(
    pool,
    registry,
    async (client) => {
      const result = await client.query<{ client_name: string; redirect_uris: string[] }>(
        "SELECT client_name,redirect_uris FROM mortise.oauth_clients WHERE id=$1 AND (authorized_at IS NOT NULL OR created_at > clock_timestamp() - interval '24 hours')",
        [id],
      );
      return result.rows[0];
    },
    { readOnly: true },
  );
}

export function cleanupOAuthClients(pool: Pool) {
  return withTenantTx(pool, registry, async (client) => {
    await client.query(
      "DELETE FROM mortise.oauth_clients WHERE authorized_at IS NULL AND created_at <= clock_timestamp() - interval '24 hours'",
    );
  });
}
