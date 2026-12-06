import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, test } from "vitest";
import { runFeishuApprovalSetup } from "../../packages/server/src/cli/feishu-approval-setup.js";
import { createHttpApp } from "../../packages/server/src/http.js";
import { approvalOk, createFakeFeishu, failure, SECRET } from "../support/fake-feishu.js";

const TOKEN = "MARK-callback-token-0123456789abcdef0123";
const KEY = "MARK-callback-key-0123456789abcdef012345";
const ENV3 = {
  FEISHU_APP_SECRET: SECRET,
  FEISHU_APPROVAL_CALLBACK_TOKEN: TOKEN,
  FEISHU_APPROVAL_CALLBACK_KEY: KEY,
};
const serverConfig = {
  integrations: [],
  issuers: [],
  allowedHosts: ["mortise.example"],
  allowedOrigins: [],
  approvalBaseUrl: "https://mortise.example/approvals",
};
const demo = {
  connector: "demo",
  rbac: {
    roles: {
      requester: { tools: ["demo_write"], approval: ["demo_write"] },
      boss: { tools: [], approver: true },
    },
  },
};
const withApproval = {
  systems: [demo],
  feishuApproval: {
    appId: "cli_ab9825286fb89c1b",
    approvers: [
      {
        tenant: "acme",
        feishuUserId: "fu_1",
        issuer: "https://idp.example",
        sub: "u",
        roles: { demo: "boss" },
      },
    ],
  },
};

let dir: string;
let env: NodeJS.ProcessEnv;
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "mortise-feishu-setup-"));
  await writeFile(join(dir, "server.json"), JSON.stringify(serverConfig));
  await writeFile(join(dir, "systems.json"), JSON.stringify(withApproval));
  await writeFile(join(dir, "plain.json"), JSON.stringify({ systems: [demo] }));
  env = {
    INIT_CWD: dir,
    SERVER_CONFIG_FILE: "server.json",
    SYSTEMS_CONFIG_FILE: "systems.json",
    ...ENV3,
  };
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});
function io() {
  const out: string[] = [];
  const err: string[] = [];
  return {
    out,
    err,
    io: { out: (t: string) => void out.push(t), err: (t: string) => void err.push(t) },
  };
}

test("feishu-approval 验收 16: 建审批定义的命令只打印编号", async () => {
  const fake = createFakeFeishu();
  fake.onApi(() => approvalOk({ approval_code: "CODE-123" }));
  const o = io();
  expect(await runFeishuApprovalSetup(env, o.io, fake.fetch)).toBe(0);
  expect(o.out.join("")).toBe("CODE-123\n");
  expect(o.err).toEqual([]);
  expect(fake.calls()).toHaveLength(1);
  const body = JSON.parse(fake.calls()[0]!.body);
  expect(fake.calls()[0]!.url).toBe(
    "https://open.feishu.cn/open-apis/approval/v4/external_approvals",
  );
  expect(body).toMatchObject({
    approval_code: "mortise_write_approval",
    viewers: [{ viewer_type: "NONE" }],
    external: { action_callback_url: "https://mortise.example/feishu/approval/callback" },
  });
});

test("feishu-approval 验收 16: 没有 feishuApproval 或缺环境变量时非零退出，不调飞书", async () => {
  for (const [over, expected] of [
    [{ SYSTEMS_CONFIG_FILE: "plain.json" }, "feishuApproval: missing"],
    [{ FEISHU_APPROVAL_CALLBACK_KEY: "" }, "missing_env FEISHU_APPROVAL_CALLBACK_KEY"],
    [{ FEISHU_APPROVAL_CALLBACK_TOKEN: "short" }, "too_short FEISHU_APPROVAL_CALLBACK_TOKEN"],
  ] as const) {
    const fake = createFakeFeishu();
    const o = io();
    expect(await runFeishuApprovalSetup({ ...env, ...over }, o.io, fake.fetch)).toBe(1);
    expect(o.out).toEqual([]);
    expect(o.err.join("")).toContain(expected);
    expect(fake.requests).toEqual([]);
  }
  const fake = createFakeFeishu();
  fake.onApi(() => failure(1390001, { status: 400 }));
  const o = io();
  expect(await runFeishuApprovalSetup(env, o.io, fake.fetch)).toBe(1);
  expect(o.err.join("")).toBe("feishu_rejected 1390001\n");
  for (const text of [...o.out, ...o.err])
    for (const v of [SECRET, TOKEN, KEY, "SENTINEL"]) expect(text).not.toContain(v);
});

