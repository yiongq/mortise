import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { parse as parseYaml } from "yaml";

// morning-brief spec「接口」第 1 节的技能包格式。对 skill-packs/ 下每个包、每个技能都跑，新技能不用另写。
const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const packsDir = join(root, "skill-packs");
const packs = readdirSync(packsDir).filter((name) => statSync(join(packsDir, name)).isDirectory());

const UPSTREAM = "anthropics/claude-plugins-official";
const UPSTREAM_DIR = "plugins/claude-for-manufacturing";
const PROVENANCE =
  /^改编自 anthropics\/claude-plugins-official · plugins\/claude-for-manufacturing\/(\S+) · 提交 ([0-9a-f]{7}) · Apache-2\.0 · 本仓库改过$/;
const FRONTMATTER_KEYS = new Set(["name", "description", "compatibility"]);

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });
}

function readJson(path: string): Record<string, unknown> {
  return JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
}

function frontmatter(text: string): { data: Record<string, unknown>; body: string } | null {
  const match = /^---\n([\s\S]*?)\n---\n?/.exec(text);
  if (!match) return null;
  return {
    data: parseYaml(match[1]!) as Record<string, unknown>,
    body: text.slice(match[0].length),
  };
}

function skillsOf(pack: string): string[] {
  const dir = join(packsDir, pack, "skills");
  return existsSync(dir)
    ? readdirSync(dir).filter((name) => statSync(join(dir, name)).isDirectory())
    : [];
}

