import { execFileSync, spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, expect, test } from "vitest";
import { parse } from "yaml";

const root = resolve(".");
const tracked = (...paths: string[]) =>
  execFileSync("git", ["ls-files", "-z", "--", ...paths], { encoding: "utf8" })
    .split("\0")
    .filter(Boolean);

// 字段名和 PEM 标签按 cloudflared 源码写（credentials 包和 connection 包）；探针 P1 拿到真文件后再核一次。
// 拼起来写，免得这份测试自己被扫到。
const CREDENTIAL = new RegExp(`"?Tunnel${"Secret"}"?\\s*[:=]\\s*"?[A-Za-z0-9+/_-]{20,}`, "i");
const CERTIFICATE = new RegExp(`-----BEGIN (?:ARGO TUNNEL|CLOUDFLARE ORIGIN) ${"TOKEN"}-----`, "i");

test("deploy-tunnel 验收 6: 仓库里没有隧道凭证的密钥字段和 cert.pem 的令牌段", () => {
  // 先确认规则认得出真文件的样子。
  const secret = Buffer.alloc(32, 7).toString("base64");
  expect(JSON.stringify({ AccountTag: "a", [`Tunnel${"Secret"}`]: secret })).toMatch(CREDENTIAL);
  expect(`-----BEGIN ARGO TUNNEL ${"TOKEN"}-----`).toMatch(CERTIFICATE);
  const files = tracked();
  expect(files.length).toBeGreaterThan(300);
  const found = files.filter((file) => {
    if (/(?:^|\/)cert\.pem$/.test(file)) return true;
    // 子模块和已删未提交的路径读不出来，跳过的只有这两种。
    let text: string;
    try {
      text = readFileSync(file, "latin1");
    } catch (error) {
      if (["EISDIR", "ENOENT"].includes((error as NodeJS.ErrnoException).code ?? "")) return false;
      throw error;
    }
    return CREDENTIAL.test(text) || CERTIFICATE.test(text);
  });
  expect(found).toEqual([]);
});

/** 部署模板、运维手册和三份 spec 里许可出现的公开域名；写进来之前先确认不是 owner 的域名。 */
const PUBLIC = [
  "example.com",
  "cloudflare.com",
  "feishu.cn",
  "larksuite.com",
  "github.com",
  "githubusercontent.com",
  "casdoor.org",
  "casbin.org",
  "digicert.com",
  "sectigo.com",
  "freetsa.org",
  "docker.io",
  "ghcr.io",
  "modelcontextprotocol.io",
  "w3.org",
];
const DOCUMENTS = [
  "compose.deploy.yaml",
  "packages/server/deploy",
  "docs/ops/runbook.md",
  "docs/features/deploy-tunnel",
  "docs/features/feishu-login",
  "docs/features/mcp-consent",
];
// 认得出域名的两条：网址里的主机名一律算；光秃秃的 a.b 只有结尾是常见顶级域名才算，文件名、代码里的
// 点号不算。真域名不管结尾是什么，都还有提交钩子按 ${DEPLOY_DIR}/hosts 逐字拦。
const TLDS =
  "com|net|org|cn|io|dev|app|xyz|top|site|online|cloud|tech|ai|co|me|info|club|fun|vip|ink|pro|cc|tv|shop|store|link|work|space|live|life|world|wiki|icu|run|page|uk|us|jp|de|eu|hk|tw|sg";
function domains(text: string): string[] {
  const inUrls = [...text.matchAll(/https?:\/\/([a-z0-9.-]+\.[a-z0-9-]+)/gi)].map((m) => m[1]!);
  const bare = [
    ...text.matchAll(
      new RegExp(`(?<![\\w./@-])((?:[a-z0-9-]+\\.)+(?:${TLDS}))(?![\\w-]|\\.[a-z0-9])`, "gi"),
    ),
  ].map((m) => m[1]!);
  return [...new Set([...inUrls, ...bare].map((name) => name.toLowerCase().replace(/\.$/, "")))];
}
const isPublic = (name: string) =>
  /^[0-9.]+$/.test(name) || PUBLIC.some((known) => name === known || name.endsWith(`.${known}`));

test("deploy-tunnel 验收 6: 部署模板、运维手册和三份 spec 里的域名只有占位和公开地址", () => {
  expect(
    domains("打开 https://mortise.private-name.dev/mcp，或者 login.private-name.cn。"),
  ).toEqual(["mortise.private-name.dev", "login.private-name.cn"]);
  expect(domains("spec.md、setup.mjs、config.yml、<服务域名>、process.env")).toEqual([]);
  const files = tracked(...DOCUMENTS);
  for (const path of DOCUMENTS)
    expect(
      files.some((file) => file === path || file.startsWith(`${path}/`)),
      path,
    ).toBe(true);
  const unknown = files.flatMap((file) =>
    domains(readFileSync(file, "utf8"))
      .filter((name) => !isPublic(name))
      .map((name) => `${file}: ${name}`),
  );
  expect(unknown).toEqual([]);
});

