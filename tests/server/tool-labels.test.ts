import { generateKeyPairSync } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { z } from "zod";
import type { Connector } from "../../packages/core/src/types.js";
import { startServe } from "../../packages/server/src/cli/serve.js";
import { runSystemsCheck } from "../../packages/server/src/cli/systems-check.js";
import { runWorker } from "../../packages/server/src/cli/worker.js";
import {
  type ConnectorType,
  createRuntimeSystems,
  loadSystemsConfig,
} from "../../packages/server/src/systems.js";

// 这次新加的接口经变量路径载入，不带类型：CI 会把这些测试放到旧代码上跑，要看到的是测试失败，不是编译不过。
const load = (name: string) =>
  import(new URL(`../../packages/server/src/${name}`, import.meta.url).href);
type Labels = { labels?: ReadonlyMap<string, unknown> };

const write = { tool: "demo_write", name: "新增记录", fields: { id: "编号", value: "内容" } };
const read = { tool: "demo_read", name: "记录" };
const file = (labels?: unknown) =>
  JSON.stringify({
    systems: [
      {
        connector: "demo",
        rbac: { roles: { r: { tools: ["demo_read"] } } },
        ...(labels === undefined ? {} : { labels }),
      },
    ],
  });
const messageOf = (labels: unknown): string => {
  try {
    loadSystemsConfig(file(labels));
  } catch (error) {
    return (error as Error).message;
  }
  return "";
};

/** What was written, then the exact place and reason word. The written value is never repeated. */
const wrong: [string, unknown[], string][] = [
  ["名字为空", [{ ...write, name: "" }], "systems.0.labels.0.name: invalid_shape"],
  ["21 个字符", [{ ...write, name: "长".repeat(21) }], "systems.0.labels.0.name: invalid_shape"],
  ["首尾空白", [{ ...write, name: " 记录" }], "systems.0.labels.0.name: invalid_shape"],
  ["含换行", [{ ...write, name: "新增\n记录" }], "systems.0.labels.0.name: invalid_shape"],
  ["含 U+202E", [{ ...write, name: "新增\u202e记录" }], "systems.0.labels.0.name: invalid_shape"],
  [
    "参数名含 U+3164",
    [{ ...write, fields: { id: "编\u3164号" } }],
    "systems.0.labels.0.fields.id: invalid_shape",
  ],
  ["不认识的键", [{ ...write, hint: "x" }], "systems.0.labels.0: unknown_key hint"],
  ["空的摘要", [{ ...write, summary: [] }], "systems.0.labels.0.summary: invalid_shape"],
  ["摘要重复", [{ ...write, summary: ["id", "id"] }], "systems.0.labels.0.summary: invalid_shape"],
  [
    "201 条",
    Array.from({ length: 201 }, () => read),
    "configuration rejected: systems.0.labels: invalid_shape",
  ],
  ["工具不存在", [read, { tool: "nosuch", name: "没有" }], "systems.0.labels.1.tool: unknown_tool"],
  [
    "参数不存在",
    [{ ...write, fields: { nosuch: "没有" } }],
    "systems.0.labels.0.fields.nosuch: unknown_field",
  ],
  [
    "摘要里的参数不存在",
    [{ ...write, summary: ["id", "nosuch"] }],
    "systems.0.labels.0.summary.1: unknown_field",
  ],
  ["工具写了两条", [read, { ...read, name: "又一条" }], "systems.0.labels.1.tool: duplicate_label"],
  ["两个工具同名", [read, { ...write, name: "记录" }], "systems.0.labels.1.name: duplicate_label"],
  [
    "两个参数同名",
    [{ ...write, fields: { id: "编号", value: "编号" } }],
    "systems.0.labels.0.fields.value: duplicate_label",
  ],
  [
    "名字是另一个工具的原名",
    [{ ...read, name: "demo_write" }],
    "systems.0.labels.0.name: duplicate_label",
  ],
  [
    "名字是另一个参数的原名",
    [{ ...write, fields: { id: "value" } }],
    "systems.0.labels.0.fields.id: duplicate_label",
  ],
];

let dir: string;
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "mortise-tool-labels-"));
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

test.each(wrong)(
  "page-polish 验收 3: %s 写出位置和原因词，不带出写的值",
  async (_, labels, expected) => {
    const message = messageOf(labels);
    expect(message.replace("configuration rejected: ", "").split("; ")).toEqual([
      expected.replace("configuration rejected: ", ""),
    ]);
    for (const value of ["新增", "记录", "没有", "编号", "\u202e"])
      expect(message).not.toContain(value);

    const path = join(dir, "check.json");
    await writeFile(path, file(labels));
    let err = "";
    const io = { out: () => {}, err: (chunk: string) => void (err += chunk) };
    expect(await runSystemsCheck([path], io)).toBe(1);
    expect(err).toBe(`${message}\n`);
  },
);

