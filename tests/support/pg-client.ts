import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

const IMAGE =
  "postgres:18.6@sha256:e3d24f6906d0760bf4da0dae872415391ededefad23fd471c47dc53b0ddf3c42";
const TOOLS = ["pg_dump", "pg_restore", "createdb", "dropdb", "psql"];

/**
 * 一个 PATH，里面的 pg_dump 这几个命令是 18 版的。pg_dump 不肯备份比自己新的库，GitHub 的机器上自带
 * 的是旧版本；本机没有 18 时换成同名的小脚本，到测试库用的同一个镜像里跑（连本机端口，只用标准输入输出）。
 */
export function postgres18Path(): { path: string; scratch?: string } {
  const path = process.env.PATH ?? "";
  const own = TOOLS.every((tool) => {
    const version = spawnSync(tool, ["--version"], { encoding: "utf8" });
    return version.status === 0 && / 18\./.test(version.stdout);
  });
  if (own && process.env.PG_CLIENT_IN_DOCKER !== "1") return { path };
  const scratch = mkdtempSync(join(tmpdir(), "mortise-pg-client-"));
  for (const tool of TOOLS) {
    const file = join(scratch, tool);
    writeFileSync(
      file,
      `#!/bin/sh
exec docker run --rm -i --network host -e PGHOST -e PGPORT -e PGUSER -e PGPASSWORD -e PGDATABASE -e PGCONNECT_TIMEOUT ${IMAGE} ${tool} "$@"
`,
    );
    chmodSync(file, 0o755);
  }
  return { path: `${scratch}${delimiter}${path}`, scratch };
}
