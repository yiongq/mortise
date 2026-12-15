import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";

const root = fileURLToPath(new URL("../../", import.meta.url));

test("the advisory scan uses staged TypeScript with the project Oxlint and keeps lint blocking", () => {
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  expect(pkg.scripts.lint).toMatch(/&& python3 \.sdd\/code-health\/check\.py$/);
  const cwd = mkdtempSync(join(tmpdir(), "health-"));
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) => !key.startsWith("GIT_") && !key.startsWith("GITHUB_"),
    ),
  );
  try {
    execFileSync("git", ["init", "-q"], { cwd, env });
    symlinkSync(join(root, "node_modules"), join(cwd, "node_modules"), "dir");
    const path = join(cwd, "sample.ts");
    writeFileSync(
      path,
      [
        "export function trial(a,b,c,d,e,f) {",
        "if(a){if(b){if(c){if(d){if(e){return f}}}}}",
        ...Array(81).fill("if (a) return 1"),
        "}",
      ].join("\n"),
    );
    execFileSync("git", ["add", "sample.ts"], { cwd, env });
    writeFileSync(path, "export {}");
    const report = execFileSync("python3", [join(root, ".sdd/code-health/check.py"), "--staged"], {
      cwd,
      encoding: "utf8",
      env,
    });
    for (const metric of ["params 6", "depth 5", "function 84", "complexity"])
      expect(report).toContain(metric);
    expect(report).not.toContain("return f");
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
