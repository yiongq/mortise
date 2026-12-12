import { readFile } from "node:fs/promises";
import { matchesGlob } from "node:path";
import { spawnSync } from "node:child_process";
import { expect, test } from "vitest";
import { parse } from "yaml";
import setup, {
  assertSupportedServer,
  checkTestDatabase,
} from "../../packages/core/test/pg-global-setup.js";
import {
  assertDisposableTestDatabase,
  createAdminPool,
  installForTest,
} from "../../packages/core/test/postgres.js";

type CiJob = {
  name?: string;
  needs?: string[];
  if?: string;
  "runs-on"?: string;
  services?: { postgres?: { image: string; env: unknown; options: string } };
  steps: {
    run?: string;
    uses?: string;
    env?: Record<string, string>;
    with?: Record<string, unknown>;
  }[];
};

test("01 验收 19 · restore-hooks-ci 验收 5: CI 真库门禁跑在服务容器上，没配库时失败不跳过", async () => {
  const text = await readFile(".github/workflows/ci.yml", "utf8");
  const ci = parse(text) as { on: Record<string, unknown>; jobs: Record<string, CiJob> };
  expect(Object.keys(ci.jobs)).toEqual([
    "checks",
    "pg",
    "image",
    "spec-check",
    "red-on-base",
    "mutants",
    "ci-ok",
  ]);
  const job = ci.jobs.pg!;
  expect(job["runs-on"]).toBe("ubuntu-24.04");
  const postgres = job.services!.postgres!;
  expect(postgres.image).toBe("postgres:18.6");
  expect(await readFile("scripts/pg-test-up.sh", "utf8")).toContain(`PG_IMAGE="${postgres.image}"`);
  expect(postgres.options).toContain("--health-cmd");
  expect(postgres.options).toContain("pg_isready");
  expect(postgres.env).toEqual({ POSTGRES_HOST_AUTH_METHOD: "trust" });
  // job 或那一步加 continue-on-error、if 就悄悄不拦了，所以键集合钉死
  expect(Object.keys(job).sort()).toEqual(["name", "runs-on", "services", "steps"]);
  const runStep = job.steps.find((s) => s.run === "pnpm run test:pg")!;
  expect(Object.keys(runStep).sort()).toEqual(["env", "run"]);
  for (const step of job.steps.filter((s) => s !== runStep))
    expect(
      (step as Record<string, unknown>)["continue-on-error"],
      JSON.stringify(step),
    ).toBeUndefined();
  // pg 的报告要被 spec-check 那一步的 pattern 下载到
  const upload = job.steps.find((s) => s.uses?.startsWith("actions/upload-artifact"))!;
  expect(matchesGlob(upload.with!.name as string, "test-reports*")).toBe(true);
  // 本机脚本起的容器带超级用户口令，只绑回环地址
  expect(await readFile("scripts/pg-test-up.sh", "utf8")).toContain(
    '--publish "127.0.0.1:$PG_TEST_PORT:5432"',
  );
  expect(ci.jobs["spec-check"]!.needs).toContain("pg");
  expect(ci.jobs["spec-check"]!.steps).toContainEqual(
    expect.objectContaining({
      with: expect.objectContaining({ pattern: "test-reports*", "merge-multiple": true }),
    }),
  );
  // 总闸等齐其它每一个 job，自己只在被取消时不跑；整个工作流不按路径跳过
  const others = Object.keys(ci.jobs).filter((name) => name !== "ci-ok");
  expect([...ci.jobs["ci-ok"]!.needs!].sort()).toEqual([...others].sort());
  expect(ci.jobs["ci-ok"]!.if).toBe("${{ !cancelled() }}");
  expect(Object.keys(ci.on).sort()).toEqual(["pull_request", "push"]);
  expect(text).not.toMatch(/paths(-ignore)?:/);
  const previous = process.env.TEST_DATABASE_URL;
  delete process.env.TEST_DATABASE_URL;
  try {
    await expect(setup()).rejects.toThrow("scripts/pg-test-up.sh");
  } finally {
    if (previous === undefined) delete process.env.TEST_DATABASE_URL;
    else process.env.TEST_DATABASE_URL = previous;
  }
});

test.each(["skipped", "failed", "empty", "empty-file", "pending", "todo", "missing", "passed"])(
  "01 验收 19: 真库报告严格检查 %s",
  (name) => {
    const result = spawnSync(
      process.execPath,
      ["scripts/check-pg-report.mjs", `tests/fixtures/pg-reports/${name}.json`],
      { encoding: "utf8" },
    );
    expect(result.status).toBe(name === "passed" ? 0 : 1);
  },
);

