import type { Pool } from "pg";
import { withTenantTx } from "./tenant-tx.js";
import type { Principal } from "./types.js";

export interface WebSessionRecord {
  tenantId: string;
  sidHash: string;
  principal: Principal;
  trustDigest: string;
  createdAt: string;
  actorExpiresAt: string;
  expiresAt: string;
  revokedAt?: string;
}

export interface WebSessionStore {
  create(record: Omit<WebSessionRecord, "revokedAt">): Promise<void>;
  find(tenantId: string, sidHash: string): Promise<WebSessionRecord | null>;
  revoke(tenantId: string, sidHash: string): Promise<void>;
}

const hash = /^[0-9a-f]{64}$/;
const iso = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/;
const reserved = new Set(["__proto__", "constructor", "prototype"]);

function identifier(value: unknown, maxBytes: number): value is string {
  if (typeof value !== "string" || value.length === 0 || value.includes("\0")) return false;
  for (const point of value) {
    const code = point.codePointAt(0)!;
    if (code >= 0xd800 && code <= 0xdfff) return false;
  }
  return Buffer.byteLength(value, "utf8") <= maxBytes;
}

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validPrincipal(value: unknown, tenantId: string): value is Principal {
  if (!object(value)) return false;
  const keys = Object.keys(value);
  if (keys.some((key) => !["tenantId", "userId", "role", "rolesBySystem", "via"].includes(key)))
    return false;
  if (
    value.tenantId !== tenantId ||
    !identifier(value.userId, 512) ||
    !identifier(value.role, 512) ||
    !identifier(value.via, 128)
  )
    return false;
  if (value.rolesBySystem !== undefined) {
    if (!object(value.rolesBySystem)) return false;
    for (const [system, role] of Object.entries(value.rolesBySystem))
      if (reserved.has(system) || !identifier(system, 128) || !identifier(role, 512)) return false;
  }
  return Buffer.byteLength(JSON.stringify(value), "utf8") <= 8192;
}

function date(value: unknown): Date {
  if (typeof value !== "string" || !iso.test(value)) throw new TypeError("invalid session time");
  const parsed = new Date(value);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString() !== value)
    throw new TypeError("invalid session time");
  return parsed;
}

function validateKey(tenantId: string, sidHash: string): void {
  if (!identifier(tenantId, 128) || sidHash.length !== 64 || !hash.test(sidHash))
    throw new TypeError("invalid session key");
}

interface SessionRow {
  tenant_id: string;
  sid_hash: string;
  principal: unknown;
  trust_digest: string;
  created_at: Date;
  actor_expires_at: Date;
  expires_at: Date;
  revoked_at: Date | null;
}

export function createWebSessionStore(options: { pool: Pool; now?: () => Date }): WebSessionStore {
  const now = options.now ?? (() => new Date());
  return {
    async create(record) {
      if (
        Object.keys(record).some(
          (key) =>
            ![
              "tenantId",
              "sidHash",
              "principal",
              "trustDigest",
              "createdAt",
              "actorExpiresAt",
              "expiresAt",
            ].includes(key),
        )
      )
        throw new TypeError("invalid session record");
      validateKey(record.tenantId, record.sidHash);
      if (
        record.trustDigest.length !== 64 ||
        !hash.test(record.trustDigest) ||
        !validPrincipal(record.principal, record.tenantId)
      )
        throw new TypeError("invalid session identity");
      const createdAt = date(record.createdAt);
      const actorExpiresAt = date(record.actorExpiresAt);
      const expiresAt = date(record.expiresAt);
      if (
        createdAt >= expiresAt ||
        expiresAt > actorExpiresAt ||
        expiresAt.getTime() > createdAt.getTime() + 900_000 ||
        expiresAt <= now()
      )
        throw new TypeError("invalid session expiry");
      await withTenantTx(options.pool, record.tenantId, async (client) => {
        await client.query(
          `INSERT INTO mortise.web_sessions
           (tenant_id, sid_hash, principal, trust_digest, created_at, actor_expires_at, expires_at)
           VALUES ($1, $2, $3::jsonb, $4, $5, $6, $7)`,
          [
            record.tenantId,
            record.sidHash,
            JSON.stringify(record.principal),
            record.trustDigest,
            createdAt,
            actorExpiresAt,
            expiresAt,
          ],
        );
        // Pool/SQL waits must not turn an expired login into a committed session.
        if (expiresAt <= now()) throw new TypeError("invalid session expiry");
      });
    },
    async find(tenantId, sidHash) {
      validateKey(tenantId, sidHash);
      return withTenantTx(
        options.pool,
        tenantId,
        async (client) => {
          const { rows } = await client.query<SessionRow>(
            `SELECT tenant_id, sid_hash, principal, trust_digest, created_at,
                    actor_expires_at, expires_at, revoked_at
             FROM mortise.web_sessions
             WHERE tenant_id = $1 AND sid_hash = $2 AND revoked_at IS NULL AND expires_at > $3`,
            [tenantId, sidHash, now()],
          );
          const row = rows[0];
          if (!row) return null;
          if (
            !validPrincipal(row.principal, row.tenant_id) ||
            row.trust_digest.length !== 64 ||
            !hash.test(row.trust_digest)
          )
            throw new Error("invalid stored session");
          return {
            tenantId: row.tenant_id,
            sidHash: row.sid_hash,
            principal: row.principal,
            trustDigest: row.trust_digest,
            createdAt: row.created_at.toISOString(),
            actorExpiresAt: row.actor_expires_at.toISOString(),
            expiresAt: row.expires_at.toISOString(),
            ...(row.revoked_at === null ? {} : { revokedAt: row.revoked_at.toISOString() }),
          };
        },
        { readOnly: true },
      );
    },
    async revoke(tenantId, sidHash) {
      validateKey(tenantId, sidHash);
      await withTenantTx(options.pool, tenantId, async (client) => {
        await client.query(
          `UPDATE mortise.web_sessions SET revoked_at = $3
           WHERE tenant_id = $1 AND sid_hash = $2 AND revoked_at IS NULL`,
          [tenantId, sidHash, now()],
        );
      });
    },
  };
}
