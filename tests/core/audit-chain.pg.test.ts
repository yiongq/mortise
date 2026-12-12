import { createHash, generateKeyPairSync, verify } from "node:crypto";
import { Writable } from "node:stream";
import { exportAuditInBatches } from "../../packages/core/src/audit-export.js";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { appendAudit, GENESIS } from "../../packages/core/src/audit-chain.js";
import { canonicalJson } from "../../packages/core/src/canonical-json.js";
import { installForTest, Pool } from "../../packages/core/test/postgres.js";

let installed: Awaited<ReturnType<typeof installForTest>>;
const keys = generateKeyPairSync("ed25519");
const signer = { keyId: "test-key", privateKey: keys.privateKey };
beforeAll(async () => {
  installed = await installForTest();
});
afterAll(async () => {
  await installed?.cleanup();
});

test("01 验收 13: 新租户上两个实例并发写 200 条，链不分叉不缺号", async () => {
  const pools = [new Pool(installed.configs.mortise_app), new Pool(installed.configs.mortise_app)];
  try {
    const results = await Promise.allSettled(
      Array.from({ length: 200 }, async (_, i) => {
        const client = await pools[i % 2]!.connect();
        try {
          await client.query("BEGIN");
          await client.query(
            "SELECT set_config('app.tenant_id', 'concurrent', true), set_config('lock_timeout', '5s', true)",
          );
          await appendAudit(client, "concurrent", signer, { tool: "test", ordinal: i });
          await client.query("COMMIT");
        } catch (error) {
          await client.query("ROLLBACK");
          throw error;
        } finally {
          client.release();
        }
      }),
    );
    expect(results.filter((r) => r.status === "rejected")).toEqual([]);
    const client = await pools[0]!.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT set_config('app.tenant_id', 'concurrent', true)");
      const { rows } = await client.query("SELECT * FROM mortise.audit_records ORDER BY seq");
      expect(rows).toHaveLength(200);
      expect(rows.map((r) => r.event.ordinal).sort((a, b) => a - b)).toEqual(
        Array.from({ length: 200 }, (_, i) => i),
      );
      let prev = GENESIS;
      for (const [i, row] of rows.entries()) {
        expect(Number(row.seq)).toBe(i + 1);
        expect(row.prev_hash).toBe(prev);
        expect(row.event).toEqual({
          tool: "test",
          ordinal: row.event.ordinal,
          tenant_id: "concurrent",
          v: 1,
        });
        const hash = createHash("sha256")
          .update(canonicalJson({ ...row.event, seq: i + 1, prev_hash: prev }))
          .digest("hex");
        expect(row.hash).toBe(hash);
        expect(
          verify(null, Buffer.from(hash, "hex"), keys.publicKey, Buffer.from(row.sig, "base64")),
        ).toBe(true);
        prev = row.hash;
      }
      expect((await client.query("SELECT seq, hash FROM mortise.audit_heads")).rows).toEqual([
        { seq: "200", hash: prev },
      ]);
      await client.query("ROLLBACK");
    } finally {
      client.release();
    }
  } finally {
    await Promise.all(pools.map((p) => p.end()));
  }
}, 30000);

