import { generateKeyPairSync } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, expect, test, vi } from "vitest";
import { z } from "zod";
import { loadRbacConfig } from "../../packages/core/src/rbac.js";
import type { Connector } from "../../packages/core/src/types.js";
import { runSystemsCheck } from "../../packages/server/src/cli/systems-check.js";
import {
  type ConnectorType,
  createRuntimeSystems,
  loadSystemsConfig,
  type SettingsProblem,
} from "../../packages/server/src/systems.js";

type Json = Record<string, unknown>;
const text = (value: unknown): string => JSON.stringify(value);
const minimal = (entry: Json = {}): Json => ({
  systems: [{ connector: "demo", rbac: { roles: { r: { tools: ["demo_read"] } } }, ...entry }],
});
const readTool = (name: string) => ({
  name,
  description: "",
  input: z.strictObject({}),
  output: z.unknown(),
  effect: "read" as const,
});
const neverRuns = async (): Promise<never> => {
  throw new Error("not used");
};

/** The spec's 种类 S: takes `{ tables: string[] }` and names one read tool per table. */
function S(name: string, requiredEnv?: readonly string[]) {
  const created: { settings: unknown; env: NodeJS.ProcessEnv }[] = [];
  const checked: unknown[] = [];
  const type: ConnectorType = {
    name,
    ...(requiredEnv ? { requiredEnv } : {}),
    checkSettings(settings) {
      checked.push(settings);
      if (typeof settings !== "object" || settings === null || Array.isArray(settings))
        return [{ path: [], reason: "invalid_shape" }];
      const problems: SettingsProblem[] = [];
      for (const key of Object.keys(settings))
        if (key !== "tables") problems.push({ path: [], reason: "unknown_key", key });
      const tables = (settings as { tables?: unknown }).tables;
      if (!Array.isArray(tables) || tables.length === 0)
        problems.push({ path: ["tables"], reason: "invalid_shape" });
      else
        tables.forEach((item, index) => {
          if (typeof item !== "string")
            problems.push({ path: ["tables", index], reason: "invalid_shape" });
        });
      return problems;
    },
    create(options) {
      created.push(options);
      const tables = (options.settings as { tables: string[] }).tables;
      return {
        system: name,
        tools: () => tables.map((table) => readTool(`${name}_${table}_read`)),
        execute: neverRuns,
      };
    },
  };
  return { type, created, checked };
}
const bravoEntry = (settings: unknown, tools: string[] = ["bravo_x_read", "bravo_y_read"]) => ({
  connector: "bravo",
  ...(settings === undefined ? {} : { settings }),
  rbac: { roles: { r: { tools } } },
});
const bravoFile = text({ systems: [bravoEntry({ tables: ["x", "y"] })] });

function messageOf(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(Error);
    return (error as Error).message;
  }
  throw new Error("expected a throw");
}
function expectParts(message: string, parts: string[]): void {
  for (const part of parts) expect(message, `missing ${part}`).toContain(part);
}

let dir: string;
let minimalFile: string;
let unexpectedFile: string;
let bravoPath: string;
let auditKey: string;
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "mortise-connector-settings-"));
  minimalFile = join(dir, "systems.json");
  unexpectedFile = join(dir, "systems-unexpected.json");
  bravoPath = join(dir, "systems-bravo.json");
  auditKey = join(dir, "audit.pem");
  await writeFile(minimalFile, text(minimal()));
  await writeFile(unexpectedFile, text(minimal({ settings: {} })));
  await writeFile(bravoPath, bravoFile);
  await writeFile(
    auditKey,
    generateKeyPairSync("ed25519").privateKey.export({ type: "pkcs8", format: "pem" }),
  );
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});
afterEach(() => {
  vi.doUnmock("../../packages/server/src/systems.js");
  vi.resetModules();
});

