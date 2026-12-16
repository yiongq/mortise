import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { expect, test } from "vitest";
import { parse } from "yaml";

type Step = Record<string, unknown> & { run?: string; uses?: string };
type Job = Record<string, unknown> & { steps: Step[] };

async function workflow() {
  return parse(await readFile(".github/workflows/ci.yml", "utf8")) as {
    on: unknown;
    permissions: unknown;
    jobs: Record<string, Job>;
  };
}

// 评审（审过 c0090e6）的突变：汇总检查的判定、checks 和 spec-check 里拦人的那几步，改坏了原来没有测试会红。
test("restore-hooks-ci 验收 5: 每个 PR 和推到 main 都触发，不按动作类型或路径缩小", async () => {
  expect((await workflow()).on).toEqual({ pull_request: {}, push: { branches: ["main"] } });
});

test("restore-hooks-ci 验收 5: checks 里四项门禁各占一步，不许带 if 或 continue-on-error", async () => {
  const job = (await workflow()).jobs.checks!;
  expect(Object.keys(job).sort()).toEqual(["name", "runs-on", "steps"]);
  expect(job.steps.filter((s) => s.run !== undefined)).toEqual([
    { run: "pnpm install --frozen-lockfile" },
    { run: "pnpm run format:check" },
    { run: "pnpm run lint" },
    { run: "pnpm run typecheck" },
    { run: "pnpm run test" },
  ]);
  expect(job.steps.find((s) => s.uses?.startsWith("actions/upload-artifact"))!.with).toEqual(
    expect.objectContaining({ name: "test-reports", path: "reports" }),
  );
});

test("restore-hooks-ci 验收 5 · ci-replay 验收 1: spec-check 那一步不许带 if 或 continue-on-error，报告下到 reports", async () => {
  const { jobs, permissions } = await workflow();
  expect(permissions).toEqual({ contents: "read" });
  const job = jobs["spec-check"]!;
  expect(job.needs).toEqual(["checks", "pg"]);
  expect(Object.keys(job).sort()).toEqual(["if", "name", "needs", "runs-on", "steps"]);
  expect(job.if).toBe("${{ !cancelled() }}");
  expect(job.steps.filter((s) => s.run?.includes("spec-check.py"))).toEqual([
    { run: "python3 .sdd/spec-check.py" },
  ]);
  const download = job.steps.find((s) => s.uses?.startsWith("actions/download-artifact"))!;
  expect(download["continue-on-error"]).toBeUndefined();
  expect(job.steps).toContainEqual({
    run: "test -s reports/vitest.json && test -s reports/vitest-pg.json",
  });
  expect(download.with).toEqual({
    pattern: "test-reports*",
    "merge-multiple": true,
    path: "reports",
  });
  expect(job.steps.find((s) => s.uses?.startsWith("actions/checkout"))!.with).toEqual({
    "fetch-depth": 0,
  });
});

test("ci-replay 验收 2、4: 复现突变分组缺少真库，固定事件基线并独立检出", async () => {
  const { jobs } = await workflow();
  const setup = [
    { uses: "actions/checkout@v7", with: { "fetch-depth": 0 } },
    { uses: "pnpm/action-setup@v6" },
    { uses: "actions/setup-node@v7", with: { "node-version": 22, cache: "pnpm" } },
  ];
  const BASE = "${{ github.event.pull_request.base.sha }}";
  expect(jobs["red-on-base"]).toEqual({
    "runs-on": "ubuntu-latest",
    steps: [
      ...setup,
      { env: { BASE }, run: 'python3 .sdd/spec-check.py --red-on-base --base "$BASE"' },
    ],
  });
  const database = "postgresql://postgres@127.0.0.1:5432/postgres";
  expect(jobs.mutants).toEqual({
    "runs-on": "ubuntu-latest",
    services: {
      postgres: {
        image: "postgres:18.6",
        env: { POSTGRES_HOST_AUTH_METHOD: "trust" },
        ports: ["5432:5432"],
        options: expect.stringContaining("pg_isready -U postgres -d postgres"),
      },
    },
    strategy: { "fail-fast": false, matrix: { slot: [1, 2, 3] } },
    steps: [
      ...setup,
      {
        env: {
          BASE,
          INDEX: "${{ strategy.job-index }}",
          TOTAL: "${{ strategy.job-total }}",
          TEST_DATABASE_URL: database,
        },
        run: 'python3 .sdd/spec-check.py --mutants --shard "$((INDEX + 1))/$TOTAL" --base "$BASE"',
      },
    ],
  });
});

test("restore-hooks-ci 验收 7 · ci-replay 验收 5: 汇总检查在任何一个 job 不是 success 时失败，被跳过也算", async () => {
  const job = (await workflow()).jobs["ci-ok"]!;
  expect(Object.keys(job).sort()).toEqual(["if", "name", "needs", "runs-on", "steps"]);
  expect(job.steps.length).toBe(1);
  const step = job.steps[0]!;
  expect(Object.keys(step).sort()).toEqual(["env", "run"]);
  expect(step.env).toEqual({ RESULTS: "${{ join(needs.*.result, ' ') }}" });
  // 真的把这段脚本跑一遍：只看文字的话，exit 1 改成 exit 0、变量名写错都看不出来。
  const exit = (results: string) =>
    spawnSync("bash", ["-c", step.run!], { env: { PATH: process.env.PATH, RESULTS: results } })
      .status;
  const results = Array<string>(6).fill("success");
  expect(exit(results.join(" "))).toBe(0);
  expect(exit("")).toBe(1);
  expect(exit(results.slice(1).join(" "))).toBe(1);
  for (const bad of ["failure", "skipped", "cancelled"]) {
    for (const i of results.keys()) {
      const values = [...results];
      values[i] = bad;
      expect(exit(values.join(" ")), `${bad} at ${i}`).toBe(1);
    }
  }
});

// 整个 job 钉死：加 if、continue-on-error 会悄悄不拦，加 --push 或登录镜像仓库会把镜像推出去。
test("deploy-tunnel 验收 2: image job 真构建根目录的 Dockerfile、不推送，ci-ok 等它", async () => {
  const { on, jobs } = await workflow();
  expect(jobs.image).toEqual({
    name: "image",
    "runs-on": "ubuntu-24.04",
    steps: [{ uses: "actions/checkout@v7" }, { run: "docker build --file Dockerfile ." }],
  });
  expect(jobs["ci-ok"]!.needs).toContain("image");
  expect(on).toEqual({ pull_request: {}, push: { branches: ["main"] } });
});
