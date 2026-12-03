import { generateKeyPairSync } from "node:crypto";
import type { SystemBinding } from "../../packages/core/src/guard.js";
import { loadRbacConfig } from "../../packages/core/src/rbac.js";
import type { Principal } from "../../packages/core/src/types.js";

export const now = new Date("2026-11-12T00:00:00.000Z");
export const signer = {
  keyId: "approval-test",
  privateKey: generateKeyPairSync("ed25519").privateKey,
};
export const principal = (tenantId: string, userId = "initiator", role = "member"): Principal => ({
  tenantId,
  userId,
  role,
  via: "test",
});
export const gateInput = (
  tenantId: string,
  args: Record<string, unknown> = { note: "synthetic-private-argument", amount: 100 },
) => ({
  tenantId,
  initiatorId: "initiator",
  system: "crm",
  tool: "refund",
  args,
  ttlMs: 60_000,
  now,
});
export function systems(): SystemBinding[] {
  return ["crm", "hr"].map((system) => ({
    connector: { system, tools: () => [], execute: async () => ({ data: null }) },
    rbac: loadRbacConfig({
      roles: {
        member: { tools: "*" },
        boss: {
          tools: "*",
          approver: true,
          rows: [{ field: "owner", equals: "$self.userId" }],
          mask: ["note", "amount"],
        },
      },
    }),
  }));
}
