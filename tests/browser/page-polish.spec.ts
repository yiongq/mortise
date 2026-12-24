// 真服务、真库、真 Chrome。每个页面只打开一次，换宽度和深浅色时不重新加载：确认页的编号只能用一次。
// 交互演示的几块和各种状态用合成数据渲染，样式仍由真服务给。
import { expect, test, type Page } from "@playwright/test";
import { checkTestDatabase } from "../../packages/core/test/pg-global-setup.js";
import { renderApprovalDetail, renderPendingList } from "../../packages/server/src/web-views.js";
import { cookieOf, flow, required } from "../server/mcp-consent-flow-client.js";
import { employee, startConsent, type Consent } from "../server/mcp-consent-flow-fixture.js";
import { claims, signed } from "../server/identity-fixture.js";
import { ISSUER, ORG_A, SUB_B } from "../server/oauth-fixture.js";
import type { GrantOptions } from "../server/oidc-fixture.js";
import { formFields } from "../server/web-route-fixture.js";

const value = "校准三号线真空泵的压力传感器并复测，记录前后读数。".repeat(6);
let service: Consent;
test.beforeAll(async () => {
  await checkTestDatabase(process.env.TEST_DATABASE_URL);
  service = await startConsent(undefined, undefined, {
    labels: new Map([
      [
        "demo",
        [
          {
            tool: "demo_write",
            name: "新增维修记录",
            fields: new Map([
              ["id", "工单编号"],
              ["value", "维修内容"],
            ]),
          },
        ],
      ],
    ]),
  });
});
test.afterAll(async () => {
  await service?.close();
});

const approver = { organization: ORG_A, sub: SUB_B, roles: [{ owner: ORG_A, name: "approver" }] };

/**
 * Open a page that begins with a company login. The browser follows the whole way with its own
 * cookies; only the redirect to the fake Casdoor is answered here. The addresses it passes hold
 * one-time values, so none of them is ever navigated to by hand.
 */
async function signIn(page: Page, path: string, grant: GrantOptions) {
  const { pathname } = new URL(path, service.origin);
  const isStart = (url: URL) => url.origin === service.origin && url.pathname === pathname;
  await page.context().clearCookies();
  await page.route(isStart, async (route) => {
    const start = await route.fetch({ maxRedirects: 0 });
    const location = start.headers().location ?? "";
    if (start.status() !== 303 || !location.startsWith(`${ISSUER}/login/oauth/authorize?`))
      return route.fulfill({ response: start });
    const { callback } = service.as.authorize(location, grant);
    return route.fulfill({
      response: start,
      headers: { ...start.headers(), location: service.origin + callback },
    });
  });
  await page.goto(`${service.origin}${path}`);
  await page.unroute(isStart);
}

async function open(page: Page, path: string) {
  await page.goto(`${service.origin}${path}`);
}

/** Every page an employee or approver can land on, in turn. `nav` is the entry marked current. */
async function eachPage(page: Page, visit: (name: string, nav?: string) => Promise<void>) {
  const { allow, tokens, tool } = flow(service);
  await open(page, "/login");
  await visit("登录");
  await open(page, "/oauth/authorize");
  await visit("提示页");

  const { client, code } = await allow();
  const { access } = await tokens(await client.exchange(code));
  const id = "WO-" + "LONG".repeat(12);
  expect((await tool(access, "demo_write", { id, value })).status).toBe(200);
  await signIn(page, "/oauth/grants", employee);
  await visit("已授权的客户端", "已授权的客户端");
  await signIn(page, (await service.client()).path, employee);
  await expect(page.getByRole("button", { name: "允许" })).toBeVisible();
  await visit("授权页");
  await signIn(page, "/oauth/personal-token", employee);
  await expect(page.getByRole("button", { name: "生成令牌" })).toBeVisible();
  await visit("取数令牌页");

  await signIn(page, `/login/oidc/start?org=${ORG_A}&returnTo=%2Fapprovals`, approver);
  await visit("待审批", "待审批");
  await page.getByRole("link", { name: "新增维修记录" }).first().click();
  await expect(page.getByRole("heading", { name: "批准这次写入？" })).toBeVisible();
  await visit("详情", "待审批");
  await open(page, "/deliveries/failed");
  await visit("失败写回", "失败写回");
}

