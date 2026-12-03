import { readFile } from "node:fs/promises";
import { basename } from "node:path";

const reportFile = process.argv[2] ?? "reports/vitest-pg.json";
const label = basename(reportFile);
try {
  const report = JSON.parse(await readFile(reportFile, "utf8"));
  if (report.success !== true || !Array.isArray(report.testResults) || !report.testResults.length)
    throw new Error("missing success or test files");
  const cases = report.testResults.flatMap((file) => {
    if (!Array.isArray(file.assertionResults) || !file.assertionResults.length)
      throw new Error("empty test file");
    return file.assertionResults;
  });
  if (!cases.length || cases.some((test) => test.status !== "passed"))
    throw new Error("zero cases or non-passed cases (including skipped, pending and todo)");
  console.log(`${label}: ${cases.length} passed, no skipped cases.`);
} catch (error) {
  // 报告里只有用例名和状态，原因可以原样打印。
  console.error(
    `Invalid ${label} (${error.message}): require a readable successful report with nonempty, all-passed cases.`,
  );
  process.exitCode = 1;
}
