import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { runSystemsCheck } from "../../packages/server/src/cli/systems-check.js";
import { actorUserId } from "../../packages/server/src/identity.js";
import { createRuntimeSystems, loadSystemsConfig } from "../../packages/server/src/systems.js";

type Json = Record<string, unknown>;
const MARK = "VALUE-MARK-7f3a";
const KEY = "k".repeat(32);
const ENV = {
  FEISHU_APP_SECRET: "s",
  FEISHU_APPROVAL_CALLBACK_TOKEN: KEY,
  FEISHU_APPROVAL_CALLBACK_KEY: KEY,
  FEISHU_APPROVAL_CONTEXT_KEY: KEY,
};
const demo = {
  connector: "demo",
  rbac: {
    roles: {
      requester: { tools: ["demo_read", "demo_write"], approval: ["demo_write"] },
      reviewer: { tools: [], approver: true },
    },
  },
};
const approver = (over: Json = {}): Json => ({
  tenant: "acme",
  feishuUserId: "fu_1",
  issuer: "https://idp.example",
  sub: "u-1",
  roles: { demo: "reviewer" },
  ...over,
});
const block = (over: Json = {}): Json => ({
  appId: "cli_ab9825286fb89c1b",
  approvalCode: "CODE-1",
  approvers: [approver()],
  ...over,
});
const file = (feishuApproval: unknown): string =>
  JSON.stringify({ systems: [demo], feishuApproval });

function messageOf(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error("expected a throw");
}

let dir: string;
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "mortise-feishu-approval-config-"));
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("feishu-approval 验收 14: 配置写错时拒绝且不带值", () => {
  const cases: [string, unknown, string][] = [
    ["多了未知键", block({ extra: MARK }), "feishuApproval: unknown_key extra"],
    ["appId 格式不对", block({ appId: `x${MARK}` }), "feishuApproval.appId: invalid_shape"],
    ["名单为空", block({ approvers: [] }), "feishuApproval.approvers: invalid_shape"],
    [
      "名单超过 200 条",
      block({
        approvers: Array.from({ length: 201 }, (_, i) =>
          approver({ feishuUserId: `f${i}`, sub: `s${i}` }),
        ),
      }),
      "feishuApproval.approvers: too_many_approvers",
    ],
    [
      "tenant 超过 48 字节",
      block({ approvers: [approver({ tenant: "租".repeat(16) + MARK })] }),
      "feishuApproval.approvers.0.tenant: too_long",
    ],
    [
      "feishuUserId 重复",
      block({
        approvers: [approver({ feishuUserId: MARK }), approver({ feishuUserId: MARK, sub: "u-2" })],
      }),
      "feishuApproval.approvers.1.feishuUserId: duplicate_feishu_user",
    ],
    [
      "同一身份重复",
      block({
        approvers: [approver({ sub: MARK }), approver({ feishuUserId: "fu_2", sub: MARK })],
      }),
      "feishuApproval.approvers.1: duplicate_identity",
    ],
    [
      "roles 里的系统不存在",
      block({ approvers: [approver({ roles: { nosuch: MARK } })] }),
      "feishuApproval.approvers.0.roles.nosuch: unknown_system",
    ],
    [
      "角色不在那个系统的权限表里",
      block({ approvers: [approver({ roles: { demo: MARK } })] }),
      "feishuApproval.approvers.0.roles.demo: unknown_role",
    ],
    [
      "pageOnly 的系统不存在",
      block({ pageOnly: [{ system: "nosuch", tool: "demo_write" }] }),
      "feishuApproval.pageOnly.0.system: unknown_system",
    ],
    [
      "pageOnly 重复",
      block({
        pageOnly: [
          { system: "demo", tool: "demo_write" },
          { system: "demo", tool: "demo_write" },
        ],
      }),
      "feishuApproval.pageOnly.1: duplicate_entry",
    ],
  ];
  test.each(cases)("%s", async (_, value, expected) => {
    const message = messageOf(() => loadSystemsConfig(file(value)));
    expect(message).toContain(expected);
    expect(message).not.toContain(MARK);
    const path = join(dir, `bad-${expected.replace(/\W/g, "")}.json`);
    await writeFile(path, file(value));
    let err = "";
    const code = await runSystemsCheck([path], { out: () => {}, err: (t) => void (err += t) });
    expect(code).toBe(1);
    expect(err).toContain(expected);
    expect(err).not.toContain(MARK);
  });

  test("名单正好 200 条可以", () => {
    const approvers = Array.from({ length: 200 }, (_, i) =>
      approver({ feishuUserId: `f${i}`, sub: `s${i}` }),
    );
    expect(loadSystemsConfig(file(block({ approvers }))).feishuApproval?.approvers).toHaveLength(
      200,
    );
  });

  test("写对时解析出名单和 pageOnly，身份同网页登录", () => {
    const systems = loadSystemsConfig(
      file(block({ pageOnly: [{ system: "demo", tool: "demo_write" }] })),
    );
    expect(systems.feishuApproval).toEqual({
      appId: "cli_ab9825286fb89c1b",
      approvalCode: "CODE-1",
      approvers: [
        {
          tenant: "acme",
          feishuUserId: "fu_1",
          issuer: "https://idp.example",
          sub: "u-1",
          roles: { demo: "reviewer" },
          principal: {
            tenantId: "acme",
            userId: actorUserId("https://idp.example", "u-1"),
            role: "",
            rolesBySystem: { demo: "reviewer" },
            via: "feishu",
          },
        },
      ],
      pageOnly: [{ system: "demo", tool: "demo_write" }],
    });
  });
});

