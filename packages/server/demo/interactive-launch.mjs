import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { portInUse } from "./casdoor.mjs";
import { demoCompose } from "./compose-command.mjs";

// 只有下面的检查全部成功，才允许创建 Docker 资源、使用专用入口或执行 down。
export async function prepareInteractive(directory, run) {
  const { project } = demoCompose(directory, []);
  for (const port of [18080, 18081]) if (await portInUse(port)) throw new Error("demo port in use");
  const label = `label=com.docker.compose.project=${project}`;
  for (const args of [
    ["ps", "-a", "-q", "--filter", label],
    ["ps", "-a", "-q", "--filter", `name=${project}-`],
    ["volume", "ls", "-q", "--filter", `name=${project}_`],
    ["network", "ls", "-q", "--filter", `name=${project}_`],
    ["image", "ls", "-q", `mortise-demo:${project}`],
  ])
    if ((await run("docker", args)).trim()) throw new Error("demo project already exists");
  writeFileSync(join(directory, "interactive"), "", { flag: "wx", mode: 0o600 });
}

export function checkInteractiveConfig(directory) {
  const bootstrap = readFileSync(join(directory, "bootstrap.env"), "utf8").split("\n");
  if (
    bootstrap.length !== 6 ||
    !/^ADMIN_DATABASE_URL=postgresql:\/\/postgres:[0-9a-f]{64}@db:5432\/mortise_demo$/.test(
      bootstrap[0],
    ) ||
    !/^OWNER_DATABASE_URL=postgresql:\/\/mortise_owner:[0-9a-f]{64}@db:5432\/mortise_demo$/.test(
      bootstrap[1],
    ) ||
    !/^OWNER_DB_PASSWORD=[0-9a-f]{64}$/.test(bootstrap[2]) ||
    !/^APP_DB_PASSWORD=[0-9a-f]{64}$/.test(bootstrap[3]) ||
    !/^WORKER_DB_PASSWORD=[0-9a-f]{64}$/.test(bootstrap[4]) ||
    bootstrap[5] !== ""
  )
    throw new Error("invalid demo bootstrap");

  const config = JSON.parse(readFileSync(join(directory, "worker-config.json"), "utf8"));
  const env = readFileSync(join(directory, "worker.env"), "utf8").split("\n");
  if (
    !isDeepStrictEqual(config, {
      authorities: [{ name: "synthetic-local-tsa", url: "http://tsa:8080/timestamp" }],
      deliveryIntervalMs: 1000,
      anchorIntervalMs: 1000,
      demoEnabled: true,
    }) ||
    env.length !== 6 ||
    env[0] !== "WORKER_CONFIG_FILE=/run/demo/worker-config.json" ||
    !/^WORKER_DATABASE_URL=postgresql:\/\/mortise_worker:[0-9a-f]{64}@db:5432\/mortise_demo$/.test(
      env[1],
    ) ||
    env[2] !== "WORKER_HEALTH_FILE=/run/health/worker.json" ||
    env[3] !== "AUDIT_SIGNING_KEY_FILE=/run/demo/audit-private.pem" ||
    !/^AUDIT_SIGNING_KEY_ID=demo-audit-[0-9a-f]{8}$/.test(env[4]) ||
    env[5] !== ""
  )
    throw new Error("invalid demo worker");
}

export async function configureReviewer(directory, compose) {
  // 本轮 Casdoor 用初始化后生成的 user.id 作 sub。只从本项目的容器内读，不用显示名推算。
  const sub = await compose(
    "exec",
    "-T",
    "casdoor-db",
    "psql",
    "-XAt",
    "-U",
    "casdoor",
    "-d",
    "casdoor",
    "-c",
    `SELECT id FROM "user" WHERE owner='demo-org' AND name='mgr-a'`,
  );
  const users = JSON.parse(readFileSync(join(directory, "casdoor-users.json"), "utf8"));
  const password = users["demo-org/mgr-a"];
  if (
    !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\n$/.test(sub) ||
    typeof password !== "string" ||
    !/^[A-Za-z0-9_-]{24}$/.test(password)
  )
    throw new Error("invalid demo reviewer");
  appendFileSync(join(directory, "serve.env"), `INTERACTIVE_REVIEWER_SUB=${sub}`);
  writeFileSync(join(directory, "reviewer-password"), password + "\n", {
    flag: "wx",
    mode: 0o600,
  });
}

export async function checkEmptyDemo(compose) {
  const empty = await compose(
    "exec",
    "-T",
    "db",
    "psql",
    "-XAt",
    "-U",
    "postgres",
    "-d",
    "mortise_demo",
    "-c",
    "SELECT NOT EXISTS (SELECT 1 FROM demo.records) AND NOT EXISTS (SELECT 1 FROM mortise.approvals)",
  );
  if (empty !== "t\n") throw new Error("demo database must be empty");
}
