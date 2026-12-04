import { execFileSync, spawnSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { z } from "zod";
import { loadRbacConfig } from "../../packages/core/src/rbac.js";
import type { Connector } from "../../packages/core/src/types.js";
import { readSystemsConfigFile } from "../../packages/server/src/runtime-config.js";
import { startServe } from "../../packages/server/src/cli/serve.js";
import { runSystemsCheck } from "../../packages/server/src/cli/systems-check.js";
import { runWorker } from "../../packages/server/src/cli/worker.js";
import {
  type ConnectorType,
  createRuntimeSystems,
  loadSystemsConfig,
} from "../../packages/server/src/systems.js";

type Json = Record<string, unknown>;

const minimalRole = (): Json => ({ tools: ["demo_read"] });
/** The spec's 最小文件, with one role whose name and body can be replaced. */
function minimal(role: Json = minimalRole(), roleName = "r", entry: Json = {}): Json {
  return { systems: [{ connector: "demo", rbac: { roles: { [roleName]: role } }, ...entry }] };
}
const text = (value: unknown): string => JSON.stringify(value);

function T(name: string, ...toolNames: string[]): ConnectorType {
  return {
    name,
    create: (): Connector => ({
      system: name,
      tools: () =>
        toolNames.map((tool) => ({
          name: tool,
          description: "",
          input: z.strictObject({}),
          output: z.unknown(),
          effect: "read" as const,
        })),
      execute: async () => {
        throw new Error("not used");
      },
    }),
  };
}
const alphaBravo = [T("alpha", "a_read"), T("bravo", "b_read")];
const entryFor = (connector: string, tools: unknown, extra: Json = {}): Json => ({
  connector,
  rbac: { roles: { r: { tools } } },
  ...extra,
});

function messageOf(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(Error);
    return (error as Error).message;
  }
  throw new Error("expected loadSystemsConfig to throw");
}
function expectParts(message: string, parts: string[]): void {
  for (const part of parts) expect(message, `missing ${part}`).toContain(part);
}

const builtinDemoRbac = {
  roles: {
    requester: {
      tools: ["demo_read", "demo_write"],
      rows: [{ field: "owner", equals: "$self.userId" }],
      mask: ["secret"],
      approval: ["demo_write"],
    },
    reviewer: { tools: [], approver: true },
    readOnly: {
      tools: ["demo_read"],
      rows: [{ field: "owner", equals: "$self.userId" }],
      mask: ["secret"],
    },
  },
};

let dir: string;
let minimalFile: string;
let badFile: string;
let nosuchFile: string;
let auditKey: string;
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "mortise-systems-config-"));
  minimalFile = join(dir, "systems.json");
  badFile = join(dir, "systems-bad.json");
  nosuchFile = join(dir, "systems-nosuch.json");
  auditKey = join(dir, "audit.pem");
  await writeFile(minimalFile, text(minimal()));
  await writeFile(badFile, text(minimal(minimalRole(), "r", { rabc: 1 })));
  await writeFile(nosuchFile, text({ systems: [entryFor("nosuch", ["demo_read"])] }));
  await writeFile(
    auditKey,
    generateKeyPairSync("ed25519").privateKey.export({ type: "pkcs8", format: "pem" }),
  );
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

test("systems-config 验收 1: 不给文件时和现在一样", () => {
  expect(createRuntimeSystems({ demoEnabled: false })).toEqual([]);
  const systems = createRuntimeSystems({ demoEnabled: true });
  expect(systems).toHaveLength(1);
  expect(systems[0]!.connector.system).toBe("demo");
  expect(systems[0]!.rbac).toEqual(loadRbacConfig(builtinDemoRbac));
});

test("systems-config 验收 2: 文件里的 demo 被接上，权限来自文件", () => {
  const systems = createRuntimeSystems({ demoEnabled: false, systemsConfig: text(minimal()) });
  expect(systems).toHaveLength(1);
  expect(systems[0]!.connector.system).toBe("demo");
  expect(systems[0]!.rbac).toEqual(loadRbacConfig({ roles: { r: { tools: ["demo_read"] } } }));
});

