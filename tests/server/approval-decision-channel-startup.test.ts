import { generateKeyPairSync } from "node:crypto";
import { chmodSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, expect, test, vi } from "vitest";
import { startServe } from "../../packages/server/src/cli/serve.js";
import { oauthFixture, ORG_B } from "./oauth-fixture.js";

// approval-decision-channel 接口第 7 节：pageOnly 的工具在没有公司账号登录的租户里也会起单时，
// serve 起不来。走 serve 真正的启动；注入的连库函数被调用，就说明检查放行了。
const fixture = oauthFixture();
const dir = fixture.dir;
writeFileSync(join(dir, "csrf.key"), Buffer.alloc(32, 5), { mode: 0o600 });
chmodSync(join(dir, "csrf.key"), 0o600);
writeFileSync(
  join(dir, "audit.pem"),
  generateKeyPairSync("ed25519").privateKey.export({ type: "pkcs8", format: "pem" }),
);
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const ENV = {
  FEISHU_APP_SECRET: "MARK-app-secret-5b1c",
  FEISHU_APPROVAL_CALLBACK_TOKEN: "MARK-callback-token-0123456789abcdef0123",
  FEISHU_APPROVAL_CALLBACK_KEY: "MARK-callback-key-0123456789abcdef012345",
  FEISHU_APPROVAL_CONTEXT_KEY: "MARK-context-key-0123456789abcdef0123456",
};
const feishuSettings = {
  appId: "cli_a1b2c3d4e5f6",
  tenantId: "t1",
  tables: [
    {
      name: "downtime",
      appToken: "bascnAAAA1111",
      tableId: "tblAAAA1111",
      fields: [{ name: "asset_id", column: "设备编号", type: "text", filterable: true }],
    },
  ],
};
type PageOnly = { system: string; tool: string }[];
function systemsFile(pageOnly: PageOnly) {
  return {
    systems: [
      {
        connector: "demo",
        rbac: {
          roles: {
            requester: { tools: ["demo_read", "demo_write"], approval: ["demo_write"] },
            reviewer: { tools: [], approver: true },
          },
        },
      },
      {
        connector: "feishu",
        settings: feishuSettings,
        rbac: { roles: { reader: { tools: ["feishu_downtime_search"] } } },
      },
    ],
    feishuApproval: {
      appId: "cli_ab9825286fb89c1b",
      approvalCode: "CODE-123",
      approvers: [
        {
          tenant: "tenant-a",
          feishuUserId: "fu_boss",
          issuer: "issuer-a",
          sub: "boss",
          roles: { demo: "reviewer" },
        },
      ],
      ...(pageOnly.length > 0 ? { pageOnly } : {}),
    },
  };
}
type Server = Record<string, unknown> & {
  integrations: { tools: string[] }[];
  oauth?: {
    tools: string[];
    organizations: Record<string, { webClientId?: string }>;
    web?: unknown;
  };
  web?: unknown;
};
/** The oauth fixture's two caller-token tenants and two Casdoor tenants, with company login on. */
function serverFile(integrationTools: string[], oauthTools: string[] | undefined): Server {
  const value = structuredClone(fixture.raw) as unknown as Server;
  for (const integration of value.integrations) integration.tools = integrationTools;
  if (oauthTools === undefined) delete value.oauth;
  else value.oauth!.tools = oauthTools;
  value.web = { origin: "http://127.0.0.1:18080", csrfKeyFile: "csrf.key" };
  value.allowedOrigins = ["http://127.0.0.1:18080"];
  // Only the systems serve loads here: demo and feishu.
  for (const org of Object.values(value.oauth?.organizations ?? {}))
    (org as { roles: unknown }).roles = [
      { casdoor: "approver", role: "reviewer" },
      { casdoor: "employee", role: "requester" },
    ];
  return value;
}

