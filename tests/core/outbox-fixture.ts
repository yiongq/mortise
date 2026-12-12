import { randomUUID } from "node:crypto";
import { vi } from "vitest";
import { z } from "zod";
import type { DeliveryMessage } from "../../packages/core/src/delivery.js";
import { loadRbacConfig } from "../../packages/core/src/rbac.js";
import { withTenantTx } from "../../packages/core/src/tenant-tx.js";
import type { Connector, DeliveryOutcome, OutboxDelivery } from "../../packages/core/src/types.js";
import type { Pool } from "../../packages/core/test/postgres.js";
import { now } from "./approvals-fixture.js";

export const FAKE_SECRET = "synthetic-outbox-credential-never-persist";
export const receipt = {
  accepted: true,
  card: "synthetic-card",
  nested: [{ phone: "synthetic-phone", visible: 1 }],
};
export const maskedReceipt = { accepted: true, nested: [{ visible: 1 }] };
export function outboxFixture(behavior?: NonNullable<Connector["deliver"]>) {
  const received: Array<{ message: OutboxDelivery; deadline: Date; signal: AbortSignal }> = [];
  const deliver = vi.fn<NonNullable<Connector["deliver"]>>(async (message, options) => {
    received.push({ message, ...options });
    // Credentials belong to the connector's private transport envelope, never the core request.
    const headers = { authorization: FAKE_SECRET };
    void headers;
    return behavior ? behavior(message, options) : { kind: "delivered", response: receipt };
  });
  const connector = {
    system: "outbox-test",
    tools: () => [],
    execute: async () => ({ data: null }),
    deliver,
  } satisfies Connector;
  const rbac = loadRbacConfig({
    roles: {
      cardReader: { tools: "*", mask: ["card"] },
      phoneReader: { tools: "*", mask: ["phone", "card"] },
      unrestricted: { tools: "*" },
    },
  });
  return { connector, rbac, binding: { connector, rbac }, deliver, received };
}
export async function seedOutbox(
  pool: Pool,
  tenantId: string,
  o: {
    id?: string;
    system?: string;
    payload?: unknown;
    idempotencyKey?: string;
    attempts?: number;
    nextAt?: Date;
    leaseToken?: string | null;
    leaseUntil?: Date | null;
  } = {},
) {
  const message: DeliveryMessage = {
    tenantId,
    id: o.id ?? randomUUID(),
    system: o.system ?? "outbox-test",
    operation: "write",
    payload: o.payload ?? { value: "synthetic-payload-marker" },
    idempotencyKey: o.idempotencyKey ?? randomUUID(),
  };
  const leaseToken = o.leaseToken === undefined ? randomUUID() : o.leaseToken;
  await withTenantTx(pool, tenantId, async (client) => {
    await client.query(
      `INSERT INTO mortise.outbox (tenant_id, id, system, operation, payload, idempotency_key,
       status, attempts, next_at, lease_token, lease_until, created_at)
       VALUES ($1,$2,$3,$4,$5::jsonb,$6,'pending',$7,$8,$9,$10,$11)`,
      [
        tenantId,
        message.id,
        message.system,
        message.operation,
        JSON.stringify(message.payload),
        message.idempotencyKey,
        o.attempts ?? 1,
        o.nextAt ?? now,
        leaseToken,
        o.leaseUntil === undefined ? new Date(now.getTime() + 60_000) : o.leaseUntil,
        now,
      ],
    );
  });
  return { message, leaseToken: leaseToken!, attempt: o.attempts ?? 1 };
}
export const tenantRows = async (
  pool: Pool,
  tenant: string,
  table: "outbox" | "outbox_attempts" | "audit_records" | "idempotency_records",
) =>
  withTenantTx(
    pool,
    tenant,
    async (client) =>
      (await client.query(`SELECT * FROM mortise.${table} WHERE tenant_id=$1`, [tenant])).rows,
  );
export async function changeLease(pool: Pool, message: DeliveryMessage, attempt: number, at = now) {
  const leaseToken = randomUUID();
  await withTenantTx(pool, message.tenantId, async (client) => {
    await client.query(
      "UPDATE mortise.outbox SET attempts=$3, lease_token=$4, lease_until=$5 WHERE tenant_id=$1 AND id=$2",
      [message.tenantId, message.id, attempt, leaseToken, new Date(at.getTime() + 60_000)],
    );
  });
  return leaseToken;
}
export const retryable = (): DeliveryOutcome => ({
  kind: "retryable",
  message: FAKE_SECRET,
  response: receipt,
});
export const rejected = (): DeliveryOutcome => ({
  kind: "rejected",
  message: FAKE_SECRET,
  response: receipt,
});

export const outboxBusinessDdl = `
  CREATE TABLE public.gov_test_outbox_business (id serial PRIMARY KEY, tenant_id text NOT NULL, value text NOT NULL);
  GRANT SELECT, INSERT ON public.gov_test_outbox_business TO mortise_app;
  GRANT USAGE ON SEQUENCE public.gov_test_outbox_business_id_seq TO mortise_app;
`;
export const governanceReceipt = {
  accepted: true,
  secret: "synthetic-secret",
  card: "synthetic-card",
  nested: [{ secret: "synthetic-nested", card: "synthetic-card", visible: 1 }],
};
export const maskedGovernanceReceipt = { accepted: true, nested: [{ visible: 1 }] };
export function enqueueFixture(
  o: {
    messages?: Array<{ system: string; operation: string; payload: unknown }>;
    deliver?: NonNullable<Connector["deliver"]>;
  } = {},
) {
  const f = outboxFixture(
    o.deliver ?? (async () => ({ kind: "delivered", response: governanceReceipt })),
  );
  const state: {
    messages: Array<{ system: string; operation: string; payload: unknown }>;
    catchEnqueue: boolean;
    enqueueInRead: boolean;
    afterEnqueue?: (tx: import("../../packages/core/src/types.js").Tx) => Promise<void>;
  } = {
    messages: o.messages ?? [
      {
        system: f.connector.system,
        operation: "write",
        payload: { marker: "synthetic-private-payload" },
      },
    ],
    catchEnqueue: false,
    enqueueInRead: false,
  };
  const connector: Connector = {
    ...f.connector,
    tools: () =>
      ["write", "read"].map((name) => ({
        name,
        description: name,
        effect: name === "read" ? ("read" as const) : ("write" as const),
        input: z.object({}),
        output: z.unknown(),
      })),
    execute: vi.fn<Connector["execute"]>(async (call, principal, tx) => {
      if (call.tool === "read" && !state.enqueueInRead) return { data: { visible: true } };
      if (call.tool !== "read")
        await tx.query(
          "INSERT INTO public.gov_test_outbox_business (tenant_id, value) VALUES ($1,$2)",
          [principal.tenantId, String(call.args.value ?? "synthetic-business")],
        );
      const ids: string[] = [];
      for (const message of state.messages) {
        try {
          ids.push((await tx.enqueue(message)).outboxId);
        } catch (error) {
          if (!state.catchEnqueue) throw error;
        }
      }
      await state.afterEnqueue?.(tx);
      return { data: { visible: true, ids } };
    }),
  };
  const rbac = loadRbacConfig({
    roles: {
      member: { tools: "*", mask: ["secret"] },
      cardReader: { tools: "*", mask: ["card"] },
      unrestricted: { tools: "*" },
    },
  });
  return { ...f, connector, rbac, binding: { connector, rbac }, state };
}