test("systems-config 验收 3: 返回顺序和文件一致", () => {
  const file = { systems: [entryFor("bravo", ["b_read"]), entryFor("alpha", ["a_read"])] };
  const systems = loadSystemsConfig(text(file), alphaBravo);
  expect(systems.map((binding) => binding.connector.system)).toEqual(["bravo", "alpha"]);
});

test("systems-config 验收 4: 不认识的连接器名报错", () => {
  const file = { systems: [entryFor("nosuch", ["demo_read"])] };
  expectParts(
    messageOf(() => loadSystemsConfig(text(file))),
    ["systems", "0", "unknown_connector"],
  );
});

test("systems-config 验收 5: 同一种连接器写两条报错", () => {
  const entry = entryFor("demo", ["demo_read"]);
  const message = messageOf(() => loadSystemsConfig(text({ systems: [entry, entry] })));
  expectParts(message, ["systems", "1", "duplicate_connector"]);
});

test("systems-config 验收 6: 不认识的键、缺键、类型不对都报错", () => {
  expectParts(
    messageOf(() => loadSystemsConfig(text(minimal(minimalRole(), "r", { rabc: 1 })))),
    ["systems", "0", "unknown_key", "rabc"],
  );
  expectParts(
    messageOf(() => loadSystemsConfig(text({ ...minimal(), sytems: [] }))),
    ["unknown_key", "sytems"],
  );
  expectParts(
    messageOf(() => loadSystemsConfig(text({ systems: [{ connector: "demo" }] }))),
    ["systems", "0", "rbac", "invalid_shape"],
  );
  const rbac = { roles: { clerk: minimalRole() } };
  for (const entry of [{ rbac }, { connector: 5, rbac }, { connector: "", rbac }])
    expectParts(
      messageOf(() => loadSystemsConfig(text({ systems: [entry] }))),
      ["systems", "0", "connector", "invalid_shape"],
    );
  expectParts(
    messageOf(() => loadSystemsConfig(text(minimal({ tools: "demo_read" }, "clerk")))),
    ["systems", "0", "rbac", "roles", "clerk", "tools", "invalid_shape"],
  );
});

test("systems-config 验收 7: 权限里的错带完整位置", () => {
  const good = { field: "owner", equals: "a" };
  const bad = { field: "owner", operator: "lt", equals: "a" };
  const second = messageOf(() =>
    loadSystemsConfig(text(minimal({ ...minimalRole(), rows: [good, bad] }, "clerk"))),
  );
  expectParts(second, ["systems", "rbac", "roles", "clerk", "rows", "unknown_key", "operator"]);
  const first = messageOf(() =>
    loadSystemsConfig(text(minimal({ ...minimalRole(), rows: [bad, good] }, "clerk"))),
  );
  expect(first).not.toBe(second);
});

test("systems-config 验收 8: 权限里连接器没有的工具名报错", () => {
  const common = ["unknown_tool", "systems", "rbac", "roles"];
  const load = (role: Json) => () => loadSystemsConfig(text(minimal(role, "clerk")));
  expectParts(messageOf(load({ tools: ["demo_read", "demo_raed"] })), [
    ...common,
    "clerk",
    "tools",
  ]);
  expectParts(messageOf(load({ tools: ["demo_write"], approval: ["demo_wirte"] })), [
    ...common,
    "approval",
  ]);
  expectParts(
    messageOf(
      load({
        tools: ["demo_write"],
        approval: [{ tool: "demo_wirte", when: { field: "amount", gt: 1 } }],
      }),
    ),
    [...common, "approval"],
  );
  expectParts(messageOf(load({ tools: "*", approval: ["demo_wirte"] })), [...common, "approval"]);
  expect(load({ tools: "*", approval: ["demo_write"] })()).toHaveLength(1);
});

test("systems-config 验收 9: 名字叫 __proto__ 的键一律拒绝", () => {
  const role =
    '{"systems":[{"connector":"demo","rbac":{"roles":{"__proto__":{"tools":["demo_raed"],"rabc":1},"r":{"tools":["demo_read"]}}}}]}';
  expectParts(
    messageOf(() => loadSystemsConfig(role)),
    ["reserved_key", "systems", "rbac", "roles"],
  );
  const entry =
    '{"systems":[{"connector":"demo","__proto__":{},"rbac":{"roles":{"r":{"tools":["demo_read"]}}}}]}';
  expectParts(
    messageOf(() => loadSystemsConfig(entry)),
    ["reserved_key", "systems"],
  );
});