test("page-polish 验收 3: 名字写错时服务和后台进程都起不来", async () => {
  const good = join(dir, "good.json");
  const bad = join(dir, "bad.json");
  await writeFile(good, file([read, write]));
  await writeFile(bad, file([{ tool: "nosuch", name: "没有" }]));
  const key = join(dir, "audit.pem");
  await writeFile(
    key,
    generateKeyPairSync("ed25519").privateKey.export({ type: "pkcs8", format: "pem" }),
  );
  const request = join(dir, "request.json");
  await writeFile(
    request,
    JSON.stringify({
      integrations: [],
      issuers: [],
      allowedHosts: ["127.0.0.1:1"],
      allowedOrigins: [],
      approvalBaseUrl: "http://127.0.0.1:8000/approve",
    }),
  );
  const workerConfig = join(dir, "worker.json");
  await writeFile(
    workerConfig,
    JSON.stringify({ authorities: [{ name: "synthetic", url: "http://127.0.0.1:1/tsa" }] }),
  );
  const shared = { AUDIT_SIGNING_KEY_FILE: key, AUDIT_SIGNING_KEY_ID: "synthetic-key" };
  const serveEnv = {
    ...shared,
    SERVER_CONFIG_FILE: request,
    DATABASE_URL: "synthetic",
  };
  const workerEnv = {
    ...shared,
    WORKER_CONFIG_FILE: workerConfig,
    WORKER_DATABASE_URL: "postgresql://synthetic@127.0.0.1:1/synthetic",
    WORKER_HEALTH_FILE: join(dir, "worker-health.json"),
  };
  const exitCode = process.exitCode;
  const listeners = { SIGTERM: process.listeners("SIGTERM"), SIGINT: process.listeners("SIGINT") };
  const stdout = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
  try {
    // 名字写对的文件走得到连数据库、起后台任务那一步，写错的走不到。
    for (const [SYSTEMS_CONFIG_FILE, times, reason] of [
      [good, 1, "synthetic pool"],
      [bad, 0, "systems.0.labels.0.tool: unknown_tool"],
    ] as const) {
      const pool = vi.fn(() => {
        throw new Error("synthetic pool");
      });
      await expect(startServe({ ...serveEnv, SYSTEMS_CONFIG_FILE }, pool as never)).rejects.toThrow(
        reason,
      );
      expect(pool).toHaveBeenCalledTimes(times);
      const start = vi.fn(async () => ({ stop: async () => true }));
      await runWorker({ ...workerEnv, SYSTEMS_CONFIG_FILE }, undefined, [], start as never);
      expect(start).toHaveBeenCalledTimes(times);
    }
  } finally {
    stdout.mockRestore();
    process.exitCode = exitCode;
    for (const signal of ["SIGTERM", "SIGINT"] as const)
      for (const listener of process.listeners(signal))
        if (!listeners[signal].includes(listener)) process.off(signal, listener);
  }
});

test("page-polish 验收 1、2: 名字按系统带出来，不写时返回值和以前一样", () => {
  const systems = createRuntimeSystems({
    demoEnabled: false,
    systemsConfig: file([read, { ...write, summary: ["value"] }]),
  });
  expect((systems as Labels).labels?.get("demo")).toEqual([
    { tool: "demo_read", name: "记录", fields: new Map() },
    {
      tool: "demo_write",
      name: "新增记录",
      fields: new Map([
        ["id", "编号"],
        ["value", "内容"],
      ]),
      summary: ["value"],
    },
  ]);
  for (const labels of [undefined, []]) {
    const plain = createRuntimeSystems({ demoEnabled: false, systemsConfig: file(labels) });
    expect(Object.hasOwn(plain, "labels")).toBe(false);
  }
});

test("page-polish 接口第 1 节: 不同系统的两个工具可以写同一个中文名", () => {
  const type = (name: string, tool: string): ConnectorType => ({
    name,
    create: (): Connector => ({
      system: name,
      tools: () => [
        {
          name: tool,
          description: "",
          input: z.strictObject({}),
          output: z.unknown(),
          effect: "read",
        },
      ],
      execute: async () => {
        throw new Error("not used");
      },
    }),
  });
  const entry = (connector: string, tool: string) => ({
    connector,
    rbac: { roles: { r: { tools: [tool] } } },
    labels: [{ tool, name: "工单" }],
  });
  const systems = loadSystemsConfig(
    JSON.stringify({ systems: [entry("alpha", "a_read"), entry("bravo", "b_read")] }),
    [type("alpha", "a_read"), type("bravo", "b_read")],
  );
  expect([...((systems as Labels).labels?.keys() ?? [])]).toEqual(["alpha", "bravo"]);
});

test("page-polish 验收 4: 看不见的字符都写成代码，换行和普通文字不动", async () => {
  const { visibleParts } = await load("visible-text.ts");
  const codes = (text: string) =>
    visibleParts(text).filter((part: { hidden: boolean }) => part.hidden);
  for (const [char, code] of [
    ["\0", "\\u0000"],
    ["\t", "\\u0009"],
    ["\r", "\\u000D"],
    ["\u0085", "\\u0085"],
    ["\u00ad", "\\u00AD"],
    ["\u034f", "\\u034F"],
    ["\u200b", "\\u200B"],
    ["\u202e", "\\u202E"],
    ["\u2028", "\\u2028"],
    ["\u2800", "\\u2800"],
    ["\u3164", "\\u3164"],
    ["\ufe0f", "\\uFE0F"],
    ["\u{e0001}", "\\u{E0001}"],
  ])
    expect(visibleParts(`a${char}b`), code).toEqual([
      { text: "a", hidden: false },
      { text: code, hidden: true },
      { text: "b", hidden: false },
    ]);
  expect(codes("第一行\n第二行 　全角空格 שלום \\u202E")).toEqual([]);
  expect(codes("\u202e\u200b")).toEqual([{ text: "\\u202E\\u200B", hidden: true }]);
});