/** Starts serve; "reached" when the check let it through to connecting to the database. */
async function start(server: Server, pageOnly: PageOnly): Promise<string> {
  writeFileSync(join(dir, "server.json"), JSON.stringify(server));
  writeFileSync(join(dir, "systems.json"), JSON.stringify(systemsFile(pageOnly)));
  const createPool = vi.fn(() => {
    throw new Error("synthetic-reached-pool");
  });
  try {
    await startServe(
      {
        SERVER_CONFIG_FILE: join(dir, "server.json"),
        SYSTEMS_CONFIG_FILE: join(dir, "systems.json"),
        SERVER_PORT: "0",
        DATABASE_URL: "synthetic",
        AUDIT_SIGNING_KEY_FILE: join(dir, "audit.pem"),
        AUDIT_SIGNING_KEY_ID: "k",
        ...ENV,
      },
      createPool as never,
    );
    throw new Error("serve started");
  } catch (error) {
    const message = (error as Error).message;
    if (message === "synthetic-reached-pool") {
      expect(createPool).toHaveBeenCalledTimes(1);
      return "reached";
    }
    expect(createPool).not.toHaveBeenCalled();
    return message;
  }
}
const WRITE: PageOnly = [{ system: "demo", tool: "demo_write" }];
function expectRejected(message: string, ...positions: number[]) {
  expect(message.startsWith("configuration rejected: ")).toBe(true);
  expect(message).toBe(
    `configuration rejected: ${positions
      .map((at) => `feishuApproval.pageOnly.${at}: page_unreachable`)
      .join("; ")}`,
  );
  for (const value of ["tenant-a", "tenant-b", "tenant-casdoor", "integration-", "demo_"])
    expect(message).not.toContain(value);
}

test("approval-decision-channel 验收 16: pageOnly 碰上没有公司账号登录的租户时起不来", async () => {
  // A caller-token tenant can raise it.
  expectRejected(await start(serverFile(["demo_write"], ["demo_read"]), WRITE), 0);

  // Through OAuth, one organization has company login and the other does not.
  const halfway = serverFile(["demo_read"], ["demo_write"]);
  delete halfway.oauth!.organizations[ORG_B].webClientId;
  expectRejected(await start(halfway, WRITE), 0);

  // Every organization has a webClientId, but the approval web is off.
  const noWeb = serverFile(["demo_read"], ["demo_write"]);
  delete noWeb.web;
  delete noWeb.oauth!.web;
  expectRejected(await start(noWeb, WRITE), 0);

  // Every tenant that can raise it has company login.
  expect(await start(serverFile(["demo_read"], ["demo_write"]), WRITE)).toBe("reached");

  // Entries 0 and 2 fail, 1 does not: all failures at once, in file order.
  expectRejected(
    await start(serverFile(["demo_read", "demo_write"], ["demo_read"]), [
      { system: "demo", tool: "demo_write" },
      { system: "demo", tool: "demo_nobody" },
      { system: "demo", tool: "demo_read" },
    ]),
    0,
    2,
  );

  // Nobody can raise it.
  expect(await start(serverFile(["demo_read"], undefined), WRITE)).toBe("reached");

  // The entry's system is not the tool's: the entry never applies, so the check skips it.
  expect(
    await start(serverFile(["feishu_downtime_search"], undefined), [
      { system: "demo", tool: "feishu_downtime_search" },
    ]),
  ).toBe("reached");

  // No pageOnly, or no feishuApproval: no check.
  expect(await start(serverFile(["demo_write"], undefined), [])).toBe("reached");
  const withoutApproval = systemsFile([]) as Record<string, unknown>;
  delete withoutApproval.feishuApproval;
  writeFileSync(join(dir, "server.json"), JSON.stringify(serverFile(["demo_write"], undefined)));
  writeFileSync(join(dir, "systems.json"), JSON.stringify(withoutApproval));
  const createPool = vi.fn(() => {
    throw new Error("synthetic-reached-pool");
  });
  await expect(
    startServe(
      {
        SERVER_CONFIG_FILE: join(dir, "server.json"),
        SYSTEMS_CONFIG_FILE: join(dir, "systems.json"),
        SERVER_PORT: "0",
        DATABASE_URL: "synthetic",
        AUDIT_SIGNING_KEY_FILE: join(dir, "audit.pem"),
        AUDIT_SIGNING_KEY_ID: "k",
        FEISHU_APP_SECRET: ENV.FEISHU_APP_SECRET,
      },
      createPool as never,
    ),
  ).rejects.toThrow("synthetic-reached-pool");
  expect(createPool).toHaveBeenCalledTimes(1);
});