test("connector-settings 验收 1: 旧文件和不设环境变量时行为不变", () => {
  const fromFile = createRuntimeSystems({ demoEnabled: false, systemsConfig: text(minimal()) });
  expect(fromFile).toHaveLength(1);
  expect(fromFile[0]!.connector.system).toBe("demo");
  expect(fromFile[0]!.rbac).toEqual(loadRbacConfig({ roles: { r: { tools: ["demo_read"] } } }));
  const demo = createRuntimeSystems({ demoEnabled: true });
  expect(demo).toHaveLength(1);
  expect(demo[0]!.connector.system).toBe("demo");
  const rows = [{ field: "owner", equals: "$self.userId" }];
  expect(demo[0]!.rbac).toEqual(
    loadRbacConfig({
      roles: {
        requester: {
          tools: ["demo_read", "demo_write"],
          rows,
          mask: ["secret"],
          approval: ["demo_write"],
        },
        reviewer: { tools: [], approver: true },
        readOnly: { tools: ["demo_read"], rows, mask: ["secret"] },
      },
    }),
  );
  const alpha: ConnectorType = {
    name: "alpha",
    create: (): Connector => ({
      system: "alpha",
      tools: () => [readTool("a_read")],
      execute: neverRuns,
    }),
  };
  const file = { systems: [{ connector: "alpha", rbac: { roles: { r: { tools: ["a_read"] } } } }] };
  expect(loadSystemsConfig(text(file), [alpha])).toHaveLength(1);
});

test("connector-settings 验收 2: 连接器种类收到文件里的设置和环境变量", () => {
  const bravo = S("bravo");
  const systems = loadSystemsConfig(bravoFile, [bravo.type], { A: "1" });
  expect(systems).toHaveLength(1);
  expect(systems[0]!.connector.tools().map((tool) => tool.name)).toEqual([
    "bravo_x_read",
    "bravo_y_read",
  ]);
  expect(bravo.created).toEqual([{ settings: { tables: ["x", "y"] }, env: { A: "1" } }]);
  const again = S("bravo");
  loadSystemsConfig(bravoFile, [again.type]);
  expect(again.created).toEqual([{ settings: { tables: ["x", "y"] }, env: {} }]);
});

test("connector-settings 验收 3: 工具名按带设置创建的连接器查", () => {
  const file = text({ systems: [bravoEntry({ tables: ["x", "y"] }, ["bravo_z_read"])] });
  expectParts(
    messageOf(() => loadSystemsConfig(file, [S("bravo").type])),
    ["unknown_tool", "systems", "0", "rbac"],
  );
});

test("connector-settings 验收 4: 不收设置的连接器写了 settings 报错", () => {
  expectParts(
    messageOf(() => loadSystemsConfig(text(minimal({ settings: {} })))),
    ["unexpected_settings", "systems", "0", "settings"],
  );
  // 前一项有问题就不查后一项：不收设置的种类不会被创建。
  const create = vi.fn(neverRuns);
  const file = { systems: [{ ...bravoEntry({}, []), connector: "plain" }] };
  expectParts(
    messageOf(() => loadSystemsConfig(text(file), [{ name: "plain", create: create as never }])),
    ["systems.0.settings: unexpected_settings"],
  );
  expect(create).not.toHaveBeenCalled();
});

test("connector-settings 验收 5: settings 不是对象或没写时报错", () => {
  for (const settings of ["x", 5, [], null]) {
    const bravo = S("bravo");
    expectParts(
      messageOf(() => loadSystemsConfig(text({ systems: [bravoEntry(settings)] }), [bravo.type])),
      ["invalid_shape", "systems", "0", "settings"],
    );
    expect(bravo.checked).toEqual([]);
    expect(bravo.created).toEqual([]);
  }
  const bravo = S("bravo");
  expectParts(
    messageOf(() => loadSystemsConfig(text({ systems: [bravoEntry(undefined)] }), [bravo.type])),
    ["invalid_shape", "systems", "0", "settings"],
  );
  expect(bravo.checked).toEqual([undefined]);
  expect(bravo.created).toEqual([]);
});

