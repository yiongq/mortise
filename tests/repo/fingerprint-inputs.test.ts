import { readFile } from "node:fs/promises";
import fg from "fast-glob";
import { expect, test } from "vitest";

type Token = { text: string; literal?: string; offset?: number };

// Quoted examples stay opaque; template interpolations contain executable expressions.
function tokens(source: string, offset = 0): Token[] {
  const result: Token[] = [];
  const pattern =
    /\/\*[\s\S]*?\*\/|\/\/[^\n]*|#[^\n]*|\/(?![\s/])(?:\\.|[^/\\\n[]|\[(?:\\.|[^\]\\])*\])+\/[a-z]*|(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`)|\n|[A-Za-z_$][\w$]*|[^\s]/g;
  for (const match of source.matchAll(pattern)) {
    const text = match[0];
    if (/^(\/\*|\/\/|#)/.test(text) || (text.startsWith("/") && text.length > 1)) continue;
    result.push(
      /^['"`]/.test(text)
        ? { text, literal: text.slice(1, -1), offset: offset + match.index }
        : { text, offset: offset + match.index },
    );
    if (text.startsWith("`")) {
      for (const expression of text.matchAll(/\$\{([^}]*)\}/g))
        result.push(...tokens(expression[1], offset + match.index + expression.index + 2));
    }
  }
  return result;
}

function readsExcludedProgress(source: string): boolean {
  const parts = tokens(source);
  const bindings = new Map<string, string[]>();
  const statement = (index: number): Token[] => {
    let start = index;
    let end = index;
    while (start > 0 && !["\n", ";", "{"].includes(parts[start - 1].text)) start--;
    let depth = 0;
    while (end < parts.length) {
      const text = parts[end].text;
      if (depth === 0 && ["\n", ";", "}"].includes(text)) break;
      if (["(", "["].includes(text)) depth++;
      if ([")", "]"].includes(text)) depth--;
      end++;
    }
    return parts.slice(start, end);
  };
  const literals = (expression: Token[]): string[] =>
    expression.flatMap((part) =>
      part.literal !== undefined ? [part.literal] : (bindings.get(part.text) ?? []),
    );
  return parts.some((part, index) => {
    if (
      index > 0 &&
      part.text === "=" &&
      /^[A-Za-z_$][\w$]*$/.test(parts[index - 1].text) &&
      !["=", ">"].includes(parts[index + 1]?.text)
    ) {
      const body = statement(index);
      // Capture the value at this statement; later assignments cannot rewrite earlier reads.
      bindings.set(
        parts[index - 1].text,
        literals(body.slice(body.findIndex((token) => token === part) + 1)),
      );
    }
    if (
      part.text === "cat" &&
      part.literal === undefined &&
      (index === 0 || ["\n", ";", "|", "&", "("].includes(parts[index - 1].text))
    ) {
      const command = source
        .slice(part.offset)
        .split(/[\n;]/, 1)[0]
        .replace(/#.*$/, "")
        .replace(
          /\$(?:\{([A-Za-z_]\w*)\}|([A-Za-z_]\w*))/g,
          (match, braced, bare) => bindings.get(braced ?? bare)?.join("/") ?? match,
        );
      return /(?:^|[/"'\s])docs\/(?:[^\n;]*\/)?(?:log|plan)\.md(?=$|[\s"';])/.test(command);
    }
    if (
      part.literal !== undefined ||
      !/^(readFile|readFileSync|read_text|read_bytes|open)$/.test(part.text) ||
      parts[index + 1]?.text !== "("
    )
      return false;
    const paths = literals(statement(index));
    return [paths.join("/"), paths.join("")].some((path) =>
      /(?:^|\/)docs\/(?:.*\/)?(?:log|plan)\.md(?:$|\/)/.test(path),
    );
  });
}

test.each([
  'readFile("docs/architecture/01/log.md", "utf8")',
  'readFileSync(join(root, "docs", "features", "02", "plan.md"))',
  'const directory = resolve(root, "docs", "architecture", "01");\nconst file = directory + "/log.md";\nreadFile(file)',
  'path = Path("docs") / "features" / "02" / "plan.md"\npath.read_text()',
  '(root / "docs/architecture/01/log.md").read_bytes()',
  'Path("docs/features/02/plan.md").open()',
  'const message = `${await readFile("docs/architecture/01/log.md", "utf8")}`;',
  'progress="docs/architecture/01/log.md"\ncat "$progress"',
  'let file = "docs/architecture/01/log.md";\nreadFile(file);\nfile = "README.md";',
  'let file = "docs/architecture/01/log.md";\nconst copy = file;\nfile = "README.md";\nreadFile(copy);',
  "cat docs/architecture/01/log.md",
  'cat "$ROOT/docs/features/02/plan.md"',
])("指纹输入护栏发现直接路径、拼接和变量绑定的进度文档读取：%s", (source) => {
  expect(readsExcludedProgress(source)).toBe(true);
});

test.each([
  '// readFile("docs/architecture/01/log.md")\nreadFile("config/data.json")',
  '# Path("docs/features/02/plan.md").read_text()\nreadFile("README.md")',
  "const example = 'readFile(\"docs/features/02/log.md\")';",
  'readFile("docs/architecture/01/spec.md")',
  "cat config/data.json # docs/architecture/01/log.md",
  'let file = "README.md";\nreadFile(file);\nfile = "docs/architecture/01/log.md";',
  'const message = `readFile("docs/architecture/01/log.md") ${name}`;',
])("指纹输入护栏允许注释、字符串示例和规格正文：%s", (source) => {
  expect(readsExcludedProgress(source)).toBe(false);
});

test("被代码树指纹排除的进度文档不被业务、工具或测试源码读取", async () => {
  const exceptions = new Map<string, string>();
  const sources = await fg(
    "{tests,packages,adapters,clients,eval,scripts,config}/**/*.{ts,tsx,js,mjs,cjs,py,sh}",
    { ignore: ["**/node_modules/**", "**/__pycache__/**", "**/dist/**"] },
  );
  for (const [path, reason] of exceptions) {
    expect(sources).toContain(path);
    expect(reason).not.toBe("");
  }
  const violations: string[] = [];
  for (const path of sources) {
    if (!exceptions.has(path) && readsExcludedProgress(await readFile(path, "utf8")))
      violations.push(path);
  }
  expect(violations).toEqual([]);
});
