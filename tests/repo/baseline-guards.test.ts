import { readdirSync, readFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { API } from "typescript/unstable/sync";
import { expect, test } from "vitest";
import * as core from "../../packages/core/src/index.js";

const root = fileURLToPath(new URL("../../", import.meta.url));
const read = (path: string) => readFileSync(resolve(root, path), "utf8");

const RUNTIME_EXPORTS = [
  "IdempotencyConflictError",
  "createAnchorer",
  "createFailedDeliveryReader",
  "createGovernance",
  "createOutboxWorker",
  "createWebSessionStore",
  "exportAudit",
  "loadRbacConfig",
  "verifyAuditExport",
];
const TYPE_EXPORTS = [
  "ApprovalDesk",
  "ApprovalView",
  "AuditSigner",
  "DecideResult",
  "FailedDeliveryReader",
  "FailedDeliveryView",
  "GovernanceOptions",
  "RbacConfig",
  "RetryPolicy",
  "RoleRule",
  "SystemBinding",
  "TimestampAuthority",
  "VerifyResult",
  "WebSessionRecord",
  "WebSessionStore",
];
const CONTRACT_TYPES = [
  "Connector",
  "DeliveryOutcome",
  "Governance",
  "OutboxDelivery",
  "Principal",
  "ToolCall",
  "ToolResult",
  "ToolSpec",
  "Tx",
];

test("00 验收 4: core 公开入口的导出清单整段钉死，多一个少一个都算改动", () => {
  // 评审 fbfed17 的存活突变 M1、M2、M14：入口多导出一个内部函数、少导出一个类型，原来的用例都查不出。
  // 复审 f4ffb43、a328423：用正则认 export 的写法认不全（先 import 再转出、经 types.ts 转出、
  // 前面带块注释），所以改成让 TypeScript 编译器自己列出模块的全部导出，再整体比对。
  // typescript/unstable/* 是 TypeScript 7 还没定稿的接口，升级 TypeScript 时这里可能要跟着改。
  const api = new API({ cwd: root });
  try {
    const config = resolve(root, "packages/core/tsconfig.json");
    const project = api.updateSnapshot({ openProjects: [config] }).getProject(config)!;
    const exportsOf = (path: string) => {
      const file = project.program.getSourceFile(resolve(root, path))!;
      const module = project.checker.getSymbolAtLocation(file)!;
      return project.checker
        .getExportsOfModule(module)
        .map((symbol) => symbol.name)
        .toSorted();
    };
    expect(exportsOf("packages/core/src/index.ts")).toEqual(
      [...RUNTIME_EXPORTS, ...TYPE_EXPORTS, ...CONTRACT_TYPES].toSorted(),
    );
    // 入口用一条整体转出把 types.ts 的类型带出去，所以 types.ts 自己导出的名字也钉死。
    expect(exportsOf("packages/core/src/types.ts")).toEqual(CONTRACT_TYPES);
  } finally {
    api.close();
  }
  // 编译器给的清单不分值和类型；运行时真正能拿到的只许是这几个，其余的就只能是类型。
  expect(Object.keys(core).toSorted()).toEqual(RUNTIME_EXPORTS);
});

test("00 验收 4: tsconfig.json 和它继承的 tsconfig.base.json 整段钉死，类型契约文件排除不掉", () => {
  // 评审 fbfed17 的存活突变 M3+M4：在 exclude 里加一行，类型契约文件就不再检查，报告里仍记通过。
  // 这个文件是 vitest 类型检查用的 tsconfig，改它要同时改这里。
  expect(JSON.parse(read("tsconfig.json"))).toEqual({
    extends: "./tsconfig.base.json",
    include: ["tests/**/*.ts", "scripts/**/*.ts", "vitest.config.ts"],
    exclude: ["tests/fixtures/**"],
  });
  // 复审 f4ffb43 的存活突变 N4：在继承的那份里加 noCheck，类型检查就什么都不查了，报告里仍记通过。
  // 三个包的 tsconfig 也继承这一份，pnpm typecheck 同样受它管。
  expect(JSON.parse(read("tsconfig.base.json"))).toEqual({
    compilerOptions: {
      target: "ES2023",
      module: "NodeNext",
      moduleResolution: "NodeNext",
      strict: true,
      verbatimModuleSyntax: true,
      noEmit: true,
    },
  });
  expect(JSON.parse(read("packages/core/tsconfig.json"))).toEqual({
    extends: "../../tsconfig.base.json",
    include: ["src/**/*.ts", "test/**/*.ts"],
  });
  expect(JSON.parse(read("packages/server/tsconfig.json"))).toEqual({
    extends: "../../tsconfig.base.json",
    include: ["src/**/*.ts"],
  });
  expect(JSON.parse(read("packages/connectors/tsconfig.json"))).toEqual({
    extends: "../../tsconfig.base.json",
    compilerOptions: { types: ["node"] },
    include: ["src/**/*.ts"],
  });
});

test("00 验收 5: 包之间的引用只走 workspace-layers.json 允许的方向", () => {
  // 评审 fbfed17 的突变 M5：connectors 引 server 时测试全绿，只有 lint 会红，而 lint 现在没有钩子和 CI 自动跑。
  const layers = JSON.parse(read("config/workspace-layers.json")) as Record<string, string[]>;
  expect(layers).toEqual({
    "packages/core": [],
    "packages/connectors": ["packages/core"],
    "packages/server": ["packages/core", "packages/connectors"],
  });

  const packageOf = (path: string) => /^packages\/[^/]+/.exec(path)?.[0];
  const edges = new Set<string>();
  const violations: string[] = [];
  for (const layer of Object.keys(layers)) {
    const files = readdirSync(resolve(root, layer), { recursive: true, encoding: "utf8" }).filter(
      (file) => /\.(?:ts|mts|mjs)$/.test(file) && !file.split("/").includes("node_modules"),
    );
    for (const file of files) {
      const path = `${layer}/${file}`;
      const text = read(path);
      for (const match of text.matchAll(/(?:\bfrom|\bimport)\s*\(?\s*["'`]([^"'`]+)["'`]/g)) {
        const specifier = match[1]!;
        const target = specifier.startsWith("@mortise/")
          ? `packages/${specifier.split("/")[1]!}`
          : specifier.startsWith(".")
            ? packageOf(relative(root, resolve(root, dirname(path), specifier)))
            : undefined;
        if (target === undefined || target === layer) continue;
        edges.add(`${layer} -> ${target}`);
        if (!layers[layer]!.includes(target)) violations.push(`${path} 引了 ${specifier}`);
      }
    }
  }
  expect(violations).toEqual([]);
  // 扫描确实看到了跨包引用，不是因为什么都没扫到才没有违规。
  expect([...edges].toSorted()).toEqual([
    "packages/connectors -> packages/core",
    "packages/server -> packages/connectors",
    "packages/server -> packages/core",
  ]);
});
