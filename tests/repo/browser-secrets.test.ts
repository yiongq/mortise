import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { expect, test } from "vitest";

// Use the installed runner's parser and formatter, not a copy of its title templates.
const require = createRequire(import.meta.url);
const playwright = createRequire(require.resolve("@playwright/test"));
const core = createRequire(playwright.resolve("playwright"));
const { iso } = core("playwright-core/lib/coreBundle");
const { babelParse } = playwright("playwright/lib/transform/babelBundle");

test("03 验收 8: evaluate 的步骤标题、副标题及参数不记录认证值", () => {
  expect(require("@playwright/test/package.json").version).toBe("1.65.0");
  const value = `synthetic-secret-${"x".repeat(365)}`;
  expect(iso.renderTitleForCall({ type: "Frame", method: "fill", params: { value } })).toContain(
    value,
  );
  for (const type of ["Frame", "JSHandle", "ElementHandle"]) {
    const call = {
      type,
      method: "evaluateExpression",
      params: {
        expression: "(input, value) => { input.value = value; }",
        isFunction: true,
        arg: { value: { s: value }, handles: [] },
      },
    };
    expect(iso.renderTitleForCall(call)).toBe("Evaluate");
    expect(
      JSON.stringify([iso.renderSubtitleForCall(call), iso.renderParamsForCall(call)]),
    ).not.toContain(value);
  }
});

type Node = {
  type: string;
  start: number;
  end: number;
  computed?: boolean;
  name?: string;
  value?: string;
  property?: Node;
  arguments?: Node[];
  [key: string]: unknown;
};

const recordedInputMethods = new Set([
  "fill",
  "type",
  "press",
  "pressSequentially",
  "insertText",
  "setInputFiles",
  "selectOption",
  "step",
]);
// Only reviewed public navigation expressions are allowed. New expressions require review;
// do not add token/Cookie/CSRF values here, even under an innocuous variable name.
const publicNavigations = new Set([
  "`${harness.origin}/login?returnTo=${encodeURIComponent(returnTo)}`",
  "`${harness.origin}/login`",
  "`${harness.origin}${path}`",
  "`${service.origin}${path}`",
  "harness.attackerOrigin",
]);

function unsafeCalls(source: string, filename: string): string[] {
  const failures: string[] = [];
  const text = (node: Node) => source.slice(node.start, node.end).replace(/\s+/g, "");
  function visit(value: unknown, parent?: Node) {
    if (!value || typeof value !== "object") return;
    if (Array.isArray(value)) {
      for (const child of value) visit(child, parent);
      return;
    }
    const node = value as Node;
    if (node.type === "MemberExpression" || node.type === "OptionalMemberExpression") {
      const method = node.computed ? node.property?.value : node.property?.name;
      // DOM input.type reads/assignments are not Playwright's type() action.
      if (
        method === "type" &&
        ["BinaryExpression", "AssignmentExpression"].includes(parent?.type ?? "")
      )
        return;
      if (method && (recordedInputMethods.has(method) || method === "goto")) {
        const call = parent?.type === "CallExpression" ? parent : undefined;
        const publicIntegration =
          call &&
          [
            "integration.fill(harness.integrationId)",
            "integration.selectOption(harness.integrationId)",
          ].includes(text(call));
        const publicNavigation =
          method === "goto" &&
          call?.arguments?.length === 1 &&
          publicNavigations.has(text(call.arguments[0]));
        if (!publicIntegration && !publicNavigation)
          failures.push(`${filename}: unsafe ${method} access`);
      }
    }
    for (const child of Object.values(node)) visit(child, node);
  }
  visit(babelParse(source, filename, true));
  return failures;
}

// 断言失败消息会原样进报告：expect(...) 的实参若直接是认证值（而不是布尔判断或长度），
// 一旦失败就会把令牌、Cookie 或 CSRF 原值写进报告。
// 约定：布尔结果用 is/has/no 开头或含 Leaks/Sees 命名，去掉 value 后的对象用 Attributes 结尾，这两类放行。
// 局限（owner 2026-11-16「记为限制」）：只拦把认证值变量直接交给 expect 的写法；matcher 参数、自定义消息、
// 模板字符串、对象包装、整页 HTML 断言都拦不住，失败时报告仍可能带出本次运行的合成凭证。见 03 log。
const secretName = /token|cookie|session|csrf|preauth|secret/i;
const safeName = /^(?:(?:is|has|no)[A-Z]\w*|\w*(?:Leaks|Sees)\w*|\w*Attributes)$/;

