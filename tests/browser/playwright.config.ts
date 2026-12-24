import { defineConfig } from "@playwright/test";

// 失败时的错误上下文也会抄录登录表单的值。禁止把页面快照带进本地和 CI 报告。
process.env.PLAYWRIGHT_NO_COPY_PROMPT = "1";

// tests/ is already in both format scripts and the root TypeScript project.
export default defineConfig({
  testDir: ".",
  testMatch: "**/*.spec.ts",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  forbidOnly: !!process.env.CI,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  outputDir: "../../reports/browser/artifacts",
  reporter: [
    ["list"],
    // 报告路径相对本配置文件解析，和 outputDir 一样回到仓库根的 reports/browser（CI 上传该目录）。
    ["json", { outputFile: "../../reports/browser/results.json" }],
    ["html", { outputFolder: "../../reports/browser/html", open: "never" }],
  ],
  use: {
    browserName: "chromium",
    channel: "chrome",
    headless: true,
    // 原始 trace 会记下请求头、Cookie 和表单正文（含令牌），CI 又会上传 reports/browser，所以关闭。
    trace: "off",
    screenshot: "off",
    video: "off",
    actionTimeout: 10_000,
    navigationTimeout: 15_000,
  },
});
