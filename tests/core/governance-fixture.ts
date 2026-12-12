import { vi } from "vitest";
import { z } from "zod";
import { loadRbacConfig } from "../../packages/core/src/rbac.js";
import type { Connector, ToolCall, ToolSpec } from "../../packages/core/src/types.js";

export const call = (
  tool = "write",
  key = "key",
  args: Record<string, unknown> = {},
): ToolCall => ({ tool, args, idempotencyKey: key, traceId: "synthetic-trace" });
export function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}
export function fixture() {
  const connector: Connector = {
    system: "test",
    tools: () =>
      ["read", "write", "other"].map((name): ToolSpec => ({
        name,
        effect: name === "read" ? "read" : "write",
        description: name,
        input: z.object({}),
        output: z.unknown(),
      })),
    preimage: vi.fn<NonNullable<Connector["preimage"]>>(async (c, p, tx) => {
      const result = await tx.query<{ owner: string }>(
        `SELECT owner FROM public.gov_test_targets WHERE tenant_id = $1 AND id = $2${tx.readOnly ? "" : " FOR UPDATE"}`,
        [p.tenantId, c.args.id ?? "target"],
      );
      // Without an explicit target, this synthetic INSERT can represent create.
      // Missing-target tests pass an id so absence remains distinct from N/A.
      return result.rows[0] ?? (c.args.id === undefined ? undefined : null);
    }),
    execute: vi.fn<Connector["execute"]>(async (c, p, tx) => {
      if (c.tool === "read")
        return {
          data: [
            { owner: p.userId, secret: "private", visible: "yes" },
            { owner: "someone-else", secret: "private" },
          ],
        };
      const inserted = await tx.query<{ id: number }>(
        "INSERT INTO public.gov_test_business (tenant_id, value) VALUES ($1, $2) RETURNING id",
        [p.tenantId, String(c.args.value ?? "value")],
      );
      return {
        data: { id: inserted.rows[0]!.id, owner: p.userId, secret: "private", visible: "yes" },
      };
    }),
  };
  const rbac = loadRbacConfig({
    roles: {
      member: { tools: "*", rows: [{ field: "owner", equals: "$self.userId" }], mask: ["secret"] },
      extraMask: {
        tools: "*",
        rows: [{ field: "owner", equals: "$self.userId" }],
        mask: ["secret", "visible"],
      },
      unrestricted: { tools: "*" },
      readOnly: { tools: ["read"] },
    },
  });
  return { connector, rbac, binding: { connector, rbac } };
}
export const businessDdl = `
  CREATE TABLE public.gov_test_business (id serial PRIMARY KEY, tenant_id text NOT NULL, value text NOT NULL, UNIQUE (tenant_id, value));
  CREATE TABLE public.gov_test_targets (tenant_id text NOT NULL, id text NOT NULL, owner text NOT NULL, PRIMARY KEY (tenant_id, id));
  GRANT SELECT, INSERT, UPDATE, DELETE ON public.gov_test_business, public.gov_test_targets TO mortise_app;
  GRANT USAGE ON SEQUENCE public.gov_test_business_id_seq TO mortise_app;
`;
export const rejectedSql = [
  "COMMIT",
  "SET ROLE postgres",
  "SELECT set_config('app.tenant_id', 'other', true)",
  "select 1; commit",
  "-- comment\ncommit",
  "/* */ commit",
  "/* /* */ */ commit",
  "DO $$ BEGIN END $$",
  "CALL something()",
  "SELECT set_config('/*', 'x', true)",
  "SELECT E'\\\\'; commit",
  "SELECT \"set_config\"('app.tenant_id', 'other', true)",
  "BEGIN",
  "START TRANSACTION",
  "END",
  "ROLLBACK",
  "ABORT",
  "SAVEPOINT x",
  "RELEASE SAVEPOINT x",
  "RESET ALL",
  "TRUNCATE public.gov_test_business",
  "",
  "-- only comment",
  ";",
  "select 1;;",
  ";select 1",
  "/* unclosed",
  "select 'unclosed",
];

export function approvalFixture() {
  const f = fixture();
  f.connector.approvalSignals = vi.fn<NonNullable<Connector["approvalSignals"]>>(async () => ({
    priorCount: 0,
  }));
  const rbac = loadRbacConfig({
    roles: {
      requester: { tools: "*", approval: ["write"] },
      scoped: {
        tools: "*",
        approval: ["write"],
        rows: [{ field: "owner", equals: "$self.userId" }],
      },
      graded: {
        tools: "*",
        approval: [
          {
            tool: "write",
            when: {
              anyOf: [
                { field: "amount", gt: 500 },
                { signal: "priorCount", gte: 1 },
              ],
            },
          },
        ],
      },
      signalOnly: {
        tools: "*",
        approval: [{ tool: "write", when: { signal: "priorCount", gte: 1 } }],
      },
      fieldOnly: { tools: "*", approval: [{ tool: "write", when: { field: "amount", gt: 500 } }] },
      free: { tools: "*" },
      reviewer: { tools: "*", approver: true },
    },
  });
  return { ...f, rbac, binding: { connector: f.connector, rbac } };
}
