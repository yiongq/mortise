// 真的走一遍 startServe，只把最后建 HTTP 服务那一步换成记录参数：名字断在这里不会报错，只会悄悄变回原始名字。
import { generateKeyPairSync } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { startServe } from "../../packages/server/src/cli/serve.js";
import type { SystemLabels } from "../../packages/server/src/tool-labels.js";

const created = vi.hoisted(() =>
  vi.fn((_options: { labels?: SystemLabels }) => {
    throw new Error("captured");
  }),
);
vi.mock("../../packages/server/src/http.js", async (original) => ({
  ...(await original<object>()),
  createHttpServer: created,
}));

test("page-polish 验收 1、2: 正式服务把配置文件里的名字交给页面，没写就不带", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mortise-serve-labels-"));
  try {
    const path = (name: string) => join(dir, name);
    await writeFile(
      path("audit.pem"),
      generateKeyPairSync("ed25519").privateKey.export({ type: "pkcs8", format: "pem" }),
    );
    await writeFile(
      path("request.json"),
      JSON.stringify({
        integrations: [],
        issuers: [],
        allowedHosts: ["127.0.0.1:1"],
        allowedOrigins: [],
        approvalBaseUrl: "http://127.0.0.1:8000/approve",
      }),
    );
    const role = {
      active_role: "mortise_app",
      login_role: "mortise_app",
      superuser: false,
      bypass_rls: false,
    };
    const pool = { on: vi.fn(), end: vi.fn(async () => {}), query: async () => ({ rows: [role] }) };
    for (const labels of [[{ tool: "demo_read", name: "维修记录" }], undefined]) {
      const entry = {
        connector: "demo",
        rbac: { roles: { r: { tools: ["demo_read"] } } },
        ...(labels ? { labels } : {}),
      };
      await writeFile(path("systems.json"), JSON.stringify({ systems: [entry] }));
      created.mockClear();
      const env = {
        SERVER_CONFIG_FILE: path("request.json"),
        DATABASE_URL: "synthetic",
        AUDIT_SIGNING_KEY_FILE: path("audit.pem"),
        AUDIT_SIGNING_KEY_ID: "synthetic-key",
        SYSTEMS_CONFIG_FILE: path("systems.json"),
      };
      await expect(startServe(env, () => pool as never)).rejects.toThrow("captured");
      const options = created.mock.calls[0]![0];
      if (labels) expect(options.labels?.get("demo")).toMatchObject(labels);
      else expect(options).not.toHaveProperty("labels");
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