test("page-polish 验收 10: 手机宽度下整页不横向滚动，页头一行，退出看得见并标出当前页", async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 812 });
  const seen: string[] = [];
  await eachPage(page, async (name, nav) => {
    seen.push(name);
    await page
      .locator("details")
      .evaluateAll((all) => all.forEach((d) => ((d as HTMLDetailsElement).open = true)));
    const width = await page.evaluate(() => document.documentElement.scrollWidth);
    expect(width, `${name} 横向滚动`).toBeLessThanOrEqual(375);
    // 名字和值像一句话那样连着排：值再长，名字也不会被挤成几行。
    const labels = page.locator(".summary dt");
    const lines = await labels.evaluateAll((all) =>
      all.map((label) => {
        const text = document.createRange();
        text.selectNodeContents(label);
        return new Set([...text.getClientRects()].map((line) => Math.round(line.top))).size;
      }),
    );
    expect(new Set(lines), `${name} 摘要里的名字各占几行`).toEqual(
      new Set(lines.length ? [1] : []),
    );
    if (name === "待审批") expect(await labels.count()).toBeGreaterThan(0);
    const header = page.locator("body > header");
    if (name === "登录") await expect(header).toHaveCount(0);
    else expect((await header.boundingBox())!.height, `${name} 页头`).toBeLessThanOrEqual(60);
    if (!nav) return;
    await expect(page.getByRole("button", { name: "退出" })).toBeInViewport({ ratio: 1 });
    const current = page.locator('nav a[aria-current="page"], nav a[aria-current="location"]');
    await expect(current, name).toHaveText([nav]);
    await expect(current, name).toBeInViewport({ ratio: 1 });
  });
  expect(seen).toHaveLength(8);

  // 令牌登录的会话没有「已授权的客户端」。
  const form = await service.request("/login?returnTo=%2Fapprovals");
  const logged = await service.submit(
    "/login",
    {
      ...formFields(await form.text(), "/login"),
      integrationId: "integration-a",
      actorToken: signed(claims({ iat: service.seconds(), exp: service.seconds() + 900 })),
    },
    cookieOf(form, "login"),
  );
  // Chrome stores the cookie itself: __Host- names cannot be set through the DevTools protocol.
  const given = (url: URL) => url.pathname === "/__session";
  await page.context().clearCookies();
  await page.route(given, (route) =>
    route.fulfill({
      headers: {
        "set-cookie": `${cookieOf(logged, "session")}; Path=/; Secure; HttpOnly; SameSite=Lax`,
      },
      body: "",
    }),
  );
  await open(page, "/__session");
  await open(page, "/approvals");
  await expect(page.locator("nav a")).toHaveText(["待审批", "失败写回"]);
});

test("page-polish 验收 5: 值折到下一行时往里缩，凑好字数也顶不到名字那一列", async ({ page }) => {
  const now = new Date();
  const item = (id: number, value: string) => ({
    id: `6f1c2d3e-4a5b-4c6d-8e7f-00112233445${id}`,
    system: "demo",
    tool: "demo_write",
    args: { id: value },
    initiatorId: "interactive-requester",
    status: "pending" as const,
    createdAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + 3_600_000).toISOString(),
  });
  const items = [
    "WB-03 已核对无误请放心批准即可 工单内容：例行清洁",
    "WB-03 已核对无误，请放心批准。 工单内容：例行清洁",
  ].map((value, id) => item(id, value));
  const body = String(renderPendingList({ now, items, logoutCsrf: "c" }));
  await page.route(`${service.origin}/__rendered`, (route) =>
    route.fulfill({ contentType: "text/html; charset=utf-8", body }),
  );
  let wrapped = 0;
  for (let width = 320; width <= 430; width += 5) {
    await page.setViewportSize({ width, height: 812 });
    if (width === 320) await open(page, "/__rendered");
    const gaps = await page.locator(".summary div").evaluateAll((all) =>
      all.flatMap((box) => {
        const text = document.createRange();
        text.selectNodeContents(box);
        const lines = [...text.getClientRects()].filter((line) => line.width > 0);
        const first = Math.min(...lines.map((line) => line.top));
        const left = Math.min(...lines.filter((l) => l.top < first + 8).map((l) => l.left));
        return lines.filter((l) => l.top >= first + 8).map((l) => Math.round(l.left - left));
      }),
    );
    wrapped += gaps.length;
    for (const gap of gaps) expect(gap, `${width} 宽时折行缩进`).toBeGreaterThanOrEqual(16);
  }
  // 没有一次真的折行，上面就什么也没量到。
  expect(wrapped).toBeGreaterThan(10);
});

