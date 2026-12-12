import { createHash } from "node:crypto";
import { describe, expect, test } from "vitest";
import { z } from "zod";
import { createGovernance, loadRbacConfig } from "../../packages/core/src/governance.js";
import { withTenantTx } from "../../packages/core/src/tenant-tx.js";
import { createTestDatabase } from "../../packages/core/test/pglite.js";
import { createHttpApp } from "../../packages/server/src/http.js";
import { businessDdl, fixture } from "../core/governance-fixture.js";
import { signer } from "../core/approvals-fixture.js";

describe("03 验收 3: HTTP 幂等冲突与安全结果", () => {
  test("真实核心和持久化：同键只执行一次、换参409、HTTP/MCP共享派生键和脱敏快照", async () => {
    const db = await createTestDatabase();
    try {
      await db.pool.query("RESET ROLE");
      await db.pool.query(businessDdl);
      await db.pool.query("SET ROLE mortise_app");
      const f = fixture();
      const specs = f.connector
        .tools()
        .map((spec) => ({ ...spec, input: z.strictObject({ value: z.string() }) }));
      f.connector.tools = () => specs;
      f.connector.preimage = undefined;
      // Mask a field that the business output requires: the transport must not
      // reapply that business schema after core redaction.
      for (const spec of specs) spec.output = z.object({ secret: z.string() });
      const governance = createGovernance({
        pool: db.pool,
        systems: [
          {
            connector: f.connector,
            rbac: loadRbacConfig({ roles: { member: { tools: "*", mask: ["secret"] } } }),
          },
        ],
        signer,
        approvalBaseUrl: "https://example.test/approvals",
      });
      const credential = "synthetic-core-platform";
      const config = {
        integrations: [
          {
            id: "one",
            credentialSha256: createHash("sha256").update(credential).digest("hex"),
            tenantIds: ["http-core"],
            tools: specs.map((s) => s.name),
            issuers: [],
            serviceAccount: { tenantId: "http-core", userId: "initiator", role: "member" },
          },
        ],
        issuers: [],
        allowedHosts: ["example.test"],
        allowedOrigins: [],
        approvalBaseUrl: "https://example.test/approvals",
      };
      const app = createHttpApp({
        config,
        connectors: [f.connector],
        governance,
        approvals: governance,
      });
      const headers = {
        host: "example.test",
        authorization: `Bearer ${credential}`,
        "content-type": "application/json",
      };
      const invoke = (value: string, key?: string) =>
        app.request("https://example.test/api/v1/tools/write", {
          method: "POST",
          headers: { ...headers, ...(key === undefined ? {} : { "idempotency-key": key }) },
          body: JSON.stringify({ value }),
        });
      const first = await invoke("explicit", " key ");
      expect(first.status).toBe(200);
      const ok = await first.json();
      expect(ok.kind).toBe("ok");
      expect(ok.data).not.toHaveProperty("secret");
      const second = await invoke("explicit", "key");
      expect(second.status).toBe(200);
      expect(await second.json()).toMatchObject({ kind: "replayed", data: ok.data });
      const conflict = await invoke("changed", "key");
      expect(conflict.status).toBe(409);
      expect(await conflict.json()).toEqual({
        code: "idempotency_conflict",
        message: "Request failed",
        traceId: expect.stringMatching(/^[a-f0-9]{32}$/),
      });
      const derived = await (await invoke("derived")).json();
      expect(derived.kind).toBe("ok");
      const mcp = await app.request("https://example.test/mcp", {
        method: "POST",
        headers: { ...headers, accept: "application/json, text/event-stream" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "write", arguments: { value: "derived" } },
        }),
      });
      const text = await mcp.text();
      const payload = JSON.parse(
        text.startsWith("event:")
          ? text
              .split("\n")
              .find((line) => line.startsWith("data: "))!
              .slice(6)
          : text,
      );
      expect(payload.result.structuredContent).toMatchObject({
        kind: "replayed",
        data: derived.data,
      });
      const blank = await (await invoke("derived", " \t ")).json();
      expect(blank).toEqual(payload.result.structuredContent);
      expect(f.connector.execute).toHaveBeenCalledTimes(2);
      const rows = await db.pool.query("SELECT value FROM public.gov_test_business ORDER BY value");
      expect(rows.rows).toEqual([{ value: "derived" }, { value: "explicit" }]);
      const records = await withTenantTx(
        db.pool,
        "http-core",
        async (tx) => (await tx.query("SELECT * FROM mortise.idempotency_records")).rows,
      );
      expect(records).toHaveLength(2);
    } finally {
      await db.close();
    }
  });
});
