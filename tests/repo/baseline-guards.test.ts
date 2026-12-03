import { readdirSync, readFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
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
  const source = read("packages/core/src/index.ts");
  const runtime: string[] = [];
  const types: string[] = [];
  const blocks = [...source.matchAll(/export\s+(type\s+)?\{([^}]*)\}\s*from/g)];
  // 复审 f4ffb43 的存活突变 N3：先 import 再用不带 from 的 export 转出，上面的写法认不出。
  // 入口里不许有 import；除了那一条整体转出，每个 export 都必须是带 from 的花括号写法。
  expect(source).not.toMatch(/^\s*import\b/m);
  expect(source.match(/^\s*export\b/gm)).toHaveLength(blocks.length + 1);
  for (const block of blocks) {
    for (const raw of block[2]!.split(",")) {
      const item = raw.trim();
      if (item === "") continue;
      const typeOnly = block[1] !== undefined || item.startsWith("type ");
      const name = item
        .replace(/^type\s+/, "")
        .split(/\s+as\s+/)
        .at(-1)!;
      (typeOnly ? types : runtime).push(name);
    }
  }
  expect(runtime.toSorted()).toEqual(RUNTIME_EXPORTS);
  expect(types.toSorted()).toEqual(TYPE_EXPORTS);
  expect(Object.keys(core).toSorted()).toEqual(RUNTIME_EXPORTS);

  // 入口里只许有一条整体转出，而且只转 types.ts 的类型；types.ts 自己导出的名字也钉死。
  expect(source.match(/export\s+(?:type\s+)?\*[^;]*;/g)).toEqual([
    'export type * from "./types.js";',
  ]);
  // 复审 f4ffb43 的存活突变 N1、N2：types.ts 里转出别的模块的类型，会经那条整体转出漏进入口。
  // types.ts 里每个 export 都必须是就地声明的 type 或 interface，不许转出，也不许整体转出。
  const typesSource = read("packages/core/src/types.ts");
  const contract = [...typesSource.matchAll(/^export\s+(?:type|interface)\s+(\w+)/gm)].map(
    (match) => match[1]!,
  );
  expect(contract.toSorted()).toEqual(CONTRACT_TYPES);
  expect(typesSource.match(/^\s*export\b/gm)).toHaveLength(CONTRACT_TYPES.length);
  expect(typesSource).not.toMatch(/export\s+(?:type\s+)?[*{]/);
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
