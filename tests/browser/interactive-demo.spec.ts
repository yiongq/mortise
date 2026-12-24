import { execFile } from "node:child_process";
import { existsSync, lstatSync, readFileSync, readdirSync, statSync, unlinkSync } from "node:fs";
import { join, resolve } from "node:path";
import { expect, test, type Page, type Locator } from "@playwright/test";
import { visitPublicPage } from "./helpers.js";

const oauth = "packages/server/demo/oauth-demo.mjs";
const origin = "http://127.0.0.1:18080";
const approvals = `${origin}/approvals`;
const samples = [
  { id: "WO-1001", value: "检查 3 号线真空泵", decision: "批准" },
  { id: "WO-1002", value: "更换 2 号线过滤器", decision: "拒绝" },
];

// 各入口共用两个端口。给首次构建、拉镜像及脚本自身的超时清理留足时间。
test.describe.configure({ timeout: 3_600_000 });

// 不把子进程的原始错误或输出交给报告器。
function command(bin: string, args: string[], shouldFail = false): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(bin, args, { maxBuffer: 32 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (shouldFail ? typeof error?.code !== "number" : !!error) {
        const stage =
          /^(?:Interactive|OAuth) demo failed at (setup|Docker project and ports 18080\/18081|Casdoor setup|build|Casdoor|serve config|install|serve)\.$/m.exec(
            stderr,
          )?.[1];
        reject(
          new Error(
            `${bin} ${args[0]} unexpected exit: ${error?.code ?? 0}${stage ? " at " + stage : ""}`,
          ),
        );
      } else resolve(`${stdout}\n${stderr}`);
    });
  });
}

async function start(interactive = true) {
  const output = interactive
    ? await command("pnpm", ["demo:web"])
    : await command(process.execPath, [oauth]);
  const directory = /^Demo files: (.+)$/m.exec(output)?.[1];
  if (!directory) throw new Error("缺失演示目录");
  try {
    return loadDemo(directory, output, interactive);
  } catch {
    await command(process.execPath, [oauth, "down", directory]);
    throw new Error("无法读取本轮演示资料");
  }
}

function loadDemo(directory: string, output: string, interactive: boolean) {
  const file = (name: string) => readFileSync(join(directory, name), "utf8");
  const project = /^COMPOSE_PROJECT_NAME=(mortisedemo[a-f0-9]{8})$/m.exec(file("compose.env"))?.[1];
  if (!project) throw new Error("缺失 Compose 项目名");
  const users: Record<string, string> = JSON.parse(file("casdoor-users.json"));
  const password = interactive ? file("reviewer-password").trimEnd() : users["demo-org/mgr-a"];
  if (!password || password !== users["demo-org/mgr-a"]) throw new Error("主管密码不符");
  const secrets = [...Object.values(users), file("casdoor-admin-password").trim()];
  const leaks = (text: string) => secrets.some((s) => text.includes(s));
  const sql = async (query: string) =>
    (
      await command("docker", [
        "exec",
        `${project}-db-1`,
        "psql",
        "-U",
        "postgres",
        "-d",
        "mortise_demo",
        "-Atc",
        query,
      ])
    ).trim();
  return { output, directory, project, password, file, leaks, sql, interactive };
}

type Demo = Awaited<ReturnType<typeof start>>;

async function resources() {
  const names = await Promise.all(
    [
      ["ps", "-a"],
      ["volume", "ls"],
      ["network", "ls"],
    ].map((args, i) => command("docker", [...args, "--format", i ? "{{.Name}}" : "{{.Names}}"])),
  );
  return names
    .join("\n")
    .split("\n")
    .filter((name) => name.startsWith("mortisedemo"))
    .sort();
}

async function down(demo: Demo) {
  await command(process.execPath, [oauth, "down", demo.directory]);
  expect(existsSync(demo.directory)).toBe(false);
  expect((await resources()).some((name) => name.startsWith(demo.project))).toBe(false);
}

async function checkLogs(demo: Demo) {
  for (const name of readdirSync(demo.directory, { recursive: true, encoding: "utf8" })) {
    if (/\.log(?:\.|$)/i.test(name)) expect(demo.leaks(demo.file(name)), "目录日志").toBe(false);
  }
  const containers = (
    await command("docker", [
      "ps",
      "-a",
      "-q",
      "--filter",
      `label=com.docker.compose.project=${demo.project}`,
    ])
  )
    .trim()
    .split("\n");
  expect(containers.length).toBeGreaterThanOrEqual(6);
  for (const id of containers)
    expect(demo.leaks(await command("docker", ["logs", id])), "容器日志").toBe(false);
}

