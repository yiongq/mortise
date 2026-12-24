// 页面模板直接渲染；提示页、导航和名字从服务选项到页面这一段经真 HTTP 走，Casdoor 是替身。
// 名字从配置文件到服务选项那一段见 serve-labels.test.ts。
import { request as httpRequest } from "node:http";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { z } from "zod";
import type { ApprovalView } from "../../packages/core/src/approvals.js";
import type { ToolSpec } from "../../packages/core/src/types.js";
import { createTestDatabase } from "../../packages/core/test/pglite.js";
import { actorUserId, serviceUserId } from "../../packages/server/src/identity.js";
import { cookieOf, flow, required } from "./mcp-consent-flow-client.js";
import { employee, startConsent, type Consent } from "./mcp-consent-flow-fixture.js";
import { claims, signed } from "./identity-fixture.js";
import { ORG_A, SUB_B } from "./oauth-fixture.js";
import { formFields } from "./web-route-fixture.js";

// 这次新加的接口经变量路径载入，不带类型：CI 会把这些测试放到旧代码上跑，要看到的是测试失败，不是编译不过。
const load = (name: string) =>
  import(new URL(`../../packages/server/src/${name}`, import.meta.url).href);
const { readUserId } = await load("identity.ts");
const { renderConsent, renderGrants } = await load("oauth-views.ts");
const { createToolTexts } = await load("tool-labels.ts");
const { renderApprovalDetail, renderPendingList, WEB_TEXT, ...views } = await load("web-views.ts");
const WEB_CSS: string = views.WEB_CSS;
type ConsentTool = { name: string; label?: string; effect: string; approvalMode?: string };

const now = new Date("2026-12-24T08:00:00.000Z");
const s = (view: unknown) => String(view).replace(/\s+/g, " ").replace(/> </g, "><");
/** What a reader sees: tags gone, folded parts still in. */
const words = (html: string) =>
  html
    .replace(/<[^>]+>/g, "")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&amp;", "&");
const unfolded = (html: string) => html.replace(/<details.*?<\/details>/gs, "");

const spec = (name: string, effect: ToolSpec["effect"], fields: string[]): ToolSpec => ({
  name,
  description: "",
  effect,
  input: z.strictObject(Object.fromEntries(fields.map((key) => [key, z.string().optional()]))),
  output: z.unknown(),
});
const orderFields = ["zone", "asset", "note", "priority", "owner"];
const registry = new Map(
  [
    { system: "feishu", spec: spec("order_create", "write", orderFields) },
    { system: "erp", spec: spec("erp_create", "write", ["asset"]) },
  ].map(({ system, spec }) => [spec.name, { connector: { system }, spec }]),
);
const orderLabel = {
  tool: "order_create",
  name: "新增维修工单",
  fields: new Map([
    ["asset", "设备编号"],
    ["note", "工单内容"],
  ]),
};
const texts = (over: { summary?: string[] } = {}) =>
  createToolTexts(
    new Map([
      ["feishu", [{ ...orderLabel, ...over }]],
      ["erp", [{ tool: "erp_create", name: "新增维修工单", fields: new Map() }]],
    ]),
    registry,
  );
let serial = 0;
function approval(over: Partial<ApprovalView> = {}): ApprovalView {
  return {
    id: `6f1c2d3e-4a5b-4c6d-8e7f-${String(++serial).padStart(12, "0")}`,
    system: "feishu",
    tool: "order_create",
    args: { asset: "WB-03" },
    initiatorId: "alice",
    status: "pending",
    createdAt: "2026-12-24T07:20:00.000Z",
    expiresAt: "2026-12-24T09:50:00.000Z",
    ...over,
  };
}
const list = (items: ApprovalView[], over: Record<string, unknown> = {}) =>
  s(renderPendingList({ now, items, texts: texts(), ...over }));
const detail = (a: ApprovalView, over = {}) =>
  s(renderApprovalDetail({ now, approval: a, texts: texts(), ...over }));
const cells = (html: string) =>
  [...html.matchAll(/<th scope="row">(.*?)<\/th><td>(.*?)<\/td>/g)].map((m) => ({
    key: required(/<code>(.*?)<\/code>/.exec(m[1])?.[1]),
    name: m[1].replace(/<code>.*/, ""),
    cell: m[2],
  }));

describe("名字", () => {
  test("page-polish 验收 1、2: 有名字写名字并在旁边留原名，没名字的显示原名", () => {
    const a = approval({ args: { zone: "A", asset: "WB-03" } });
    const row = list([a]);
    expect(row).toContain(`<a href="/approvals/${a.id}" class="title">新增维修工单</a>`);
    expect(row).not.toContain("order_create");
    const page = detail(a);
    expect(page).toContain("<h1>新增维修工单</h1>");
    expect(cells(page).map(({ key, name }) => [key, name])).toEqual([
      ["zone", ""],
      ["asset", "设备编号"],
    ]);
    expect(unfolded(page)).not.toContain("order_create");
    expect(page).toMatch(/<summary>技术信息<\/summary>.*<code>order_create<\/code>/);

    // 工具已经从配置里去掉、系统还在：照样打开，参数按名字排。
    const gone = approval({ tool: "old_tool", args: { b: "2", a: "1" } });
    expect(list([gone])).toContain('class="title">old_tool</a>');
    expect(cells(detail(gone)).map((cell) => cell.key)).toEqual(["a", "b"]);
    const plain = s(renderApprovalDetail({ now, approval: a }));
    expect(plain).toContain("<h1>order_create</h1>");
    // 手机上参数表标题里的系统名是藏起来的，靠标题下面这一处。
    expect(page).toContain('<span>写到 <span class="tag">feishu</span></span>');
  });
});

