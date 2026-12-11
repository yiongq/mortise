// drop-biz-prefix plan 步骤 4：在改名之前的代码上拍原样快照和审计导出夹具，名字一个不换。
// 评审在这笔提交上重拍一次，和提交的文件比：
//   TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:<端口>/postgres node --import tsx tests/fixtures/drop-biz-prefix/capture.ts <输出目录>
// 权限快照按解析后的 JSON 比要完全一致（提交的文件过了 oxfmt，排版和这里写出的不同）：
//   diff <(jq -S . <输出目录>/privileges.json) <(jq -S . tests/fixtures/drop-biz-prefix/privileges.json)
// 导出文件每次的密钥和时间戳不同，只核对它能用同目录的公钥和根证书校验通过。
import { generateKeyPairSync } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Writable } from "node:stream";
import { createRfc3161Authority } from "../../../packages/connectors/src/tsa.js";
import { createAnchorer } from "../../../packages/core/src/anchor.js";
import { appendAudit } from "../../../packages/core/src/audit-chain.js";
import { exportAudit, verifyAuditExport } from "../../../packages/core/src/audit-export.js";
import { createAdminPool, installForTest, Pool } from "../../../packages/core/test/postgres.js";
import { createTestTsa } from "../../../packages/core/test/tsa.js";
import { privilegeSnapshot } from "../../support/privilege-snapshot.js";
import { createTsaServer } from "../../support/tsa-server.js";

const out = process.argv[2] ?? new URL(".", import.meta.url).pathname;
mkdirSync(out, { recursive: true });
const installed = await installForTest();
const admin = createAdminPool();
const tsa = createTestTsa();
const server = await createTsaServer(tsa);
const roleNames = Object.keys(installed.pools);
const schema = (
  await installed.pools[
    roleNames.find((r) => r.endsWith("_owner")) as keyof typeof installed.pools
  ].query(
    "SELECT nspname FROM pg_namespace WHERE nspowner = (SELECT oid FROM pg_roles WHERE rolname = current_user) AND nspname <> 'demo'",
  )
).rows[0].nspname as string;
const role = (suffix: string) =>
  installed.pools[roleNames.find((r) => r.endsWith(suffix)) as keyof typeof installed.pools];
const config = (suffix: string) =>
  installed.configs[roleNames.find((r) => r.endsWith(suffix)) as keyof typeof installed.configs];
try {
  await admin.query(
    readFileSync(new URL("../../../packages/server/demo/install.sql", import.meta.url), "utf8"),
  );
  const snapshot = await privilegeSnapshot(admin, { schemas: [schema, "demo"], roles: roleNames });
  writeFileSync(join(out, "privileges.json"), JSON.stringify(snapshot, null, 2) + "\n");

  const keys = generateKeyPairSync("ed25519");
  const signer = { keyId: "pre-rename", privateKey: keys.privateKey };
  const client = await role("_app").connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.tenant_id', 'fixture', true)");
    for (const tool of ["read_orders", "create_work_order", "read_assets"])
      await appendAudit(client, "fixture", signer, { tool, decision: "allow" });
    await client.query("COMMIT");
  } finally {
    client.release();
  }
  const worker = new Pool({ ...config("_worker"), max: 2 });
  try {
    await createAnchorer({
      pool: worker,
      authorities: [createRfc3161Authority({ name: "fixture-tsa", url: server.url })],
    }).runOnce();
  } finally {
    await worker.end();
  }
  let text = "";
  await exportAudit(
    role("_app"),
    "fixture",
    new Writable({
      write(chunk, _encoding, done) {
        text += chunk.toString();
        done();
      },
    }),
  );
  const result = await verifyAuditExport(text, {
    publicKeys: { [signer.keyId]: keys.publicKey },
    tsaCaFiles: [tsa.caFile],
    opensslBin: tsa.opensslBin,
  });
  if (!result.ok || result.anchors !== 1 || result.records !== 3)
    throw new Error(`fixture export does not verify: ${JSON.stringify(result)}`);
  writeFileSync(join(out, "audit-export.jsonl"), text);
  writeFileSync(
    join(out, "audit-public.pem"),
    keys.publicKey.export({ type: "spki", format: "pem" }).toString(),
  );
  writeFileSync(join(out, "tsa-root.pem"), readFileSync(tsa.caFile, "utf8"));
  console.log(`captured into ${out}: schema ${schema}, ${result.records} records, 1 anchor`);
} finally {
  await server.close();
  tsa.close();
  await admin.end();
  await installed.cleanup();
}
