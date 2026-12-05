import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";

// maintenance-workorder spec「接口」第 1 节：技能目录的文件、出处行和共用文件的拷贝。
// 验收 1、2 里 NOTICE 和包 README 的部分等晨报（morning-brief）的包骨架合进来再补，这里不写。
const packDir = "skill-packs/manufacturing";
const skillDir = join(packDir, "skills/breakdown-diagnosis");
const sharedProtocol = join(packDir, "shared/write-protocol.md");
const upstream = "anthropics/claude-plugins-official · plugins/claude-for-manufacturing";

function filesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? filesUnder(path) : [path];
  });
}

/** frontmatter 之后（没有就是开头）的第一行。 */
function lineAfterFrontmatter(text: string): string {
  const lines = text.split("\n");
  if (lines[0] !== "---") return lines[0] ?? "";
  const end = lines.indexOf("---", 1);
  expect(end).toBeGreaterThan(0);
  return lines[end + 1] ?? "";
}

describe("breakdown-diagnosis 技能文件", () => {
  test("maintenance-workorder 验收 3: 技能里看不到答案", () => {
    const answers = JSON.parse(readFileSync("demo-data/factory-answers/answers.json", "utf8")) as {
      items: { expect: string }[];
    };
    const expects = answers.items.map((item) => item.expect);
    expect(expects.length).toBeGreaterThan(0);
    for (const file of [...filesUnder(skillDir), sharedProtocol]) {
      const text = readFileSync(file, "utf8");
      expect(text, file).not.toContain("factory-answers");
      expect(text, file).not.toContain("ANS-");
      for (const answer of expects) expect(text.includes(answer), `${file} 含答案原文`).toBe(false);
    }
  });

  test("maintenance-workorder 验收 2: 出处行", () => {
    const adapted: [string, string][] = [
      [join(skillDir, "SKILL.md"), "skills/breakdown-diagnosis/SKILL.md"],
      [
        join(skillDir, "reference/evidence-sources.md"),
        "skills/breakdown-diagnosis/reference/evidence-sources.md",
      ],
      [join(skillDir, "reference/computed-figures.md"), "shared/computed-figures.md"],
      [join(skillDir, "reference/write-protocol.md"), "shared/approval-gates.md"],
      [sharedProtocol, "shared/approval-gates.md"],
    ];
    for (const [file, origin] of adapted) {
      const text = readFileSync(file, "utf8");
      expect(lineAfterFrontmatter(text), file).toBe(
        `<!-- 改编自 ${upstream}/${origin} · 提交 0222014 · Apache-2.0 · 本仓库改过 -->`,
      );
    }
    expect(readFileSync(join(skillDir, "SKILL.md"), "utf8").split("\n")[0]).toBe("---");

    for (const script of ["facts.py", "draft.py"])
      expect(readFileSync(join(skillDir, "scripts", script), "utf8")).not.toContain("改编自");

    expect(readFileSync(join(skillDir, "reference/write-protocol.md"))).toEqual(
      readFileSync(sharedProtocol),
    );
  });
});