test("page-polish 接口第 3 节: 还能动的单才写还剩多久，结束了的只写有效期", () => {
  const consumedAt = "2026-12-24T07:40:00.000Z";
  const past = "2026-12-24T07:59:00.000Z";
  const until = "2026-12-24 17:50";
  for (const [over, shown] of [
    [{}, `还剩 1 小时 50 分 · ${until} 过期（北京时间）`],
    [{ status: "approved" }, `还剩 1 小时 50 分 · ${until} 过期（北京时间）`],
    [{ status: "denied" }, `有效期至 ${until}（北京时间）`],
    [{ status: "approved", consumedAt }, `有效期至 ${until}（北京时间）`],
    [{ status: "expired", expiresAt: past }, "有效期至 2026-12-24 15:59（北京时间）"],
    [{ status: "approved", expiresAt: past }, "有效期至 2026-12-24 15:59（北京时间）"],
  ] as const) {
    const text = words(detail(approval(over)));
    expect(text, JSON.stringify(over)).toContain(shown);
    if (shown.startsWith("有效期至")) expect(text, JSON.stringify(over)).not.toContain("还剩");
  }
});

describe("值", () => {
  const hidden = (code: string) => `<span class="hidden-char">${code}</span>`;
  test("page-polish 验收 4: 每个参数不点开就有完整的值，容易混的看得出区别，隐形字符写成代码", () => {
    const long = "长文本".repeat(500);
    const args = {
      words: "（空）",
      literal: "\\u202E",
      deep: { note: "a\u202eb" },
      deepWord: '{"note":1}',
      items: [1],
      long,
      empty: "",
      none: null,
      nullWord: "null",
      three: 3,
      threeWord: "3",
      yes: true,
      bidi: "x\u202ey\u200bz",
      filler: "a\u3164b\u{e0001}c",
      blank: "   ",
      hebrew: "שלום עולם",
      lines: "第一行\n第二行",
      asset: "<script>alert(1)</script>",
      note: "x",
      zone: "z",
    };
    const page = detail(approval({ args }), {});
    const seen = cells(unfolded(page));
    // 工具声明过的在前，按声明的顺序；其余按名字排。
    expect(seen.map((cell) => cell.key)).toEqual([
      "zone",
      "asset",
      "note",
      ...Object.keys(args)
        .filter((key) => !orderFields.includes(key))
        .sort(),
    ]);
    const cell = Object.fromEntries(seen.map((item) => [item.key, item.cell]));
    const mark = (text: string) => `<small class="mark">${text}</small>`;
    expect(cell).toMatchObject({
      long: `<bdi>${long}</bdi>`,
      empty: '<span class="mark">（空）</span>',
      words: "<bdi>（空）</bdi>",
      none: '<span class="mark">（无）</span>',
      nullWord: "<bdi>null</bdi>",
      three: `<bdi>3</bdi>${mark("数字")}`,
      threeWord: "<bdi>3</bdi>",
      yes: `<bdi>true</bdi>${mark("布尔")}`,
      bidi: `<bdi>x${hidden("\\u202E")}y${hidden("\\u200B")}z</bdi>`,
      literal: "<bdi>\\u202E</bdi>",
      filler: `<bdi>a${hidden("\\u3164")}b${hidden("\\u{E0001}")}c</bdi>`,
      deep: `<bdi>{&quot;note&quot;:&quot;a${hidden("\\u202E")}b&quot;}</bdi>${mark("对象")}`,
      deepWord: "<bdi>{&quot;note&quot;:1}</bdi>",
      items: `<bdi>[1]</bdi>${mark("列表")}`,
      hebrew: "<bdi>שלום עולם</bdi>",
      asset: "<bdi>&lt;script&gt;alert(1)&lt;/script&gt;</bdi>",
    });
    expect(cell.blank).toContain(mark("仅空白"));
    const raw = String(renderApprovalDetail({ now, approval: approval({ args }) }));
    expect(raw).toContain("<bdi>第一行\n第二行</bdi>");
    expect(raw).toContain("<bdi>   </bdi>");
    for (const char of ["\u202e", "\u200b", "\u3164", "\u{e0001}"]) expect(raw).not.toContain(char);
    expect(page).not.toMatch(/<script/i);
  });

  test("page-polish 验收 4: 参数名、工具名和名字里的 HTML、隐形字符也只当文字", () => {
    const a = approval({ tool: "<b>x\u202e</b>", args: { "<i>\u200b": "1" } });
    for (const page of [detail(a), list([a])]) {
      expect(page).not.toMatch(/<b>x|<i>/);
      expect(page).toContain(`&lt;b&gt;x${hidden("\\u202E")}&lt;/b&gt;`);
      expect(page).toContain(`&lt;i&gt;${hidden("\\u200B")}`);
    }
    const named = createToolTexts(
      new Map([["feishu", [{ ...orderLabel, name: "<script>1</script>" }]]]),
      registry,
    );
    expect(detail(approval(), { texts: named })).toContain(
      "<h1>&lt;script&gt;1&lt;/script&gt;</h1>",
    );
  });
});

