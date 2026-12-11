import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, rm, stat, symlink, writeFile, access } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, expect, test } from "vitest";
import { loadRequestConfig } from "../../packages/server/src/config.js";
import { authenticateRequest } from "../../packages/server/src/principal.js";
import { ROLE_CLAIM, TENANT_CLAIM } from "../../packages/server/src/token.js";

const root = fileURLToPath(new URL("../../", import.meta.url));
const server = join(root, "packages/server");
let dir: string;
const paths = () => ({
  key: join(dir, "private.pem"),
  jwks: join(dir, "public.json"),
  output: join(dir, "actor.jwt"),
  config: join(dir, "request.json"),
  claims: join(dir, "claims.json"),
  credential: join(dir, "credential.json"),
});
function cli(command: string, args: string[], documented = false) {
  return spawnSync(
    documented ? "pnpm" : process.execPath,
    documented
      ? ["--silent", "--filter", "@mortise/server", "run", command, "--", ...args]
      : ["--import", "tsx", `src/cli/${command}.ts`, "--", ...args],
    {
      cwd: documented ? root : server,
      encoding: "utf8",
      timeout: 15000,
      env: { ...process.env, INIT_CWD: root },
    },
  );
}
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "mortise-server-cli-"));
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

test("02 验收 16: 文档命令keygen和generate-credential生成仓库外0600文件且不输出秘密", async () => {
  const p = paths();
  const keygen = cli(
    "keygen",
    ["--private-key", relative(root, p.key), "--jwks", relative(root, p.jwks), "--kid", "cli-kid"],
    true,
  );
  expect(keygen.status, keygen.stderr).toBe(0);
  const credential = cli("generate-credential", ["--output", p.credential], true);
  expect(credential.status, credential.stderr).toBe(0);
  for (const path of [p.key, p.jwks, p.credential])
    expect((await stat(path)).mode & 0o777).toBe(0o600);
  const generated = JSON.parse(await readFile(p.credential, "utf8"));
  expect(Buffer.from(generated.credential, "base64url").length).toBeGreaterThanOrEqual(32);
  expect(createHash("sha256").update(generated.credential).digest("hex")).toBe(
    generated.credentialSha256,
  );
  expect((keygen.stdout + keygen.stderr).includes(await readFile(p.key, "utf8"))).toBe(false);
  expect((credential.stdout + credential.stderr).includes(generated.credential)).toBe(false);
});

test("02 验收 16: 文档mint-token默认900秒并通过同一配置绑定与验签", async () => {
  const p = paths();
  const credential = JSON.parse(await readFile(p.credential, "utf8"));
  const raw = {
    integrations: [
      {
        id: "cli",
        credentialSha256: credential.credentialSha256,
        tenantIds: ["synthetic-tenant"],
        tools: ["read"],
        issuers: ["cli-issuer"],
      },
    ],
    issuers: [{ issuer: "cli-issuer", audience: "mortise", jwksFile: "public.json" }],
    allowedHosts: ["127.0.0.1:8000"],
    allowedOrigins: [],
    approvalBaseUrl: "http://127.0.0.1:8000/approve",
  };
  await writeFile(p.config, JSON.stringify(raw));
  await writeFile(
    p.claims,
    JSON.stringify({
      iss: "cli-issuer",
      aud: "mortise",
      sub: "synthetic-user",
      client_id: "cli",
      [TENANT_CLAIM]: "synthetic-tenant",
      [ROLE_CLAIM]: "member",
    }),
  );
  const result = cli(
    "mint-token",
    [
      "--config",
      relative(root, p.config),
      "--private-key",
      relative(root, p.key),
      "--kid",
      "cli-kid",
      "--claims",
      relative(root, p.claims),
      "--output",
      relative(root, p.output),
    ],
    true,
  );
  expect(result.status, result.stderr).toBe(0);
  expect((await stat(p.output)).mode & 0o777).toBe(0o600);
  const token = (await readFile(p.output, "utf8")).trim();
  expect((result.stdout + result.stderr).includes(token)).toBe(false);
  const payload = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString());
  expect(payload.exp - payload.iat).toBe(900);
  expect(typeof payload.jti).toBe("string");
  const loaded = loadRequestConfig(JSON.stringify(raw), {
    registeredTools: ["read"],
    systems: ["synthetic"],
    baseDirectory: dir,
  });
  expect(
    authenticateRequest(loaded, {
      authorization: `Bearer ${credential.credential}`,
      actorToken: token,
    }).principal.tenantId,
  ).toBe("synthetic-tenant");
});