function leakingExpects(source: string, filename: string): string[] {
  const failures: string[] = [];
  const text = (node: Node) => source.slice(node.start, node.end).replace(/\s+/g, "");
  function visit(value: unknown) {
    if (!value || typeof value !== "object") return;
    if (Array.isArray(value)) {
      for (const child of value) visit(child);
      return;
    }
    const node = value as Node;
    if (
      node.type === "CallExpression" &&
      (node.callee as Node | undefined)?.type === "Identifier" &&
      (node.callee as Node).name === "expect"
    ) {
      const arg = node.arguments?.[0];
      if (
        arg &&
        [
          "Identifier",
          "MemberExpression",
          "OptionalMemberExpression",
          "TSNonNullExpression",
          "AwaitExpression",
        ].includes(arg.type) &&
        secretName.test(text(arg)) &&
        !text(arg).endsWith(".length") &&
        !(arg.type === "Identifier" && safeName.test(text(arg)))
      )
        failures.push(`${filename}: expect(${text(arg)}) may print an auth value`);
    }
    for (const child of Object.values(node)) visit(child);
  }
  visit(babelParse(source, filename, true));
  return failures;
}

test("03 验收 8: 浏览器用例的断言不把认证原值交给 expect", () => {
  const directory = new URL("../browser/", import.meta.url);
  const files = readdirSync(directory, { recursive: true, encoding: "utf8" }).filter((file) =>
    file.endsWith(".ts"),
  );
  expect(
    files.flatMap((file) => leakingExpects(readFileSync(new URL(file, directory), "utf8"), file)),
  ).toEqual([]);
  for (const source of [
    "expect(sessionHeader).not.toMatch(/Domain/)",
    "expect(session).toMatchObject({ secure: true })",
    "expect(token).not.toBe(x)",
    "expect(await cookieValue).toBe(x)",
  ])
    expect(leakingExpects(source, "synthetic.ts").length, source).toBeGreaterThan(0);
  for (const source of [
    "expect(scriptSeesSession).toBe(false)",
    "expect(session!.value.length).toBeLessThan(512)",
    'expect(session?.value.startsWith("v1.")).toBe(true)',
  ])
    expect(leakingExpects(source, "synthetic.ts"), source).toEqual([]);
});

// Fixture teardown precedes JSON/HTML reporter onEnd; scanning there can read stale or absent
// reports. HTML also embeds a ZIP. This static fallback blocks known title/parameter sinks,
// including computed literal methods and extracted method aliases, without needing Chrome/PG.
// It is not data-flow analysis: renamed inputs to the allowed expressions, dynamic property
// names, assertion errors, attachments and new Playwright APIs still need report review.
test("03 验收 8: 浏览器用例禁止将认证值传入报告参数 API", () => {
  const directory = new URL("../browser/", import.meta.url);
  const files = readdirSync(directory, { recursive: true, encoding: "utf8" }).filter((file) =>
    file.endsWith(".ts"),
  );
  expect(files).toContain("helpers.ts");
  expect(
    files.flatMap((file) => unsafeCalls(readFileSync(new URL(file, directory), "utf8"), file)),
  ).toEqual([]);
});

test("03 验收 8: 报告参数检查拒绝 fill 回退和敏感导航等写法", () => {
  for (const source of [
    "locator.fill(token)",
    'locator["fill"](cookie.value)',
    "locator.type(csrf)",
    "locator.press(value)",
    "locator.pressSequentially(value)",
    "page.keyboard.insertText(value)",
    "locator.setInputFiles(value)",
    "page.goto(`${origin}/login?token=${value}`)",
    "page.goto(destination)",
    "const write = locator.fill; write(value)",
    "test.step(token, async () => {})",
  ])
    expect(unsafeCalls(source, "synthetic.ts").length).toBeGreaterThan(0);
});