describe("列表摘要", () => {
  const summaries = (html: string) =>
    [...html.matchAll(/<dl class="summary">(.*?)<\/dl>/g)].map((m) =>
      [...m[1].matchAll(/<div>(.*?)<\/div>/g)].map((item) => words(item[1])),
    );
  test("page-polish 验收 5: 点名了就写点名的，没点名取前三个有值的，长的截断", () => {
    const chosen = texts({ summary: ["asset", "priority"] });
    const items = ["WB-03", "WB-04"].map((asset) => approval({ args: { asset, note: "x" } }));
    expect(summaries(list(items, { texts: chosen }))).toEqual([
      ["设备编号：WB-03"],
      ["设备编号：WB-04"],
    ]);
    const args = {
      owner: "o",
      priority: "p",
      note: "设备编号：WB-99\n第二行",
      asset: "",
      zone: null,
    };
    expect(summaries(list([approval({ args })]))).toEqual([
      ["工单内容：设备编号：WB-99 第二行", "priority：p", "owner：o"],
    ]);
    const long = "字".repeat(31);
    const a = approval({ args: { note: long } });
    expect(summaries(list([a]))).toEqual([[`工单内容：${"字".repeat(30)}…`]]);
    expect(cells(detail(a))[0].cell).toBe(`<bdi>${long}</bdi>`);
    expect(list([approval({ args: { note: "" } })])).not.toContain('class="summary"');
    // 先截到 30 个字再把隐形字符写成代码，代码本身不占字数、也不会被截成半截。
    const edge = approval({ args: { note: `${"字".repeat(29)}\u202e尾巴` } });
    expect(summaries(list([edge]))).toEqual([[`工单内容：${"字".repeat(29)}\\u202E…`]]);
  });

  test("page-polish 验收 5: 值里写什么都装不成另一项，画到框外的也裁掉", () => {
    const forged = approval({
      args: { asset: "WB-03\u3000\u00a0  工单内容：例行清洁", note: "停机更换主轴" },
    });
    expect(summaries(list([forged]))).toEqual([
      ["设备编号：WB-03 工单内容：例行清洁", "工单内容：停机更换主轴"],
    ]);
    // s() 自己会合并空白，这里要看没整理过的页面。
    const raw = String(renderPendingList({ now, items: [forged], texts: texts() }));
    expect(raw).toContain("<bdi>WB-03 工单内容：例行清洁</bdi>");
    // 每项一个框是看得出「这还是同一项」的唯一依据；叠加字符靠裁剪不压到别的参数和别的单子。
    const rule = (selector: string) =>
      required(WEB_CSS.split("\n").find((line) => line.startsWith(`${selector}{`)));
    expect(rule(".summary div")).toMatch(
      /padding:0 7px 0 calc\(7px \+ 1\.5em\);text-indent:-1\.5em;border:1px solid var\(--line\).*overflow:clip/,
    );
    expect(rule(".pending .row")).toContain("overflow:clip");
    expect(rule("th,td")).toMatch(/white-space:pre-wrap.*overflow:clip/);
    expect(rule(".hidden-char")).toMatch(/background:var\(--wait-bg\);color:var\(--wait\)/);
  });

  test("page-polish 验收 5: 两个系统的工具写了同一个中文名，两行写着各自的系统", () => {
    const rows = list([approval(), approval({ system: "erp", tool: "erp_create" })]);
    expect(
      [...rows.matchAll(/>新增维修工单<\/a><span class="tag">(\w+)</g)].map((m) => m[1]),
    ).toEqual(["feishu", "erp"]);
  });
});

