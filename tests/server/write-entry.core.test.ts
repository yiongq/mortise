import { createHash } from "node:crypto";
import { expect, test, vi } from "vitest";
import { z } from "zod";
import { createGovernance, loadRbacConfig } from "../../packages/core/src/governance.js";
import { withTenantTx } from "../../packages/core/src/tenant-tx.js";
import type { Connector, Principal } from "../../packages/core/src/types.js";
import { createTestDatabase } from "../../packages/core/test/pglite.js";
import { createHttpApp } from "../../packages/server/src/http.js";
import { signer } from "../core/approvals-fixture.js";

// 真核心加内存库：单独跑不到 1 秒，全量并发时偶尔超过默认的 5 秒。
vi.setConfig({ testTimeout: 30_000 });

const users = {
  requester: { tenantId: "t1", userId: "u1", role: "requester" },
  reviewer: { tenantId: "t1", userId: "boss", role: "reviewer" },
  stranger: { tenantId: "t1", userId: "u2", role: "stranger" },
  outsider: { tenantId: "t2", userId: "u3", role: "reviewer" },
  free: { tenantId: "t1", userId: "u4", role: "free" },
};
type User = keyof typeof users;
type Content = Record<string, unknown> & { data?: Record<string, unknown> };
const NOT_FOUND = { kind: "ok", data: { status: "not_found" }, maskedFields: [] };
const sha = (text: string) => createHash("sha256").update(text).digest("hex");

