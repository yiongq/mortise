import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { posix } from "node:path";
import { expect, test } from "vitest";
import { parse } from "yaml";

// 真构建在 CI 的 image job 里；这条不用 Docker，本地就能看出 COPY 了仓库里没有的东西。
test("deploy-tunnel 验收 1: 复现镜像构建不出来，Dockerfile 里 COPY 的每个来源都在 git 里", () => {
  const sources = readFileSync("Dockerfile", "utf8")
    .replace(/\\\n/g, " ")
    .split("\n")
    .filter((line) => /^\s*COPY\s/i.test(line) && !line.includes("--from="))
    .flatMap((line) =>
      line
        .trim()
        .split(/\s+/)
        .slice(1, -1)
        .filter((word) => !word.startsWith("--")),
    );
  expect(sources).toContain("packages");
  const missing = sources.filter(
    (source) => execFileSync("git", ["ls-files", "--", source], { encoding: "utf8" }) === "",
  );
  expect(missing).toEqual([]);
});

// 工作目录写错时 docker build 照样成功，起服务才报找不到文件，所以在这里守。
test("deploy-tunnel 验收 1: 镜像最后的工作目录下有默认命令和演示 compose 里 serve、worker 要起的文件", () => {
  const dockerfile = readFileSync("Dockerfile", "utf8");
  expect(dockerfile).toMatch(/^COPY packages \.\/packages$/m);
  const workdir = [...dockerfile.matchAll(/^WORKDIR\s+(\S+)$/gm)].at(-1)![1]!;
  const compose = parse(readFileSync("compose.demo.yaml", "utf8")) as {
    services: Record<string, { command: string[] }>;
  };
  const commands = [
    JSON.parse(/^CMD\s+(\[.*\])$/m.exec(dockerfile)![1]!) as string[],
    compose.services.serve!.command,
    compose.services.worker!.command,
  ];
  for (const command of commands) {
    const entry = command.find((word) => word.endsWith(".ts"))!;
    // 镜像里 /app 对应仓库根，靠上面 COPY 那一行成立
    const file = posix.relative("/app", posix.join(workdir, entry));
    expect(execFileSync("git", ["ls-files", "--", file], { encoding: "utf8" }).trim()).toBe(file);
  }
});