describe("发起人和决定人", () => {
  const issuer = "https://login.example.test";
  const who = (html: string) => [...html.matchAll(/<span>由 (.*?) 发起/g)].map((m) => m[1]);
  test("page-polish 验收 6: 自己、同事、服务账号和认不出的编号各有写法", () => {
    const me = actorUserId(issuer, "ou_000me1");
    const ids = [
      me,
      actorUserId(issuer, "ou_xxxa1b2c3"),
      actorUserId(issuer, "ou_xxx0002c3"),
      serviceUserId("line-agent", "巡检\u200b"),
      "actor:not-base64!",
      "legacy-id",
    ];
    const items = ids.map((initiatorId) => approval({ initiatorId }));
    expect(who(list(items, { viewer: me }))).toEqual([
      "你自己",
      "<bdi>员工 …a1b2c3</bdi>",
      "<bdi>员工 …0002c3</bdi>",
      '<bdi>服务账号 巡检<span class="hidden-char">\\u200B</span></bdi>',
      "<code>actor:not-base64!</code>",
      "<code>legacy-id</code>",
    ]);
    const page = detail(approval({ initiatorId: ids[1], approverId: me, status: "approved" }), {
      viewer: me,
    });
    expect(page).toContain("由 <bdi>员工 …a1b2c3</bdi> 发起");
    expect(page).toContain("由 你自己 批准");
    // 完整编号留在折叠里，可以拿去和日志核对。
    for (const id of [ids[1], me]) expect(page).toContain(`<code>${id}</code>`);
    expect(unfolded(page)).not.toContain(ids[1]);
  });

  test("page-polish 验收 6: 两个人后 6 位相同时都显示完整编号", () => {
    const pair = ["ou_one_a1b2c3", "ou_two_a1b2c3"].map((sub) => actorUserId(issuer, sub));
    const other = actorUserId(issuer, "ou_zzz999999");
    const shown = who(list([...pair, other, pair[0]].map((id) => approval({ initiatorId: id }))));
    expect(shown).toEqual([
      `<code>${pair[0]}</code>`,
      `<code>${pair[1]}</code>`,
      "<bdi>员工 …999999</bdi>",
      `<code>${pair[0]}</code>`,
    ]);
  });

  test("page-polish 验收 6: 只差空白或存法的两个账号，看上去一样就都显示完整编号", () => {
    for (const [a, b] of [
      ["巡检", "巡检 "],
      ["a b", "a\u00a0b"],
      ["a b", "a\nb"],
      ["\u00e9", "e\u0301"],
    ]) {
      const ids = [a, b].map((name) => serviceUserId("line-agent", name));
      expect(who(list(ids.map((initiatorId) => approval({ initiatorId }))))).toEqual(
        ids.map((id) => `<code>${id}</code>`),
      );
    }
  });

  test("page-polish 接口第 3 节: 只认能逐字编码回来的编号", () => {
    const id = actorUserId(issuer, "ou_1");
    expect(readUserId(id)).toEqual({ kind: "actor", authority: issuer, name: "ou_1" });
    const spaced = Buffer.from(JSON.stringify([issuer, "ou_1"], null, 1)).toString("base64url");
    const three = Buffer.from(JSON.stringify([issuer, "ou_1", "x"])).toString("base64url");
    for (const bad of [
      `actor:${spaced}`,
      `actor:${three}`,
      id.replace("actor:", "user:"),
      "actor:",
    ])
      expect(readUserId(bad), bad).toBeUndefined();
  });

  test("page-polish 验收 6: 演示单无法核实时，整页不写执行时间", () => {
    const a = approval({
      system: "demo",
      tool: "demo_write",
      args: { id: "WO-1001", value: "x" },
      status: "approved",
      decidedAt: "2026-12-24T07:30:00.000Z",
      consumedAt: "2026-12-24T07:31:00.000Z",
    });
    const demo = { kind: "unavailable" };
    const page = detail(a, { demo });
    expect(page).toContain("暂时无法核实，请刷新");
    expect(page).toContain("<h1>新增维修记录 · WO-1001</h1>");
    expect(page).toContain("合成数据 · demo_write");
    expect(page).toContain("返回待审批列表");
    expect(page).not.toContain("执行时间");
    expect(page).not.toContain("2026-12-24T07:31");
    // 普通单子照写，说明上面不是整类时间都没了。
    expect(detail(a)).toContain("核心执行时间");
  });
});

describe("授权页", () => {
  const client = {
    clientName: "Claude Code",
    clientId: "local",
    redirectUri: "http://localhost:52001/callback?long=" + "x".repeat(200),
  };
  const reads = (count: number): ConsentTool[] =>
    Array.from({ length: count }, (_, i) => ({
      name: `read_${i}`,
      label: `数据${i}`,
      effect: "read",
    }));
  const consentPage = (tools: ConsentTool[]) =>
    s(renderConsent(client, tools, "request", () => "synthetic"));

  test("page-polish 验收 7: 不点开就看得到能做什么和跳回哪，点开有全部工具原名", () => {
    const write: ConsentTool = {
      name: "order_create",
      label: "新增维修工单",
      effect: "write",
      approvalMode: "required",
    };
    const html = consentPage([...reads(8), write]);
    const open = words(unfolded(html));
    for (const text of [
      "Claude Code 想以你的身份使用 Mortise",
      "名称由客户端填写，请确认是你刚发起的连接。",
      "读取 8 类数据",
      "数据0、数据1、数据2、数据3 等",
      "写入 1 项",
      "新增维修工单需审批",
      "查询审批进度 不能批准或拒绝",
      "只能碰你有权限的行",
      client.redirectUri,
      "跳回你这台电脑上的程序；本机任何程序都能用这个地址",
    ])
      expect(open, text).toContain(text);
    expect(open).not.toContain("数据4");
    for (const { name } of [...reads(8), write]) expect(html).toContain(`<code>${name}</code>`);
    expect(open.indexOf("能做什么")).toBeLessThan(open.indexOf("授权后跳回"));
    expect(html.match(/<button[^>]*>/g)).toHaveLength(2);

    const few = words(unfolded(consentPage(reads(4))));
    expect(few).toContain("数据0、数据1、数据2、数据3");
    expect(few).not.toContain("等");
    expect(few).not.toContain("写入");
    const writesOnly = words(unfolded(consentPage([write])));
    expect(writesOnly).not.toMatch(/读取 \d/);
  });

  test("page-polish 验收 7: 四种审批说明都直接写出来", () => {
    const modes = [
      ["required", "需审批"],
      ["conditional", "按条件审批"],
      ["none", "无需审批"],
      [undefined, "审批规则未知"],
    ] as const;
    const open = words(
      unfolded(
        consentPage(
          modes.map(([approvalMode], i) => ({ name: `write_${i}`, effect: "write", approvalMode })),
        ),
      ),
    );
    modes.forEach(([, text], i) => expect(open).toContain(`write_${i}${text}`));
  });

  test("page-polish 接口第 4 节: 管理页的折叠摘要写读取和写入各几项", () => {
    const row = (tools: ConsentTool[]) => ({
      id: "1",
      clientId: "local",
      clientName: "Claude Code",
      redirectUri: "http://localhost:1/back",
      personal: false,
      createdAt: now,
      lastUsedAt: null,
      csrf: "c",
      tools,
    });
    const html = s(
      renderGrants([row([...reads(8), { name: "w", effect: "write" }]), row([])], "logout-csrf"),
    );
    const folds = [...html.matchAll(/<summary>权限范围 <span>(.*?)<\/span>/g)].map((m) => m[1]);
    expect(folds).toEqual(["读取 8 类 · 写入 1 项", "仅可查询审批状态"]);
    expect(html).toContain('<a href="/oauth/grants" aria-current="page">已授权的客户端</a>');
  });
});