test("01 验收 19: vitest list 两组测试文件严格隔离", () => {
  for (const project of ["unit", "pg"]) {
    const result = spawnSync(
      process.execPath,
      ["node_modules/vitest/vitest.mjs", "list", "--project", project, "--filesOnly", "--json"],
      { encoding: "utf8" },
    );
    expect(result.status, result.stderr).toBe(0);
    const files: { file: string }[] = JSON.parse(result.stdout);
    expect(files.length).toBeGreaterThan(0);
    for (const { file } of files) {
      expect(file.endsWith(".pg.test.ts")).toBe(project === "pg");
      expect(file).not.toContain("/tests/browser/");
    }
  }
}, 20000);

test("01 验收 19: 真库低于 18.6 时这组用例失败", () => {
  for (const version of [170009, 180005, Number.NaN])
    expect(() => assertSupportedServer(version), String(version)).toThrow("18.6");
  for (const version of [180006, 180010, 190000])
    expect(() => assertSupportedServer(version)).not.toThrow();
});

test("01 验收 19: 真库测试只连本机的一次性测试库", () => {
  for (const url of [
    "postgresql://postgres@db.invalid:5432/postgres",
    "postgresql://postgres@10.0.0.5/postgres",
    // 安全复审：pg 认查询参数里的 host，会盖掉 URL 里的回环地址
    "postgresql://postgres@127.0.0.1/postgres?host=db.invalid",
    "postgresql://postgres@127.0.0.1/postgres?hostaddr=10.0.0.5",
    "postgresql://postgres@127.0.0.1/postgres?options=-csearch_path%3Dmortise",
    undefined,
  ])
    expect(() => assertDisposableTestDatabase(url), String(url)).toThrow();
  for (const url of [
    "postgresql://postgres@127.0.0.1:5432/postgres",
    "postgres://postgres:x@localhost:55432/postgres",
    "postgres://postgres@[::1]:5432/postgres",
    "postgresql://postgres@127.0.0.1/postgres?sslmode=disable",
    "postgresql://postgres@127.0.0.1/postgres?application_name=audit-test&connect_timeout=2",
  ])
    expect(() => assertDisposableTestDatabase(url)).not.toThrow();
});

test("01 验收 19: pg 组启动时库版本低于 18.6 就失败，并释放连接", async () => {
  // 安全复审 S4：走真的启动路径，不只测判断函数
  const url = "postgresql://postgres@127.0.0.1:5432/postgres";
  for (const [version, ok] of [
    ["170009", false],
    ["180005", false],
    ["180006", true],
  ] as const) {
    let ended = 0;
    const run = checkTestDatabase(url, () => ({
      query: async () => ({ rows: [{ server_version_num: version }] }),
      end: async () => {
        ended++;
      },
    }));
    if (ok) await expect(run).resolves.toBeUndefined();
    else await expect(run).rejects.toThrow("18.6");
    expect(ended, version).toBe(1);
  }
});

test("01 验收 19: pg 组启动和装机辅助连库之前就拒绝远端的库", async () => {
  // 突变复审 N3：不只测判断函数，也测它接在启动、装机、管理连接这三条路上
  const remote = "postgresql://postgres@db.invalid:5432/postgres";
  let connected = 0;
  await expect(
    checkTestDatabase(remote, () => {
      connected++;
      throw new Error("should not connect");
    }),
  ).rejects.toThrow("disposable");
  expect(connected).toBe(0);
  const previous = process.env.TEST_DATABASE_URL;
  process.env.TEST_DATABASE_URL = remote;
  try {
    // 安全复审 M261：启动入口 setup() 配了库也要走检查，不能只在没配库时才检查
    await expect(setup()).rejects.toThrow("disposable");
    await expect(installForTest()).rejects.toThrow("disposable");
    expect(() => createAdminPool()).toThrow("disposable");
  } finally {
    if (previous === undefined) delete process.env.TEST_DATABASE_URL;
    else process.env.TEST_DATABASE_URL = previous;
  }
});

test("01 验收 19: 默认连接路径遇到本机拒绝连接时失败", async () => {
  await expect(
    checkTestDatabase("postgresql://postgres@127.0.0.1:1/postgres"),
  ).rejects.toMatchObject({ code: "ECONNREFUSED" });
});