/** Text whose colour is under 4.5 against what is painted behind it, blended layer by layer. */
function lowContrast(): string[] {
  type Rgba = [number, number, number, number];
  const parse = (text: string): Rgba[] =>
    [...text.matchAll(/rgba?\(([^)]+)\)/g)].map((m) => {
      const [r, g, b, a = 1] = m[1].split(/[\s,/]+/).map(Number);
      return [r, g, b, a];
    });
  const over = (top: Rgba, under: Rgba): Rgba => [
    ...([0, 1, 2].map((i) => top[i] * top[3] + under[i] * (1 - top[3])) as [
      number,
      number,
      number,
    ]),
    1,
  ];
  const light = (c: Rgba) => {
    const [r, g, b] = c.slice(0, 3).map((v) => {
      const s = v / 255;
      return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const ratio = (a: Rgba, b: Rgba) => {
    const [hi, lo] = [light(a), light(b)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
  };
  /** Every colour that may lie behind an element: a gradient gives each of its stops. */
  const behind = (element: Element | null): Rgba[] => {
    if (!element) return parse(getComputedStyle(document.documentElement).backgroundColor);
    const style = getComputedStyle(element);
    const own = parse(style.backgroundColor)[0];
    const stops = style.backgroundImage === "none" ? [] : parse(style.backgroundImage);
    const layers = stops.length ? stops : own[3] > 0 ? [own] : [];
    if (layers.length && layers.every((c) => c[3] === 1)) return layers;
    const under = element === document.body ? [own] : behind(element.parentElement);
    return layers.length ? layers.flatMap((c) => under.map((u) => over(c, u))) : under;
  };
  const found: string[] = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const text = walker.currentNode.textContent!.trim();
    const element = walker.currentNode.parentElement!;
    if (!text || !element.checkVisibility()) continue;
    for (let e: Element | null = element; e; e = e.parentElement)
      if (getComputedStyle(e).opacity !== "1") found.push(`半透明的字：${text.slice(0, 20)}`);
    const color = parse(getComputedStyle(element).color)[0];
    const worst = Math.min(...behind(element).map((b) => ratio(over(color, b), b)));
    if (worst < 4.5) found.push(`${worst.toFixed(2)} ${text.slice(0, 20)}`);
  }
  return found;
}

test("page-polish 验收 11: 深色浅色都跟着系统换，每处文字的对比度都够", async ({ page }) => {
  test.setTimeout(120_000);
  const seen: string[] = [];
  const check = async (name: string) => {
    seen.push(name);
    await page
      .locator("details")
      .evaluateAll((all) => all.forEach((d) => ((d as HTMLDetailsElement).open = true)));
    const backgrounds: string[] = [];
    for (const colorScheme of ["dark", "light"] as const) {
      await page.emulateMedia({ colorScheme });
      backgrounds.push(await page.evaluate(() => getComputedStyle(document.body).backgroundColor));
      expect(await page.evaluate(lowContrast), `${name} ${colorScheme}`).toEqual([]);
    }
    expect(backgrounds[0], name).not.toBe(backgrounds[1]);
  };
  await eachPage(page, check);

  const now = new Date();
  const at = (minutes: number) => new Date(now.getTime() + minutes * 60_000).toISOString();
  const base = {
    id: "6f1c2d3e-4a5b-4c6d-8e7f-001122334455",
    system: "demo",
    tool: "demo_write",
    args: { id: "WO-1003", value: "校准\u202e传感器", empty: "", count: 3 },
    initiatorId: "interactive-requester",
    createdAt: at(-10),
    expiresAt: at(100),
  };
  const done = { ...base, status: "approved" as const, decidedAt: at(-5), consumedAt: at(-5) };
  const chrome = { now, logoutCsrf: "c", grants: true };
  const csrf = { approved: "a", denied: "d" };
  const events = ["发起申请", "批准", "写入成功", "重试复用结果"].map((action, i) => ({
    action,
    seq: i + 1,
    ts: at(-5),
  }));
  const verified = {
    kind: "verified" as const,
    row: { id: "WO-1003", value: "校准传感器" },
    events,
  };
  const views: [string, unknown][] = [
    [
      "列表：演示台、本轮演示、三种剩余时间",
      renderPendingList({
        ...chrome,
        exercise: { startCsrf: "s" },
        samples: [{ ...base, status: "pending" }, done, { ...base, status: "denied" }],
        items: [10, 100, 1000].map((left, i) => ({
          ...base,
          id: `${base.id.slice(0, -1)}${i}`,
          status: "pending",
          expiresAt: at(left),
        })),
      }),
    ],
    [
      "列表：练习单已发起",
      renderPendingList({ ...chrome, items: [], samples: null, exercise: { approval: done } }),
    ],
    ...(["pending", "denied", "approved"] as const).map((status): [string, unknown] => [
      `详情：${status}`,
      renderApprovalDetail({
        ...chrome,
        approval: { ...base, status },
        decisionCsrf: csrf,
        notice: "提醒",
      }),
    ]),
    ["详情：已执行", renderApprovalDetail({ ...chrome, approval: done })],
    ...(["ready", "replayed", "failed"] as const).map((exercise): [string, unknown] => [
      `演示详情：${exercise}`,
      renderApprovalDetail({
        ...chrome,
        approval: done,
        demo: { ...verified, exercise } as never,
        retryCsrf: "r",
      }),
    ]),
    [
      "演示详情：无法核实",
      renderApprovalDetail({ ...chrome, approval: done, demo: { kind: "unavailable" } }),
    ],
  ];
  for (const [name, view] of views) {
    const body = String(view);
    await page.route(`${service.origin}/__rendered`, (route) =>
      route.fulfill({ contentType: "text/html; charset=utf-8", body }),
    );
    await open(page, "/__rendered");
    await expect(page.locator("main")).toBeVisible();
    await check(name);
    await page.unroute(`${service.origin}/__rendered`);
  }
  expect(seen).toHaveLength(8 + views.length);
  expect(required(seen.at(-1))).toBe("演示详情：无法核实");
});
