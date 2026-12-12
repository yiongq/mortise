import { generateKeyPairSync } from "node:crypto";
import { spawnSync } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { Writable } from "node:stream";
import { afterAll, beforeAll, expect, test } from "vitest";
import { appendAudit } from "../../packages/core/src/audit-chain.js";
import { assertOpenSsl3, exportAudit } from "../../packages/core/src/audit-export.js";
import { createTestDatabase } from "../../packages/core/test/pglite.js";
import { createTestTsa } from "../../packages/core/test/tsa.js";

let tsa: ReturnType<typeof createTestTsa>;
let file: string;
let anchoredFile: string;
let pub: string;
beforeAll(async () => {
  tsa = createTestTsa();
  file = join(tsa.directory, "empty.jsonl");
  anchoredFile = join(tsa.directory, "anchored.jsonl");
  pub = join(tsa.directory, "public.pem");
  const keys = generateKeyPairSync("ed25519");
  await writeFile(
    file,
    JSON.stringify({ format: "mortise-audit/1", tenantId: "A", keyIds: [] }) + "\n",
  );
  await writeFile(pub, keys.publicKey.export({ format: "pem", type: "spki" }));
  const db = await createTestDatabase();
  try {
    const client = await db.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT set_config('app.tenant_id', 'A', true)");
      const record = await appendAudit(
        client,
        "A",
        { keyId: "k1", privateKey: keys.privateKey },
        { tool: "relative-path" },
      );
      const receipt = tsa.stamp(record.hash);
      await client.query("SET ROLE mortise_worker");
      await client.query(
        "INSERT INTO mortise.audit_anchors (tenant_id, seq, head_hash, authority, response, gen_time, created_at) VALUES ($1,$2,$3,$4,$5,$6,$6)",
        ["A", record.seq, record.hash, "test-tsa", receipt.response, receipt.genTime],
      );
      await client.query("SET ROLE mortise_app");
      await client.query("COMMIT");
    } finally {
      client.release();
    }
    let output = "";
    const out = new Writable({
      write(chunk, _encoding, done) {
        output += chunk.toString();
        done();
      },
    });
    expect(await exportAudit(db.pool, "A", out)).toEqual({ records: 1, anchors: 1 });
    await writeFile(anchoredFile, output);
  } finally {
    await db.close();
  }
});
afterAll(() => tsa?.close());
function cli(args: string[], env: NodeJS.ProcessEnv = {}) {
  // 参数错误场景仍逐次启动真实 CLI，跳过重复的 workspace 解析。
  return spawnSync(
    process.execPath,
    ["--import", "tsx", "src/cli/audit-verify.ts", "--", ...args],
    {
      cwd: "packages/core",
      encoding: "utf8",
      env: { ...process.env, OPENSSL_BIN: tsa.opensslBin, ...env },
      timeout: 15000,
    },
  );
}
test("01 验收 14: audit:verify 相对路径以调用命令的目录为准", () => {
  // 保留 pnpm 入口，验证跨工作目录时调用者的相对路径语义。
  const result = spawnSync(
    "pnpm",
    [
      "--filter",
      "@mortise/core",
      "run",
      "audit:verify",
      "--",
      relative(process.cwd(), anchoredFile),
      "--pubkey",
      `k1=${relative(process.cwd(), pub)}`,
      "--tsa-ca",
      relative(process.cwd(), tsa.caFile),
    ],
    { encoding: "utf8", env: { ...process.env, OPENSSL_BIN: tsa.opensslBin }, timeout: 15000 },
  );
  expect(result.status, result.stdout + result.stderr).toBe(0);
  expect(result.stdout).toContain("通过：1 条记录，1 个锚定");
}, 20000);

test("01 验收 14: CLI 文件错误指出参数和路径且非零退出", async () => {
  const missing = join(tsa.directory, "missing.file");
  const bad = join(tsa.directory, "bad-public.pem");
  await writeFile(bad, "CONTENT_MUST_NOT_BE_PRINTED");
  for (const [args, parameter, path] of [
    [[missing], "<export>", missing],
    [[file, "--pubkey", `k1=${missing}`], "--pubkey", missing],
    [[file, "--pubkey", `k1=${bad}`], "--pubkey", bad],
    [[file, "--tsa-ca", missing], "--tsa-ca", missing],
  ] as const) {
    const result = cli([...args]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(parameter);
    expect(result.stderr).toContain(path);
    expect(result.stderr).not.toContain("CONTENT_MUST_NOT_BE_PRINTED");
  }
  const missingBin = cli([file], { OPENSSL_BIN: missing });
  expect(missingBin.status).toBe(1);
  expect(missingBin.stderr).toContain("OPENSSL_BIN");
}, 20000);

test("01 验收 14: CLI 严格校验参数并给出可定位的错误", () => {
  const baseline = `1:${"0".repeat(64)}`;
  for (const [args, message] of [
    [[], "usage:"],
    [["--allow-unanchored"], "usage:"],
    [[file, "--unknown", baseline], "unknown argument"],
    [[file, "--pubkey"], "missing value for --pubkey"],
    [[file, "--pubkey", "--allow-unanchored"], "missing value for --pubkey"],
    [[file, "--pubkey", `=${pub}`], "--pubkey requires"],
    [[file, "--pubkey", "k1="], "--pubkey requires"],
    [[file, "--pubkey", `k1=${pub}`, "--pubkey", `k1=${pub}`], "duplicate keyId"],
    [[file, "--expect", baseline, "--expect", baseline], "duplicate --expect"],
    [[file, "--expect", `0:${"0".repeat(64)}`], "--expect requires"],
    [[file, "--expect", "1:abc"], "--expect requires"],
    [[file, "--expect", `9007199254740992:${"0".repeat(64)}`], "--expect requires"],
  ] as const) {
    const result = cli([...args]);
    expect(result.status, result.stdout + result.stderr).toBe(1);
    expect(result.stderr).toContain(message);
  }
}, 20000);

test("01 验收 14: CLI 启动使用 OPENSSL_BIN，拒绝旧 OpenSSL 和 LibreSSL", async () => {
  const fake = join(tsa.directory, "fake-openssl");
  for (const version of ["OpenSSL 1.1.1 test", "LibreSSL 3.3.6", "invalid version"]) {
    await writeFile(fake, `#!/bin/sh\nprintf '%s\\n' '${version}'\n`, { mode: 0o700 });
    const result = cli([file], { OPENSSL_BIN: fake });
    expect(result.status, result.stdout).toBe(1);
    expect(result.stderr).toContain("OpenSSL 3");
    expect(result.stderr).toContain(fake);
  }
  for (const version of ["OpenSSL 3.0.0 test", "OpenSSL 4.0.0 test"]) {
    await writeFile(fake, `#!/bin/sh\nprintf '%s\\n' '${version}'\n`, { mode: 0o700 });
    expect(await assertOpenSsl3(fake)).toBeUndefined();
    // 空链不用验证回执，能隔离 CLI 启动检查。
    expect(cli([file], { OPENSSL_BIN: fake }).status).toBe(0);
  }
}, 20000);