test("systems-config 验收 10: 同一步里多处写错一次全报", () => {
  const shape = {
    systems: [
      entryFor("alpha", ["a_read"], { rabc: 1 }),
      entryFor("bravo", ["b_read"], { extraKey: 1 }),
    ],
  };
  expectParts(
    messageOf(() => loadSystemsConfig(text(shape), alphaBravo)),
    ["rabc", "extraKey"],
  );
  const sameObject = {
    systems: [
      {
        connector: "alpha",
        rabc: 1,
        extraKey: 1,
        rbac: {
          roles: {
            clerk: { tools: ["a_read"], rows: [{ field: "o", equals: "a", operator: 1, zzz: 1 }] },
            other: { tools: "a_read" },
          },
        },
      },
    ],
  };
  expectParts(
    messageOf(() => loadSystemsConfig(text(sameObject), alphaBravo)),
    ["rabc", "extraKey", "operator", "zzz", "other", "invalid_shape"],
  );
  // 工具名只按这一条自己的连接器查，别的种类有这个名字不算数。
  expectParts(
    messageOf(() =>
      loadSystemsConfig(text({ systems: [entryFor("alpha", ["b_read"])] }), alphaBravo),
    ),
    ["unknown_tool"],
  );
  const meaning = { systems: [entryFor("nosuch", ["a_read"]), entryFor("bravo", ["b_raed"])] };
  expectParts(
    messageOf(() => loadSystemsConfig(text(meaning), alphaBravo)),
    ["unknown_connector", "unknown_tool"],
  );
  const twice = { systems: [entryFor("nosuch", ["a_read"]), entryFor("nosuch", ["a_read"])] };
  expectParts(
    messageOf(() => loadSystemsConfig(text(twice), alphaBravo)),
    ["unknown_connector", "duplicate_connector"],
  );
});

const sentinelCases: [string, string, string][] = [
  [
    "多余键的值",
    "SENTINEL-7f3a-rabc",
    text(minimal(minimalRole(), "r", { rabc: "SENTINEL-7f3a-rabc" })),
  ],
  [
    "连接器名",
    "SENTINEL-9c1d-conn",
    text({ systems: [entryFor("SENTINEL-9c1d-conn", ["demo_read"])] }),
  ],
  ["工具名", "sentinel_tool_5b2e_x", text(minimal({ tools: ["sentinel_tool_5b2e_x"] }))],
  [
    "行规则的值",
    "SENTINEL-2d8e-rows",
    text(
      minimal({
        ...minimalRole(),
        rows: [
          { field: "owner", equals: "SENTINEL-2d8e-rows" },
          { field: "owner", bad: 1, equals: "a" },
        ],
      }),
    ),
  ],
  [
    "审批条件里的名字",
    "SENTINEL-6a0b-cond",
    text(
      minimal({
        tools: ["demo_write"],
        approval: [{ tool: "demo_write", when: { field: "SENTINEL-6a0b-cond", gt: "x" } }],
      }),
    ),
  ],
  [
    "重复的连接器名",
    "SENTINEL-8b1f-dupl",
    text({
      systems: [
        entryFor("SENTINEL-8b1f-dupl", ["demo_read"]),
        entryFor("SENTINEL-8b1f-dupl", ["demo_read"]),
      ],
    }),
  ],
  [
    "审批里的工具名",
    "SENTINEL-4e7c-appr",
    text(minimal({ tools: ["demo_write"], approval: ["SENTINEL-4e7c-appr"] })),
  ],
  [
    "带条件的审批里的工具名",
    "SENTINEL-3c9a-when",
    text(
      minimal({
        tools: ["demo_write"],
        approval: [{ tool: "SENTINEL-3c9a-when", when: { field: "amount", gt: 1 } }],
      }),
    ),
  ],
  ["不合法 JSON 里的片段", "SENTINEL-json-5a1c", '{"systems":[{"connector":SENTINEL-json-5a1c}]}'],
];

