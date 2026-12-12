import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test } from "vitest";

// 独立的小仓库。门禁只检查一个文本文件，不启动项目测试或读取项目历史突变。
test("ci-replay 验收 3、4: 三组覆盖全部有效编号，指定测试先跑，回退全量仍能拦住存活项", () => {
  const cwd = mkdtempSync(join(tmpdir(), "ci-replay-"));
  const env = { PATH: process.env.PATH, HOME: cwd, CI: "true", GITHUB_EVENT_NAME: "pull_request" };
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd, env, encoding: "utf8" }).trim();
  const write = (name: string, data: string) => writeFileSync(join(cwd, name), data);
  const checker = resolve(".sdd/spec-check.py");
  try {
    git("init", "-q", "-b", "main");
    git("config", "user.email", "tests@example.invalid");
    git("config", "user.name", "Test");
    mkdirSync(join(cwd, ".sdd"));
    mkdirSync(join(cwd, "docs/features/demo"), { recursive: true });
    write("AGENTS.md", readFileSync("AGENTS.md", "utf8"));
    write(
      ".sdd/config.json",
      JSON.stringify({
        gates: { install: "true", test: "! grep -qx bad sample.txt" },
        related_gates: { test: { by_test: "python3 {test}" } },
      }),
    );
    write("sample.txt", "ok\n");
    write("test_sample.py", "assert open('sample.txt').read().strip() != 'bad'\n");
    write("test_none.py", "print('No test files found')\n");
    write("test_broken.py", "raise SystemExit(1)\n");
    git("add", ".");
    git("commit", "-qm", "base");
    const base = git("rev-parse", "HEAD");
    write("docs/features/demo/spec.md", "# demo\n\nStatus: draft\nTier: heavy — fixture\n");
    const block = (id: number, value: string, file = "test_sample.py", before = "ok") =>
      [
        "### 突变 M" + id + " · demo 验收 1 · 门禁 test",
        "文件：sample.txt",
        "测试：" + file,
        "原文：",
        "~~~",
        before,
        "~~~",
        "改成：",
        "~~~",
        value,
        "~~~",
        "",
      ].join("\n");
    write(
      "docs/features/demo/log.md",
      block(1, "bad") +
        block(2, "same") +
        block(3, "bad", "test_none.py") +
        block(4, "bad", "test_sample.py", "gone") +
        block(5, "bad", "test_broken.py") +
        block(6, "bad") +
        "撤销突变 M6：重复\n",
    );
    write("feature.txt", "change\n");
    git("add", ".");
    git("commit", "-qm", "feature");
    const replay = (...args: string[]) => {
      const r = spawnSync("python3", [checker, "--mutants", "--base", base, ...args], {
        cwd,
        env,
        encoding: "utf8",
      });
      return { code: r.status, out: r.stdout + r.stderr };
    };
    const serial = replay();
    const groups = ["1/3", "2/3", "3/3"].map((i) => replay("--shard", i));
    expect(serial.code, serial.out).toBe(1);
    expect(
      groups.map((g) => g.code),
      groups.map((g) => g.out).join("\n"),
    ).toEqual([1, 1, 0]);
    for (const out of [serial.out, groups.map((g) => g.out).join("\n")]) {
      expect([...out.matchAll(/^重放 demo\/(M\d+) /gm)].map((m) => m[1]).sort()).toEqual([
        "M1",
        "M2",
        "M3",
        "M5",
      ]);
      expect(out).toContain("M1 · 指定测试 ·");
      expect(out).toContain("M2 · 指定测试全绿 → 全量");
      expect(out).toContain("M3 · 指定测试基线不可用 → 全量");
      expect(out).toContain("M5 · 指定测试基线不可用 → 全量");
      expect(out).toContain("突变 M4 过期");
      expect(out).not.toContain("M6");
      expect(out).toContain("最慢突变");
    }
    expect(serial.out).toContain("回退 3 个 · 全量执行 4 次");
    expect(replay("--shard", "6/6")).toMatchObject({
      code: 0,
      out: expect.stringContaining("本组 0"),
    });
    expect(replay("--shard", "0/3").code).toBe(2);
    expect(replay("--shard", "1/3", "--base", "missing").code).toBe(2);
    const config = JSON.parse(readFileSync(".sdd/config.json", "utf8"));
    expect(config.related_gates.test.by_test).toBe("pnpm exec vitest run --project unit {test}");
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}, 30000);
