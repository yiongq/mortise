// drop-biz-prefix「接口」第 3 节的守卫：旧名只许出现在放过的文件和允许的字面量里。
import { LEGACY_SCHEMA } from "../../packages/core/src/legacy-names.js";

const OLD = LEGACY_SCHEMA;
export interface RepoFile {
  path: string;
  content: string;
}
export interface Violation {
  path: string;
  line: number;
}

const WHOLE_FILES = new Set(["NOTICE", "README.md", "README.zh-CN.md", "pnpm-lock.yaml"]);
const WHOLE_PREFIXES = [
  ".sdd/",
  `tests/fixtures/drop-${OLD}-prefix/`,
  "docs/architecture/00-baseline/",
  `docs/features/drop-${OLD}-prefix/`,
];
const EVERYWHERE = [`${OLD}-agent-kit`, `drop-${OLD}-prefix`];
const FEISHU_ONLY = [`${OLD}_name`, `${OLD}_type`, `@i18n@${OLD}`];

function exempt({ path, content }: RepoFile): boolean {
  if (WHOLE_FILES.has(path) || path === "docs/README.md") return true;
  if (path === "packages/core/src/legacy-names.ts") return true;
  if (WHOLE_PREFIXES.some((prefix) => path.startsWith(prefix))) return true;
  if (path.startsWith("docs/features/")) {
    if (!path.endsWith("/spec.md")) return true;
    const status = /^Status:[ \t]*(.*)$/m.exec(content)?.[1]?.trim() ?? "";
    return status === "implemented" || status.startsWith("superseded");
  }
  return false;
}

function allowed(path: string): string[] {
  const feishu =
    path === "packages/connectors/src/feishu-approval.ts" ||
    (path.startsWith("tests/") && /(^|\/)feishu-approval[^/]*$/.test(path));
  return feishu ? [...EVERYWHERE, ...FEISHU_ONLY] : EVERYWHERE;
}

/** 纯函数：一组「路径 + 内容」进，违规（路径 + 行号，行号从 1 数）出。 */
export function findLegacyNames(files: readonly RepoFile[]): Violation[] {
  const violations: Violation[] = [];
  for (const file of files) {
    if (exempt(file)) continue;
    const literals = allowed(file.path);
    file.content.split("\n").forEach((text, index) => {
      const cleaned = literals.reduce((line, literal) => line.split(literal).join(" "), text);
      if (cleaned.toLowerCase().includes(OLD))
        violations.push({ path: file.path, line: index + 1 });
    });
  }
  return violations;
}
