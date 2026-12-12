import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { LEGACY_SCHEMA as OLD } from "../../packages/core/src/legacy-names.js";
import { findLegacyNames } from "../support/legacy-name-guard.js";

const root = new URL("../../", import.meta.url);

/** git 跟踪、git 认作文本（`--eol` 的 index 列不是 `-text`）的文件。 */
function trackedTextFiles() {
  return execFileSync("git", ["ls-files", "--eol", "-z"], { cwd: root, encoding: "utf8" })
    .split("\0")
    .filter(Boolean)
    .flatMap((entry) => {
      const [info, path] = entry.split("\t");
      if (info!.startsWith("i/-text")) return [];
      return [{ path: path!, content: readFileSync(new URL(path!, root), "utf8") }];
    });
}

describe("drop-biz-prefix 验收 10: 仓库守卫", () => {
  test("当前仓库没有违规", () => {
    const files = trackedTextFiles();
    // 读到的确实是仓库里的文本文件：守卫要扫的几个代表文件都在，内容是读出来的原文
    const paths = new Set(files.map((f) => f.path));
    for (const path of [
      "packages/core/src/migrate.ts",
      "packages/core/migrations/0001_init.sql",
      "docs/ops/runbook.md",
      "tests/repo/legacy-name-guard.test.ts",
    ])
      expect(paths).toContain(path);
    expect(files.find((f) => f.path === "packages/core/src/migrate.ts")!.content).toContain(
      "export async function migrate(",
    );
    expect(findLegacyNames(files)).toEqual([]);
  });

  const at = (path: string, content: string) => findLegacyNames([{ path, content }]);
  test("白名单外的文件里加一个旧角色名报违规", () => {
    expect(at("packages/server/src/x.ts", `ok\nconst r = "${OLD}_app";`)).toEqual([
      { path: "packages/server/src/x.ts", line: 2 },
    ]);
  });
  test("同一行里既有允许的字面量又有旧角色名报违规", () => {
    const line = `{ ${OLD}_type: 1, role: "${OLD}_app" }`;
    expect(at("packages/connectors/src/feishu-approval.ts", line)).toHaveLength(1);
    expect(at("packages/connectors/src/feishu-approval.ts", `{ ${OLD}_type: 1 }`)).toEqual([]);
    expect(at("tests/connectors/feishu-approval.test.ts", `@i18n@${OLD} ${OLD}_name`)).toEqual([]);
  });
  test("飞书审批以外的文件里出现飞书字段名报违规", () => {
    expect(at("packages/connectors/src/other.ts", `{ ${OLD}_type: 1 }`)).toHaveLength(1);
    expect(at("packages/server/src/feishu-approval.ts", `{ ${OLD}_type: 1 }`)).toHaveLength(1);
    expect(at("packages/server/src/cli/feishu-approval-setup.ts", `@i18n@${OLD}`)).toHaveLength(1);
    expect(at("tests/connectors/other.test.ts", `${OLD}_name`)).toHaveLength(1);
  });
  test("Status 是 ready 的 spec.md 里有旧名报违规，implemented 和 superseded 的放过", () => {
    const spec = (status: string) => `# t\n\nStatus: ${status}\n\nuses ${OLD}.x\n`;
    expect(at("docs/features/x/spec.md", spec("ready"))).toEqual([
      { path: "docs/features/x/spec.md", line: 5 },
    ]);
    expect(at("docs/features/x/spec.md", `# t\nuses ${OLD}.x`)).toHaveLength(1);
    expect(at("docs/features/x/spec.md", spec("implemented"))).toEqual([]);
    expect(at("docs/features/x/spec.md", spec("superseded by y"))).toEqual([]);
    expect(at("docs/features/x/log.md", `uses ${OLD}.x`)).toEqual([]);
  });
  test("大写也报违规，允许的字面量只按原样大小写放过", () => {
    expect(at("docs/ops/runbook.md", OLD.toUpperCase())).toHaveLength(1);
    expect(at("docs/ops/runbook.md", `${OLD}-agent-kit`)).toEqual([]);
    expect(at("docs/ops/runbook.md", `${OLD.toUpperCase()}-agent-kit`)).toHaveLength(1);
  });
});
