/**
 * feishu-login 验收 8、9、11：按上线模板真起一个 Casdoor（compose.deploy.yaml 的 casdoor 和它的库），读回配置、
 * 试几条不该通的路。配置由 packages/server/deploy/setup.mjs 现生成，飞书应用是合成值：这里不连飞书，也不点飞书登录。
 * compose 项目名、端口和目录都是这个文件自己的，跑完删掉；演示的 Casdoor 由 test:oauth 起，互不相干。
 */
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, expect, test } from "vitest";
import { CasdoorSession } from "./casdoor-real.js";

const repository = fileURLToPath(new URL("../../", import.meta.url));
const SECRET = `synthetic${randomBytes(12).toString("hex")}`;
const project = `mortise-deploy-casdoor-test-${randomBytes(4).toString("hex")}`;
let scratch: string;
let dir: string;
let base: string;
let composeEnv: NodeJS.ProcessEnv;
let admin: CasdoorSession;

const compose = (...args: string[]) =>
  spawnSync(
    "docker",
    [
      "compose",
      "-p",
      project,
      "--env-file",
      join(dir, "compose.env"),
      "-f",
      "compose.deploy.yaml",
    ].concat(args),
    { cwd: repository, encoding: "utf8", env: composeEnv, timeout: 150_000 },
  );
const adminLogin = (session: CasdoorSession, password: string) =>
  session.request("POST", "/api/login", {
    json: {
      type: "login",
      application: "app-built-in",
      organization: "built-in",
      username: "admin",
      password,
      signinMethod: "Password",
    },
  });
const read = async (path: string, id: string) =>
  (await admin.request("GET", path, { query: { id } })).body.data as Record<string, any>;
const updateApp = async (app: Record<string, any>) =>
  expect(
    (
      await admin.request("POST", "/api/update-application", {
        query: { id: "admin/mortise-web" },
        json: app,
      })
    ).body.status,
  ).toBe("ok");
const adminPassword = () =>
  readFileSync(join(dir, "secrets/casdoor-admin-password"), "utf8").trim();

beforeAll(async () => {
  // 放在家目录下：colima 这类虚拟机只挂得到家目录，挂不到 macOS 的临时目录。
  const cache = join(homedir(), ".cache");
  mkdirSync(cache, { recursive: true });
  scratch = mkdtempSync(join(cache, "mortise-deploy-casdoor-test-"));
  dir = join(scratch, "deploy");
  const port = await new Promise<number>((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port: free } = probe.address() as { port: number };
      probe.close(() => resolve(free));
    });
  });
  base = `http://127.0.0.1:${port}`;
  // 环境变量盖过 --env-file，端口不和本机正式那套撞。
  composeEnv = { ...process.env, DEPLOY_DIR: dir, LOGIN_PORT: String(port) };
  const made = spawnSync(
    process.execPath,
    [
      "--import",
      "tsx",
      "packages/server/deploy/setup.mjs",
      "--local-login",
      "--service-host",
      "app.example.com",
      "--login-host",
      "login.example.com",
    ],
    {
      cwd: repository,
      encoding: "utf8",
      env: {
        ...composeEnv,
        FEISHU_LOGIN_APP_ID: "cli_synthetic0login",
        FEISHU_LOGIN_APP_SECRET: SECRET,
      },
    },
  );
  expect(made.status, made.stderr).toBe(0);
  const up = compose("up", "-d", "--wait", "casdoor");
  expect(up.status, up.stderr).toBe(0);
  admin = new CasdoorSession(base);
  expect((await adminLogin(admin, adminPassword())).body.status).toBe("ok");
}, 180_000);
afterAll(() => {
  if (!scratch) return;
  const down = composeEnv ? compose("down", "-v", "--remove-orphans") : undefined;
  // 删不掉时留着目录：compose 要靠里面的 compose.env 才能再删一次。
  expect(down?.status ?? 0, `${project}: ${down?.stderr}`).toBe(0);
  rmSync(scratch, { recursive: true, force: true });
}, 60_000);

test("feishu-login 验收 11: 内置管理员能用密码登录", async () => {
  const session = new CasdoorSession(base);
  expect((await adminLogin(session, "not-the-password")).body.status).toBe("error");
  expect((await adminLogin(session, adminPassword())).body.status).toBe("ok");
});

