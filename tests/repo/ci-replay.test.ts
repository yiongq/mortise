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
    const unit =
      "pnpm exec vitest run --project unit --reporter=default --reporter=json --outputFile.json=reports/vitest.json";
    expect(config.related_gates.test.by_test).toBe(unit + " {test}");
    for (const { cmd } of config.related_gates.test.rules)
      expect(cmd.startsWith(unit + " ")).toBe(true);
    expect(config.related_gates.test.default).toContain("--outputFile.json=reports/vitest.json");
    expect(config.related_gates["test:pg"]).toContain("--outputFile.json=reports/vitest-pg.json");
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}, 30000);

test("ci-replay 验收 7、8、9: 本地保护、旧代码定向证据和异常拦截", () => {
  const cwd = mkdtempSync(join(tmpdir(), "ci-guard-"));
  const calls = join(cwd, "calls");
  const env = { PATH: process.env.PATH, HOME: cwd, CALLS: calls };
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd, env, encoding: "utf8" }).trim();
  const write = (name: string, data: string) => writeFileSync(join(cwd, name), data);
  const config = JSON.parse(readFileSync(".sdd/config.json", "utf8"));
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
        ci_only_replay: true,
        gates: { install: 'echo install >> "$CALLS"', test: "python3 run.py" },
        test_reports: { test: "unit.json" },
        red_on_base_by_test: { test: "python3 run.py {tests}" },
      }),
    );
    write(
      "run.py",
      `import json, os, sys
from pathlib import Path
with open(os.environ["CALLS"], "a") as log:
    print(" ".join(sys.argv[1:]) or "all", file=log)
if Path("app.txt").read_text() == "broken":
    sys.exit(127)
if sys.argv[1:] and os.getenv("NO_REPORT"):
    sys.exit(1)
failed = False
try:
    exec(Path("test_demo.py").read_text())
except AssertionError:
    failed = True
case = {"title":"demo", "status":"failed" if failed else "passed",
        "failureMessages":["AssertionError: old"] if failed else []}
Path("unit.json").write_text(json.dumps({"testResults":[{"name":"test_demo.py","assertionResults":[case]}]}))
sys.exit(int(failed))
`,
    );
    write("test_demo.py", "assert Path('app.txt').exists()");
    write("app.txt", "intact");
    git("add", ".");
    git("commit", "-qm", "base");
    const base = git("rev-parse", "HEAD");
    write("docs/features/demo/spec.md", "# demo\n\nStatus: draft\nTier: heavy — fixture\n");
    write("test_demo.py", "assert Path('app.txt').read_text() == 'fixed'");
    write("app.txt", "fixed");
    git("add", ".");
    git("commit", "-qm", "new test");
    const ci = { GITHUB_ACTIONS: "true", GITHUB_EVENT_NAME: "pull_request" };
    const run = (args: string[], extra = {}) => {
      write("calls", "");
      const result = spawnSync(
        "python3",
        [resolve(".sdd/spec-check.py"), ...args, "--base", base],
        { cwd, env: { ...env, ...extra }, encoding: "utf8" },
      );
      return {
        code: result.status,
        calls: readFileSync(calls, "utf8").trim(),
        out: result.stdout + result.stderr,
      };
    };
    const red = ["--red-on-base"];
    for (const args of [red, ["--mutants"], ["--mutants", "--shard", "1/3"]]) {
      expect(run(args, { CI: "1" })).toMatchObject({
        code: 2,
        calls: "",
        out: expect.stringContaining("--allow-local-replay"),
      });
    }
    for (const result of [run(red, ci), run([...red, "--allow-local-replay"])]) {
      expect(result, result.out).toMatchObject({
        code: 0,
        calls: "install\nall\ntest_demo.py",
        out: expect.stringContaining("断言失败的用例 1 条"),
      });
    }
    expect(run(red, { ...ci, NO_REPORT: "1" })).toMatchObject({
      code: 0,
      calls: "install\nall\ntest_demo.py\nall",
    });
    write(
      "docs/features/demo/log.md",
      "### 突变 M1 · demo 验收 1 · 门禁 test\n文件：app.txt\n原文：\n~~~\nfixed\n~~~\n改成：\n~~~\nbroken\n~~~\n",
    );
    git("add", "test_demo.py", "docs");
    git("commit", "-qm", "unavailable runner");
    const abnormal = run(["--mutants"], ci);
    expect(abnormal.calls, abnormal.out).toBe("install\nall\nall");
    expect(abnormal.code, abnormal.out).toBeGreaterThan(0);
    expect(abnormal.out).not.toContain("变红（杀死）1");
    expect(config.ci_only_replay).toBe(true);
    expect(config.red_on_base_by_test.test).toBe(
      config.related_gates.test.by_test.replace("{test}", "{tests}"),
    );
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}, 30000);