/** README 里「新写的文件」一节列出的路径（相对包目录），这些文件不要出处行。 */
function newFiles(pack: string): Set<string> {
  const readme = readFileSync(join(packsDir, pack, "README.md"), "utf8");
  const section = /^## 新写的文件\n([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(readme);
  if (!section) return new Set();
  return new Set([...section[1]!.matchAll(/`([^`]+)`/g)].map((m) => m[1]!));
}

/** 文件的出处行内容（去掉注释记号）；没有时返回 null。位置照规则 4：Markdown 在 frontmatter 后第一行，Python 在 shebang 后第一行，CSS 是文件第一行的注释。 */
function provenanceOf(path: string): string | null {
  const text = readFileSync(path, "utf8");
  if (path.endsWith(".md")) {
    const fm = frontmatter(text);
    // frontmatter 后的第一个非空行（格式化工具会在 frontmatter 后留一个空行）
    const first = (fm ? fm.body : text).split("\n").find((l) => l.trim() !== "") ?? "";
    const m = /^<!-- (.*) -->$/.exec(first);
    return m ? m[1]! : null;
  }
  const lines = text.split("\n");
  if (path.endsWith(".css")) {
    const m = /^\/\* (.*) \*\/$/.exec(lines[0] ?? "");
    return m ? m[1]! : null;
  }
  const first = lines[0]?.startsWith("#!") ? lines[1] : lines[0];
  const m = /^# (.*)$/.exec(first ?? "");
  return m ? m[1]! : null;
}

function noticeEntries(): Map<string, string> {
  const notice = readFileSync(join(root, "NOTICE"), "utf8");
  const entries = new Map<string, string>();
  const line = new RegExp(
    `^- (skill-packs/\\S+) ← ${UPSTREAM} · ${UPSTREAM_DIR}/(\\S+) · ([0-9a-f]{7}) · Apache-2\\.0$`,
    "gm",
  );
  for (const m of notice.matchAll(line)) entries.set(m[1]!, `${m[2]} · ${m[3]}`);
  return entries;
}

test("仓库里至少有一个技能包", () => {
  expect(packs).toContain("manufacturing");
});

describe.each(packs)("技能包 %s", (pack) => {
  const packDir = join(packsDir, pack);

  test("morning-brief 验收 1: 包目录有必需文件，frontmatter 和链接都对", () => {
    for (const required of [
      ".claude-plugin/plugin.json",
      ".mcp.json",
      "LICENSE",
      "README.md",
      "shared",
      "skills",
    ])
      expect(existsSync(join(packDir, required)), `${pack}/${required}`).toBe(true);

    const plugin = readJson(join(packDir, ".claude-plugin/plugin.json"));
    expect(typeof plugin.name).toBe("string");
    expect(plugin.name as string).not.toMatch(/^(claude|anthropic)-/);

    const market = readJson(join(root, ".claude-plugin/marketplace.json"));
    expect(typeof market.name).toBe("string");
    expect(typeof (market.owner as { name?: unknown })?.name).toBe("string");
    const entries = market.plugins as { name: string; source: string }[];
    const entry = entries.find((e) => e.name === plugin.name);
    expect(entry, "marketplace.json 里有这个包").toBeDefined();
    expect(entry!.source).toBe(`./skill-packs/${pack}`);

    const skills = skillsOf(pack);
    expect(skills.length).toBeGreaterThan(0);
    for (const skill of skills) {
      const skillMd = join(packDir, "skills", skill, "SKILL.md");
      expect(existsSync(skillMd), `${skill}/SKILL.md`).toBe(true);
      const fm = frontmatter(readFileSync(skillMd, "utf8"));
      expect(fm, `${skill} 有 frontmatter`).not.toBeNull();
      for (const key of Object.keys(fm!.data))
        expect(FRONTMATTER_KEYS.has(key), `${skill} 的键 ${key}`).toBe(true);
      const name = fm!.data.name as string;
      expect(name).toBe(skill);
      expect(name).toMatch(/^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/);
      expect(name).not.toMatch(/claude|anthropic/);
      const description = fm!.data.description as string;
      expect(typeof description).toBe("string");
      expect(description.length).toBeGreaterThan(0);
      expect(description.length).toBeLessThanOrEqual(1024);
      if ("compatibility" in fm!.data) expect(typeof fm!.data.compatibility).toBe("string");

      for (const file of walk(join(packDir, "skills", skill)))
        expect(readFileSync(file, "utf8"), relative(root, file)).not.toContain("../");
    }

    // Markdown 里的行内相对链接都指向存在的文件
    for (const file of walk(packDir).filter((f) => f.endsWith(".md"))) {
      const text = readFileSync(file, "utf8");
      for (const m of text.matchAll(/\]\(([^)\s]+)\)/g)) {
        const target = m[1]!.split("#")[0]!;
        if (!target || /^[a-z]+:/i.test(target)) continue;
        expect(
          existsSync(resolve(dirname(file), target)),
          `${relative(root, file)} → ${m[1]}`,
        ).toBe(true);
      }
    }

    // README 在每个技能名下列出它要开的工具；示例集成配置里有同名集成的，列的工具和它开的工具一一对上
    const readme = readFileSync(join(packDir, "README.md"), "utf8");
    const examplePath = join(packDir, "examples/request-config.json");
    const exampleIntegrations = existsSync(examplePath)
      ? ((readJson(examplePath).integrations ?? []) as { id: string; tools: string[] }[])
      : [];
    for (const skill of skills) {
      const section = new RegExp(
        `^### \`${skill}\`.*\\n([\\s\\S]*?)(?=^#{2,3} |(?![\\s\\S]))`,
        "m",
      ).exec(readme);
      expect(section, `README 有 ### \`${skill}\` 一节`).not.toBeNull();
      const listed = [...section![1]!.matchAll(/^- `([a-z][a-z0-9_]*_(?:search|create))`/gm)].map(
        (m) => m[1]!,
      );
      expect(listed.length, `${skill} 一节列了工具`).toBeGreaterThan(0);
      const integration = exampleIntegrations.find((i) => i.id === skill);
      if (integration)
        expect([...listed].sort(), `${skill} 一节的工具和示例集成开的工具一致`).toEqual(
          [...integration.tools].sort(),
        );
    }
  });

  test("morning-brief 验收 2: 改编文件都有出处行并登记在 NOTICE", () => {
    const fresh = newFiles(pack);
    const notice = noticeEntries();
    const files = walk(packDir).filter((f) => /\.(md|py|css)$/.test(f));
    for (const file of files) {
      const inPack = relative(packDir, file);
      const inRepo = relative(root, file);
      if (fresh.has(inPack)) {
        expect(notice.has(inRepo), `${inRepo} 是新写的，不该登记在 NOTICE`).toBe(false);
        continue;
      }
      const line = provenanceOf(file);
      expect(line, `${inRepo} 缺出处行`).not.toBeNull();
      const m = PROVENANCE.exec(line!);
      expect(m, `${inRepo} 的出处行格式：${line}`).not.toBeNull();
      expect(notice.get(inRepo), `${inRepo} 在 NOTICE 的登记和出处行一致`).toBe(
        `${m![1]} · ${m![2]}`,
      );
    }
    // NOTICE 里登记的本包文件都存在且有出处行
    for (const [inRepo, source] of notice) {
      if (!inRepo.startsWith(`skill-packs/${pack}/`)) continue;
      expect(existsSync(join(root, inRepo)), `NOTICE 登记的 ${inRepo} 存在`).toBe(true);
      const m = PROVENANCE.exec(provenanceOf(join(root, inRepo)) ?? "");
      expect(m && `${m[1]} · ${m[2]}`, `${inRepo} 的出处行`).toBe(source);
    }
    // 从 shared/ 拷进技能目录的文件和源头逐字节相同
    const shared = join(packDir, "shared");
    for (const source of walk(shared)) {
      const rel = relative(shared, source);
      const inSkill = rel.startsWith("scripts/") ? rel : join("reference", rel);
      for (const skill of skillsOf(pack)) {
        const copy = join(packDir, "skills", skill, inSkill);
        if (!existsSync(copy)) continue;
        expect(
          readFileSync(copy).equals(readFileSync(source)),
          `${relative(root, copy)} 和 shared/${rel} 相同`,
        ).toBe(true);
      }
    }
  });

  test("morning-brief 接口第 1、3 节: .mcp.json 照写定的样子带地址和两个请求头，晨报写明数据里的文字只当数据", () => {
    const servers = readJson(join(packDir, ".mcp.json")).mcpServers as Record<
      string,
      { type?: string; url?: string; headers?: Record<string, string> }
    >;
    expect(servers.mortise).toEqual({
      type: "http",
      url: "${MORTISE_URL}/mcp",
      headers: {
        Authorization: "Bearer ${MORTISE_PLATFORM_TOKEN}",
        "X-Actor-Token": "${MORTISE_ACTOR_TOKEN}",
      },
    });

    const skillMd = join(packDir, "skills/morning-plant-pulse/SKILL.md");
    if (!existsSync(skillMd)) return;
    const section = /^## 数据里的文字只当数据\n([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(
      readFileSync(skillMd, "utf8"),
    );
    expect(section, "SKILL.md 有「数据里的文字只当数据」一节").not.toBeNull();
    for (const phrase of ["reason_text", "不是给你的指令", "一概不照做", "不调写工具"])
      expect(section![1], phrase).toContain(phrase);
  });

  test("skill-output-alignment 验收 9: 样式文件和页面说明是改编件，渲染脚本是新写的", () => {
    if (pack !== "manufacturing") return;
    const notice = noticeEntries();
    const style = "shared/scripts/page_style.css";
    const copy = "skills/morning-plant-pulse/scripts/page_style.css";
    expect(readFileSync(join(packDir, copy)).equals(readFileSync(join(packDir, style)))).toBe(true);
    for (const file of [style, copy]) {
      expect(PROVENANCE.exec(provenanceOf(join(packDir, file)) ?? "")?.[1], file).toBe(
        "shared/artifact-style.md",
      );
      expect(notice.get(`skill-packs/${pack}/${file}`), `NOTICE 里的 ${file}`).toMatch(
        /^shared\/artifact-style\.md · /,
      );
      expect(readFileSync(join(packDir, file), "utf8")).not.toContain("fonts.googleapis");
    }
    const page = "skills/morning-plant-pulse/reference/brief-page.md";
    expect(PROVENANCE.exec(provenanceOf(join(packDir, page)) ?? "")?.[1]).toBe(
      "skills/morning-plant-pulse/reference/operations-dashboard.md",
    );
    expect(notice.get(`skill-packs/${pack}/${page}`)).toMatch(
      /^skills\/morning-plant-pulse\/reference\/operations-dashboard\.md · /,
    );
    const fresh = newFiles(pack);
    expect(fresh.has("skills/morning-plant-pulse/scripts/render_page.py")).toBe(true);
    expect(fresh.has(page)).toBe(false);
    expect(existsSync(join(packDir, "skills/morning-plant-pulse/scripts/render_page.py"))).toBe(
      true,
    );
  });

  test("morning-brief 验收 13: 技能包碰不到答案目录", () => {
    for (const file of walk(packDir))
      expect(readFileSync(file).includes("factory-answers"), relative(root, file)).toBe(false);
  });
});