test("page-polish 接口第 6 节: 除深浅两组变量外，样式里没有写死的颜色", () => {
  const blocks = WEB_CSS.match(/:root\{[^}]*\}/g) ?? [];
  expect(blocks).toHaveLength(2);
  expect(blocks.map((block) => /color-scheme:(\w+)/.exec(block)?.[1])).toEqual(["dark", "light"]);
  // 这个按钮的浅绿底叠在演示台的绿底上，主色在浅色下只有 4.09。
  expect(WEB_CSS).toMatch(/\.exercise a\.exercise-button\{[^}]*color:var\(--highlight\)/);
  const names = blocks.map((block) => (block.match(/--[a-z-]+(?=:)/g) ?? []).toSorted());
  expect(names[1]).toEqual(names[0].filter((name) => name !== "--mono"));
  // 用到的变量都有定义：漏一个，浏览器会悄悄退回继承来的样子。
  for (const [, name] of WEB_CSS.matchAll(/var\((--[a-z-]+)\)/g))
    if (name !== "--tint") expect(names[0], name).toContain(name);
  const rest = blocks.reduce((css, block) => css.replace(block, ""), WEB_CSS);
  expect(rest).not.toMatch(/#[0-9a-f]{3,8}\b|\b(?:rgb|hsl)a?\(|:(?:white|black)\b/i);
});

