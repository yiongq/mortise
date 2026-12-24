import { execFileSync } from "node:child_process";
import { generateKeyPairSync, randomBytes, randomUUID } from "node:crypto";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";
import { loadRequestConfig, type LoadedRequestConfig } from "../../packages/server/src/config.js";
import { actorUserId } from "../../packages/server/src/identity.js";

// 复用实际启动模板，无须 Docker 或打开登录端口。只替换 Casdoor 生成的客户端和公钥。
async function fixture() {
  const demo = new URL("../../packages/server/demo/", import.meta.url);
  const output = execFileSync(process.execPath, [fileURLToPath(new URL("setup.mjs", demo))], {
    encoding: "utf8",
  });
  const baseDirectory = /^Demo files: (.+)\n$/.exec(output)?.[1];
  if (!baseDirectory) throw new Error("demo setup failed");
  const file = (name: string) => join(baseDirectory, name);
  try {
    const oauth = readFileSync(new URL("casdoor/oauth.template.json", demo), "utf8")
      .replaceAll(/{{clientId:[^}]+}}/g, () => randomBytes(10).toString("hex"))
      .replaceAll(/{{kid:([^}]+)}}/g, "cert-$1");
    const keys = ["cert-demo-org", "cert-demo-org-b"].map((kid) => ({
      ...generateKeyPairSync("ec", { namedCurve: "prime256v1" }).publicKey.export({
        format: "jwk",
      }),
      kid,
    }));
    writeFileSync(file("oauth-config.json"), oauth, { mode: 0o600 });
    writeFileSync(file("oauth-jwks.json"), JSON.stringify({ keys }), { mode: 0o600 });
    const { writeServeConfig } = await import(new URL("oauth-demo.mjs", demo).href);
    writeServeConfig(baseDirectory);
    const config = loadRequestConfig(readFileSync(file("serve-config.json")), {
      baseDirectory,
      registeredTools: ["demo_read", "demo_write"],
      systems: ["demo"],
    });
    const env: NodeJS.ProcessEnv = Object.fromEntries(
      readFileSync(file("serve.env"), "utf8")
        .trimEnd()
        .split("\n")
        .map((line) => line.split("=")),
    );
    env.INTERACTIVE_REVIEWER_SUB = randomUUID();
    return { env, config };
  } finally {
    rmSync(baseDirectory, { recursive: true, force: true });
  }
}

test("interactive-demo 验收 10: 普通入口不启用且错误配置拒绝启动", async () => {
  const entry = "../../packages/server/src/cli/interactive-serve.js";
  const { interactiveReviewer } = await import(entry);
  const { env, config } = await fixture();
  const oauth = config.oauth!;
  const web = oauth.web!;
  expect(interactiveReviewer(env, config)).toBe(
    actorUserId(oauth.issuer, env.INTERACTIVE_REVIEWER_SUB!),
  );
  for (const change of [
    { INTERACTIVE_REVIEWER_SUB: undefined },
    { INTERACTIVE_REVIEWER_SUB: "mgr-a" },
    { SERVER_DEMO_ENABLED: "false" },
    { SYSTEMS_CONFIG_FILE: "/run/demo/extra.json" },
    { SERVER_CONFIG_FILE: "/run/demo/other.json" },
    { SERVER_HOST: "127.0.0.1" },
    { SERVER_PORT: "18080" },
    { OTLP_ENDPOINT: "https://telemetry.example" },
    { DATABASE_URL: env.DATABASE_URL!.replace("@db:", "@other:") },
    { DATABASE_URL: env.DATABASE_URL!.replace(":5432/", ":5433/") },
    { DATABASE_URL: env.DATABASE_URL!.replace("/mortise_demo", "/other") },
    { DATABASE_URL: env.DATABASE_URL! + "?host=other" },
  ]) {
    expect(
      () => interactiveReviewer({ ...env, ...change }, config),
      Object.keys(change)[0],
    ).toThrow();
  }
  const changes: Partial<LoadedRequestConfig>[] = [
    { allowedHosts: [...config.allowedHosts, "other.example"] },
    { allowedOrigins: ["https://other.example"] },
    { approvalBaseUrl: "http://127.0.0.1:18082/approvals" },
    { web: { ...config.web!, origin: "http://127.0.0.1:18082" } },
    { oauth: undefined },
    { oauth: { ...oauth, resource: "http://127.0.0.1:18082/mcp" } },
    { oauth: { ...oauth, issuer: "http://127.0.0.1:18082" } },
    {
      oauth: {
        ...oauth,
        web: { ...web, authorizationEndpoint: web.authorizationEndpoint.replace("18081", "18082") },
      },
    },
    {
      oauth: {
        ...oauth,
        web: { ...web, tokenEndpoint: web.tokenEndpoint.replace("casdoor:", "other:") },
      },
    },
    {
      oauth: {
        ...oauth,
        web: { ...web, tokenEndpoint: web.tokenEndpoint.replace("8000", "8001") },
      },
    },
  ];
  for (const change of changes)
    expect(
      () => interactiveReviewer(env, { ...config, ...change }),
      Object.keys(change)[0],
    ).toThrow();
});

test("interactive-demo 验收 10 复现: 初始化库的管理员和所有者地址分别限定本轮主机与端口", async () => {
  const demo = new URL("../../packages/server/demo/", import.meta.url);
  const { setupDemo } = await import(new URL("setup.mjs", demo).href);
  const { checkInteractiveConfig } = await import(new URL("interactive-launch.mjs", demo).href);
  const directory = setupDemo();
  try {
    const file = join(directory, "bootstrap.env");
    const original = readFileSync(file, "utf8");
    expect(() => checkInteractiveConfig(directory)).not.toThrow();
    for (const key of ["ADMIN_DATABASE_URL", "OWNER_DATABASE_URL"]) {
      for (const address of ["db:5433", "other:5432"]) {
        const changed = original
          .split("\n")
          .map((line) =>
            line.startsWith(key + "=") ? line.replace("@db:5432/", "@" + address + "/") : line,
          )
          .join("\n");
        expect(changed !== original, key).toBe(true);
        writeFileSync(file, changed);
        expect.soft(() => checkInteractiveConfig(directory), key + " " + address).toThrow();
      }
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("interactive-demo 验收 2、10 复现: 只有演示主管登录页提供中文指引和深浅色标识", async () => {
  const demo = new URL("../../packages/server/demo/", import.meta.url);
  const { setupDemo } = await import(new URL("setup.mjs", demo).href);
  const directory = setupDemo();
  try {
    writeFileSync(join(directory, "interactive"), "");
    execFileSync(process.execPath, [
      fileURLToPath(new URL("casdoor.mjs", demo)),
      "setup",
      directory,
    ]);
    const { applications } = JSON.parse(
      readFileSync(join(directory, "casdoor-conf/init_data.json"), "utf8"),
    );
    const reviewer = applications.find((app: { name: string }) => app.name === "mortise-web-a");
    expect(typeof reviewer.logoDark).toBe("string");
    expect(reviewer.logoDark).not.toBe(reviewer.logo);
    // Casdoor v4.30 的 application.logo 和 logo_dark 均为 varchar(200)。
    for (const image of [reviewer.logo, reviewer.logoDark])
      expect(image.length).toBeLessThanOrEqual(200);
    expect(JSON.stringify(reviewer.signinItems)).toContain("reviewer-password");
    for (const app of applications) {
      if (app !== reviewer) expect(JSON.stringify(app).includes("reviewer-password")).toBe(false);
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
