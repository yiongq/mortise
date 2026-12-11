import { spawnSync } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";

const root = fileURLToPath(new URL("../../", import.meta.url));
const modules = [
  "node:http",
  "node:https",
  "node:http2",
  "node:net",
  "node:tls",
  "node:dgram",
  "node:module",
  "http",
  "https",
  "http2",
  "net",
  "tls",
  "dgram",
  "module",
  "undici",
  "axios",
  "node-fetch",
  "got",
];
async function fixture(run: (cwd: string) => Promise<void>) {
  const cwd = await realpath(await mkdtemp(join(tmpdir(), "mortise-core-http-")));
  try {
    for (const dir of [
      "packages/core/src",
      "adapters",
      "clients",
      "tests",
      "scripts",
      "eval",
      "config",
    ])
      await mkdir(join(cwd, dir), { recursive: true });
    for (const file of [
      "package.json",
      ".gitignore",
      ".dependency-cruiser.cjs",
      "config/workspace-layers.json",
      "config/core-forbidden-deps.json",
      "packages/core/package.json",
    ])
      await cp(join(root, file), join(cwd, file));
    // Before the new fetch rule exists, let the regression reach the actual assertion.
    try {
      await cp(join(root, ".oxlintrc.json"), join(cwd, ".oxlintrc.json"));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    for (const file of ["commitlint.config.js", "vitest.config.ts"])
      await writeFile(join(cwd, file), "export {};\n");
    await mkdir(join(cwd, "node_modules/.bin"), { recursive: true });
    for (const [bin, entry] of [
      ["oxlint", "oxlint/bin/oxlint"],
      ["depcruise", "dependency-cruiser/bin/dependency-cruiser.mjs"],
    ])
      await symlink(
        await realpath(join(root, "node_modules", entry)),
        join(cwd, "node_modules/.bin", bin),
      );
    await run(cwd);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}
function lint(cwd: string, script = "lint") {
  return spawnSync("pnpm", ["run", script], { cwd, encoding: "utf8", timeout: 15000 });
}
async function source(cwd: string, path: string, text: string) {
  await mkdir(dirname(join(cwd, path)), { recursive: true });
  await writeFile(join(cwd, path), text);
}

test("01 验收 20: core 的 HTTP 和底层网络模块引用令真实 lint 失败并逐项报出", async () => {
  await fixture(async (cwd) => {
    for (const [index, name] of modules.entries())
      await source(cwd, `packages/core/src/network-${index}.ts`, `import "${name}";\n`);
    const result = lint(cwd);
    expect(result.error).toBeUndefined();
    expect(result.status).not.toBe(0);
    const output = result.stdout + result.stderr;
    expect(output).toContain("core-no-frameworks");
    for (const [index, name] of modules.entries()) {
      expect(output).toContain(`network-${index}.ts → ${name.replace(/^node:/, "")}`);
    }
  });
});

test.each(
  ["packages/core/src", "packages/core/src/cli", "packages/core/src/cli/nested"].flatMap(
    (directory) => ["fetch", "globalThis.fetch", "global.fetch"].map((call) => [directory, call]),
  ),
)("01 验收 20: %s 直接使用 %s 令真实 lint 失败", async (directory, call) => {
  await fixture(async (cwd) => {
    const path = `${directory}/network.ts`;
    await source(cwd, path, `void ${call}("http://unused.invalid");\n`);
    const result = lint(cwd);
    expect(result.error).toBeUndefined();
    expect(result.status).not.toBe(0);
    expect(result.stdout + result.stderr).toContain("no-restricted-");
    expect(result.stdout + result.stderr).toContain("fetch");
    expect(result.stdout + result.stderr).toContain(path);
  });
});

test("01 验收 20: core 的测试辅助和 CLI 不享有网络模块例外", async () => {
  await fixture(async (cwd) => {
    for (const path of ["packages/core/test/network.ts", "packages/core/src/cli/network.ts"])
      await source(cwd, path, 'import "node:net";\n');
    const result = lint(cwd, "lint:deps");
    expect(result.status).not.toBe(0);
    expect(result.stdout + result.stderr).toContain("core-no-frameworks");
    expect(result.stdout + result.stderr).toContain("packages/core/test/network.ts");
    expect(result.stdout + result.stderr).toContain("packages/core/src/cli/network.ts");
  });
});

test.each(["packages/core/test", "packages/connectors/src"])(
  "01 验收 20: %s 可使用 fetch 和 globalThis.fetch",
  async (directory) => {
    await fixture(async (cwd) => {
      await source(
        cwd,
        `${directory}/network.ts`,
        'void fetch("http://unused.invalid");\nvoid globalThis.fetch("http://unused.invalid");\n',
      );
      const script = JSON.parse(
        await readFile(join(root, "package.json"), "utf8"),
      ).scripts.lint.split(" && ")[0];
      const allowed = spawnSync(script, { cwd, shell: true, encoding: "utf8" });
      expect(allowed.status, allowed.stdout + allowed.stderr).toBe(0);
    });
  },
);