test("page-polish 验收 11: 深浅两组颜色里，文字和它的底色对比度都不低于 4.5", () => {
  type Rgba = readonly [number, number, number, number];
  const themes = (WEB_CSS.match(/:root\{[^}]*\}/g) ?? []).map(
    (block) =>
      new Map(
        [...block.matchAll(/--([a-z-]+):(#[0-9A-F]{6}|rgba\([^)]+\))/gi)].map(
          (m): [string, Rgba] => {
            if (!m[2].startsWith("#")) {
              const [r, g, b, a] = m[2].slice(5, -1).split(",").map(Number);
              return [m[1], [r, g, b, a]];
            }
            const n = Number.parseInt(m[2].slice(1), 16);
            return [m[1], [n >> 16, (n >> 8) & 255, n & 255, 1]];
          },
        ),
      ),
  );
  expect(themes).toHaveLength(2);
  const mix = (top: Rgba, under: Rgba): Rgba => {
    const at = (i: 0 | 1 | 2) => top[i] * top[3] + under[i] * (1 - top[3]);
    return [at(0), at(1), at(2), 1];
  };
  const light = (color: Rgba) => {
    const [r, g, b] = color.slice(0, 3).map((v) => {
      const c = v / 255;
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  /** Which text sits on which background; the browser test measures the real pages. */
  const pairs: Record<string, string> = {
    bg: "fg soft sub muted dim accent highlight wait danger",
    card: "fg soft sub muted dim accent highlight wait danger",
    hover: "fg soft sub muted accent highlight",
    inner: "fg soft sub",
    gray: "fg soft sub",
    "green-bg": "highlight",
    line: "fg",
    "wait-bg": "wait",
    "danger-bg": "danger",
    "note-bg": "soft",
    "demo-bg": "fg sub accent highlight",
    "replay-bg": "replay",
    accent: "ink",
    highlight: "ink",
  };
  for (const [index, theme] of themes.entries())
    for (const [under, texts] of Object.entries(pairs)) {
      const color = (name: string) => theme.get(name) ?? expect.fail(`缺颜色 ${name}`);
      // 半透明的底色可能铺在页面底色、卡片或悬停的行上，都要够。
      for (const below of ["bg", "card", "hover", "demo-bg"]) {
        const base = mix(color(under), color(below));
        for (const text of texts.split(" ")) {
          const [hi, lo] = [light(mix(color(text), base)), light(base)].sort((a, b) => b - a);
          const label = `${index ? "浅色" : "深色"} ${text} 在 ${below} 上的 ${under} 上`;
          expect((hi + 0.05) / (lo + 0.05), label).toBeGreaterThanOrEqual(4.5);
        }
      }
    }
});

describe("提示页", () => {
  let database: Awaited<ReturnType<typeof createTestDatabase>>;
  let f: Consent;
  beforeAll(async () => {
    database = await createTestDatabase();
    f = await startConsent(database, undefined, {
      readTools: [],
      labels: new Map([
        [
          "demo",
          [
            { tool: "demo_read", name: "维修记录", fields: new Map() },
            {
              tool: "demo_write",
              name: "新增维修记录",
              fields: new Map([["value", "维修内容"]]),
              summary: ["value"],
            },
          ],
        ],
      ]),
    });
  }, 30_000);
  afterAll(async () => {
    await (f ? f.close() : database?.close());
  });

  const noRole = { ...employee, roles: [] };
  const stale = () => ({ ...employee, claims: { auth_time: f.seconds() - 31 } });
  /** Heading, header, and where the card leads: each link as text → address. */
  async function read(response: Response) {
    const html = s(await response.text());
    const card = required(/<main[^>]*>(.*)<\/main>/.exec(html)?.[1]);
    return {
      status: response.status,
      title: /<h1>(.*?)<\/h1>/.exec(card)?.[1],
      header: /<div class="brand">.*?<span>(.*?)<\/span>/.exec(html)?.[1],
      links: [...card.matchAll(/<a\b[^>]*href="([^"]*)"[^>]*>(.*?)<\/a\s*>/g)].map(
        (m) => `${m[2]} → ${m[1]}`,
      ),
      text: words(card),
    };
  }
  const start = `/login/oidc/start?org=${ORG_A}&returnTo=%2Fapprovals`;

  test("page-polish 验收 9: 登录审批页没分配角色、登录失败", async () => {
    const { login } = flow(f);
    expect(await read(await login(await f.request(start), noRole))).toMatchObject({
      status: 403,
      title: "还没有权限",
      header: "审批台",
      links: ["换个账号登录 → /login"],
      text: expect.stringContaining(WEB_TEXT.oidcNoRole),
    });
    expect(await read(await login(await f.request(start), stale()))).toMatchObject({
      status: 401,
      title: "登录失败",
      header: "审批台",
      links: ["回到登录页 → /login"],
    });
  });

  test("page-polish 验收 9: 客户端授权途中失败，不叫人回审批页", async () => {
    const { login } = flow(f);
    const { path } = await f.client();
    expect(await read(await login(await f.request(path), noRole))).toMatchObject({
      status: 403,
      title: "还没有权限",
      header: "客户端授权",
      links: [],
      text: expect.stringMatching(
        /你的账号还没有权限，请找管理员。.*分配好以后，回到客户端重新发起/,
      ),
    });
    expect(await read(await login(await f.request(path), stale()))).toMatchObject({
      status: 401,
      title: "登录失败",
      header: "客户端授权",
      links: [],
      // owner 2026-12-24 定的正文：这里没有登录页可回。
      text: expect.stringMatching(
        /^登录失败 ?用公司账号登录没有完成，请回到客户端重新发起。 ?追踪编号：\w+$/,
      ),
    });
    // 登录本身成功、建会话时存储出错，也认得是从哪来的。
    const create = vi.spyOn(f.sessions, "create").mockRejectedValue(new Error("synthetic"));
    const failed = await read(await login(await f.request(path)));
    create.mockRestore();
    expect(failed).toMatchObject({
      status: 503,
      header: "客户端授权",
      title: "登录失败",
      links: [],
      // 原来的登录可能已经退出，这句要留着，再说从哪里重来。
      text: expect.stringMatching(/原来的登录可能已经退出.*回到客户端重新发起。/),
    });
  });

  test("page-polish 验收 9: 从管理页和取数令牌页来的，给一个重新打开的链接", async () => {
    const { login } = flow(f);
    for (const path of ["/oauth/grants", "/oauth/personal-token"])
      for (const [grant, status, title] of [
        [noRole, 403, "还没有权限"],
        [stale(), 401, "登录失败"],
      ] as const)
        expect(await read(await login(await f.request(path), grant))).toMatchObject({
          status,
          title,
          header: "客户端授权",
          links: [`重新打开 → ${path}`],
          text: expect.stringContaining(status === 403 ? WEB_TEXT.oidcNoRole : WEB_TEXT.oidcFailed),
        });
  });

  test("page-polish 验收 9: 登录 Cookie 验签不过时分不出来源，按登录审批页显示", async () => {
    const { target, page } = flow(f);
    const started = await f.request((await f.client()).path);
    const { callback } = f.as.authorize(target(started).href, employee);
    const forged = `${cookieOf(started, "oidc").slice(0, -2)}AA`;
    expect(await read(await page(callback, forged))).toMatchObject({
      title: "登录失败",
      header: "审批台",
      links: ["回到登录页 → /login"],
    });
  });

  test("page-polish 验收 9: 授权走不下去的几种页面只说可以关掉", async () => {
    const { login, page, target } = flow(f);
    const closing = {
      header: "客户端授权",
      links: [],
      text: expect.stringContaining("可以关掉这个页面"),
    };
    expect(await read(await f.request("/oauth/authorize"))).toMatchObject({
      ...closing,
      status: 400,
      title: "无法确认授权",
    });

    const signedIn = await login(await f.request("/oauth/personal-token"));
    expect(
      await read(await page(target(signedIn).href, cookieOf(signedIn, "session"))),
    ).toMatchObject({ ...closing, status: 200, title: "个人取数令牌" });

    const reviewer = { ...employee, roles: [{ owner: ORG_A, name: "approver" }] };
    const empty = await login(await f.request((await f.client()).path), reviewer);
    expect(await read(await page(target(empty).href, cookieOf(empty, "session")))).toMatchObject({
      ...closing,
      status: 200,
      title: "暂无可用工具",
    });

    const session = cookieOf(signedIn, "session");
    const refused = await f.submit("/oauth/authorize", { csrf: "x", request: "y" }, session);
    const stopped = await read(refused);
    expect(stopped).toMatchObject({ ...closing, title: "请求失败" });
    expect(stopped.status).toBeGreaterThanOrEqual(400);
    expect(stopped.text).toContain(WEB_TEXT.consentFailed);
    expect(stopped.text).not.toContain("刷新");

    const grants = await login(await f.request("/oauth/grants"));
    const cookie = cookieOf(grants, "session");
    expect((await page(target(grants).href, cookie)).status).toBe(303);
    const own = required(
      /name="csrf" value="([^"]+)"/.exec(await (await allowed(cookie)).text())?.[1],
    );
    const missing = "/oauth/grants/00000000-0000-4000-8000-000000000000/revoke";
    expect(await read(await f.submit(missing, { csrf: own }, cookie))).toMatchObject({
      status: 404,
      title: "找不到授权",
      header: "客户端授权",
      links: ["已授权的客户端 → /oauth/grants"],
    });

    /** A grant of this employee, so that the page holds a revoke form to take a token from. */
    async function allowed(current: string) {
      const { allow } = flow(f);
      await allow();
      const html = await page("/oauth/grants", current);
      const text = await html.text();
      return new Response(required(/<form[^>]*\/revoke".*?<\/form>/s.exec(text)?.[0]));
    }
  });

  test("page-polish 验收 9: 路由之前就被拒的授权请求，页面也一样", async () => {
    const { port } = new URL(f.origin);
    const response = await new Promise<Response>((resolve, reject) => {
      const sent = httpRequest(
        { host: "127.0.0.1", port, path: "/oauth/grants", headers: { host: "evil.example" } },
        async (message) => {
          const chunks: Buffer[] = [];
          for await (const chunk of message) chunks.push(chunk as Buffer);
          resolve(new Response(Buffer.concat(chunks), { status: message.statusCode }));
        },
      );
      sent.on("error", reject);
      sent.end();
    });
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(await read(response)).toMatchObject({
      title: "请求失败",
      header: "客户端授权",
      links: [],
    });
    const token = await f.request("/oauth/token", { method: "POST" });
    expect(token.headers.get("content-type")).toContain("json");
  });

  test("page-polish 验收 1: 配置里的名字到得了审批页、授权页和管理页，不进接口的应答", async () => {
    const { allow, confirmation, login, page, tokens, tool, target } = flow(f);
    const { html } = await confirmation(await f.client());
    expect(words(unfolded(html))).toContain("维修记录");
    expect(words(unfolded(html))).toContain("新增维修记录");
    const { client, code, session } = await allow();
    const { access } = await tokens(await client.exchange(code));
    const pending = await tool(access, "demo_write", { id: "WO-1", value: "换过滤器" });
    const body = await pending.text();
    expect(JSON.parse(body).kind).toBe("pending");
    expect(body).not.toContain("维修");
    const grants = await (await page("/oauth/grants", session)).text();
    expect(grants).toContain("新增维修记录");

    // 发起人自己换成审批人角色来看：两页都认得是本人，也不给决定按钮。
    const self = { ...employee, roles: [{ owner: ORG_A, name: "approver" }] };
    const mine = cookieOf(await login(await f.request(start), self), "session");
    const own = s(await (await page("/approvals", mine)).text());
    expect(own).toContain("由 你自己 发起");
    const ownId = required(/href="\/approvals\/([0-9a-f-]{36})"/.exec(own)?.[1]);
    const ownDetail = s(await (await page(`/approvals/${ownId}`, mine)).text());
    expect(ownDetail).toContain("由 你自己 发起");
    expect(ownDetail).toContain(WEB_TEXT.selfApproval);
    expect(ownDetail).not.toContain("批准这次写入？");

    const approver = {
      organization: ORG_A,
      sub: SUB_B,
      roles: [{ owner: ORG_A, name: "approver" }],
    };
    const signedIn = await login(await f.request(start), approver);
    const cookie = cookieOf(signedIn, "session");
    expect(target(signedIn).pathname).toBe("/approvals");
    const rows = s(await (await page("/approvals", cookie)).text());
    expect(rows).toContain(">新增维修记录</a>");
    expect(rows).toContain("<dt>维修内容：</dt><dd><bdi>换过滤器</bdi></dd>");
    const id = required(/href="\/approvals\/([0-9a-f-]{36})"/.exec(rows)?.[1]);
    const opened = s(await (await page(`/approvals/${id}`, cookie)).text());
    expect(opened).toContain("<h1>新增维修记录</h1>");
    expect(opened).toContain("批准这次写入？");
    const failed = s(await (await page("/deliveries/failed", cookie)).text());
    for (const current of [rows, opened, failed])
      expect(current).toContain('<a href="/oauth/grants">已授权的客户端</a>');
  });

  test("page-polish 验收 8: mcp-consent 要求的提醒一句不少，每个工具的原名和审批说明都在", async () => {
    const { allow, confirmation, login, page } = flow(f);
    const client = await f.client();
    const { html } = await confirmation(client);
    const { session } = await allow(client);
    const grants = await (await page("/oauth/grants", session)).text();
    for (const text of [
      "想以你的身份使用 Mortise",
      "名称由客户端填写，请确认是你刚发起的连接。",
      client.params.redirect_uri,
      "跳回你这台电脑上的程序；本机任何程序都能用这个地址",
    ])
      expect(words(html), text).toContain(text);
    for (const [name, view] of Object.entries({ 确认页: html, 管理页: grants }))
      for (const text of [
        "只能碰你有权限的行",
        "不能批准或拒绝",
        "读：demo_read",
        "写：demo_write（需审批）",
        "mortise_approval_status",
      ])
        expect(words(view), `${name} ${text}`).toContain(text);
    const refused = await login(await f.request(client.path), noRole);
    expect(await refused.text()).toContain("你的账号还没有权限，请找管理员。");
  });

  test("page-polish 验收 10: 四个页面共用一组导航并标出当前页，令牌登录看不到已授权的客户端", async () => {
    const { login, page } = flow(f);
    const nav = async (path: string, cookie: string) => {
      const html = s(await (await page(path, cookie)).text());
      return [
        ...required(/<nav>(.*?)<\/nav>/.exec(html)?.[1]).matchAll(/<a([^>]*)>(.*?)<\/a/g),
      ].map((m) => m[2] + (/aria-current="(?:page|location)"/.test(m[1]) ? "（当前）" : ""));
    };
    const cookie = cookieOf(await login(await f.request(start)), "session");
    const missing = "/approvals/00000000-0000-4000-8000-000000000000";
    expect(await nav("/approvals", cookie)).toEqual([
      "待审批（当前）",
      "失败写回",
      "已授权的客户端",
    ]);
    expect(await nav("/deliveries/failed", cookie)).toEqual([
      "待审批",
      "失败写回（当前）",
      "已授权的客户端",
    ]);
    expect(await nav("/oauth/grants", cookie)).toEqual([
      "待审批",
      "失败写回",
      "已授权的客户端（当前）",
    ]);
    expect(await nav(missing, cookie)).toEqual(["待审批", "失败写回", "已授权的客户端"]);
    expect(s(renderApprovalDetail({ now, approval: approval(), logoutCsrf: "c" }))).toMatch(
      /<a href="\/approvals" aria-current="location"\s?>待审批/,
    );

    const form = await f.request("/login?returnTo=%2Fapprovals");
    const logged = await f.submit(
      "/login",
      {
        ...formFields(await form.text(), "/login"),
        integrationId: "integration-a",
        actorToken: signed(claims({ iat: f.seconds(), exp: f.seconds() + 900 })),
      },
      cookieOf(form, "login"),
    );
    expect(await nav("/approvals", cookieOf(logged, "session"))).toEqual([
      "待审批（当前）",
      "失败写回",
    ]);
  });

  test("page-polish 验收 12: 每种页面都没有脚本和内联样式，内容安全策略逐字不变", async () => {
    const { confirmation, login, page, target } = flow(f);
    const policy =
      "default-src 'none'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'; style-src 'self'";
    const clean = (html: string, name: string) => {
      expect(html, name).toContain("<!doctype html>");
      expect(html, name).not.toMatch(/<script|<style|\sstyle=|\son[a-z]+=|javascript:/i);
    };
    const cookie = cookieOf(await login(await f.request(start)), "session");
    for (const path of [
      "/login",
      "/approvals",
      "/approvals/none",
      "/deliveries/failed",
      "/oauth/grants",
      "/oauth/authorize",
      "/login/oidc/callback",
    ]) {
      const response = await page(path, cookie);
      expect(response.headers.get("content-security-policy"), path).toBe(policy);
      clean(await response.text(), path);
    }
    const client = await f.client();
    const { html } = await confirmation(client);
    clean(html, "授权页");
    // 确认页多放行的只有这个客户端登记的跳回源。
    const done = await login(await f.request(client.path));
    const consent = await page(target(done).href, cookieOf(done, "session"));
    expect(consent.headers.get("content-security-policy")).toBe(
      policy.replace("form-action 'self'", "form-action 'self' http://127.0.0.1:53210"),
    );
  });
});
