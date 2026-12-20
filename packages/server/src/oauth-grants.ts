import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import type { Principal } from "@mortise/core";
import type { Pool, PoolClient } from "pg";
import { withTenantTx } from "../../core/src/tenant-tx.js";
import type { LoadedOAuthResource } from "./config.js";
import { createOAuthProvider } from "./oauth-provider.js";
import { refreshAccount, sealRefresh, type Renewal } from "./oauth-refresh.js";

const REGISTRY = "mortise:oauth:registry";
const DAY = 86400000;
const LOCK = { lockTimeoutMs: 15000 };
const headers = { "Cache-Control": "no-store", Pragma: "no-cache" };

interface Login {
  principal: Principal;
  organization: string;
  refreshToken: string;
  checkedAt: Date;
}

interface Client {
  clientId: string;
  clientName: string;
  redirectUri: string | null;
}

export interface OAuthGrantInfo extends Client {
  id: string;
  createdAt: Date;
  lastUsedAt: Date | null;
  personal: boolean;
}

interface GrantRow {
  id: string;
  principal: Principal;
  organization: string;
  client_id: string;
  redirect_uri: string;
  encrypted_refresh: Buffer;
  checked_at: Date;
}

function failure(
  error: "invalid_grant" | "invalid_request" | "temporarily_unavailable" = "invalid_grant",
) {
  return Response.json(
    { error },
    { status: error === "temporarily_unavailable" ? 503 : 400, headers },
  );
}

// A metadata document may change between grants. Retain the name the employee
// actually confirmed, only in the client table. Public IDs never contain fragments.
function registryKey(clientId: string, grantId: string) {
  return clientId.startsWith("https://") ? clientId + "#" + grantId : clientId;
}

const digest = (value: string) => createHash("sha256").update(value).digest();

async function revokeLocked(db: PoolClient, id: string, at: Date) {
  await db.query(
    `UPDATE mortise.oauth_grants SET revoked_at = $2, encrypted_refresh = NULL
    WHERE id = $1 AND revoked_at IS NULL`,
    [id, at],
  );
}

async function touch(db: PoolClient, id: string, at: Date) {
  await db.query(
    `UPDATE mortise.oauth_grants SET last_used_at = $2
    WHERE id = $1 AND revoked_at IS NULL
    AND (last_used_at IS NULL OR last_used_at <= $2::timestamptz - interval '1 minute')`,
    [id, at],
  );
}