async function login(page: Page, demo: Demo) {
  const checks: Promise<boolean>[] = [];
  page.on("request", (request) => checks.push(Promise.resolve(demo.leaks(request.url()))));
  page.on("response", (response) => {
    if (new URL(response.url()).origin !== origin) return;
    checks.push(Promise.resolve(demo.leaks(JSON.stringify(response.headers()))));
    if (response.status() < 300 || response.status() >= 400)
      checks.push(response.text().then(demo.leaks, () => true));
  });
  await visitPublicPage(page, { origin }, "/approvals");
  await page.getByRole("link", { name: "用公司账号登录 · demo-org", exact: true }).click();
  const form = page.locator("form").filter({ has: page.locator("input[type=password]") });
  const field = form.locator("input[type=password]");
  await expect(field).toBeVisible();
  expect(new URL(page.url()).origin).toBe("http://127.0.0.1:18081");
  if (demo.interactive) {
    await expect(page.getByRole("heading", { name: "登录审批台" })).toBeVisible();
    await expect(page.getByText("mgr-a", { exact: true })).toBeVisible();
    await expect(page.getByText("reviewer-password", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "登录", exact: true })).toBeVisible();
    await expect(page.getByLabel("用户名", { exact: true })).toBeVisible();
    await expect(page.getByLabel("密码", { exact: true })).toBeVisible();
  } else {
    await expect(page.getByText("reviewer-password", { exact: true })).toHaveCount(0);
  }
  // Keep both fields out of Playwright step titles, and notify Casdoor's controlled inputs.
  const enter = (target: Locator, text: string) =>
    target.evaluate((input, value) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    }, text);
  await enter(
    form.locator("input:not([type=password]):not([type=hidden]):not([type=checkbox])").first(),
    "mgr-a",
  );
  await enter(field, demo.password);
  await form.locator("button[type=submit]").click();
  await page.waitForURL(approvals);
  return async () =>
    expect((await Promise.all(checks)).some(Boolean), "链接和 Mortise 响应").toBe(false);
}

function links(page: Page) {
  return page.getByRole("region", { name: "本轮演示" }).getByRole("link");
}

async function pending(page: Page, demo: Demo) {
  await expect(links(page)).toHaveText([/WO-1001/, /WO-1002/]);
  await expect(page.getByText("2 张等你处理")).toBeVisible();
  for (const { id, value } of samples) {
    await links(page).filter({ hasText: id }).click();
    for (const text of [id, value])
      await expect(page.getByRole("cell", { name: text, exact: true })).toBeVisible();
    await expect(page.getByRole("region", { name: "写入结果" })).toContainText("等待审批，未写入");
    await expect(page.getByRole("region", { name: "审计摘要" }).locator("li")).toHaveText([
      /发起申请/,
    ]);
    for (const name of ["批准", "拒绝"])
      await expect(page.getByRole("button", { name, exact: true })).toBeEnabled();
    await page.getByRole("link", { name: "返回待审批列表" }).click();
  }
  expect(await demo.sql("SELECT count(*) FROM demo.records")).toBe("0");
}

async function review(page: Page, sample: (typeof samples)[number]) {
  const { id, value, decision } = sample;
  const result = page.getByRole("region", { name: "写入结果" });
  const audit = page.getByRole("region", { name: "审计摘要" }).locator("li");
  if (decision === "批准") {
    for (const text of ["已写入", id, value]) await expect(result).toContainText(text);
    await expect(audit).toHaveText([/发起申请/, /批准/, /写入成功/]);
  } else {
    await expect(result).toContainText("已拒绝，未写入");
    await expect(result).not.toContainText(value);
    await expect(audit).toHaveText([/发起申请/, /拒绝/]);
  }
  await expect(page.getByRole("button", { name: /^(批准|拒绝)$/ })).toHaveCount(0);
  await page.getByRole("link", { name: "返回待审批列表" }).click();
}

