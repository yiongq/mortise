import type { Pool } from "pg";
import type { SystemBinding } from "./guard.js";
import { roleForSystem } from "./rbac.js";
import { withTenantTx } from "./tenant-tx.js";
import type { Principal } from "./types.js";

export interface FailedDeliveryView {
  outboxId: string;
  system: string;
  operation: string;
  attempts: number;
  createdAt: string;
}

export interface FailedDeliveryReader {
  listFailed(p: Principal): Promise<FailedDeliveryView[]>;
}

export function createFailedDeliveryReader(o: {
  pool: Pool;
  systems: SystemBinding[];
}): FailedDeliveryReader {
  return {
    async listFailed(p) {
      const allowed = o.systems
        .filter((binding) => {
          const system = binding.connector.system;
          const role = roleForSystem(p, system);
          return (
            Object.hasOwn(binding.rbac.roles, role) && binding.rbac.roles[role]?.approver === true
          );
        })
        .map((binding) => binding.connector.system);
      if (allowed.length === 0) return [];
      return withTenantTx(
        o.pool,
        p.tenantId,
        async (client) => {
          const { rows } = await client.query<{
            id: string;
            system: string;
            operation: string;
            attempts: number;
            created_at: Date;
          }>(
            `SELECT id, system, operation, attempts, created_at
             FROM mortise.outbox
             WHERE tenant_id = $1 AND status = 'failed' AND system = ANY($2::text[])
             ORDER BY created_at DESC, id DESC LIMIT 100`,
            [p.tenantId, allowed],
          );
          return rows.map((row) => ({
            outboxId: row.id,
            system: row.system,
            operation: row.operation,
            attempts: row.attempts,
            createdAt: row.created_at.toISOString(),
          }));
        },
        { readOnly: true },
      );
    },
  };
}