describe("feishu-approval 验收 15: 缺密钥不启动、不配不变", () => {
  const start = (env: NodeJS.ProcessEnv, value: unknown = block()) =>
    messageOf(() => createRuntimeSystems({ demoEnabled: false, systemsConfig: file(value), env }));

  test.each([
    ["FEISHU_APP_SECRET", undefined, "missing_env FEISHU_APP_SECRET"],
    ["FEISHU_APP_SECRET", "", "missing_env FEISHU_APP_SECRET"],
    ["FEISHU_APPROVAL_CALLBACK_TOKEN", undefined, "missing_env FEISHU_APPROVAL_CALLBACK_TOKEN"],
    ["FEISHU_APPROVAL_CALLBACK_KEY", "", "missing_env FEISHU_APPROVAL_CALLBACK_KEY"],
    ["FEISHU_APPROVAL_CONTEXT_KEY", undefined, "missing_env FEISHU_APPROVAL_CONTEXT_KEY"],
    ["FEISHU_APPROVAL_CALLBACK_TOKEN", "字".repeat(31), "too_short FEISHU_APPROVAL_CALLBACK_TOKEN"],
    ["FEISHU_APPROVAL_CONTEXT_KEY", "x".repeat(31), "too_short FEISHU_APPROVAL_CONTEXT_KEY"],
    // 16 characters that are 32 UTF-16 code units: counted as 16.
    ["FEISHU_APPROVAL_CALLBACK_KEY", "🔑".repeat(16), "too_short FEISHU_APPROVAL_CALLBACK_KEY"],
  ])("%s=%s", (name, value, expected) => {
    const env: NodeJS.ProcessEnv = { ...ENV };
    if (value === undefined) delete env[name];
    else env[name] = value;
    const message = start(env);
    expect(message).toContain(expected);
    expect(message.split(";")).toHaveLength(1);
    for (const v of Object.values(ENV)) if (v.length > 1) expect(message).not.toContain(v);
  });

  test("只说第一个不合格的", () => {
    const message = start({ FEISHU_APP_SECRET: "s", FEISHU_APPROVAL_CALLBACK_TOKEN: "short" });
    expect(message).toContain("too_short FEISHU_APPROVAL_CALLBACK_TOKEN");
    expect(message).not.toContain("FEISHU_APPROVAL_CALLBACK_KEY");
  });

  test("长度按字符数：32 个汉字够长", () => {
    const wide = "字".repeat(32);
    const systems = createRuntimeSystems({
      demoEnabled: false,
      systemsConfig: file(block()),
      env: { ...ENV, FEISHU_APPROVAL_CONTEXT_KEY: wide },
    });
    expect(systems.feishuApproval?.approvers).toHaveLength(1);
  });

  test("没有 approvalCode 不启动，systems-check 照过", async () => {
    const value = block();
    delete value.approvalCode;
    expect(start(ENV, value)).toContain("feishuApproval.approvalCode: missing");
    const path = join(dir, "no-code.json");
    await writeFile(path, file(value));
    expect(await runSystemsCheck([path], { out: () => {}, err: () => {} })).toBe(0);
  });

  test("不配时没有 feishuApproval，也不要求这些环境变量", () => {
    const systems = createRuntimeSystems({
      demoEnabled: false,
      systemsConfig: JSON.stringify({ systems: [demo] }),
      env: {},
    });
    expect(systems).toHaveLength(1);
    expect(systems.feishuApproval).toBeUndefined();
    expect(Object.keys(systems)).toEqual(["0"]);
  });
});