test("feishu-login 验收 9: 按上线模板起的 Casdoor 不开动态注册、设备码、密码登录，只许飞书注册，令牌只带 Owner、Roles", async () => {
  const organization = await read("/api/get-organization", "admin/company");
  expect(organization).toMatchObject({ name: "company", dcrPolicy: "disabled" });
  const app = await read("/api/get-application", "admin/mortise-web");
  expect(app).toMatchObject({
    organization: "company",
    enablePassword: false,
    enableSignUp: true,
    disableSelfSignup: true,
    grantTypes: ["authorization_code", "refresh_token"],
    redirectUris: ["https://app.example.com/login/oidc/callback"],
    tokenFormat: "JWT-Custom",
    tokenFields: ["Owner", "Roles"],
    refreshExpireInHours: 720,
  });
  // Casdoor 没有自己补上别的登录方式、登录项和注册项。
  expect(app.signinMethods.map((method: { name: string }) => method.name)).toEqual([
    "Verification code",
  ]);
  const visible = (items: { name: string; visible: boolean }[]) =>
    items.filter((item) => item.visible).map((item) => item.name);
  expect(visible(app.signinItems)).toEqual(["Logo", "Providers"]);
  expect(visible(app.signupItems)).toEqual([]);
  expect(
    app.providers.map((item: Record<string, any>) => [
      item.name,
      item.canSignUp,
      item.provider.category,
      item.provider.type,
    ]),
  ).toEqual([["feishu", true, "OAuth", "Lark"]]);
  // 这个组织只有这一个应用；另一个是 Casdoor 自己建的。
  const applications = await admin.request("GET", "/api/get-applications", {
    query: { owner: "admin" },
  });
  expect(applications.body.data.map((item: { name: string }) => item.name).sort()).toEqual([
    "app-built-in",
    "mortise-web",
  ]);

  // 读得到配置不等于拦得住，再各试一次。
  const users = async () =>
    (await admin.request("GET", "/api/get-users", { query: { owner: "company" } })).body.data
      .length as number;
  expect(await users()).toBe(0);
  const password = `Aa1${randomBytes(12).toString("hex")}`;
  const anonymous = new CasdoorSession(base);
  const signup = await anonymous.request("POST", "/api/signup", {
    json: {
      application: "mortise-web",
      organization: "company",
      username: "intruder",
      name: "intruder",
      password,
    },
  });
  expect(signup.body.status).toBe("error");
  expect(await users()).toBe(0);
  const registration = await anonymous.request("POST", "/api/oauth/register", {
    query: { organization: "company" },
    json: { client_name: "intruder", redirect_uris: ["http://127.0.0.1/callback"] },
  });
  expect(registration.status).toBeGreaterThanOrEqual(400);
  expect(registration.body.client_id).toBeUndefined();

  // 有密码的账号也不能拿密码登录；照手册「飞书登录坏了」打开以后才能，关回去又不能。
  const added = await admin.request("POST", "/api/add-user", {
    json: { owner: "company", name: "emp-a", password, signupApplication: "mortise-web" },
  });
  expect(added.body.status).toBe("ok");
  const passwordLogin = async () =>
    (
      await new CasdoorSession(base).request("POST", "/api/login", {
        json: {
          type: "login",
          application: "mortise-web",
          organization: "company",
          username: "emp-a",
          password,
          signinMethod: "Password",
        },
      })
    ).body.status;
  expect(await passwordLogin()).toBe("error");
  try {
    await updateApp({
      ...app,
      signinMethods: [{ name: "Password", displayName: "Password", rule: "All" }],
    });
    expect(await passwordLogin()).toBe("ok");
  } finally {
    await updateApp(app);
  }
  expect(await passwordLogin()).toBe("error");

  // 登录页用的接口谁都能调，不能带出飞书应用的密钥。
  for (const [path, query] of [
    ["/api/get-application", { id: "admin/mortise-web" }],
    [
      "/api/get-app-login",
      {
        type: "code",
        clientId: app.clientId as string,
        responseType: "code",
        redirectUri: "https://app.example.com/login/oidc/callback",
        scope: "openid",
        state: "synthetic",
      },
    ],
  ] as const) {
    const reply = await anonymous.request("GET", path, { query });
    expect(JSON.stringify(reply.body), path).toContain("cli_synthetic0login");
    expect(JSON.stringify(reply.body), path).not.toContain(SECRET);
  }
});

test("feishu-login 验收 8: 上线模板上设备码换不出审批页认的登录", async () => {
  // approval-decision-channel 探针 P4 的链子从设备码授权开始；这一步被拒，后面拿访问令牌去批准就无从谈起。
  const app = await read("/api/get-application", "admin/mortise-web");
  const start = async () => {
    const response = await fetch(new URL("/api/device-auth", base), {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: app.clientId, scope: "openid" }),
      redirect: "manual",
    });
    return {
      body: (await response.json()) as Record<string, unknown>,
      cookies: response.headers.getSetCookie(),
    };
  };
  const refused = await start();
  expect(refused.body.error).toBe("unauthorized_client");
  expect(refused.body.device_code).toBeUndefined();
  expect(refused.cookies).toEqual([]);
  // 对照：只多开这一种授权方式，同一个请求就拿得到设备码，说明拦住它的就是模板这一项。
  try {
    await updateApp({
      ...app,
      grantTypes: [...app.grantTypes, "urn:ietf:params:oauth:grant-type:device_code"],
    });
    expect((await start()).body.device_code).toBeTypeOf("string");
  } finally {
    await updateApp(app);
  }
  expect((await start()).body.error).toBe("unauthorized_client");
});
