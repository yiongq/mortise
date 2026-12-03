import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // 根配置只放两组共用的排除；include 放进各组（各组的 include 会和根配置拼在一起，盖不掉，见 01 evidence E11）。
    // .claude/worktrees/ 里是 Codex 并行干活用的副本，不能被当成本仓库的测试再跑一遍
    exclude: ["**/node_modules/**", ".claude/**", "tests/fixtures/**", "tests/browser/**"],
    projects: [
      {
        extends: true,
        test: {
          name: "unit",
          include: ["**/*.test.ts", "**/*.spec.ts"],
          exclude: ["**/*.pg.test.ts", "**/*.oauth.test.ts"],
          // 类型断言只由类型检查执行，结果也必须进入 Vitest 报告。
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
          // 三个数据库角色是整个集群共用的，真库测试文件只能一个个跑。
          fileParallelism: false,
          testTimeout: 30000,
          hookTimeout: 30000,
        },
      },
      {
        extends: true,
        test: {
          name: "oauth",
          // spec 12 test:oauth：要本机真 Casdoor，由 packages/server/demo/oauth-test.sh 起停，提交钩子不跑。
          include: ["**/*.oauth.test.ts"],
          globalSetup: ["packages/core/test/pg-global-setup.ts"],
          fileParallelism: false,
          testTimeout: 60000,
          hookTimeout: 60000,
        },
      },
    ],
  },
});