test("02 验收 16: keygen两目标均不覆盖，失败清理本次私钥", async () => {
  const p = paths();
  const before = await readFile(p.key, "utf8");
  const first = cli("keygen", [
    "--private-key",
    p.key,
    "--jwks",
    join(dir, "must-not-exist.json"),
    "--kid",
    "next",
  ]);
  expect(first.status).toBe(1);
  expect((await readFile(p.key, "utf8")) === before).toBe(true);
  const newPrivate = join(dir, "new-private.pem");
  const second = cli("keygen", ["--private-key", newPrivate, "--jwks", p.jwks, "--kid", "next"]);
  expect(second.status).toBe(1);
  await expect(access(newPrivate)).rejects.toThrow();
  const again = cli("mint-token", [
    "--config",
    p.config,
    "--private-key",
    p.key,
    "--kid",
    "cli-kid",
    "--claims",
    p.claims,
    "--output",
    p.output,
  ]);
  expect(again.status).toBe(1);
  expect((first.stdout + first.stderr + second.stdout + second.stderr).includes(before)).toBe(
    false,
  );
});

test("02 验收 16: 仓库内私钥及经软链祖先进入仓库的路径都拒绝", async () => {
  const repo = join(dir, "fake-repository");
  await mkdir(join(repo, ".git"), { recursive: true });
  await symlink(repo, join(dir, "repository-link"));
  for (const path of [join(repo, "secret.pem"), join(dir, "repository-link", "secret.pem")]) {
    expect(
      cli("keygen", ["--private-key", path, "--jwks", join(dir, "not-created.json"), "--kid", "x"])
        .status,
    ).toBe(1);
    await expect(access(path)).rejects.toThrow();
  }
});

test("02 验收 2、16: 超时长、显式非法声明和错集成绑定不签发且错误无输入", async () => {
  const p = paths();
  const base = JSON.parse(await readFile(p.claims, "utf8"));
  const args = [
    "--config",
    p.config,
    "--private-key",
    p.key,
    "--kid",
    "cli-kid",
    "--claims",
    p.claims,
    "--output",
    join(dir, "invalid.jwt"),
  ];
  expect(cli("mint-token", [...args, "--ttl", "3601"]).status).toBe(1);
  for (const override of [
    { iat: null },
    { exp: 0 },
    { jti: "" },
    { aud: "synthetic-private-other-audience" },
    { client_id: "other" },
    { [TENANT_CLAIM]: "other" },
  ]) {
    await writeFile(p.claims, JSON.stringify({ ...base, ...override }));
    const result = cli("mint-token", args);
    expect(result.status).toBe(1);
    expect((result.stdout + result.stderr).includes("synthetic-private-other-audience")).toBe(
      false,
    );
    await expect(access(join(dir, "invalid.jwt"))).rejects.toThrow();
  }
  await writeFile(p.claims, JSON.stringify(base));
  expect(
    cli("generate-credential", ["--output", p.credential, "--output", join(dir, "duplicate")])
      .status,
  ).toBe(1);
});

test("02 验收 11、16: 正式静默pnpm失败出口不回显参数、kid或文件路径", () => {
  const p = paths();
  const marker = "synthetic-private-argument";
  const result = cli(
    "keygen",
    ["--private-key", join(dir, marker + ".pem"), "--jwks", p.jwks, "--kid", marker],
    true,
  );
  expect(result.status).toBe(1);
  expect(result.stdout).toBe("");
  expect(result.stderr).toBe(
    "keygen failed. Check arguments, configuration and output permissions.\n",
  );
  expect((result.stdout + result.stderr).includes(marker)).toBe(false);
  expect((result.stdout + result.stderr).includes(dir)).toBe(false);
});
