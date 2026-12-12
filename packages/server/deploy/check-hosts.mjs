// 提交钩子的一步（lefthook.yml 的 hosts）：暂存区里出现本机记着的真实域名就拦下。仓库是公开的，域名进了
// git 历史就收不回。域名来自 ${DEPLOY_DIR}/hosts（setup 写的，一行一个）；没有这个文件就跳过。
// 输出只有文件名，不打印域名。
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { deployDirectory } from "./directory.mjs";

let hosts = [];
try {
  hosts = readFileSync(join(deployDirectory(), "hosts"), "utf8")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
} catch (error) {
  if (error.code !== "ENOENT") throw error;
}

function git(args, allowed) {
  const result = spawnSync("git", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  // 查不了就当没过，不放行。
  if (!allowed.includes(result.status)) throw new Error("git could not search the index");
  return result.stdout.split("\0").filter(Boolean);
}

if (hosts.length > 0) {
  // 查整个暂存区，不只这次改的行；二进制文件也查。退出码 1 是没找到。
  const patterns = hosts.flatMap((host) => ["-e", host]);
  const found = git(
    ["grep", "--cached", "--full-name", "-z", "-l", "-i", "-F", ...patterns, "--", ":/"],
    [0, 1],
  );
  // git grep 跳过符号链接，它指向的地方另外看：暂存区里链接的内容就是那个路径。
  for (const entry of git(["ls-files", "--cached", "--full-name", "-s", "-z", "--", ":/"], [0])) {
    const link = /^120000 (\S+) \d\t([^]+)$/.exec(entry);
    if (!link) continue;
    const target = git(["cat-file", "blob", link[1]], [0]).join("").toLowerCase();
    if (hosts.some((host) => target.includes(host.toLowerCase()))) found.push(link[2]);
  }
  const named = git(["ls-files", "--cached", "--full-name", "-z", "--", ":/"], [0]).filter((file) =>
    hosts.some((host) => file.toLowerCase().includes(host.toLowerCase())),
  );
  if (found.length + named.length > 0) {
    const shown = found.filter((file) => !named.includes(file)).map((file) => `  ${file}`);
    if (named.length > 0) shown.push(`  （另有 ${named.length} 个文件名里就带着真实域名）`);
    process.stderr.write(`暂存区里有真实域名，换成占位再提交：\n${shown.join("\n")}\n`);
    process.exitCode = 1;
  }
}