test("connector-settings 验收 6: 连接器报的设置问题带位置、一次报全", () => {
  const bravo = S("bravo");
  const charlie = S("charlie");
  const file = {
    systems: [
      {
        connector: "bravo",
        settings: { tables: ["x", 7], tabels: 1 },
        rbac: { roles: { r: { tools: [] } } },
      },
      { connector: "charlie", settings: { tables: [] }, rbac: { roles: { r: { tools: [] } } } },
    ],
  };
  const message = messageOf(() => loadSystemsConfig(text(file), [bravo.type, charlie.type]));
  expectParts(message, [
    "systems.0.settings: unknown_key tabels",
    "systems.0.settings.tables.1: invalid_shape",
    "systems.1.settings.tables: invalid_shape",
  ]);
  expect(bravo.created).toEqual([]);
  expect(charlie.created).toEqual([]);
});

test.each([
  [
    "多余键的值",
    "SENTINEL-1a2b-sett",
    bravoEntry({ tables: ["x"], extra: "SENTINEL-1a2b-sett" }, []),
  ],
  ["形状不对的值", "SENTINEL-3c4d-tabl", bravoEntry({ tables: "SENTINEL-3c4d-tabl" }, [])],
  [
    "别处出错时的值",
    "SENTINEL5e6f",
    bravoEntry({ tables: ["SENTINEL5e6f"] }, ["bravo_nosuch_read"]),
  ],
  ["settings 不是对象", "SENTINEL-9g0h-shap", bravoEntry("SENTINEL-9g0h-shap", [])],
  [
    "不收设置的连接器",
    "SENTINEL-2i3j-unex",
    { ...bravoEntry({ k: "SENTINEL-2i3j-unex" }, ["demo_read"]), connector: "demo" },
  ],
])("connector-settings 验收 7、规矩: 报错不带 settings 里的值（%s）", (_where, sentinel, entry) => {
  const types = entry.connector === "demo" ? undefined : [S("bravo").type];
  const message = messageOf(() => loadSystemsConfig(text({ systems: [entry] }), types));
  expect(message).not.toContain(sentinel);
  expect(message.toLowerCase()).not.toContain("sentinel");
});

test("connector-settings 验收 8: 缺必需的环境变量报 missing_env", () => {
  const types = () => [S("bravo", ["BRAVO_SECRET", "BRAVO_OTHER"]).type];
  const run = (env?: NodeJS.ProcessEnv, systemsConfig = bravoFile) =>
    createRuntimeSystems({
      demoEnabled: false,
      systemsConfig,
      types: types(),
      ...(env ? { env } : {}),
    });
  const oneMissing = messageOf(() => run({ BRAVO_SECRET: "SENTINEL-7a8b-envv" }));
  expectParts(oneMissing, ["missing_env", "BRAVO_OTHER"]);
  expect(oneMissing).not.toContain("BRAVO_SECRET");
  expect(oneMissing).not.toContain("SENTINEL-7a8b-envv");
  expectParts(
    messageOf(() => run({ BRAVO_SECRET: "", BRAVO_OTHER: "v" })),
    ["missing_env", "BRAVO_SECRET"],
  );
  expectParts(
    messageOf(() => run({})),
    ["missing_env", "BRAVO_SECRET", "BRAVO_OTHER"],
  );
  expect(run({ BRAVO_SECRET: "a", BRAVO_OTHER: "b" })).toHaveLength(1);
  expect(run()).toHaveLength(1);
  expect(run({}, '{ "systems": [] }')).toEqual([]);
});

test("connector-settings 规矩: 连接器乱写的原因词不进报错", () => {
  const type: ConnectorType = {
    name: "bravo",
    checkSettings: () => [{ path: [], reason: "SENTINEL-4k5l-reas" as never }],
    create: neverRuns as never,
  };
  const message = messageOf(() => loadSystemsConfig(bravoFile, [type]));
  expect(message).toContain("systems.0.settings: invalid_shape");
  expect(message.toLowerCase()).not.toContain("sentinel");
});