test.each(sentinelCases)(
  "systems-config 验收 11、规矩: 报错不带文件里的值（%s）",
  (_where, sentinel, input) => {
    const message = messageOf(() => loadSystemsConfig(input));
    expect(message).not.toContain(sentinel);
    expect(message.toLowerCase()).not.toContain("sentinel");
    expect(message).not.toContain("Unexpected");
    expect(message).not.toContain("is not valid JSON");
  },
);

test("systems-config 验收 12: 演示开关和文件同时开 demo 报错", () => {
  const message = messageOf(() =>
    createRuntimeSystems({ demoEnabled: true, systemsConfig: text(minimal()) }),
  );
  expect(message).toContain("demo_conflict");
});

test("systems-config 验收 13: 太大、太多、不是 JSON 都拒绝", () => {
  const parse = vi.spyOn(JSON, "parse");
  try {
    const tooLarge = messageOf(() => loadSystemsConfig("x".repeat(1_048_577)));
    expect(tooLarge).toContain("too_large");
    expect(parse).not.toHaveBeenCalled();
  } finally {
    parse.mockRestore();
  }
  expect(messageOf(() => loadSystemsConfig("é".repeat(600_000)))).toContain("too_large");
  // 按 Latin-1 存的文件：字节 0xF6 不是合法的 UTF-8。
  const latin1 = Buffer.from(text(minimal({ ...minimalRole(), mask: ["größe"] })), "latin1");
  expect(messageOf(() => loadSystemsConfig(latin1))).toContain("invalid_json");
  expect(messageOf(() => loadSystemsConfig("not json"))).toContain("invalid_json");
  expect(messageOf(() => loadSystemsConfig("[]"))).toContain("invalid_json");
  const many = { systems: Array.from({ length: 33 }, () => ({ connector: "nosuch", rabc: 1 })) };
  const tooMany = messageOf(() => loadSystemsConfig(text(many)));
  expect(tooMany).toContain("too_many_systems");
  expect(tooMany).not.toContain("rabc");
  expect(tooMany).not.toContain("unknown_connector");
  const reserved = `{"systems":[${Array.from({ length: 32 }, () => '{"connector":"nosuch"}').join(",")},{"__proto__":{}}]}`;
  const tooManyReserved = messageOf(() => loadSystemsConfig(reserved));
  expect(tooManyReserved).toContain("too_many_systems");
  expect(tooManyReserved).not.toContain("reserved_key");
  expect(messageOf(() => loadSystemsConfig(""))).toContain("invalid_json");
  expect(loadSystemsConfig('{ "systems": [] }')).toEqual([]);
  const names = Array.from({ length: 32 }, (_, index) => `t${index}`);
  const full = { systems: names.map((name) => entryFor(name, ["x_read"])) };
  expect(
    loadSystemsConfig(
      text(full),
      names.map((name) => T(name, "x_read")),
    ),
  ).toHaveLength(32);
  const atLimit = messageOf(() => loadSystemsConfig("x".repeat(1_048_576)));
  expect(atLimit).toContain("invalid_json");
  expect(atLimit).not.toContain("too_large");
});

test("systems-config 规矩: 给了空内容算给了，按不合法处理", () => {
  expect(
    messageOf(() => createRuntimeSystems({ demoEnabled: false, systemsConfig: "" })),
  ).toContain("invalid_json");
  expect(
    messageOf(() => createRuntimeSystems({ demoEnabled: false, systemsConfig: new Uint8Array() })),
  ).toContain("invalid_json");
});