test("feishu-approval 验收 15: 不配 feishuApproval 时回调地址是 404", async () => {
  const app = createHttpApp({
    config: { ...serverConfig, allowedHosts: ["mortise.example"] },
    connectors: [],
    governance: {
      allowedTools: () => [],
      invoke: async () => ({ kind: "error", message: "", traceId: "" }),
    },
    approvals: {
      getApproval: async () => null,
      listPending: async () => [],
      decide: async () => ({ kind: "refusal", reason: "not_found" }),
    },
  });
  const response = await app.request("https://mortise.example/feishu/approval/callback", {
    method: "POST",
    headers: { host: "mortise.example" },
    body: "{}",
  });
  expect(response.status).toBe(404);
});

test("feishu-approval 验收 15: 服务和后台进程缺签名密钥不启动，配齐后后台进程拿到四种同步", async () => {
  const { generateKeyPairSync } = await import("node:crypto");
  const { vi } = await import("vitest");
  const { startServe } = await import("../../packages/server/src/cli/serve.js");
  const { runWorker } = await import("../../packages/server/src/cli/worker.js");
  const auditKey = join(dir, "audit.pem");
  await writeFile(
    auditKey,
    generateKeyPairSync("ed25519").privateKey.export({ type: "pkcs8", format: "pem" }),
  );
  const coded = {
    ...withApproval,
    feishuApproval: { ...withApproval.feishuApproval, approvalCode: "CODE-123" },
  };
  await writeFile(join(dir, "coded.json"), JSON.stringify(coded));
  const full = { ...ENV3, FEISHU_APPROVAL_CONTEXT_KEY: "c".repeat(32) };
  const common = {
    AUDIT_SIGNING_KEY_FILE: auditKey,
    AUDIT_SIGNING_KEY_ID: "k",
    SYSTEMS_CONFIG_FILE: join(dir, "coded.json"),
  };
  const pool = vi.fn(() => {
    throw new Error("synthetic pool");
  });
  const serveEnv = {
    SERVER_CONFIG_FILE: join(dir, "server.json"),
    DATABASE_URL: "synthetic",
    ...common,
  };
  await expect(startServe({ ...serveEnv, ...ENV3 }, pool as never)).rejects.toThrow(
    "missing_env FEISHU_APPROVAL_CONTEXT_KEY",
  );
  expect(pool).not.toHaveBeenCalled();
  await expect(startServe({ ...serveEnv, ...full }, pool as never)).rejects.toThrow(
    "synthetic pool",
  );

  const workerFile = join(dir, "worker.json");
  await writeFile(
    workerFile,
    JSON.stringify({
      authorities: [{ name: "synthetic", url: "http://127.0.0.1:1/tsa" }],
      demoEnabled: false,
    }),
  );
  const workerEnv = {
    WORKER_CONFIG_FILE: workerFile,
    WORKER_DATABASE_URL: "postgresql://synthetic@127.0.0.1:1/synthetic",
    WORKER_HEALTH_FILE: join(dir, "worker-health.json"),
    ...common,
  };
  const exitCode = process.exitCode;
  const listeners = { SIGTERM: process.listeners("SIGTERM"), SIGINT: process.listeners("SIGINT") };
  const stdout = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
  const run = async (env: NodeJS.ProcessEnv) => {
    const startRuntime = vi.fn(async (_o: { operations?: Record<string, unknown> }) => ({
      stop: async () => true,
    }));
    await runWorker(env, undefined, [], startRuntime as never);
    return startRuntime;
  };
  try {
    expect(await run({ ...workerEnv, ...ENV3 })).not.toHaveBeenCalled();
    const started = await run({ ...workerEnv, ...full });
    expect(Object.keys(started.mock.calls[0]![0].operations!).sort()).toEqual([
      "approval_sync.expire",
      "approval_sync.notify",
      "approval_sync.open",
      "approval_sync.result",
    ]);
  } finally {
    stdout.mockRestore();
    process.exitCode = exitCode;
    for (const signal of ["SIGTERM", "SIGINT"] as const)
      for (const listener of process.listeners(signal))
        if (!listeners[signal].includes(listener)) process.off(signal, listener);
  }
});