test.each(["checkSettings", "create", "tools"] as const)(
  "connector-settings 验收 11: 连接器的 %s 抛错时报 connector_failed，不带错误原文",
  (where) => {
    const boom = (): never => {
      throw new Error("SENTINEL-6m7n-thro");
    };
    const created = vi.fn();
    const type: ConnectorType = {
      name: "bravo",
      checkSettings: where === "checkSettings" ? boom : () => [],
      create: (options) => {
        created(options);
        if (where === "create") boom();
        return { system: "bravo", tools: where === "tools" ? boom : () => [], execute: neverRuns };
      },
    };
    const other = S("charlie");
    const file = {
      systems: [bravoEntry({ tables: ["x"] }, []), { ...bravoEntry({}, []), connector: "charlie" }],
    };
    const message = messageOf(() => loadSystemsConfig(text(file), [type, other.type]));
    expectParts(message, [
      where === "checkSettings"
        ? "systems.0.settings: connector_failed"
        : "systems.0: connector_failed",
      // 别的条目的问题仍然一起报。
      "systems.1.settings.tables: invalid_shape",
    ]);
    expect(message.toLowerCase()).not.toContain("sentinel");
    expect(created).toHaveBeenCalledTimes(where === "checkSettings" ? 0 : 1);
  },
);

test("connector-settings 验收 11: checkSettings 返回的东西不成样子也按抛错算", () => {
  const type: ConnectorType = {
    name: "bravo",
    checkSettings: () => [{ path: 5 as never, reason: "invalid_shape" }],
    create: neverRuns as never,
  };
  expect(messageOf(() => loadSystemsConfig(bravoFile, [type]))).toBe(
    "configuration rejected: systems.0.settings: connector_failed",
  );
});

test("connector-settings 规矩: missing_env 排在加载成功之后、demo_conflict 之前", () => {
  const bravo = S("bravo", ["BRAVO_SECRET"]);
  const wrongTool = text({ systems: [bravoEntry({ tables: ["x"] }, ["bravo_z_read"])] });
  const fileFirst = messageOf(() =>
    createRuntimeSystems({
      demoEnabled: false,
      systemsConfig: wrongTool,
      types: [bravo.type],
      env: {},
    }),
  );
  expect(fileFirst).toContain("unknown_tool");
  expect(fileFirst).not.toContain("missing_env");
  const demoLike: ConnectorType = {
    name: "demo",
    requiredEnv: ["DEMO_SECRET"],
    create: () => ({ system: "demo", tools: () => [readTool("demo_read")], execute: neverRuns }),
  };
  const envFirst = messageOf(() =>
    createRuntimeSystems({
      demoEnabled: true,
      systemsConfig: text(minimal()),
      types: [demoLike],
      env: {},
    }),
  );
  expect(envFirst).toContain("missing_env");
  expect(envFirst).not.toContain("demo_conflict");
});

const checkWith = async (
  check: typeof runSystemsCheck,
  file: string,
): Promise<{ code: number; err: string }> => {
  let err = "";
  const code = await check([file], { out: () => {}, err: (chunk) => void (err += chunk) }, {});
  return { code, err };
};

test("connector-settings 验收 9: 检查命令不查环境变量，报得出 unexpected_settings", async () => {
  expect((await checkWith(runSystemsCheck, minimalFile)).code).toBe(0);
  const unexpected = await checkWith(runSystemsCheck, unexpectedFile);
  expect(unexpected.code).toBe(1);
  expect(unexpected.err).toContain("unexpected_settings");
});

