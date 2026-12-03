import { matchesGlob } from "node:path";
import { expect, test } from "vitest";
import config from "../../vitest.config.js";

const unit = config.test!.projects![0] as {
  test: {
    include: string[];
    exclude: string[];
    typecheck: { enabled: boolean; include: string[] };
  };
};

test("00 验收 2: 复现 Vitest 发现范围收窄，包内测试可发现且隔离目录被排除", () => {
  const include = unit.test.include;
  const exclude = config.test?.exclude ?? [];
  const matches = (path: string, patterns: string[]) =>
    patterns.some((pattern) => matchesGlob(path, pattern));

  for (const path of [
    "tests/repo/example.test.ts",
    "packages/x/test/a.test.ts",
    "packages/x/src/b.spec.ts",
    "adapters/x/src/c.test.ts",
  ]) {
    expect(matches(path, include), `${path} 被 include 发现`).toBe(true);
    expect(matches(path, exclude), `${path} 不被 exclude 排除`).toBe(false);
  }
  for (const path of [
    ".claude/worktrees/x/tests/a.test.ts",
    "node_modules/x/a.test.ts",
    "packages/x/node_modules/y/a.spec.ts",
    "tests/fixtures/x/a.test.ts",
    "tests/browser/security.spec.ts",
  ]) {
    expect(matches(path, exclude), `${path} 被 exclude 排除`).toBe(true);
  }
});

test("00 验收 4: Vitest 的类型检查开着，并且收得到类型契约文件", () => {
  const typecheck = unit.test.typecheck;
  // 关掉它，类型写错时 reports/vitest.json 仍记通过（第三轮评审 K3）
  expect(typecheck?.enabled).toBe(true);
  expect(
    (typecheck?.include ?? []).some((pattern) =>
      matchesGlob("tests/repo/core-contract.test-d.ts", pattern),
    ),
  ).toBe(true);
});

test("00 验收 4: Vitest 的测试配置和 test 脚本整段钉死，多一个键或参数都算改动", async () => {
  // 第四轮评审 K3a–K3c：多加 exclude、only，或在命令行加 --typecheck.enabled=false，都能悄悄关掉检查。
  // 改这两处要同时改这里；它们也是门禁文件，改动由 owner 来合。
  expect(config.test).toEqual({
    exclude: ["**/node_modules/**", ".claude/**", "tests/fixtures/**", "tests/browser/**"],
    projects: [
      {
        extends: true,
        test: {
          name: "unit",
          include: ["**/*.test.ts", "**/*.spec.ts"],
          exclude: ["**/*.pg.test.ts", "**/*.oauth.test.ts"],
          typecheck: {
            enabled: true,
            include: ["tests/repo/**/*.test-d.ts"],
            tsconfig: "tsconfig.json",
          },
        },
      },
      {
        extends: true,
        test: {
          name: "pg",
          include: ["**/*.pg.test.ts"],
          globalSetup: ["packages/core/test/pg-global-setup.ts"],
          fileParallelism: false,
          testTimeout: 30000,
          hookTimeout: 30000,
        },
      },
      {
        extends: true,
        test: {
          name: "oauth",
          include: ["**/*.oauth.test.ts"],
          globalSetup: ["packages/core/test/pg-global-setup.ts"],
          fileParallelism: false,
          testTimeout: 60000,
          hookTimeout: 60000,
        },
      },
    ],
  });
  const { readFile } = await import("node:fs/promises");
  const scripts = JSON.parse(await readFile(new URL("../../package.json", import.meta.url), "utf8"))
    .scripts as Record<string, string>;
  // 先删旧报告：pytest 那一关读报告，旧报告会让它在 vitest 没写新报告时照样通过（第六轮评审 N1）
  expect(scripts.test).toBe(
    "rm -f reports/vitest.json && vitest run --project unit --reporter=default --reporter=json --outputFile.json=reports/vitest.json",
  );
  expect(scripts["test:pg"]).toBe(
    "rm -f reports/vitest-pg.json && vitest run --project pg --reporter=default --reporter=json --outputFile.json=reports/vitest-pg.json && node scripts/check-pg-report.mjs",
  );
  // spec 12 test:oauth：起停真 Casdoor 的脚本跑 vitest 的 oauth 组，报告照 test:pg 严格检查。
  expect(scripts["test:oauth"]).toBe(
    "rm -f reports/vitest-oauth.json && bash packages/server/demo/oauth-test.sh && node scripts/check-pg-report.mjs reports/vitest-oauth.json",
  );
});