test("01 验收 13: mortise_worker 可追加，回滚不推进链头", async () => {
  const client = await installed.pools.mortise_worker.connect();
  try {
    for (const ending of ["ROLLBACK", "COMMIT"] as const) {
      await client.query("BEGIN");
      await client.query(
        "SELECT set_config('app.tenant_id', 'worker', true), set_config('lock_timeout', '5s', true)",
      );
      expect((await appendAudit(client, "worker", signer, { tool: "delivery" })).seq).toBe(1);
      await client.query(ending);
    }
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.tenant_id', 'worker', true)");
    expect((await appendAudit(client, "worker", signer, { tool: "delivery" })).seq).toBe(2);
    await client.query("ROLLBACK");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
});

test("01 验收 14: 分批导出不包含读取链头后新增的记录和锚定", async () => {
  const pool = new Pool(installed.configs.mortise_app);
  async function append(keyId = "test-key") {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT set_config('app.tenant_id', 'export-bound', true)");
      const r = await appendAudit(
        client,
        "export-bound",
        { ...signer, keyId },
        { tool: "bounded" },
      );
      await client.query("COMMIT");
      return r;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }
  try {
    for (let i = 0; i < 3; i++) await append();
    let output = "";
    let concurrentWrite: Promise<void> | undefined;
    const out = new Writable({
      write(chunk, _encoding, done) {
        output += chunk.toString();
        if (concurrentWrite) {
          done();
          return;
        }
        concurrentWrite = (async () => {
          const r = await append("later-key");
          await installed.pools.mortise_worker.query(
            "INSERT INTO mortise.audit_anchors (tenant_id, seq, head_hash, authority, response, gen_time, created_at) VALUES ($1,$2,$3,$4,$5,$6,$6)",
            [
              "export-bound",
              r.seq,
              r.hash,
              "boundary-fixture",
              Buffer.from("fixture"),
              new Date().toISOString(),
            ],
          );
        })();
        concurrentWrite.then(() => done(), done);
      },
    });
    expect(await exportAuditInBatches(installed.pools.mortise_app, "export-bound", out, 2)).toEqual(
      {
        records: 3,
        anchors: 0,
      },
    );
    await concurrentWrite;
    const lines = output
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(lines[0].keyIds).toEqual(["test-key"]);
    expect(lines.slice(1).map((r) => r.seq)).toEqual([1, 2, 3]);
  } finally {
    await pool.end();
  }
});

test("01 验收 14: 文件头 keyIds 排除读链头后查钥匙前追加的新钥匙", async () => {
  const writer = new Pool(installed.configs.mortise_app);
  const laterKeys = generateKeyPairSync("ed25519");
  const laterSigner = { keyId: "later-key", privateKey: laterKeys.privateKey };
  async function append(selectedSigner = signer) {
    const client = await writer.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT set_config('app.tenant_id', 'export-key-bound', true)");
      const record = await appendAudit(client, "export-key-bound", selectedSigner, {
        tool: "key-boundary",
      });
      await client.query("COMMIT");
      return record;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }
  try {
    const prefix = [];
    for (let i = 0; i < 3; i++) prefix.push(await append());
    // 单连接池会复用此客户端；仅控制真实查询的时序，不伪造查询结果。
    const client = await installed.pools.mortise_app.connect();
    const original = client.query.bind(client);
    let headReads = 0;
    let keyReads = 0;
    let output = "";
    const query = vi.spyOn(client, "query").mockImplementation((async (
      sql: string,
      values?: unknown[],
    ) => {
      if (sql.startsWith("SELECT DISTINCT key_id")) {
        expect(headReads).toBe(1);
        expect(output).toBe("");
        keyReads++;
      }
      const result = await original(sql, values);
      if (sql === "SELECT seq FROM mortise.audit_heads WHERE tenant_id = $1") {
        expect(result.rows).toEqual([{ seq: "3" }]);
        expect(keyReads).toBe(0);
        expect(output).toBe("");
        const later = await append(laterSigner);
        expect(later.seq).toBe(4);
        headReads++;
      }
      return result;
    }) as typeof client.query);
    client.release();
    try {
      const out = new Writable({
        write(chunk, _encoding, done) {
          output += chunk.toString();
          done();
        },
      });
      expect(
        await exportAuditInBatches(installed.pools.mortise_app, "export-key-bound", out, 2),
      ).toEqual({
        records: 3,
        anchors: 0,
      });
      expect(headReads).toBe(1);
      expect(keyReads).toBe(1);
      const lines = output
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      expect(lines[0]).toEqual({
        format: "mortise-audit/1",
        tenantId: "export-key-bound",
        keyIds: [signer.keyId],
      });
      expect(lines.slice(1)).toEqual(prefix.map((record) => ({ ...record, type: "record" })));
    } finally {
      query.mockRestore();
    }
  } finally {
    await writer.end();
  }
});
