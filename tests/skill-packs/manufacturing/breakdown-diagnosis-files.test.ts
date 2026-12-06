import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";

// maintenance-workorder spec「接口」第 1 节：技能目录的文件、出处行和共用文件的拷贝。
const packDir = "skill-packs/manufacturing";
const skillDir = join(packDir, "skills/breakdown-diagnosis");
const sharedProtocol = join(packDir, "shared/write-protocol.md");
const upstream = "anthropics/claude-plugins-official · plugins/claude-for-manufacturing";
const tools = [
  "feishu_site_profile_search",
  "feishu_assets_search",
  "feishu_downtime_events_search",
  "feishu_maintenance_work_orders_search",
  "feishu_pm_plans_search",
  "feishu_maintenance_work_orders_create",
];

function filesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? filesUnder(path) : [path];
  });
}

/** frontmatter 之后（没有就是开头）的第一个非空行；格式化工具会在 frontmatter 后留一个空行。 */
function lineAfterFrontmatter(text: string): string {
  const lines = text.split("\n");
  let start = 0;
  if (lines[0] === "---") {
    start = lines.indexOf("---", 1) + 1;
    expect(start).toBeGreaterThan(0);
  }
  return lines.slice(start).find((line) => line.trim() !== "") ?? "";
}

describe("breakdown-diagnosis 技能文件", () => {
  test("maintenance-workorder 验收 1: 目录正好七项，共用文件和包 README 对得上", () => {
    // 晨报第 1 节规则 8 的格式检查对所有技能跑，在 format.test.ts
    expect(
      filesUnder(skillDir)
        .map((file) => file.slice(skillDir.length + 1))
        .sort(),
    ).toEqual(
      [
        "SKILL.md",
        "reference/evidence-sources.md",
        "reference/computed-figures.md",
        "reference/write-protocol.md",
        "scripts/mortise_fetch.py",
        "scripts/facts.py",
        "scripts/draft.py",
      ].sort(),
    );
    expect(readFileSync(join(skillDir, "reference/write-protocol.md"))).toEqual(
      readFileSync(sharedProtocol),
    );

    const readme = readFileSync(join(packDir, "README.md"), "utf8");
    const newFiles = readme.split("## 新写的文件")[1]!.split("\n## ")[0]!;
    for (const script of ["facts.py", "draft.py", "mortise_fetch.py"])
      expect(newFiles, script).toContain(`- \`skills/breakdown-diagnosis/scripts/${script}\``);
    const section = readme.split("### `breakdown-diagnosis`")[1]!.split(/\n#{2,3} /)[0]!;
    const listed = [...section.matchAll(/^- `([a-z_]+)`$/gm)].map((match) => match[1]);
    expect(listed).toEqual(tools);
  });

  test("maintenance-workorder 验收 3: 技能里看不到答案", () => {
    const answers = JSON.parse(readFileSync("demo-data/factory-answers/answers.json", "utf8")) as {
      items: { expect: string }[];
    };
    const expects = answers.items.map((item) => item.expect);
    expect(expects.length).toBeGreaterThan(0);
    const examples = filesUnder(join(packDir, "examples"));
    for (const file of [...filesUnder(skillDir), sharedProtocol, ...examples]) {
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

    for (const script of ["facts.py", "draft.py", "mortise_fetch.py"])
      expect(readFileSync(join(skillDir, "scripts", script), "utf8")).not.toContain("改编自");

    const notice = readFileSync("NOTICE", "utf8").split("\n");
    for (const [file, origin] of adapted)
      expect(notice, file).toContain(`- ${file} ← ${upstream}/${origin} · 0222014 · Apache-2.0`);

    expect(readFileSync(join(skillDir, "reference/write-protocol.md"))).toEqual(
      readFileSync(sharedProtocol),
    );
  });
});
