import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { expect, test } from "vitest";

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
