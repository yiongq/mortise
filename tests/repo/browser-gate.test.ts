import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";
import config from "../browser/playwright.config.js";

// 浏览器门禁的报告目录会被 CI 上传；trace、截图、录像都可能带上令牌或 Cookie，必须关闭。
// CI 只上传仓库根的 reports/browser；报告写到别处，门禁失败时就没有可查的产物。
test("03 验收 13: 浏览器门禁报告都写到 CI 上传的 reports/browser", () => {
  const configDir = fileURLToPath(new URL("../browser/", import.meta.url));
  const uploaded = resolve(fileURLToPath(new URL("../../", import.meta.url)), "reports/browser");
  const outputs = [config.outputDir as string];
  expect(Array.isArray(config.reporter)).toBe(true);
  for (const entry of config.reporter as unknown as [string, Record<string, string>?][]) {
    const options = entry[1];
    for (const key of ["outputFile", "outputFolder"])
      if (options?.[key] !== undefined) outputs.push(options[key]);
  }
  expect(outputs.length).toBe(3);
  for (const output of outputs) expect(resolve(configDir, output).startsWith(uploaded)).toBe(true);
});

test("03 验收 8: 浏览器 Cookie、CSRF、CSP 和跳转 › 门禁产物不保留认证材料", () => {
  expect(process.env.PLAYWRIGHT_NO_COPY_PROMPT).toBe("1");
  for (const project of [config, ...(config.projects ?? [])]) {
    expect(project.use?.trace ?? "off").toBe("off");
    expect(project.use?.screenshot ?? "off").toBe("off");
    expect(project.use?.video ?? "off").toBe("off");
  }
});
