import { readFile } from "node:fs/promises";
import { expect, test } from "vitest";

test.each(["dependencies", "peerDependencies", "optionalDependencies", "devDependencies"] as const)(
  "00 验收 4: core 的 %s 遵守依赖边界",
  async (section) => {
    const manifest = JSON.parse(
      await readFile(new URL("../../packages/core/package.json", import.meta.url), "utf8"),
    ) as Partial<Record<typeof section, Record<string, string>>>;
    const forbidden = JSON.parse(
      await readFile(new URL("../../config/core-forbidden-deps.json", import.meta.url), "utf8"),
    ) as { packages: string[] };
    const dependencies = Object.keys(manifest[section] ?? {});
    // 01 §一直要成立的规矩：运行时依赖只有 zod 和 pg；PGlite 只能是开发依赖（01 突变评审 M42）
    const allowed = new Set(["zod", "pg"]);

    if (section !== "devDependencies") {
      expect(dependencies.filter((name) => !allowed.has(name))).toEqual([]);
    }
    expect(
      dependencies.filter((name) =>
        forbidden.packages.some((pattern) =>
          pattern.endsWith("/*") ? name.startsWith(pattern.slice(0, -1)) : name === pattern,
        ),
      ),
    ).toEqual([]);
  },
);

test("01 验收 20: core 运行时依赖只有 zod 和 pg，引用 HTTP 客户端 lint 失败", async () => {
  const manifest = JSON.parse(
    await readFile(new URL("../../packages/core/package.json", import.meta.url), "utf8"),
  );
  expect(Object.keys(manifest.dependencies).sort()).toEqual(["pg", "zod"]);
  expect(Object.keys(manifest.peerDependencies ?? {})).toEqual([]);
  expect(Object.keys(manifest.optionalDependencies ?? {})).toEqual([]);
});

test("01 验收 20: pg 声明的运行版本范围保持 ^8.23.1", async () => {
  const manifest = JSON.parse(
    await readFile(new URL("../../packages/core/package.json", import.meta.url), "utf8"),
  );
  // 01 D1 / E8：更新驱动下限应显式复核，不能被无关改动静默放宽。
  expect(manifest.dependencies.pg).toBe("^8.23.1");
});