test("systems-config 规矩: 权限配置的五层上多一个不认识的键都报错", () => {
  const when = { field: "amount", gt: 1 };
  const role = (extra: Json = {}): Json => ({ tools: ["demo_write"], ...extra });
  const files: Json[] = [
    { systems: [{ connector: "demo", rbac: { roles: { r: role() }, extra: 1 } }] },
    minimal(role({ extra: 1 })),
    minimal(role({ rows: [{ field: "owner", equals: "a", extra: 1 }] })),
    minimal(role({ approval: [{ tool: "demo_write", when, extra: 1 }] })),
    minimal(role({ approval: [{ tool: "demo_write", when: { ...when, extra: 1 } }] })),
  ];
  for (const file of files) expect(() => loadSystemsConfig(text(file))).toThrow();
  expect(
    loadSystemsConfig(
      text(
        minimal(
          role({
            rows: [{ field: "owner", equals: "a" }],
            approval: [{ tool: "demo_write", when }],
          }),
        ),
      ),
    ),
  ).toHaveLength(1);
});

test("systems-config 规矩: 连接器只能来自种类清单", () => {
  for (const name of ["./x.js", "/tmp/x.js", "node:fs", "DEMO"])
    expect(
      messageOf(() => loadSystemsConfig(text({ systems: [entryFor(name, ["demo_read"])] }))),
    ).toContain("unknown_connector");
  expect(messageOf(() => loadSystemsConfig(text(minimal()), [T("alpha", "a_read")]))).toContain(
    "unknown_connector",
  );
});

test("systems-config 验收 14: 文件有错时服务不启动也不连数据库", async () => {
  const requestConfig = join(dir, "request.json");
  await writeFile(
    requestConfig,
    text({
      integrations: [],
      issuers: [],
      allowedHosts: ["127.0.0.1:1"],
      allowedOrigins: [],
      approvalBaseUrl: "http://127.0.0.1:8000/approve",
    }),
  );
  const env = (systemsFile: string): NodeJS.ProcessEnv => ({
    SERVER_CONFIG_FILE: requestConfig,
    DATABASE_URL: "synthetic",
    AUDIT_SIGNING_KEY_FILE: auditKey,
    AUDIT_SIGNING_KEY_ID: "synthetic-key",
    SYSTEMS_CONFIG_FILE: systemsFile,
  });
  // 对照：文件合法时确实走到了建连接池这一步（假连接池随后让启动失败，这里不管）。
  const reached = vi.fn(() => {
    throw new Error("synthetic pool");
  });
  await expect(startServe(env(minimalFile), reached as never)).rejects.toThrow();
  expect(reached).toHaveBeenCalledTimes(1);
  const conflict = vi.fn(() => {
    throw new Error("synthetic pool");
  });
  await expect(
    startServe({ ...env(minimalFile), SERVER_DEMO_ENABLED: "true" }, conflict as never),
  ).rejects.toThrow("demo_conflict");
  expect(conflict).not.toHaveBeenCalled();
  for (const systemsFile of [badFile, "", join(dir, "missing.json")]) {
    const createPool = vi.fn(() => {
      throw new Error("synthetic pool");
    });
    await expect(startServe(env(systemsFile), createPool as never)).rejects.toThrow();
    expect(createPool).not.toHaveBeenCalled();
  }
});

test("systems-config 验收 15: 后台进程照文件接系统，文件有错不启动", async () => {
  const workerConfig = (demoEnabled: boolean): string =>
    text({ authorities: [{ name: "synthetic", url: "http://127.0.0.1:1/tsa" }], demoEnabled });
  const off = join(dir, "worker-off.json");
  const on = join(dir, "worker-on.json");
  await writeFile(off, workerConfig(false));
  await writeFile(on, workerConfig(true));
  const env = (workerFile: string, systemsFile: string): NodeJS.ProcessEnv => ({
    WORKER_CONFIG_FILE: workerFile,
    WORKER_DATABASE_URL: "postgresql://synthetic@127.0.0.1:1/synthetic",
    WORKER_HEALTH_FILE: join(dir, "worker-health.json"),
    AUDIT_SIGNING_KEY_FILE: auditKey,
    AUDIT_SIGNING_KEY_ID: "synthetic-key",
    SYSTEMS_CONFIG_FILE: systemsFile,
  });
  const exitCode = process.exitCode;
  const listeners = { SIGTERM: process.listeners("SIGTERM"), SIGINT: process.listeners("SIGINT") };
  const stdout = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
  const run = async (workerFile: string, systemsFile: string) => {
    const startRuntime = vi.fn(async (_options: { systems: { connector: Connector }[] }) => ({
      stop: async () => true,
    }));
    await runWorker(env(workerFile, systemsFile), undefined, [], startRuntime as never);
    return startRuntime;
  };
  try {
    const started = await run(off, minimalFile);
    expect(started).toHaveBeenCalledTimes(1);
    const systems = started.mock.calls[0]![0].systems;
    expect(systems).toHaveLength(1);
    expect(systems[0]!.connector.system).toBe("demo");
    expect(await run(off, badFile)).not.toHaveBeenCalled();
    expect(await run(off, "")).not.toHaveBeenCalled();
    expect(await run(on, minimalFile)).not.toHaveBeenCalled();
  } finally {
    stdout.mockRestore();
    process.exitCode = exitCode;
    for (const signal of ["SIGTERM", "SIGINT"] as const)
      for (const listener of process.listeners(signal))
        if (!listeners[signal].includes(listener)) process.off(signal, listener);
  }
});

