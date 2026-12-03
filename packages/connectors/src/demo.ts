import { z } from "zod";
import type { Connector, ToolSpec } from "../../core/src/types.js";

const readInput = z.strictObject({ id: z.string().min(1).max(64) });
const writeInput = z.strictObject({
  id: z.string().min(1).max(64),
  value: z.string().min(1).max(256),
});

const tools: ToolSpec[] = [
  {
    name: "demo_read",
    description: "读取一条合成演示记录",
    input: readInput,
    output: z.unknown(),
    effect: "read",
  },
  {
    name: "demo_write",
    description: "新建一条合成演示记录，需人工审批",
    input: writeInput,
    output: z.unknown(),
    effect: "write",
  },
];

interface DemoRow {
  id: string;
  owner: string;
  value: string;
  secret: string;
}

/** Only installed and registered by the explicit local demo setting. */
export function createDemoConnector(): Connector {
  return {
    system: "demo",
    tools: () => tools,
    async execute(call, principal, tx) {
      if (call.tool === "demo_read") {
        const args = readInput.parse(call.args);
        const result = await tx.query<DemoRow>(
          "SELECT id, owner, value, secret FROM demo.records WHERE tenant_id = $1 AND id = $2",
          [principal.tenantId, args.id],
        );
        return { data: result.rows[0] ?? null };
      }
      if (call.tool === "demo_write") {
        const args = writeInput.parse(call.args);
        const inserted = await tx.query<DemoRow>(
          "INSERT INTO demo.records (tenant_id, id, owner, value, secret) VALUES ($1, $2, $3, $4, $5) RETURNING id, owner, value, secret",
          [principal.tenantId, args.id, principal.userId, args.value, "synthetic-demo-secret"],
        );
        await tx.enqueue({
          system: "demo",
          operation: "demo_written",
          payload: { id: args.id },
        });
        return { data: inserted.rows[0] };
      }
      throw new Error("unknown demo tool");
    },
    async deliver(message) {
      return { kind: "delivered", response: { synthetic: true, outboxId: message.outboxId } };
    },
  };
}