const scratch: string[] = [];
afterEach(() => {
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** 一个装了同一条钩子命令的临时仓库：命令从 lefthook.yml 里读，只把相对路径换成绝对路径。 */
function repositoryWithHook(hosts?: string) {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), "mortise-hook-"));
  scratch.push(dir);
  const repo = join(dir, "repo");
  const deploy = join(dir, "deploy");
  mkdirSync(repo);
  mkdirSync(deploy);
  if (hosts !== undefined) writeFileSync(join(deploy, "hosts"), hosts);
  const hook = parse(readFileSync("lefthook.yml", "utf8")) as {
    "pre-commit": { jobs: { name: string; run: string }[] };
  };
  const run = hook["pre-commit"].jobs.find((job) => job.name === "hosts")!.run;
  // 在 git 钩子里跑这个测试时，外面的 GIT_DIR、GIT_INDEX_FILE 不能带进来。
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")),
  );
  const git = (...args: string[]) =>
    spawnSync(
      "git",
      [
        "-c",
        "user.name=test",
        "-c",
        "user.email=test@example.com",
        "-c",
        "commit.gpgsign=false",
        ...args,
      ],
      { cwd: repo, encoding: "utf8", env: { ...env, DEPLOY_DIR: deploy } },
    );
  expect(git("init", "-q").status).toBe(0);
  const command = run.replace("packages/", `${root}/packages/`);
  expect(command).not.toBe(run);
  writeFileSync(join(repo, ".git/hooks/pre-commit"), `#!/bin/sh\nexec ${command}\n`, {
    mode: 0o755,
  });
  const commit = (name: string, content: string | Buffer) => {
    writeFileSync(join(repo, name), content);
    expect(git("add", "-A").status).toBe(0);
    const result = git("commit", "-q", "-m", "x");
    return { status: result.status, output: result.stdout + result.stderr };
  };
  return { repo, deploy, git, commit };
}

test("deploy-tunnel 验收 6: 暂存的文件里有本机记着的真实域名，提交被拦下，不把域名打印出来", () => {
  const { repo, git, commit } = repositoryWithHook("app.private.test\nlogin.private.test\n");
  expect(commit("ok.txt", "app.example.com\n")).toEqual({ status: 0, output: "" });
  const cases: [string, string | Buffer][] = [
    ["a.md", "see https://app.private.test/mcp\n"],
    ["b.json", '{"h":"LOGIN.Private.test"}\n'],
    ["c.bin", Buffer.concat([Buffer.from([0, 1, 2]), Buffer.from("login.private.test")])],
    ["app.private.test.yml", "x: 1\n"],
    ["App.Private.test.txt", "x: 1\n"],
    ["中文 名.txt", "app.private.test\n"],
  ];
  for (const [name, content] of cases) {
    const blocked = commit(name, content);
    expect(blocked.status, name).not.toBe(0);
    expect(blocked.output.toLowerCase(), name).not.toContain("private.test");
    if (!name.toLowerCase().includes("private.test")) expect(blocked.output).toContain(name);
    expect(git("rm", "-q", "--cached", name).status).toBe(0);
    rmSync(join(repo, name));
  }
  // 符号链接指向的地方也是提交进去的内容。
  symlinkSync("../app.private.test/x", join(repo, "link"));
  git("add", "link");
  const link = git("commit", "-q", "-m", "x");
  expect(link.status).not.toBe(0);
  expect(git("rm", "-q", "--cached", "link").status).toBe(0);
  rmSync(join(repo, "link"));
  // 看的是暂存区：先暂存、再把工作区改干净，照样拦。
  writeFileSync(join(repo, "d.txt"), "app.private.test\n");
  git("add", "d.txt");
  writeFileSync(join(repo, "d.txt"), "clean\n");
  expect(git("commit", "-q", "-m", "x").status).not.toBe(0);
  // 反过来，只在工作区、没暂存的不拦。
  git("add", "d.txt");
  writeFileSync(join(repo, "d.txt"), "app.private.test\n");
  expect(git("commit", "-q", "-m", "x").status).toBe(0);
});

test("deploy-tunnel 验收 6: 没有 hosts 文件就跳过，有文件却读不了就拦", () => {
  const without = repositoryWithHook();
  expect(without.commit("a.txt", "app.private.test\n")).toEqual({ status: 0, output: "" });
  // 空行不能当成「什么都匹配」。
  expect(repositoryWithHook("\n\n").commit("a.txt", "hello\n").status).toBe(0);
  const broken = repositoryWithHook();
  mkdirSync(join(broken.deploy, "hosts"));
  expect(broken.commit("a.txt", "hello\n").status).not.toBe(0);
});