test("systems-config 验收 16: 检查命令的退出码和输出", async () => {
  const check = async (args: string[], env?: NodeJS.ProcessEnv) => {
    let out = "";
    let err = "";
    const io = {
      out: (chunk: string) => void (out += chunk),
      err: (chunk: string) => void (err += chunk),
    };
    const code = await runSystemsCheck(args, io, env);
    return { code, out, err };
  };
  expect(await check([minimalFile])).toEqual({ code: 0, out: "ok\n", err: "" });
  expect((await check(["--", minimalFile])).code).toBe(0);
  const nosuch = await check([nosuchFile]);
  expect(nosuch.code).toBe(1);
  expectParts(nosuch.err, ["unknown_connector", "systems", "0"]);
  const missing = await check([join(dir, "missing.json")]);
  expect(missing.code).toBe(1);
  expect(missing.err).toContain("unreadable");
  expect((await check([])).code).toBe(1);
  expect((await check(["--"])).code).toBe(1);
  expect((await check([minimalFile, nosuchFile])).code).toBe(1);
  expect((await check(["systems.json"], { INIT_CWD: dir })).code).toBe(0);
  // 命令行入口：真起一个进程，看退出码。
  const entry = fileURLToPath(
    new URL("../../packages/server/src/cli/systems-check.ts", import.meta.url),
  );
  const spawn = (file: string) =>
    spawnSync(process.execPath, ["--import", "tsx", entry, "--", file], { encoding: "utf8" });
  const good = spawn(minimalFile);
  expect([good.status, good.stdout, good.stderr]).toEqual([0, "ok\n", ""]);
  const bad = spawn(nosuchFile);
  expect(bad.status).toBe(1);
  expect(bad.stdout).toBe("");
  expect(bad.stderr).toContain("unknown_connector");
}, 30_000);

test("systems-config 验收 17: 读文件只读普通文件，超限就拒绝", async () => {
  const atLimit = join(dir, "at-limit.json");
  const overLimit = join(dir, "over-limit.json");
  const fifo = join(dir, "fifo.json");
  await writeFile(atLimit, Buffer.alloc(1_048_576, "x"));
  await writeFile(overLimit, Buffer.alloc(1_048_577, "x"));
  execFileSync("mkfifo", [fifo]);
  const read =
    (file: string, extra: NodeJS.ProcessEnv = {}) =>
    () =>
      readSystemsConfigFile({ SYSTEMS_CONFIG_FILE: file, ...extra });
  expect(readSystemsConfigFile({})).toBeUndefined();
  expect(read(atLimit)()).toHaveLength(1_048_576);
  expect(messageOf(read(overLimit))).toBe("too_large");
  for (const file of ["", dir, fifo, join(dir, "missing.json")])
    expect(messageOf(read(file))).toBe("unreadable");
  expect(Buffer.from(read("systems.json", { INIT_CWD: dir })()!).toString()).toBe(text(minimal()));
  const errors: string[] = [];
  const io = { out: () => {}, err: (chunk: string) => void errors.push(chunk) };
  expect(await runSystemsCheck([overLimit], io)).toBe(1);
  expect(errors.join("")).toContain("too_large");
});