/** A fresh database and a real core behind the real entry, one credential per user. */
async function setup() {
  const db = await createTestDatabase();
  const execute = vi.fn<Connector["execute"]>(async () => ({ data: { done: true } }));
  const connector: Connector = {
    system: "synthetic",
    tools: () => [
      {
        name: "w",
        description: "写一条",
        input: z.strictObject({ note: z.string() }),
        output: z.unknown(),
        effect: "write",
      },
    ],
    execute,
  };
  const governance = createGovernance({
    pool: db.pool,
    systems: [
      {
        connector,
        rbac: loadRbacConfig({
          roles: {
            requester: { tools: ["w"], approval: ["w"] },
            reviewer: { tools: [], approver: true },
            stranger: { tools: [] },
            free: { tools: ["w"] },
          },
        }),
      },
    ],
    signer,
    approvalBaseUrl: "https://example.test/approvals",
    approvalTtlMs: 3_600_000,
  });
  const app = createHttpApp({
    config: {
      integrations: Object.entries(users).map(([id, serviceAccount]) => ({
        id,
        credentialSha256: sha(`credential-${id}`),
        tenantIds: [serviceAccount.tenantId],
        tools: ["w"],
        issuers: [],
        serviceAccount,
      })),
      issuers: [],
      allowedHosts: ["example.test"],
      allowedOrigins: [],
      approvalBaseUrl: "https://example.test/approvals",
    },
    connectors: [connector],
    governance,
    approvals: governance,
  });
  const call = async (user: User, name: string, args: unknown): Promise<Content> => {
    const response = await app.request("https://example.test/mcp", {
      method: "POST",
      headers: {
        host: "example.test",
        authorization: `Bearer credential-${user}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name, arguments: args },
      }),
    });
    const text = await response.text();
    const line = text.split("\n").find((item) => item.startsWith("data: "));
    const { result } = JSON.parse(line ? line.slice(6) : text);
    expect(result.content[0].text).toBe(JSON.stringify(result.structuredContent));
    return result.structuredContent;
  };
  const status = async (user: User, id: string) =>
    await call(user, "mortise_approval_status", { approval_id: id });
  const approve = async (id: string) =>
    expect(
      (await governance.decide({ ...users.reviewer, via: "test" } as Principal, id, "approved"))
        .kind,
    ).toBe("decided");
  const rows = async (table: string, order: string): Promise<string[]> =>
    await withTenantTx(db.pool, "t1", async (tx) =>
      (
        await tx.query<{ row: string }>(
          `SELECT to_jsonb(t)::text AS row FROM mortise.${table} t ORDER BY ${order}`,
        )
      ).rows.map((item) => item.row),
    );
  const tables = async () => ({
    approvals: await rows("approvals", "tenant_id, id"),
    idempotency: await rows("idempotency_records", "tenant_id, caller_id, key"),
    outbox: await rows("outbox", "tenant_id, id"),
    audit: await rows("audit_records", "tenant_id, seq"),
  });
  return { db, execute, call, status, approve, tables };
}

test("write-entry 验收 13: 提交到执行的完整流程", async () => {
  const { db, execute, call, status, approve, tables } = await setup();
  try {
    const keyed = { note: "a", idempotency_key: "k-1" };
    const pending = await call("requester", "w", keyed);
    expect(pending.kind).toBe("pending");
    const id = pending.approvalId as string;
    expect(execute).toHaveBeenCalledTimes(0);
    const before = await tables();
    expect(before.approvals).toHaveLength(1);

    for (const user of ["requester", "reviewer"] as const)
      expect((await status(user, id)).data).toMatchObject({ status: "pending", consumed: false });
    expect(await status("stranger", id)).toEqual(NOT_FOUND);
    expect(await status("outsider", id)).toEqual(NOT_FOUND);
    expect(await status("requester", "0b0d1a52-6f0e-4d5b-9d53-3f1f6f1c2a10")).toEqual(NOT_FOUND);
    expect(await status("requester", "not-a-uuid")).toEqual(NOT_FOUND);
    for (let round = 0; round < 5; round++) await status("requester", id);
    expect(await tables()).toEqual(before);
    expect(execute).toHaveBeenCalledTimes(0);

    await approve(id);
    expect((await status("requester", id)).data).toMatchObject({
      status: "approved",
      consumed: false,
    });

    expect((await call("requester", "w", keyed)).kind).toBe("ok");
    expect(execute).toHaveBeenCalledTimes(1);
    expect(execute.mock.calls[0]![0].args).toEqual({ note: "a" });
    expect((await status("requester", id)).data).toMatchObject({
      status: "approved",
      consumed: true,
    });

    expect((await call("requester", "w", keyed)).kind).toBe("replayed");
    expect(execute).toHaveBeenCalledTimes(1);

    const conflict = await call("requester", "w", { note: "b", idempotency_key: "k-1" });
    expect(conflict).toEqual({
      kind: "error",
      message: "工具执行失败",
      traceId: conflict.traceId,
      code: "idempotency_conflict",
    });

    expect((await call("requester", "w", { note: "a" })).kind).toBe("pending");
    const after = await tables();
    const events = after.audit.map(
      (row) => (JSON.parse(row) as { event: Record<string, unknown> }).event,
    );
    const mine = events.filter((event) => event.idempotency_key_hash === sha("k-1"));
    expect(mine.length).toBeGreaterThanOrEqual(4);
    const hashes = new Set(mine.map((event) => event.args_hash));
    expect(hashes.size).toBe(2);
    const last = events.at(-1)!;
    expect(last.idempotency_key_hash).not.toBe(sha("k-1"));
    expect(hashes.has(last.args_hash)).toBe(true);
    expect(JSON.stringify([after.approvals, after.audit])).not.toContain("k-1");
  } finally {
    await db.close();
  }
});

test("write-entry 验收 14: 同内容的请求共用审批单", async () => {
  const { db, execute, call, approve } = await setup();
  try {
    const first = await call("requester", "w", { note: "a", idempotency_key: "k-1" });
    const second = await call("requester", "w", { note: "a", idempotency_key: "k-2" });
    expect([first.kind, second.kind]).toEqual(["pending", "pending"]);
    expect(second.approvalId).toBe(first.approvalId);
    await approve(first.approvalId as string);

    expect((await call("requester", "w", { note: "a", idempotency_key: "k-1" })).kind).toBe("ok");
    const again = await call("requester", "w", { note: "a", idempotency_key: "k-2" });
    expect(again.kind).toBe("pending");
    expect(again.approvalId).not.toBe(first.approvalId);
    expect(execute).toHaveBeenCalledTimes(1);

    const kinds: unknown[] = [];
    for (const args of [
      { note: "c", idempotency_key: "k-3" },
      { note: "c", idempotency_key: "k-4" },
      { note: "c" },
      { note: "c" },
    ])
      kinds.push((await call("free", "w", args)).kind);
    expect(kinds).toEqual(["ok", "ok", "ok", "replayed"]);
    expect(execute).toHaveBeenCalledTimes(4);
  } finally {
    await db.close();
  }
});