test("connector-settings 验收 10: 缺环境变量时服务和后台进程不启动", async () => {
  const bravo = S("bravo", ["BRAVO_SECRET"]);
  vi.resetModules();
  // The built-in list is a default argument inside the module, so the two entry points are
  // wrapped to pass the replacement list.
  vi.doMock("../../packages/server/src/systems.js", async (original) => {
    const actual = await original<typeof import("../../packages/server/src/systems.js")>();
    return {
      ...actual,
      loadSystemsConfig: (raw: Uint8Array | string, _types?: unknown, env?: NodeJS.ProcessEnv) =>
        actual.loadSystemsConfig(raw, [bravo.type], env),
      createRuntimeSystems: (options: Parameters<typeof actual.createRuntimeSystems>[0]) =>
        actual.createRuntimeSystems({ ...options, types: [bravo.type] }),
    };
  });
  const { startServe } = await import("../../packages/server/src/cli/serve.js");
  const { runWorker } = await import("../../packages/server/src/cli/worker.js");
  const check = (await import("../../packages/server/src/cli/systems-check.js")).runSystemsCheck;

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
  const serveEnv: NodeJS.ProcessEnv = {
    SERVER_CONFIG_FILE: requestConfig,
    DATABASE_URL: "synthetic",
    AUDIT_SIGNING_KEY_FILE: auditKey,
    AUDIT_SIGNING_KEY_ID: "synthetic-key",
    SYSTEMS_CONFIG_FILE: bravoPath,
  };
  const pool = () =>
    vi.fn(() => {
      throw new Error("synthetic pool");
    });
  const withoutSecret = pool();
  await expect(startServe(serveEnv, withoutSecret as never)).rejects.toThrow("missing_env");
  expect(withoutSecret).not.toHaveBeenCalled();
  const withSecret = pool();
  await expect(startServe({ ...serveEnv, BRAVO_SECRET: "v" }, withSecret as never)).rejects.toThrow(
    "synthetic pool",
  );
  expect(withSecret).toHaveBeenCalledTimes(1);
  expect(bravo.created.at(-1)!.env.BRAVO_SECRET).toBe("v");

  const workerFile = join(dir, "worker.json");
  await writeFile(
    workerFile,
    text({
      authorities: [{ name: "synthetic", url: "http://127.0.0.1:1/tsa" }],
      demoEnabled: false,
    }),
  );
  const workerEnv: NodeJS.ProcessEnv = {
    WORKER_CONFIG_FILE: workerFile,
    WORKER_DATABASE_URL: "postgresql://synthetic@127.0.0.1:1/synthetic",
    WORKER_HEALTH_FILE: join(dir, "worker-health.json"),
    AUDIT_SIGNING_KEY_FILE: auditKey,
    AUDIT_SIGNING_KEY_ID: "synthetic-key",
    SYSTEMS_CONFIG_FILE: bravoPath,
  };
  const exitCode = process.exitCode;
  const listeners = { SIGTERM: process.listeners("SIGTERM"), SIGINT: process.listeners("SIGINT") };
  const stdout = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
  const run = async (env: NodeJS.ProcessEnv) => {
    const startRuntime = vi.fn(async (_options: { systems: { connector: Connector }[] }) => ({
      stop: async () => true,
    }));
    await runWorker(env, undefined, [], startRuntime as never);
    return startRuntime;
  };
  try {
    expect(await run(workerEnv)).not.toHaveBeenCalled();
    const started = await run({ ...workerEnv, BRAVO_SECRET: "v" });
    expect(started).toHaveBeenCalledTimes(1);
    const systems = started.mock.calls[0]![0].systems;
    expect(systems).toHaveLength(1);
    expect(systems[0]!.connector.system).toBe("bravo");
  } finally {
    stdout.mockRestore();
    process.exitCode = exitCode;
    for (const signal of ["SIGTERM", "SIGINT"] as const)
      for (const listener of process.listeners(signal))
        if (!listeners[signal].includes(listener)) process.off(signal, listener);
  }

  expect((await checkWith(check, bravoPath)).code).toBe(0);
});
