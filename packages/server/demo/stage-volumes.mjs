import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { demoCompose } from "./compose-command.mjs";

const directory = resolve(process.argv[2] ?? "");
const { project } = demoCompose(directory, []);

const compose = (args) => {
  const command = demoCompose(directory, args);
  return spawnSync("docker", command.args, {
    stdio: "ignore",
    env: command.env,
  });
};
const volumes = ["db-secret", "serve-secret", "worker-secret", "tsa-public"];
for (const name of volumes) {
  if (
    spawnSync("docker", ["volume", "inspect", `${project}_${name}`], { stdio: "ignore" }).status ===
    0
  )
    throw new Error("demo volumes already exist");
}
if (compose(["create", "db", "tsa", "serve", "worker"]).status !== 0)
  throw new Error("demo containers could not be created");

function stage(volume, names) {
  const scratch = mkdtempSync(join(tmpdir(), "mortise-stage-"));
  const archive = join(scratch, "secrets.tar");
  try {
    writeFileSync(archive, "", { flag: "wx", mode: 0o600 });
    chmodSync(archive, 0o600);
    const packed = spawnSync("tar", ["-C", directory, "-cf", archive, ...names], {
      stdio: "ignore",
      env: { ...process.env, COPYFILE_DISABLE: "1" },
    });
    if (packed.status !== 0) throw new Error("demo files could not be packed");
    const copied = spawnSync(
      "docker",
      [
        "run",
        "--rm",
        "--network",
        "none",
        "-i",
        "-v",
        `${project}_${volume}:/out`,
        "--entrypoint",
        "tar",
        "node:22-bookworm",
        "-xf",
        "-",
        "-C",
        "/out",
      ],
      { input: readFileSync(archive), stdio: ["pipe", "ignore", "ignore"] },
    );
    if (copied.status !== 0) throw new Error("demo files could not be staged");
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

stage("db-secret", ["postgres-password"]);
// spec 12：oauth-demo.mjs 在演示目录里另放 Casdoor 的公钥文件（casdoor.mjs up 下载并核对过）
// 和 03 网页的 CSRF 密钥。
const oauthFiles = ["oauth-jwks.json", "web-csrf-key"].filter((name) =>
  existsSync(join(directory, name)),
);
stage("serve-secret", ["serve-config.json", "actor-jwks.json", "audit-private.pem", ...oauthFiles]);
stage("worker-secret", ["worker-config.json", "audit-private.pem"]);
process.stdout.write("Synthetic demo volumes staged.\n");
