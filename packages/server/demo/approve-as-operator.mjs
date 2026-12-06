// 演示闭环里的运维批准：在 serve 容器的 packages/server 目录下跑
//   node --import tsx demo/approve-as-operator.mjs <审批单号>
// 只调核心的 decide；决定人编号以 operator: 开头，审计上看得出是这个脚本批的。
// 库连接、配置文件和审计签名密钥照 serve 从环境变量读。只给演示系统用。
import { readFile } from "node:fs/promises";
import { createGovernance } from "@mortise/core";
import { parseRequestConfig } from "../src/config.js";
import { createDatabasePool } from "../src/db-pool.js";
import { loadAuditSigner, parseServeRuntimeConfig } from "../src/runtime-config.js";
import { createRuntimeSystems } from "../src/systems.js";

const OPERATOR_ID = "operator:approve-as-operator";
const [, , approvalId, ...rest] = process.argv;
if (!approvalId || rest.length > 0) {
  process.stderr.write("usage: approve-as-operator.mjs <approval-id>\n");
  process.exit(2);
}

const env = process.env;
const runtime = parseServeRuntimeConfig(env);
if (!runtime.demoEnabled) throw new Error("demo system is not enabled");
const config = parseRequestConfig(await readFile(runtime.configFile));
const tenants = [...new Set(config.integrations.flatMap((entry) => entry.tenantIds))];
if (tenants.length !== 1) throw new Error("demo configuration must name exactly one tenant");
const systems = createRuntimeSystems({ demoEnabled: true });
const demo = systems.find((binding) => binding.connector.system === "demo");
const role = Object.entries(demo?.rbac.roles ?? {}).find(([, rule]) => rule.approver)?.[0];
if (!role) throw new Error("demo approver role missing");

const pool = createDatabasePool({ connectionString: env.DATABASE_URL, max: 1 }, () => {});
try {
  const governance = createGovernance({
    pool,
    systems,
    signer: await loadAuditSigner(env),
    approvalBaseUrl: config.approvalBaseUrl,
  });
  const result = await governance.decide(
    { tenantId: tenants[0], userId: OPERATOR_ID, role, via: "operator" },
    approvalId,
    "approved",
  );
  if (result.kind !== "decided") {
    process.stderr.write(`approval refused: ${result.reason}\n`);
    process.exitCode = 1;
  } else process.stdout.write("Approval decided by operator.\n");
} finally {
  await pool.end();
}
