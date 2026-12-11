import { afterAll, beforeAll, expect, test } from "vitest";
import { approvalGate, createApprovalDesk } from "../../packages/core/src/approvals.js";
import { createFailedDeliveryReader } from "../../packages/core/src/failed-delivery.js";
import { withTenantTx } from "../../packages/core/src/tenant-tx.js";
import { createTestDatabase } from "../../packages/core/test/pglite.js";
import { gateInput, now, principal, signer, systems } from "./approvals-fixture.js";

let db: Awaited<ReturnType<typeof createTestDatabase>>;
beforeAll(async () => {
  db = await createTestDatabase();
});
afterAll(async () => {
  await db?.close();
});

test("03 验收 9: approversOnly 收窄网页可见性，旧默认保持发起人可见", async () => {
  const g = gateInput("web-approval");
  const ticket = await withTenantTx(db.pool, g.tenantId, (client) => approvalGate(client, g));
  const desk = createApprovalDesk({ pool: db.pool, systems: systems(), signer, now: () => now });
  const initiator = principal(g.tenantId);
  const boss = principal(g.tenantId, "boss", "boss");
  expect(await desk.getApproval(initiator, ticket.approval.id)).toMatchObject(ticket.approval);
  expect(await desk.listPending(initiator)).toHaveLength(1);
  expect(await desk.getApproval(initiator, ticket.approval.id, { approversOnly: true })).toBeNull();
  expect(await desk.listPending(initiator, { approversOnly: true })).toEqual([]);
  expect(await desk.getApproval(boss, ticket.approval.id, { approversOnly: true })).toMatchObject(
    ticket.approval,
  );
  expect(await desk.listPending(boss, { approversOnly: true })).toHaveLength(1);
  expect(
    await desk.getApproval(principal("other", "boss", "boss"), ticket.approval.id, {
      approversOnly: true,
    }),
  ).toBeNull();
});

test("03 验收 11: 失败列表按权限及时间/id降序取100条，只返回白名单字段", async () => {
  const tenantId = "failed-list";
  await withTenantTx(db.pool, tenantId, async (client) => {
    for (let i = 0; i < 105; i++) {
      await client.query(
        `INSERT INTO mortise.outbox
         (tenant_id, system, operation, payload, idempotency_key, status, attempts, next_at, created_at)
         VALUES ($1, $2, 'synthetic-write', '{"secret":"hidden"}'::jsonb, $3, 'failed', 2, $4, $4)`,
        [
          tenantId,
          i === 104 ? "hr" : "crm",
          `key-${i}`,
          new Date(now.getTime() + Math.floor(i / 2)),
        ],
      );
    }
    await client.query(
      `INSERT INTO mortise.outbox
       (tenant_id, system, operation, payload, idempotency_key, status, next_at, created_at)
       VALUES ($1, 'crm', 'pending', '{}'::jsonb, 'pending', 'pending', $2, $2)`,
      [tenantId, now],
    );
  });
  const reader = createFailedDeliveryReader({ pool: db.pool, systems: systems() });
  expect(await reader.listFailed(principal(tenantId))).toEqual([]);
  const rows = await reader.listFailed(principal(tenantId, "boss", "boss"));
  expect(rows).toHaveLength(100);
  expect(rows.every((row) => row.attempts === 2 && row.operation === "synthetic-write")).toBe(true);
  expect(
    rows.every(
      (row) => Object.keys(row).sort().join(",") === "attempts,createdAt,operation,outboxId,system",
    ),
  ).toBe(true);
  expect(rows[0]?.system).toBe("hr");
  for (let i = 1; i < rows.length; i++) {
    const previous = rows[i - 1]!;
    const current = rows[i]!;
    expect(
      previous.createdAt > current.createdAt ||
        (previous.createdAt === current.createdAt && previous.outboxId > current.outboxId),
    ).toBe(true);
  }
  expect(await reader.listFailed(principal("other", "boss", "boss"))).toEqual([]);
});
