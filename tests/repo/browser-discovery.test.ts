import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";

type Suite = {
  title: string;
  specs?: { title: string; file: string }[];
  suites?: Suite[];
};

test("03 验收 12、13: Playwright 发现安全与业务闭环文件及验收 8、12、13 用例", () => {
  const env = { ...process.env };
  delete env.TEST_DATABASE_URL;
  // --list only collects cases; no fixture, database or browser is started.
  delete env.PLAYWRIGHT_JSON_OUTPUT_FILE;
  delete env.PLAYWRIGHT_JSON_OUTPUT_DIR;
  delete env.PLAYWRIGHT_JSON_OUTPUT_NAME;
  const report = JSON.parse(
    execFileSync(
      process.execPath,
      [
        createRequire(import.meta.url).resolve("@playwright/test/cli"),
        "test",
        "--config",
        "tests/browser/playwright.config.ts",
        "--list",
        "--reporter=json",
      ],
      {
        cwd: fileURLToPath(new URL("../../", import.meta.url)),
        env,
        encoding: "utf8",
        timeout: 30_000,
      },
    ),
  ) as { errors: unknown[]; suites: Suite[] };
  expect(report.errors).toEqual([]);
  const cases: { file: string; title: string }[] = [];
  function collect(suite: Suite, parents: string[] = []) {
    const path = [...parents, suite.title];
    for (const spec of suite.specs ?? [])
      cases.push({ file: spec.file, title: [...path, spec.title].join(" › ") });
    for (const child of suite.suites ?? []) collect(child, path);
  }
  for (const suite of report.suites) collect(suite);
  expect([...new Set(cases.map((item) => item.file))]).toEqual(
    expect.arrayContaining(["security.spec.ts", "workflow.spec.ts"]),
  );
  for (const [file, number] of [
    ["security.spec.ts", 8],
    ["workflow.spec.ts", 12],
    ["workflow.spec.ts", 13],
  ] as const) {
    expect(
      cases.some((item) => item.file === file && item.title.includes(`03 验收 ${number}:`)),
      `${file} contains 03 验收 ${number}: cases`,
    ).toBe(true);
  }
}, 35_000);
