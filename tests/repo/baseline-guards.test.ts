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
  for (const block of source.matchAll(/export\s+(type\s+)?\{([^}]*)\}\s*from/g)) {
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
  const contract = [
    ...read("packages/core/src/types.ts").matchAll(/^export\s+(?:type|interface)\s+(\w+)/gm),
  ].map((match) => match[1]!);
  expect(contract.toSorted()).toEqual(CONTRACT_TYPES);
  expect(read("packages/core/src/types.ts")).not.toMatch(/^export\s+(?!type\s|interface\s)/m);
});

test("00 验收 4: tsconfig.json 整段钉死，类型契约文件排除不掉", () => {
  // 评审 fbfed17 的存活突变 M3+M4：在 exclude 里加一行，类型契约文件就不再检查，报告里仍记通过。
  // 这个文件是 vitest 类型检查用的 tsconfig，改它要同时改这里。
  expect(JSON.parse(read("tsconfig.json"))).toEqual({
    extends: "./tsconfig.base.json",
    include: ["tests/**/*.ts", "scripts/**/*.ts", "vitest.config.ts"],
    exclude: ["tests/fixtures/**"],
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
      for (const match of text.matchAll(/(?:\bfrom|\bimport)\s*\(?\s*["']([^"']+)["']/g)) {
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