export function createOAuthGrants(pool: Pool, oauth: LoadedOAuthResource, now: () => Date) {
  const config = oauth.authorizationServer!;
  const provider = createOAuthProvider(oauth, now);

  // An opaque routing tag selects one configured tenant before touching RLS-protected
  // tables. It grants no authority: lookups always hash the entire bearer value.
  const tag = (tenant: string) =>
    createHmac("sha256", config.grantKey)
      .update("oauth-tenant:")
      .update(tenant)
      .digest("base64url")
      .slice(0, 16);
  const tenants = new Map(
    Object.values(oauth.organizations).map((o) => [tag(o.tenantId), o.tenantId]),
  );
  const tenantOf = (value: string) =>
    /^[a-zA-Z0-9_-]{59}$/.test(value) ? tenants.get(value.slice(0, 16)) : undefined;

  async function insertGrant(db: PoolClient, login: Login, client: Client) {
    const { principal, organization, refreshToken } = login;
    const { clientId, clientName, redirectUri } = client;
    const id = randomUUID();
    const at = now();
    if (clientId === "personal" || /^https:\/\//i.test(clientId)) {
      await db.query(
        `INSERT INTO mortise.oauth_clients
        (tenant_id,id,client_name,redirect_uris,created_at,authorized_at)
        VALUES ($1,$2,$3,$4,$5,$5) ON CONFLICT (tenant_id,id) DO NOTHING`,
        [REGISTRY, registryKey(clientId, id), clientName, redirectUri ? [redirectUri] : [], at],
      );
    } else {
      const approved = await db.query(
        `UPDATE mortise.oauth_clients SET authorized_at = COALESCE(authorized_at, $3)
        WHERE tenant_id=$1 AND id=$2 AND $4 = ANY (redirect_uris)
        AND (authorized_at IS NOT NULL OR created_at > clock_timestamp() - interval '24 hours')`,
        [REGISTRY, clientId, at, redirectUri],
      );
      if (approved.rowCount !== 1) return;
    }
    // Keep the registry row locked until the grant and credential have committed.
    await db.query("SELECT set_config('app.tenant_id', $1, true)", [principal.tenantId]);
    const sealed = sealRefresh(config.grantKey, { id, organization, principal }, refreshToken);
    await db.query(
      `INSERT INTO mortise.oauth_grants
      (tenant_id,id,organization,principal,client_id,redirect_uri,encrypted_refresh,created_at,checked_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [
        principal.tenantId,
        id,
        organization,
        principal,
        clientId,
        redirectUri,
        sealed,
        at,
        login.checkedAt,
      ],
    );
    return id;
  }

  async function issue(input: Login & Client & { redirectUri: string; codeChallenge: string }) {
    return withTenantTx(pool, REGISTRY, async (db) => {
      const grantId = await insertGrant(db, input, input);
      if (!grantId) return;
      const { principal, clientId, redirectUri, codeChallenge } = input;
      const code =
        tag(principal.tenantId) +
        (await provider.issue({ grantId, principal, clientId, redirectUri, codeChallenge }));
      await db.query(
        `INSERT INTO mortise.oauth_authorization_codes
        (tenant_id,grant_id,token_hash,challenge,expires_at) VALUES ($1,$2,$3,$4,$5)`,
        [
          principal.tenantId,
          grantId,
          digest(code),
          codeChallenge,
          new Date(now().getTime() + 60000),
        ],
      );
      return code;
    });
  }

  async function issuePersonal(input: Login) {
    return withTenantTx(pool, REGISTRY, async (db) => {
      const grantId = await insertGrant(db, input, {
        clientId: "personal",
        clientName: "个人取数令牌",
        redirectUri: null,
      });
      if (!grantId) throw new Error("Personal grant unavailable.");
      const { tenantId } = input.principal;
      const token = tag(tenantId) + randomBytes(32).toString("base64url");
      await db.query(
        `INSERT INTO mortise.oauth_personal_tokens
        (tenant_id,grant_id,token_hash,expires_at) VALUES ($1,$2,$3,$4)`,
        [
          tenantId,
          grantId,
          digest(token),
          new Date(now().getTime() + config.personalTokenDays * DAY),
        ],
      );
      return token;
    });
  }

  async function list(p: Principal) {
    return withTenantTx(
      pool,
      p.tenantId,
      async (db) => {
        const { rows } = await db.query<
          Omit<OAuthGrantInfo, "clientName"> & { principal: Principal }
        >(
          `SELECT id,principal,client_id AS "clientId",
        redirect_uri AS "redirectUri", created_at AS "createdAt",last_used_at AS "lastUsedAt",
        client_id='personal' AS personal FROM mortise.oauth_grants
        WHERE tenant_id=$1 AND principal->>'userId'=$2 AND revoked_at IS NULL
        ORDER BY created_at DESC,id`,
          [p.tenantId, p.userId],
        );
        if (rows.length === 0) return [];
        await db.query("SELECT set_config('app.tenant_id', $1, true)", [REGISTRY]);
        const clients = await db.query<{ id: string; client_name: string }>(
          `SELECT id,client_name FROM mortise.oauth_clients
        WHERE tenant_id=$1 AND id=ANY($2::text[])`,
          [REGISTRY, rows.map((row) => registryKey(row.clientId, row.id))],
        );
        const names = new Map(clients.rows.map((row) => [row.id, row.client_name]));
        return rows.map((row) => ({
          ...row,
          clientName: names.get(registryKey(row.clientId, row.id))!,
        }));
      },
      { readOnly: true },
    );
  }

  async function revoke(p: Principal, id: string, personalOnly = false) {
    return withTenantTx(
      pool,
      p.tenantId,
      async (db) => {
        const result = await db.query(
          `UPDATE mortise.oauth_grants SET revoked_at=$4,encrypted_refresh=NULL
        WHERE tenant_id=$1 AND id=$2 AND principal->>'userId'=$3 AND revoked_at IS NULL
        AND (NOT $5::boolean OR client_id='personal')`,
          [p.tenantId, id, p.userId, now(), personalOnly],
        );
        return result.rowCount === 1;
      },
      LOCK,
    );
  }

  async function saveRenewal(db: PoolClient, grant: GrantRow, result: Exclude<Renewal, string>) {
    await db.query(
      `UPDATE mortise.oauth_grants SET principal=$2,encrypted_refresh=$3,checked_at=$4
      WHERE id=$1 AND revoked_at IS NULL`,
      [grant.id, result.principal, result.sealed, now()],
    );
  }

  async function exchange(params: URLSearchParams): Promise<Response> {
    const code = params.get("grant_type") === "authorization_code";
    if (!code && params.get("grant_type") !== "refresh_token") return failure("invalid_request");
    const field = code ? "code" : "refresh_token";
    const token = params.get(field);
    if (!token) return failure("invalid_request");
    const tenant = tenantOf(token);
    if (!tenant) return failure();
    const table = code ? "mortise.oauth_authorization_codes" : "mortise.oauth_refresh_tokens";
    const hash = digest(token);
    return withTenantTx(
      pool,
      tenant,
      async (db) => {
        // Lock the parent first. A separate statement then sees the preceding
        // transaction's committed consume, including after a wait under READ COMMITTED.
        const {
          rows: [grant],
        } = await db.query<GrantRow>(
          `SELECT g.* FROM mortise.oauth_grants g
        JOIN ${table} t ON (g.tenant_id,g.id)=(t.tenant_id,t.grant_id)
        WHERE g.tenant_id=$1 AND t.token_hash=$2 AND g.revoked_at IS NULL FOR UPDATE OF g`,
          [tenant, hash],
        );
        if (!grant) return failure();
        const {
          rows: [source],
        } = await db.query<{ consumed_at: Date | null; expires_at: Date; challenge?: string }>(
          `SELECT consumed_at,expires_at${code ? ",challenge" : ""} FROM ${table}
          WHERE tenant_id=$1 AND token_hash=$2`,
          [tenant, hash],
        );
        const at = now();
        if (source.consumed_at || source.expires_at <= at) {
          await revokeLocked(db, grant.id, at);
          return failure();
        }
        const consume = async () => {
          const updated = await db.query(
            `UPDATE ${table} SET consumed_at=$3
          WHERE tenant_id=$1 AND token_hash=$2 AND consumed_at IS NULL`,
            [tenant, hash, at],
          );
          if (updated.rowCount !== 1) throw new Error("Credential unavailable.");
        };
        // Failed code redemption must COMMIT consumption even on malformed requests.
        if (code) await consume();
        if (
          new Set(params.keys()).size !== params.size ||
          !params.get("client_id") ||
          (code && (!params.get("redirect_uri") || !params.get("code_verifier")))
        )
          return failure("invalid_request");
        if (
          params.get("client_id") !== grant.client_id ||
          (params.has("resource") && params.get("resource") !== oauth.resource)
        )
          return failure();
        if (!code && params.has("scope") && params.get("scope") !== oauth.requiredScope)
          return failure("invalid_request");
        const value = token.slice(16);
        const form = new URLSearchParams(params);
        form.set(field, value);
        const result = await provider.exchange(
          {
            principal: grant.principal,
            grantId: grant.id,
            clientId: grant.client_id,
            redirectUri: grant.redirect_uri,
            codeChallenge: source.challenge,
          },
          value,
          form,
          code ? undefined : () => refreshAccount(oauth, grant, now),
        );
        if (result === "unavailable") return failure("temporarily_unavailable");
        if (result === "denied") {
          await revokeLocked(db, grant.id, now());
          return failure();
        }
        if (!result) return failure();
        if (result.renewal) {
          await consume();
          await saveRenewal(db, grant, result.renewal);
        }
        const next = tag(tenant) + result.refreshToken;
        await db.query(
          `INSERT INTO mortise.oauth_refresh_tokens
        (tenant_id,grant_id,token_hash,expires_at) VALUES ($1,$2,$3,$4)`,
          [
            tenant,
            grant.id,
            digest(next),
            new Date(now().getTime() + config.refreshTokenDays * DAY),
          ],
        );
        return Response.json(
          {
            access_token: result.accessToken,
            token_type: "Bearer",
            expires_in: config.accessTokenSeconds,
            refresh_token: next,
            scope: oauth.requiredScope,
          },
          { headers },
        );
      },
      LOCK,
    );
  }

  async function authenticate(token: string, personalAllowed: boolean) {
    const access = provider.read(token);
    if (access) {
      const { principal, grantId, clientId } = access;
      return withTenantTx(pool, principal.tenantId, async (db) => {
        const live = await db.query(
          `SELECT 1 FROM mortise.oauth_grants WHERE tenant_id=$1
          AND id=$2 AND principal->>'userId'=$3 AND client_id=$4 AND revoked_at IS NULL`,
          [principal.tenantId, grantId, principal.userId, clientId],
        );
        if (live.rowCount !== 1) return;
        await touch(db, grantId, now());
        return { principal, clientId, personal: false };
      });
    }
    const tenant = personalAllowed && tenantOf(token);
    if (!tenant) return;
    return withTenantTx(
      pool,
      tenant,
      async (db) => {
        const {
          rows: [grant],
        } = await db.query<GrantRow & { expires_at: Date }>(
          `
        SELECT g.*,t.expires_at FROM mortise.oauth_grants g JOIN mortise.oauth_personal_tokens t
        ON (g.tenant_id,g.id)=(t.tenant_id,t.grant_id) WHERE g.tenant_id=$1
        AND t.token_hash=$2 AND g.client_id='personal' AND g.revoked_at IS NULL FOR UPDATE OF g`,
          [tenant, digest(token)],
        );
        if (!grant || grant.expires_at <= now()) return;
        let principal = grant.principal;
        if (now().getTime() - grant.checked_at.getTime() >= 900000) {
          const fresh = await refreshAccount(oauth, grant, now);
          if (fresh === "denied") await revokeLocked(db, grant.id, now());
          if (typeof fresh === "string" || grant.expires_at <= now()) return;
          await saveRenewal(db, grant, fresh);
          principal = fresh.principal;
        }
        await touch(db, grant.id, now());
        return { principal, clientId: grant.client_id, personal: true };
      },
      LOCK,
    );
  }

  return { issue, issuePersonal, list, revoke, exchange, authenticate };
}

export type OAuthGrants = ReturnType<typeof createOAuthGrants>;