test.describe("首次启动、处理、清理和重开共用一轮环境", () => {
  test.describe.configure({ mode: "serial" });
  let demo: Demo;

  test.beforeAll(async () => {
    demo = await start();
  });
  test.afterAll(async () => {
    if (demo && existsSync(demo.directory)) await down(demo);
  });

  test("interactive-demo 验收 1: 从干净源码启动且不输出密码", async ({ page }) => {
    const { directory, output } = demo;
    const path = join(directory, "reviewer-password");
    expect(statSync(directory).mode & 0o777).toBe(0o700);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    const raw = demo.file("reviewer-password");
    expect(raw === demo.password || raw === `${demo.password}\n`).toBe(true);
    expect(demo.leaks(output), "启动输出").toBe(false);
    for (const hint of [approvals, "demo-org", "mgr-a", path, `node ${oauth} down ${directory}`])
      expect(output.includes(hint), hint).toBe(true);
    expect(/build.*Casdoor.*PostgreSQL.*Mortise/is.test(output)).toBe(true);
    const check = await login(page, demo);
    await check();
    await checkLogs(demo);
  });

  test("interactive-demo 验收 2: 主管登录看到两条待批", async ({ page }) => {
    const check = await login(page, demo);
    await pending(page, demo);
    for (const sample of samples) {
      await links(page).filter({ hasText: sample.id }).click();
      const detail = page.url();
      const response = page.waitForResponse(
        (r) => r.url() === `${detail}/decision` && r.request().method() === "POST",
      );
      await page.getByRole("button", { name: sample.decision, exact: true }).click();
      expect((await response).status()).toBe(303);
      await page.waitForURL(detail);
      await review(page, sample);
    }
    await expect(page.getByText("现在没有等你审批的单")).toBeVisible();
    expect(await demo.sql("SELECT id FROM demo.records")).toBe("WO-1001");
    await expect(links(page)).toHaveText([/WO-1001/, /WO-1002/]);
    for (const sample of samples) {
      await links(page).filter({ hasText: sample.id }).click();
      await review(page, sample);
    }
    await check();
    await checkLogs(demo);
  });

  test("interactive-demo 验收 11: 清理只涉及本轮且可重开", async ({ page }) => {
    const ids = "SELECT id FROM mortise.approvals ORDER BY id";
    const previous = (await demo.sql(ids)).split("\n");
    expect(previous).toHaveLength(2);
    const before = await resources();
    const conflict = await command("pnpm", ["demo:web"], true);
    const other = /^Demo files \(.*\): (.+)$/m.exec(conflict)?.[1];
    expect(!!other && other !== demo.directory && !existsSync(other)).toBe(true);
    expect(await resources()).toEqual(before);
    expect((await demo.sql(ids)).split("\n")).toEqual(previous);
    await down(demo);
    demo = await start();
    const current = (await demo.sql(ids)).split("\n");
    expect(current).toHaveLength(2);
    expect(current.some((id) => previous.includes(id))).toBe(false);
    const check = await login(page, demo);
    await pending(page, demo);
    await check();
  });

  test("interactive-demo 验收 15: 主管发起练习、批准、重试并回看四步时间线", async ({ page }) => {
    const check = await login(page, demo);
    const exercise = page.getByRole("region", { name: "交互演示台" });
    const start = exercise.getByRole("button", { name: "发起申请", exact: true });
    await start.click();
    const detail = page.url();
    expect(detail).toMatch(/\/approvals\/[a-f0-9-]{36}$/);
    const result = page.getByRole("region", { name: "写入结果" });
    const audit = page.getByRole("region", { name: "审计摘要" }).locator("li");
    const retry = page.getByRole("button", { name: "重试同一请求", exact: true });
    const rows = "SELECT id, value FROM demo.records";
    for (const text of ["WO-1003", "校准 1 号线温度传感器"])
      await expect(page.getByRole("cell", { name: text, exact: true })).toBeVisible();
    await expect(audit).toHaveText([/发起申请/]);
    await expect(retry).toHaveCount(0);
    await page.getByRole("button", { name: "批准", exact: true }).click();
    await expect(result).toContainText("已写入");
    await expect(result).toContainText(/\b1\s*行|行数\D*\b1\b/);
    await expect(audit).toHaveText([/发起申请/, /批准/, /写入成功/]);
    expect(await demo.sql(rows)).toBe("WO-1003|校准 1 号线温度传感器");
    await retry.click();
    const verify = async () => {
      expect(page.url()).toBe(detail);
      await expect(page.locator("body")).toContainText("replayed");
      await expect(result).toContainText(/\b1\s*行|行数\D*\b1\b/);
      await expect(audit).toHaveText([/发起申请/, /批准/, /写入成功/, /重试复用结果/]);
      await expect(retry).toHaveCount(0);
    };
    await verify();
    await page.reload();
    await verify();
    await page.getByRole("link", { name: "返回待审批列表" }).click();
    await expect(links(page)).toHaveText([/WO-1001/, /WO-1002/]);
    await expect(page.getByText("2 张等你处理")).toBeVisible();
    await expect(start).toHaveCount(0);
    await exercise.getByRole("link", { name: /WO-1003/ }).click();
    await verify();
    expect(await demo.sql(rows)).toBe("WO-1003|校准 1 号线温度传感器");
    expect(
      await demo.sql(
        "SELECT count(*) FROM mortise.audit_records WHERE event->>'decision'='REPLAYED'",
      ),
    ).toBe("1");
    await check();
    await checkLogs(demo);
  });
});

