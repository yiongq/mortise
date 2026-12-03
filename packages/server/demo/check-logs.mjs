import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { demoCompose } from "./compose-command.mjs";

const directory = resolve(process.argv[2] ?? "");
const { project } = demoCompose(directory, []);
const compose = (...args) => {
  const command = demoCompose(directory, args);
  return spawnSync("docker", command.args, {
    encoding: "utf8",
    maxBuffer: 2 * 1024 * 1024,
    env: command.env,
  });
};

const startup = compose(
  "run",
  "--rm",
  "--no-deps",
  "-e",
  "SERVER_CONFIG_FILE=/run/demo/missing.json",
  "serve",
);
if (startup.status === 0 || !(startup.stdout + startup.stderr).includes("startup_failed"))
  throw new Error("fixed startup category missing");
const exportFailure = compose(
  "exec",
  "-T",
  "serve",
  "node",
  "--import",
  "tsx",
  "src/cli/audit-export.ts",
  "--tenant",
  "demo-tenant",
  "--output",
  "/tmp/demo-audit.jsonl",
);
if (
  exportFailure.status === 0 ||
  !(exportFailure.stdout + exportFailure.stderr).includes("export_failed")
)
  throw new Error("fixed export category missing");

const database = `${project}-db-1`;
if (spawnSync("docker", ["pause", database], { stdio: "ignore" }).status !== 0)
  throw new Error("demo database pause failed");
let resumed = false;
try {
  await new Promise((resolve) => setTimeout(resolve, 7000));
} finally {
  resumed = spawnSync("docker", ["unpause", database], { stdio: "ignore" }).status === 0;
}
if (!resumed) throw new Error("demo database resume failed");
await new Promise((resolve) => setTimeout(resolve, 1500));
const logs = compose("logs", "--no-color", "--tail=1000", "serve", "worker", "tsa", "db");
if (logs.status !== 0) throw new Error("demo logs unavailable");
const output = [
  startup.stdout,
  startup.stderr,
  exportFailure.stdout,
  exportFailure.stderr,
  logs.stdout,
  logs.stderr,
].join("\n");
if (!output.includes("worker_delivery_failed") && !output.includes("worker_anchor_failed"))
  throw new Error("fixed worker failure category missing");
const secretFiles = [
  "postgres-password",
  "platform-credential",
  "requester-token",
  "reviewer-token",
  "actor-private.pem",
  "audit-private.pem",
  "synthetic-order",
];
const needles = secretFiles.flatMap((name) => {
  if (name === "synthetic-order") return [name];
  const value = readFileSync(join(directory, name), "utf8").trim();
  return name.endsWith(".pem") ? value.split("\n").filter((line) => line.length > 32) : [value];
});
if (needles.some((value) => value && output.includes(value)))
  throw new Error("synthetic secret appeared in runtime output");
process.stdout.write(
  "Runtime startup, worker, export and normal logs passed synthetic leak checks.\n",
);