test("interactive-demo 验收 10: 旧 OAuth 演示和自动演示独立通过", async ({ page }) => {
  const old = await start(false);
  try {
    const check = await login(page, old);
    await expect(page.getByText("现在没有等你审批的单")).toBeVisible();
    await expect(page.getByRole("region", { name: "本轮演示" })).toHaveCount(0);
    await expect(page.getByText("交互演示台")).toHaveCount(0);
    await expect(page.locator('form[action="/approvals/demo/start"]')).toHaveCount(0);
    expect(await old.sql("SELECT count(*) FROM mortise.approvals")).toBe("0");
    await check();
  } finally {
    await down(old);
  }
  const before = reportFiles();
  for (const output of [
    await command(process.execPath, ["packages/server/demo/verify.mjs"]),
    await command("pnpm", ["demo"]),
  ]) {
    expect(/^Report:/m.test(output)).toBe(false);
    expect(output.includes("Synthetic image, MCP, audit and shutdown checks passed.")).toBe(true);
    expect(output.includes("Synthetic demo containers, volumes and local files removed.")).toBe(
      true,
    );
  }
  expect(reportFiles()).toEqual(before);
});

const reports = resolve("reports");
function reportFiles() {
  return existsSync(reports)
    ? readdirSync(reports)
        .filter((name) => name.endsWith(".html"))
        .sort()
    : [];
}

test("interactive-demo 验收 14: 离线打开本轮自动演示报告", async ({ page }) => {
  const before = reportFiles();
  const output = await command("pnpm", ["demo:report"]);
  const paths = [...output.matchAll(/^Report: (.+)$/gm)];
  expect(paths).toHaveLength(1);
  const path = paths[0][1];
  const name = reportFiles().find((file) => !before.includes(file) && join(reports, file) === path);
  const id = name && /^(demo-\d+)\.html$/.exec(name)?.[1];
  if (!id || !lstatSync(path).isFile()) throw new Error("缺少本轮自动演示的 HTML 文件");
  try {
    const verified = /Verified the audit chain through record ([1-9]\d*)\./.exec(output)?.[1];
    if (!verified) throw new Error("缺少本轮验签终点");
    const cleanup = output.indexOf("Synthetic demo containers, volumes and local files removed.");
    expect(cleanup).toBeGreaterThanOrEqual(0);
    expect(paths[0].index).toBeGreaterThan(cleanup);
    const html = readFileSync(path, "utf8");
    expect(
      /<(?:script|form|iframe)\b|\son\w+=|synthetic-demo-secret|idempotency_key|trace_id/i.test(
        html,
      ),
    ).toBe(false);
    await page.context().setOffline(true);
    let requests = 0;
    page.on("request", () => requests++);
    await page.setContent(html);
    expect(requests).toBe(0);
    const text = await page.locator("body").innerText();
    expect(text).toContain("自动演示");
    expect(text).toContain(id);
    expect(text).toMatch(/首次[\s\S]*?\bok\b/);
    expect(text).toMatch(/(?:重试|重发|再次提交)[\s\S]*?\breplayed\b/);
    expect(text).toMatch(/\b1\s*行|行数\D*\b1\b/);
    expect(text).toMatch(new RegExp(`验签\\D*\\b${verified}\\b`));
  } finally {
    unlinkSync(path);
  }
});
