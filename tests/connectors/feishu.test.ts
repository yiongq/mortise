import { afterEach, describe, expect, test, vi } from "vitest";
import {
  checkFeishuSettings,
  createFeishuConnector,
} from "../../packages/connectors/src/feishu.js";
import type {
  Connector,
  DeliveryOutcome,
  OutboxDelivery,
  Principal,
  Tx,
} from "../../packages/core/src/types.js";
import { compileToolRegistry } from "../../packages/server/src/http.js";
import {
  createFakeFeishu,
  createOk,
  failure,
  gate,
  hang,
  json,
  searchOk,
  SECRET,
  TOKEN,
  TOKEN_URL,
  tokenOk,
} from "../support/fake-feishu.js";

type TestTable = Record<string, unknown> & { fields: Record<string, unknown>[] };
type TestSettings = Record<string, unknown> & { tables: TestTable[] };

/** The settings the spec calls "标准设置". Each call gives a fresh copy a test may change. */
function standard(): TestSettings {
  const tables: TestTable[] = [
    {
      name: "downtime",
      appToken: "bascnAAAA1111",
      tableId: "tblAAAA1111",
      fields: [
        { name: "asset_id", column: "设备编号", type: "text", filterable: true },
        { name: "minutes", column: "停机分钟", type: "number", filterable: true },
        { name: "reason", column: "原因", type: "select", options: ["设备故障", "换型", "待料"] },
        { name: "started_at", column: "开始时间", type: "date", filterable: true },
      ],
    },
    {
      name: "work_orders",
      appToken: "bascnBBBB2222",
      tableId: "tblBBBB2222",
      writable: true,
      fields: [
        { name: "asset_id", column: "设备编号", type: "text", required: true },
        { name: "summary", column: "工单内容", type: "text", required: true },
        { name: "due", column: "计划日期", type: "date" },
      ],
    },
  ];
  return { appId: "cli_a1b2c3d4e5f6", tenantId: "t1", tables };
}

const caller: Principal = { tenantId: "t1", userId: "u1", role: "r", via: "test" };
const noTx = {} as Tx;
const SEARCH_URL =
  "https://open.feishu.cn/open-apis/bitable/v1/apps/bascnAAAA1111/tables/tblAAAA1111/records/search";
const segments = (...parts: string[]) => parts.map((text) => ({ text, type: "text" }));

function setup(options: { settings?: unknown; now?: () => number; env?: NodeJS.ProcessEnv } = {}): {
  feishu: ReturnType<typeof createFakeFeishu>;
  connector: Connector;
} {
  const feishu = createFakeFeishu();
  const connector = createFeishuConnector({
    settings: options.settings ?? standard(),
    env: options.env ?? { FEISHU_APP_SECRET: SECRET },
    fetch: feishu.fetch,
    ...(options.now ? { now: options.now } : {}),
  });
  return { feishu, connector };
}

function search(connector: Connector, args: Record<string, unknown> = {}, principal = caller) {
  return connector.execute(
    { tool: "feishu_downtime_search", args, traceId: "trace" },
    principal,
    noTx,
  );
}

const KEY = "3f2b8c1e-5d4a-4e6f-9a7b-1c2d3e4f5a6b";
const CREATE_URL = `https://open.feishu.cn/open-apis/bitable/v1/apps/bascnBBBB2222/tables/tblBBBB2222/records?client_token=${KEY}`;

/** The outbox message of 验收 10; `payload` parts and top-level parts can be replaced. */
function message(
  over: Partial<OutboxDelivery> = {},
  payload: Record<string, unknown> = {},
): OutboxDelivery {
  return {
    outboxId: "o1",
    tenantId: "t1",
    system: "feishu",
    operation: "bitable.create",
    payload: {
      table: "work_orders",
      fields: { asset_id: "BG-01", summary: "更换劈刀", due: "2026-12-05T00:00:00.000Z" },
      enqueued_at: Date.now(),
      ...payload,
    },
    idempotencyKey: KEY,
    attempt: 1,
    ...over,
  };
}

function deliver(
  connector: Connector,
  item: OutboxDelivery = message(),
  options: { deadlineMs?: number; signal?: AbortSignal } = {},
): Promise<DeliveryOutcome> {
  return connector.deliver!(item, {
    deadline: new Date(Date.now() + (options.deadlineMs ?? 60_000)),
    signal: options.signal ?? new AbortController().signal,
  });
}

/** A transaction that only records what was put in the outbox. */
function recordingTx() {
  const enqueued: unknown[] = [];
  const tx = {
    tenantId: "t1",
    readOnly: false,
    query: async () => {
      throw new Error("the connector must not query the database");
    },
    enqueue: async (item: unknown) => {
      enqueued.push(item);
      return "outbox-1";
    },
  } as unknown as Tx;
  return { tx, enqueued };
}

function create(
  connector: Connector,
  args: Record<string, unknown>,
  tx: Tx,
  principal = caller,
  tool = "feishu_work_orders_create",
) {
  return connector.execute({ tool, args, traceId: "trace" }, principal, tx);
}

const creates = (feishu: ReturnType<typeof createFakeFeishu>) =>
  feishu.calls().filter((request) => request.url.includes("/records?client_token="));
/** Lets everything that is ready run, without moving a fake clock. */
const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

/** The error a call ends with; fails the test when the call succeeds. */
async function thrown(call: Promise<unknown>): Promise<Error> {
  try {
    await call;
  } catch (error) {
    expect(error).toBeInstanceOf(Error);
    return error as Error;
  }
  throw new Error("the call did not throw");
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("feishu-connector 验收 1: 按表生成工具", () => {
  test("标准设置没有问题，工具按表生成，建连接器不发请求", () => {
    expect(checkFeishuSettings(standard())).toEqual([]);

    const fake = vi.fn();
    const global = vi.fn();
    vi.stubGlobal("fetch", global);
    const connector = createFeishuConnector({
      settings: standard(),
      env: {},
      fetch: fake as unknown as typeof fetch,
    });
    expect(connector.system).toBe("feishu");
    const tools = connector.tools();
    expect(tools.map((tool) => tool.name).sort()).toEqual([
      "feishu_downtime_search",
      "feishu_work_orders_create",
      "feishu_work_orders_search",
    ]);
    const effect = Object.fromEntries(tools.map((tool) => [tool.name, tool.effect]));
    expect(effect).toEqual({
      feishu_downtime_search: "read",
      feishu_work_orders_search: "read",
      feishu_work_orders_create: "write",
    });
    expect(fake).not.toHaveBeenCalled();
    expect(global).not.toHaveBeenCalled();
  });

  test("不给 fetch、env 是空对象也不抛错，全局 fetch 没被调用", () => {
    const global = vi.fn();
    vi.stubGlobal("fetch", global);
    const connector = createFeishuConnector({ settings: standard(), env: {} });
    connector.tools();
    expect(global).not.toHaveBeenCalled();
  });

  test("工具的 input 服务端编得过", () => {
    const connector = createFeishuConnector({ settings: standard(), env: {} });
    const registry = compileToolRegistry([connector]);
    expect([...registry.keys()].sort()).toEqual([
      "feishu_downtime_search",
      "feishu_work_orders_create",
      "feishu_work_orders_search",
    ]);
  });
});

describe("feishu-connector 验收 2: 设置写错报位置和原因", () => {
  type Settings = ReturnType<typeof standard>;
  const changed = (change: (settings: Settings) => void): Settings => {
    const settings = standard();
    change(settings);
    return settings;
  };

  test.each([
    ["undefined", undefined],
    ["字符串", "feishu"],
    ["数组", []],
    ["null", null],
  ])("整个设置是%s：invalid_shape、空路径", (_name, value) => {
    expect(checkFeishuSettings(value)).toEqual([{ path: [], reason: "invalid_shape" }]);
  });

  test("多出的键报 unknown_key，带键名和所在那一层", () => {
    expect(checkFeishuSettings(changed((settings) => void (settings.appSecret = "x")))).toEqual([
      { path: [], reason: "unknown_key", key: "appSecret" },
    ]);
    expect(
      checkFeishuSettings(changed((settings) => void (settings.tables[0]!.baseUrl = "x"))),
    ).toEqual([{ path: ["tables", 0], reason: "unknown_key", key: "baseUrl" }]);
    expect(
      checkFeishuSettings(changed((settings) => void (settings.tables[0]!.fields[1]!.unit = "x"))),
    ).toEqual([{ path: ["tables", 0, "fields", 1], reason: "unknown_key", key: "unit" }]);
  });

  const invalid: [string, (settings: Settings) => void, (string | number)[]][] = [
    ["去掉 tenantId", (s) => void delete s.tenantId, ["tenantId"]],
    ["appId 改成 abc", (s) => void (s.appId = "abc"), ["appId"]],
    ["tables 改成空数组", (s) => void (s.tables = []), ["tables"]],
    [
      "第 1 张表的别名和第 0 张重复",
      (s) => void (s.tables[1]!.name = "downtime"),
      ["tables", 1, "name"],
    ],
    [
      "列名叫 record_id",
      (s) => void (s.tables[0]!.fields[1]!.name = "record_id"),
      ["tables", 0, "fields", 1, "name"],
    ],
    [
      "列的类型是 user",
      (s) => void (s.tables[0]!.fields[2]!.type = "user"),
      ["tables", 0, "fields", 2, "type"],
    ],
    [
      "单选列去掉 options",
      (s) => void delete s.tables[0]!.fields[2]!.options,
      ["tables", 0, "fields", 2, "options"],
    ],
    [
      "单选列的 options 有重复",
      (s) => void (s.tables[0]!.fields[2]!.options = ["换型", "换型"]),
      ["tables", 0, "fields", 2, "options"],
    ],
    [
      "文本列写了 options",
      (s) => void (s.tables[0]!.fields[0]!.options = ["a"]),
      ["tables", 0, "fields", 0, "options"],
    ],
    [
      "filterable 不是布尔",
      (s) => void (s.tables[0]!.fields[0]!.filterable = "yes"),
      ["tables", 0, "fields", 0, "filterable"],
    ],
    [
      "同一张表里两列的名字重复",
      (s) => void (s.tables[0]!.fields[1]!.name = "asset_id"),
      ["tables", 0, "fields", 1, "name"],
    ],
    [
      "同一张表里两列的飞书列名重复",
      (s) => void (s.tables[0]!.fields[1]!.column = "设备编号"),
      ["tables", 0, "fields", 1, "column"],
    ],
    ["表不是对象", (s) => void (s.tables[1] = "x" as never), ["tables", 1]],
    ["tableId 格式不对", (s) => void (s.tables[0]!.tableId = "AAAA1111"), ["tables", 0, "tableId"]],
    [
      "appToken 带斜杠",
      (s) => void (s.tables[0]!.appToken = "bascn/../x"),
      ["tables", 0, "appToken"],
    ],
    ["writable 不是布尔", (s) => void (s.tables[1]!.writable = 1), ["tables", 1, "writable"]],
    ["fields 是空数组", (s) => void (s.tables[0]!.fields = []), ["tables", 0, "fields"]],
  ];
  test.each(invalid)("%s：invalid_shape，路径到那个键", (_name, change, path) => {
    expect(checkFeishuSettings(changed(change))).toEqual([{ path, reason: "invalid_shape" }]);
  });

  test("两处问题一次都返回", () => {
    const found = checkFeishuSettings(
      changed((settings) => {
        settings.appSecret = "x";
        settings.appId = "abc";
      }),
    );
    expect(found).toHaveLength(2);
    expect(found).toContainEqual({ path: [], reason: "unknown_key", key: "appSecret" });
    expect(found).toContainEqual({ path: ["appId"], reason: "invalid_shape" });
  });

  test("问题里不带设置里写的值", () => {
    const found = checkFeishuSettings(
      changed((settings) => {
        settings.appId = "SENTINEL-value-1";
        settings.tables[0]!.fields[0]!.column = "";
        settings.tables[0]!.fields[2]!.options = ["SENTINEL-value-2", "SENTINEL-value-2"];
      }),
    );
    expect(found).toHaveLength(3);
    expect(JSON.stringify(found)).not.toContain("SENTINEL-value");
  });

  test("对任何 JSON 值都不抛错", () => {
    const odd: unknown[] = [
      0,
      true,
      {},
      { tables: {} },
      { tables: [null, 1, "x", []] },
      { tables: [{ fields: [null, 1, { options: {} }] }] },
      { appId: {}, tenantId: [], tables: [{ name: 1, fields: "x" }] },
    ];
    for (const value of odd) expect(checkFeishuSettings(value).length).toBeGreaterThan(0);
  });
});

describe("feishu-connector 验收 4: 查询返回约定的行", () => {
  const started = Date.parse("2026-12-01T03:04:05.678Z");
  const twoRecords = () =>
    searchOk([
      {
        record_id: "rec1",
        fields: {
          设备编号: segments("BG-", "01"),
          停机分钟: 30,
          原因: "换型",
          开始时间: started,
        },
      },
      { record_id: "rec2", fields: { 设备编号: segments("DA-02") } },
    ]);

  test("两条记录翻成配置的列名和约定的值", async () => {
    const { feishu, connector } = setup();
    feishu.onApi(twoRecords);
    expect(await search(connector)).toEqual({
      data: [
        {
          record_id: "rec1",
          asset_id: "BG-01",
          minutes: 30,
          reason: "换型",
          started_at: "2026-12-01T03:04:05.678Z",
        },
        { record_id: "rec2", asset_id: "DA-02", minutes: null, reason: null, started_at: null },
      ],
    });
  });

  test("查询请求的方法、地址和请求体", async () => {
    const { feishu, connector } = setup();
    feishu.onApi(twoRecords);
    await search(connector);
    const [request] = feishu.calls();
    expect(feishu.calls()).toHaveLength(1);
    expect(request!.method).toBe("POST");
    expect(request!.url).toBe(`${SEARCH_URL}?page_size=100`);
    expect(JSON.parse(request!.body)).toEqual({
      field_names: ["设备编号", "停机分钟", "原因", "开始时间"],
    });
  });

  test("单选格子里的值不在清单里时照样返回", async () => {
    const { feishu, connector } = setup();
    feishu.onApi(() => searchOk([{ record_id: "rec1", fields: { 原因: "不在清单里" } }]));
    const result = (await search(connector)) as { data: Record<string, unknown>[] };
    expect(result.data[0]!.reason).toBe("不在清单里");
  });
});

describe("feishu-connector 验收 5: 条件翻成飞书的筛选", () => {
  test("equals、from、before 和 limit", async () => {
    const { feishu, connector } = setup();
    await search(connector, {
      where: [
        { field: "asset_id", equals: "BG-01" },
        { field: "minutes", equals: "30" },
        { field: "started_at", from: "2026-11-30", before: "2026-12-02" },
      ],
      limit: 20,
    });
    const [request] = feishu.calls();
    expect(request!.url).toBe(`${SEARCH_URL}?page_size=20`);
    expect(JSON.parse(request!.body).filter).toEqual({
      conjunction: "and",
      conditions: [
        { field_name: "设备编号", operator: "is", value: ["BG-01"] },
        { field_name: "停机分钟", operator: "is", value: ["30"] },
        { field_name: "开始时间", operator: "isLess", value: ["ExactDate", "1796212800000"] },
      ],
      children: [
        {
          conjunction: "or",
          conditions: [
            { field_name: "开始时间", operator: "is", value: ["ExactDate", "1796040000000"] },
            {
              field_name: "开始时间",
              operator: "isGreater",
              value: ["ExactDate", "1796040000000"],
            },
          ],
        },
      ],
    });
  });

  test("on 没有 children", async () => {
    const { feishu, connector } = setup();
    await search(connector, { where: [{ field: "started_at", on: "2026-12-01" }] });
    expect(JSON.parse(feishu.calls()[0]!.body).filter).toEqual({
      conjunction: "and",
      conditions: [
        { field_name: "开始时间", operator: "is", value: ["ExactDate", "1796126400000"] },
      ],
    });
  });

  test("单选列标了 filterable 以后能当条件", async () => {
    const settings = standard();
    settings.tables[0]!.fields[2]!.filterable = true;
    const { feishu, connector } = setup({ settings });
    await search(connector, { where: [{ field: "reason", equals: "换型" }] });
    expect(JSON.parse(feishu.calls()[0]!.body).filter.conditions).toEqual([
      { field_name: "原因", operator: "is", value: ["换型"] },
    ]);
  });
});

describe("feishu-connector 验收 6: 不合格的查询和超上限", () => {
  const nine = Array.from({ length: 9 }, () => ({ field: "asset_id", equals: "BG-01" }));
  const bad: [string, Record<string, unknown>][] = [
    ["多一个键 page", { page: 2 }],
    ["limit 是 0", { limit: 0 }],
    ["limit 是 501", { limit: 501 }],
    ["limit 是 1.5", { limit: 1.5 }],
    ["limit 是字符串", { limit: "10" }],
    ["limit 是 null", { limit: null }],
    ["where 是 null", { where: null }],
    ["日期列只有 field", { where: [{ field: "started_at" }] }],
    ["where 有 9 条", { where: nine }],
    ["where 不是数组", { where: { field: "asset_id", equals: "BG-01" } }],
    ["field 是没配置的列名", { where: [{ field: "nosuch", equals: "x" }] }],
    ["只有 field", { where: [{ field: "asset_id" }] }],
    ["多一个键 after", { where: [{ field: "started_at", from: "2026-12-01", after: "x" }] }],
    ["field 没标 filterable", { where: [{ field: "reason", equals: "换型" }] }],
    ["数字列的 equals 不是数字", { where: [{ field: "minutes", equals: "x" }] }],
    ["数字列的 equals 是数字不是字符串", { where: [{ field: "minutes", equals: 30 }] }],
    ["日期列写 equals", { where: [{ field: "started_at", equals: "2026-12-01" }] }],
    ["文本列写 on", { where: [{ field: "asset_id", on: "2026-12-01" }] }],
    [
      "on 和 from 同时写",
      { where: [{ field: "started_at", on: "2026-12-01", from: "2026-12-01" }] },
    ],
    ["日期写成斜杠", { where: [{ field: "started_at", on: "2026/12/01" }] }],
    ["日期不存在", { where: [{ field: "started_at", on: "2026-02-30" }] }],
    ["条件不是对象", { where: ["asset_id"] }],
  ];
  test.each(bad)("%s：feishu_invalid_input，不发请求", async (_name, args) => {
    const { feishu, connector } = setup();
    expect((await thrown(search(connector, args))).message).toBe("feishu_invalid_input");
    expect(feishu.requests).toHaveLength(0);
  });

  test("单选列的 equals 不在选项里：拒绝，不发请求", async () => {
    const settings = standard();
    settings.tables[0]!.fields[2]!.filterable = true;
    const { feishu, connector } = setup({ settings });
    const error = await thrown(
      search(connector, { where: [{ field: "reason", equals: "没有这个选项" }] }),
    );
    expect(error.message).toBe("feishu_invalid_input");
    expect(feishu.requests).toHaveLength(0);
  });

  test("还有下一页，或返回的行比 limit 多：feishu_too_many_rows", async () => {
    const { feishu, connector } = setup();
    feishu.onApi(() => searchOk([{ record_id: "rec1", fields: {} }], true));
    expect((await thrown(search(connector))).message).toBe("feishu_too_many_rows");
    feishu.onApi(() =>
      searchOk([
        { record_id: "rec1", fields: {} },
        { record_id: "rec2", fields: {} },
      ]),
    );
    expect((await thrown(search(connector, { limit: 1 }))).message).toBe("feishu_too_many_rows");
  });

  test.each([
    ["数字格子是字符串", { 停机分钟: "abc" }],
    ["文本格子不是分段的数组", { 设备编号: 5 }],
    ["日期格子不是数字", { 开始时间: "2026-12-01" }],
    ["单选格子不是字符串", { 原因: 3 }],
  ])("%s：feishu_bad_value", async (_name, fields) => {
    const { feishu, connector } = setup();
    feishu.onApi(() => searchOk([{ record_id: "rec1", fields }]));
    expect((await thrown(search(connector))).message).toBe("feishu_bad_value");
  });

  test("飞书应答失败时，报错只有原因词和错误码，不带飞书的文字", async () => {
    const { feishu, connector } = setup();
    feishu.onApi(() => failure(1254045));
    const error = await thrown(search(connector));
    expect(error.message).toMatch(/^feishu_[a-z_]+( \d+)?$/);
    expect(error.message).toBe("feishu_rejected 1254045");
    for (const marker of ["SENTINEL-msg-4d1b", "SENTINEL-detail-8e2c"]) {
      expect(error.message).not.toContain(marker);
      expect(String(error.stack)).not.toContain(marker);
    }
    expect(Object.keys(error)).toEqual([]);
    expect(error.cause).toBeUndefined();
  });
});

describe("feishu-connector 验收 7: 别的租户不发请求", () => {
  test("查询：feishu_wrong_tenant，换令牌的请求也没有", async () => {
    const { feishu, connector } = setup();
    const error = await thrown(search(connector, {}, { ...caller, tenantId: "t2" }));
    expect(error.message).toBe("feishu_wrong_tenant");
    expect(feishu.requests).toHaveLength(0);
  });

  test("新增：feishu_wrong_tenant，不入发件箱", async () => {
    const { feishu, connector } = setup();
    const { tx, enqueued } = recordingTx();
    const error = await thrown(
      create(connector, { asset_id: "BG-01", summary: "更换劈刀" }, tx, {
        ...caller,
        tenantId: "t2",
      }),
    );
    expect(error.message).toBe("feishu_wrong_tenant");
    expect(enqueued).toHaveLength(0);
    expect(feishu.requests).toHaveLength(0);
  });

  test("投递别的租户的消息：rejected，不发请求", async () => {
    const { feishu, connector } = setup();
    expect(await deliver(connector, message({ tenantId: "t2" }))).toEqual({
      kind: "rejected",
      message: "feishu_wrong_tenant",
      response: { reason: "feishu_wrong_tenant" },
    });
    expect(feishu.requests).toHaveLength(0);
  });
});

describe("feishu-connector 验收 9: 新增只入发件箱", () => {
  test("入发件箱一次，返回将要写进去的行，不调飞书", async () => {
    const { feishu, connector } = setup({ now: () => 1_765_000_000_000 });
    const { tx, enqueued } = recordingTx();
    const result = await create(connector, { asset_id: "BG-01", summary: "更换劈刀" }, tx);
    expect(enqueued).toEqual([
      {
        system: "feishu",
        operation: "bitable.create",
        payload: {
          table: "work_orders",
          fields: { asset_id: "BG-01", summary: "更换劈刀" },
          enqueued_at: 1_765_000_000_000,
        },
      },
    ]);
    expect(result).toEqual({ data: { asset_id: "BG-01", summary: "更换劈刀", due: null } });
    expect(feishu.requests).toHaveLength(0);
  });

  const ok = { asset_id: "BG-01", summary: "更换劈刀" };
  test.each<[string, Record<string, unknown>]>([
    ["缺 summary", { asset_id: "BG-01" }],
    ["summary 是 null", { ...ok, summary: null }],
    ["due 是 null", { ...ok, due: null }],
    ["summary 是空字符串", { ...ok, summary: "" }],
    ["多一个键 status", { ...ok, status: "open" }],
    ["due 不是完整的时刻", { ...ok, due: "2026-12-05" }],
    ["due 是不存在的时刻", { ...ok, due: "2026-02-30T00:00:00.000Z" }],
    ["asset_id 是数字", { ...ok, asset_id: 7 }],
    ["summary 超过 10000 个字符", { ...ok, summary: "x".repeat(10_001) }],
    ["一列都没给", {}],
  ])("%s：feishu_invalid_input，不入发件箱", async (_name, args) => {
    const { feishu, connector } = setup();
    const { tx, enqueued } = recordingTx();
    expect((await thrown(create(connector, args, tx))).message).toBe("feishu_invalid_input");
    expect(enqueued).toHaveLength(0);
    expect(feishu.requests).toHaveLength(0);
  });

  test("没标可写的表没有新增工具", async () => {
    const { connector } = setup();
    const { tx, enqueued } = recordingTx();
    await thrown(create(connector, { asset_id: "BG-01" }, tx, caller, "feishu_downtime_create"));
    expect(enqueued).toHaveLength(0);
  });

  test("单选列的值要在选项里；数字列收数字", async () => {
    const settings = standard();
    settings.tables[0]!.writable = true;
    const { connector } = setup({ settings });
    const { tx, enqueued } = recordingTx();
    const tool = "feishu_downtime_create";
    const error = await thrown(create(connector, { reason: "没有这个选项" }, tx, caller, tool));
    expect(error.message).toBe("feishu_invalid_input");
    expect(
      (await thrown(create(connector, { minutes: Number.NaN }, tx, caller, tool))).message,
    ).toBe("feishu_invalid_input");
    expect((await thrown(create(connector, { minutes: "30" }, tx, caller, tool))).message).toBe(
      "feishu_invalid_input",
    );
    expect(enqueued).toHaveLength(0);
    await create(connector, { reason: "换型", minutes: 12.5 }, tx, caller, tool);
    expect(enqueued).toHaveLength(1);
  });
});

describe("feishu-connector 验收 10: 投递带防重值", () => {
  test("成功：结果带记录编号和追踪号，请求的地址和请求体照约定", async () => {
    const { feishu, connector } = setup();
    feishu.onApi(() => createOk("recXYZ", "L1"));
    expect(await deliver(connector)).toEqual({
      kind: "delivered",
      response: { record_id: "recXYZ", log_id: "L1" },
    });
    const [request] = feishu.calls();
    expect(feishu.calls()).toHaveLength(1);
    expect(request!.method).toBe("POST");
    expect(request!.url).toBe(CREATE_URL);
    expect(JSON.parse(request!.body)).toEqual({
      fields: { 设备编号: "BG-01", 工单内容: "更换劈刀", 计划日期: 1796428800000 },
    });
  });

  test("没有追踪号的响应头时结果里不带 log_id", async () => {
    const { feishu, connector } = setup();
    feishu.onApi(() => createOk("recXYZ"));
    expect(await deliver(connector)).toEqual({
      kind: "delivered",
      response: { record_id: "recXYZ" },
    });
  });
});

describe("feishu-connector 验收 11: 应答分成重试和失败", () => {
  const outcome = async (answer: () => Response | Promise<Response>) => {
    const { feishu, connector } = setup();
    feishu.onApi(answer);
    const result = await deliver(connector);
    expect(JSON.stringify(result)).not.toContain("SENTINEL");
    return result;
  };
  const failed = (kind: string, reason: string, code?: number, logId: string | null = "L1") => ({
    kind,
    message: reason,
    response: {
      reason,
      ...(code === undefined ? {} : { code }),
      ...(logId === null ? {} : { log_id: logId }),
    },
  });

  test.each([
    [99991400, 429],
    [1254290, 200],
    [1254291, 400],
    [1254607, 400],
    [1255040, 504],
  ])("code %i（HTTP %i）：retryable、feishu_busy", async (code, status) => {
    expect(await outcome(() => failure(code, { status, logId: "L1" }))).toEqual(
      failed("retryable", "feishu_busy", code),
    );
  });

  test("HTTP 502 且响应体不是 JSON：retryable、feishu_busy", async () => {
    const answer = () =>
      new Response("<html>bad gateway</html>", { status: 502, headers: { "x-tt-logid": "L1" } });
    expect(await outcome(answer)).toEqual(failed("retryable", "feishu_busy"));
  });

  test("直接断开连接：retryable、feishu_unreachable", async () => {
    expect(await outcome(() => Promise.reject(new TypeError("fetch failed")))).toEqual(
      failed("retryable", "feishu_unreachable", undefined, null),
    );
  });

  test("不应答直到超时：15 秒时 retryable、feishu_unreachable", async () => {
    vi.useFakeTimers();
    const { feishu, connector } = setup();
    feishu.onApi(hang);
    const result = deliver(connector);
    let settled = false;
    void result.then(() => (settled = true));
    await vi.advanceTimersByTimeAsync(14_999);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await result).toEqual(failed("retryable", "feishu_unreachable", undefined, null));
    expect(creates(feishu)[0]!.signal?.aborted).toBe(true);
  });

  test.each([
    [99991403, 429, "feishu_quota_exceeded"],
    [99991672, 400, "feishu_forbidden"],
    [1254302, 403, "feishu_forbidden"],
    [1254304, 403, "feishu_forbidden"],
    [1254045, 200, "feishu_rejected"],
    [1255006, 400, "feishu_rejected"],
  ])("code %i（HTTP %i）：rejected、%s", async (code, status, reason) => {
    expect(await outcome(() => failure(code, { status, logId: "L1" }))).toEqual(
      failed("rejected", reason, code),
    );
  });

  test("HTTP 200 且响应体是空对象：rejected、feishu_rejected", async () => {
    expect(await outcome(() => json({}, { logId: "L1" }))).toEqual(
      failed("rejected", "feishu_rejected"),
    );
  });

  test("重复提交 1254608：算已投递，没有记录编号", async () => {
    expect(await outcome(() => failure(1254608, { status: 403, logId: "L1" }))).toEqual({
      kind: "delivered",
      response: { duplicate: true, log_id: "L1" },
    });
  });

  test.each<[string, OutboxDelivery, string]>([
    ["operation 不认识", message({ operation: "bitable.update" }), "feishu_unknown_operation"],
    ["表没标可写", message({}, { table: "downtime" }), "feishu_unknown_table"],
    ["表不存在", message({}, { table: "nosuch" }), "feishu_unknown_table"],
    ["payload 不是对象", message({ payload: "x" }), "feishu_unknown_table"],
    [
      "多一个没配置的列",
      message({}, { fields: { asset_id: "BG-01", summary: "s", status: "open" } }),
      "feishu_invalid_input",
    ],
    ["缺必填的列", message({}, { fields: { asset_id: "BG-01" } }), "feishu_invalid_input"],
    ["没有 enqueued_at", message({}, { enqueued_at: undefined }), "feishu_invalid_input"],
    ["enqueued_at 是字符串", message({}, { enqueued_at: "0" }), "feishu_invalid_input"],
  ])("%s：rejected，不发请求", async (_name, item, reason) => {
    const { feishu, connector } = setup();
    expect(await deliver(connector, item)).toEqual({
      kind: "rejected",
      message: reason,
      response: { reason },
    });
    expect(feishu.requests).toHaveLength(0);
  });

  test("入箱超过 1 小时不再发；正好 1 小时照常发", async () => {
    let now = 1_765_000_000_000;
    const { feishu, connector } = setup({ now: () => now });
    feishu.onApi(() => createOk("recXYZ"));
    const item = message({}, { enqueued_at: now });
    now += 3_600_001;
    expect(await deliver(connector, item)).toEqual({
      kind: "rejected",
      message: "feishu_outcome_unknown",
      response: { reason: "feishu_outcome_unknown" },
    });
    expect(feishu.requests).toHaveLength(0);
    now -= 1;
    expect((await deliver(connector, item)).kind).toBe("delivered");
    expect(creates(feishu)).toHaveLength(1);
  });
});

describe("feishu-connector 验收 12: 重试用同一个防重值", () => {
  test("三次投递的地址和请求体字节相同，键序不同也一样", async () => {
    const { feishu, connector } = setup();
    feishu.onApi((_request, index) => (index < 2 ? failure(1254607) : createOk("recXYZ")));
    const first = { asset_id: "BG-01", due: "2026-12-05T00:00:00.000Z", summary: "更换劈刀" };
    const later = { due: "2026-12-05T00:00:00.000Z", summary: "更换劈刀", asset_id: "BG-01" };
    const enqueued_at = Date.now();
    const results = [];
    for (const [attempt, fields] of [first, later, later].entries())
      results.push(
        await deliver(connector, message({ attempt: attempt + 1 }, { fields, enqueued_at })),
      );
    expect(results.map((result) => result.kind)).toEqual(["retryable", "retryable", "delivered"]);
    const sent = creates(feishu);
    expect(sent).toHaveLength(3);
    expect(new Set(sent.map((request) => request.url))).toEqual(new Set([CREATE_URL]));
    expect(new Set(sent.map((request) => request.body)).size).toBe(1);
  });

  test("读不重试，各种失败分得清", async () => {
    const { feishu, connector } = setup();
    feishu.onApi(() => failure(1254607));
    expect((await thrown(search(connector))).message).toBe("feishu_busy 1254607");
    expect(feishu.calls()).toHaveLength(1);
    feishu.onApi(() => failure(99991403, { status: 429 }));
    expect((await thrown(search(connector))).message).toBe("feishu_quota_exceeded 99991403");
    feishu.onApi(() => failure(1254302));
    expect((await thrown(search(connector))).message).toBe("feishu_forbidden 1254302");
    feishu.onApi(() => new Response("<html>bad gateway</html>", { status: 502 }));
    expect((await thrown(search(connector))).message).toBe("feishu_busy");
    feishu.onApi(() => {
      throw new TypeError("fetch failed");
    });
    expect((await thrown(search(connector))).message).toBe("feishu_unreachable");
    expect(feishu.calls()).toHaveLength(5);
  });
});

describe("feishu-connector 验收 13: 令牌按有效期缓存", () => {
  test("两次查询只换一次令牌，令牌只在 Authorization 头里", async () => {
    const { feishu, connector } = setup();
    await search(connector);
    await search(connector);
    expect(feishu.tokens()).toHaveLength(1);
    const [request] = feishu.tokens();
    expect(request!.url).toBe(TOKEN_URL);
    expect(request!.method).toBe("POST");
    expect(request!.headers["content-type"]).toContain("application/x-www-form-urlencoded");
    const form = new URLSearchParams(request!.body);
    expect(Object.fromEntries(form.entries())).toEqual({
      grant_type: "client_credentials",
      client_id: "cli_a1b2c3d4e5f6",
      client_secret: SECRET,
    });
    expect(feishu.calls().map((call) => call.headers.authorization)).toEqual([
      `Bearer ${TOKEN}`,
      `Bearer ${TOKEN}`,
    ]);
  });

  test("离到期不到 5 分钟时重新换", async () => {
    let now = 1_000_000;
    const { feishu, connector } = setup({ now: () => now });
    await search(connector);
    now += 6_900_000;
    await search(connector);
    expect(feishu.tokens()).toHaveLength(1);
    now += 1_000;
    await search(connector);
    expect(feishu.tokens()).toHaveLength(2);
  });

  test("同时发起 5 个查询只换一次令牌", async () => {
    const { feishu, connector } = setup();
    await Promise.all(Array.from({ length: 5 }, () => search(connector)));
    expect(feishu.tokens()).toHaveLength(1);
    expect(feishu.calls()).toHaveLength(5);
  });
});

describe("feishu-connector 验收 14: 令牌失效自动换一次", () => {
  const NEW = "t-SENTINEL-token-new";
  const issue = (feishu: ReturnType<typeof createFakeFeishu>) =>
    feishu.onToken((_request, index) => tokenOk(index === 0 ? TOKEN : NEW));

  test("飞书说令牌无效：换一个新的，把查询重发一次", async () => {
    const { feishu, connector } = setup();
    issue(feishu);
    feishu.onApi((request) =>
      request.headers.authorization === `Bearer ${NEW}` ? searchOk([]) : failure(99991663),
    );
    expect(await search(connector)).toEqual({ data: [] });
    expect(feishu.tokens()).toHaveLength(2);
    expect(feishu.calls().map((call) => call.headers.authorization)).toEqual([
      `Bearer ${TOKEN}`,
      `Bearer ${NEW}`,
    ]);
  });

  test("新令牌也无效：feishu_forbidden，不再多发", async () => {
    const { feishu, connector } = setup();
    issue(feishu);
    feishu.onApi(() => failure(99991663));
    expect((await thrown(search(connector))).message).toBe("feishu_forbidden 99991663");
    expect(feishu.calls()).toHaveLength(2);
    expect(feishu.tokens()).toHaveLength(2);
  });

  test("两个查询同时收到令牌无效：换令牌总共两次", async () => {
    const { feishu, connector } = setup();
    issue(feishu);
    feishu.onApi((request) =>
      request.headers.authorization === `Bearer ${NEW}` ? searchOk([]) : failure(99991663),
    );
    await Promise.all([search(connector), search(connector)]);
    expect(feishu.tokens()).toHaveLength(2);
    expect(feishu.calls()).toHaveLength(4);
  });

  test.each([
    ["code 非 0", () => json({ code: 20050, error: "SENTINEL-msg-4d1b" })],
    ["HTTP 500", () => new Response("oops", { status: 500 })],
    ["没有 access_token", () => json({ code: 0, expires_in: 7200 })],
    ["连接失败", () => Promise.reject(new TypeError("fetch failed"))],
  ])("换令牌失败（%s）：feishu_auth_failed，恢复后再调重新换", async (_name, broken) => {
    const { feishu, connector } = setup();
    feishu.onToken(broken);
    expect((await thrown(search(connector))).message).toBe("feishu_auth_failed");
    expect(feishu.calls()).toHaveLength(0);
    feishu.onToken(() => tokenOk());
    expect(await search(connector)).toEqual({ data: [] });
    expect(feishu.tokens()).toHaveLength(2);
  });

  test("换令牌失败时投递：retryable、feishu_auth_failed，不发新增请求", async () => {
    const { feishu, connector } = setup();
    feishu.onToken(() => json({ code: 20050 }));
    expect(await deliver(connector)).toEqual({
      kind: "retryable",
      message: "feishu_auth_failed",
      response: { reason: "feishu_auth_failed" },
    });
    expect(feishu.calls()).toHaveLength(0);
    feishu.onToken(() => tokenOk());
    feishu.onApi(() => createOk("recXYZ"));
    expect((await deliver(connector)).kind).toBe("delivered");
  });

  test("投递时飞书说令牌无效：换一个新的重发一次，防重值不变", async () => {
    const { feishu, connector } = setup();
    issue(feishu);
    feishu.onApi((request) =>
      request.headers.authorization === `Bearer ${NEW}` ? createOk("recXYZ") : failure(99991663),
    );
    expect((await deliver(connector)).kind).toBe("delivered");
    expect(creates(feishu).map((request) => request.url)).toEqual([CREATE_URL, CREATE_URL]);
  });

  test("没设密钥：feishu_auth_failed，不发请求", async () => {
    const { feishu, connector } = setup({ env: {} });
    expect((await thrown(search(connector))).message).toBe("feishu_auth_failed");
    expect(feishu.requests).toHaveLength(0);
  });
});

describe("feishu-connector 验收 15: 密钥和令牌不外泄", () => {
  test("结果、报错、标准输出和标准错误里都没有密钥和令牌", async () => {
    const written: string[] = [];
    const record = (chunk: unknown): boolean => {
      written.push(String(chunk));
      return true;
    };
    vi.spyOn(process.stdout, "write").mockImplementation(record);
    vi.spyOn(process.stderr, "write").mockImplementation(record);
    for (const method of ["log", "info", "warn", "error", "debug"] as const)
      vi.spyOn(console, method).mockImplementation(
        (...parts) => void written.push(parts.join(" ")),
      );

    const seen: unknown[] = [];
    const run = async (work: () => Promise<unknown>): Promise<void> => {
      try {
        seen.push(await work());
      } catch (error) {
        seen.push({ message: (error as Error).message, stack: (error as Error).stack });
        seen.push(Object.entries(error as object));
      }
    };
    const { feishu, connector } = setup();
    const { tx } = recordingTx();
    const answers: (() => Response | Promise<Response>)[] = [
      () => searchOk([{ record_id: "rec1", fields: { 设备编号: segments("BG-01") } }]),
      () => failure(1254045),
      () => searchOk([{ record_id: "rec1", fields: { 停机分钟: "abc" } }]),
      () => failure(99991663),
      () => failure(99991663),
      () => Promise.reject(new TypeError(`fetch failed ${SECRET} ${TOKEN}`)),
    ];
    for (const answer of answers) {
      feishu.onApi(answer);
      await run(() => search(connector));
    }
    await run(() => search(connector, { where: [{ field: "asset_id", equals: 5 }] }));
    await run(() => create(connector, { asset_id: "BG-01", summary: "更换劈刀" }, tx));
    const writes: (() => Response | Promise<Response>)[] = [
      () => createOk("recXYZ", "L1"),
      () => failure(1254607, { logId: "L1" }),
      () => failure(1254302, { logId: "L1" }),
      () => failure(1254608, { status: 403, logId: "L1" }),
      () => failure(99991663),
      () => Promise.reject(new TypeError(`fetch failed ${SECRET} ${TOKEN}`)),
    ];
    for (const answer of writes) {
      feishu.onApi(answer);
      await run(() => deliver(connector));
    }
    feishu.onToken(() => json({ code: 20050, error_description: SECRET }));
    await run(() => deliver(connector));
    await run(() => search(connector));

    const everything = JSON.stringify(seen) + written.join("\n");
    expect(everything).not.toContain(SECRET);
    expect(everything).not.toContain("t-SENTINEL-token");
    expect(everything).not.toContain("SENTINEL-msg-4d1b");
    expect(everything).not.toContain("SENTINEL-detail-8e2c");
    expect(seen.length).toBeGreaterThan(15);

    expect(feishu.requests.length).toBeGreaterThan(10);
    for (const request of feishu.requests) {
      const isToken = request.url === TOKEN_URL;
      expect(
        isToken || request.url.startsWith("https://open.feishu.cn/open-apis/bitable/v1/apps/"),
      ).toBe(true);
      expect(request.redirect).toBe("error");
      expect(request.url).not.toContain("SENTINEL");
      if (isToken) {
        expect(request.headers.authorization).toBeUndefined();
        expect(request.body).not.toContain("t-SENTINEL-token");
      } else {
        expect(request.body).not.toContain("SENTINEL");
        const { authorization, ...others } = request.headers;
        expect(authorization).toMatch(/^Bearer t-SENTINEL-token-/);
        expect(JSON.stringify(others)).not.toContain("SENTINEL");
      }
    }
  });

  test("输入里的地址和路径不改变请求发到哪", async () => {
    const { feishu, connector } = setup();
    for (const evil of ["https://evil.example/x", "../../auth", "x?client_token=1&a=b#c"]) {
      await search(connector, { where: [{ field: "asset_id", equals: evil }] });
      feishu.onApi(() => createOk("recXYZ"));
      await deliver(connector, message({}, { fields: { asset_id: evil, summary: evil } }));
      feishu.onApi(() => searchOk([]));
    }
    expect(new Set(feishu.calls().map((request) => request.url))).toEqual(
      new Set([`${SEARCH_URL}?page_size=100`, CREATE_URL]),
    );
    expect(feishu.calls()).toHaveLength(6);
  });

  test("防重值里的特殊字符不会变成别的查询参数", async () => {
    const { feishu, connector } = setup();
    feishu.onApi(() => createOk("recXYZ"));
    await deliver(connector, message({ idempotencyKey: "a&b=c#d/../e" }));
    const url = new URL(feishu.calls()[0]!.url);
    expect(url.pathname).toBe(
      "/open-apis/bitable/v1/apps/bascnBBBB2222/tables/tblBBBB2222/records",
    );
    expect([...url.searchParams.entries()]).toEqual([["client_token", "a&b=c#d/../e"]]);
    expect(url.hash).toBe("");
  });
});

describe("feishu-connector 验收 16: 同一个多维表格的写排队", () => {
  function gated(settings?: unknown) {
    const { feishu, connector } = setup(settings === undefined ? {} : { settings });
    const gates: ReturnType<typeof gate>[] = [];
    feishu.onApi((request) => {
      const entry = gate(request);
      gates.push(entry);
      return entry.promise;
    });
    return { feishu, connector, gates };
  }
  const extraTable = (appToken: string) => {
    const settings = standard();
    settings.tables.push({
      name: "notes",
      appToken,
      tableId: "tblCCCC3333",
      writable: true,
      fields: [{ name: "note", column: "备注", type: "text" }],
    });
    return settings;
  };
  const note = () => message({ outboxId: "o2" }, { table: "notes", fields: { note: "n" } });

  test("同一张表：一次只发一个，前一个结束才发下一个", async () => {
    const { feishu, connector, gates } = gated();
    const first = deliver(connector);
    const second = deliver(connector, message({ outboxId: "o2", idempotencyKey: "k2" }));
    await settle();
    expect(creates(feishu)).toHaveLength(1);
    gates[0]!.open(createOk("rec1"));
    await first;
    await settle();
    expect(creates(feishu)).toHaveLength(2);
    gates[1]!.open(createOk("rec2"));
    expect(await second).toEqual({ kind: "delivered", response: { record_id: "rec2" } });
  });

  test("同一个 appToken 的两张表也排队", async () => {
    const { feishu, connector, gates } = gated(extraTable("bascnBBBB2222"));
    const first = deliver(connector);
    const second = deliver(connector, note());
    await settle();
    expect(creates(feishu)).toHaveLength(1);
    gates[0]!.open(createOk("rec1"));
    await first;
    await settle();
    expect(creates(feishu)).toHaveLength(2);
    gates[1]!.open(createOk("rec2"));
    await second;
  });

  test("不同 appToken 之间不排队", async () => {
    const { feishu, connector, gates } = gated(extraTable("bascnCCCC3333"));
    const first = deliver(connector);
    const second = deliver(connector, note());
    await settle();
    expect(creates(feishu)).toHaveLength(2);
    gates[0]!.open(createOk("rec1"));
    gates[1]!.open(createOk("rec2"));
    await Promise.all([first, second]);
  });

  test("前一个失败了，后一个照发", async () => {
    const { feishu, connector, gates } = gated();
    const first = deliver(connector);
    const second = deliver(connector, message({ outboxId: "o2", idempotencyKey: "k2" }));
    await settle();
    gates[0]!.open(failure(1254302));
    expect((await first).kind).toBe("rejected");
    await settle();
    expect(creates(feishu)).toHaveLength(2);
    gates[1]!.open(createOk("rec2"));
    expect((await second).kind).toBe("delivered");
  });
});

describe("feishu-connector 验收 17: 每个请求有时限", () => {
  const unreachable = {
    kind: "retryable",
    message: "feishu_unreachable",
    response: { reason: "feishu_unreachable" },
  };
  /** Watches a promise so a test can ask whether it has ended yet. */
  function watch<T>(promise: Promise<T>) {
    const state = { done: false, promise };
    void promise.then(() => (state.done = true));
    return state;
  }
  const after = (ms: number, answer: () => Response) => () =>
    new Promise<Response>((resolve) => setTimeout(() => resolve(answer()), ms));

  test("新增不应答、deadline 是 3 秒后：3 秒时 retryable", async () => {
    vi.useFakeTimers();
    const { feishu, connector } = setup();
    feishu.onApi(hang);
    const result = watch(deliver(connector, message(), { deadlineMs: 3_000 }));
    await vi.advanceTimersByTimeAsync(2_999);
    expect(result.done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await result.promise).toEqual(unreachable);
    expect(creates(feishu)[0]!.signal?.aborted).toBe(true);
  });

  test("新增不应答、signal 在 1 秒时中止：那时 retryable，请求收到中止", async () => {
    vi.useFakeTimers();
    const { feishu, connector } = setup();
    feishu.onApi(hang);
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 1_000);
    const result = watch(deliver(connector, message(), { signal: controller.signal }));
    await vi.advanceTimersByTimeAsync(999);
    expect(result.done).toBe(false);
    expect(creates(feishu)).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(await result.promise).toEqual(unreachable);
    expect(creates(feishu)[0]!.signal?.aborted).toBe(true);
  });

  test("排队中的消息到了 deadline：离队，不发请求", async () => {
    vi.useFakeTimers();
    const { feishu, connector } = setup();
    feishu.onApi(after(4_000, () => createOk("rec1")));
    const first = deliver(connector);
    const second = watch(
      deliver(connector, message({ outboxId: "o2", idempotencyKey: "k2" }), { deadlineMs: 3_000 }),
    );
    await vi.advanceTimersByTimeAsync(2_999);
    expect(second.done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await second.promise).toEqual(unreachable);
    await vi.advanceTimersByTimeAsync(5_000);
    expect((await first).kind).toBe("delivered");
    expect(creates(feishu)).toHaveLength(1);
    const third = deliver(connector, message({ outboxId: "o3", idempotencyKey: "k3" }));
    await vi.advanceTimersByTimeAsync(4_000);
    expect((await third).kind).toBe("delivered");
    expect(
      creates(feishu).map((request) => new URL(request.url).searchParams.get("client_token")),
    ).toEqual([KEY, "k3"]);
  });

  test("排队中的消息被中止：离队，前一条结束后也不发", async () => {
    vi.useFakeTimers();
    const { feishu, connector } = setup();
    feishu.onApi(after(4_000, () => createOk("rec1")));
    const first = deliver(connector);
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 1_000);
    const second = watch(
      deliver(connector, message({ outboxId: "o2", idempotencyKey: "k2" }), {
        signal: controller.signal,
      }),
    );
    await vi.advanceTimersByTimeAsync(999);
    expect(second.done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await second.promise).toEqual(unreachable);
    await vi.advanceTimersByTimeAsync(5_000);
    expect((await first).kind).toBe("delivered");
    expect(creates(feishu)).toHaveLength(1);
  });

  test("排队不吃掉请求自己的 15 秒", async () => {
    vi.useFakeTimers();
    const { feishu, connector } = setup();
    feishu.onApi((request, index) =>
      index === 0 ? after(14_000, () => createOk("rec1"))() : hang(request),
    );
    const first = deliver(connector);
    const second = watch(deliver(connector, message({ outboxId: "o2", idempotencyKey: "k2" })));
    await vi.advanceTimersByTimeAsync(14_000);
    expect((await first).kind).toBe("delivered");
    expect(creates(feishu)).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(14_999);
    expect(second.done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await second.promise).toEqual(unreachable);
  });

  test("查询一直不应答：10 秒时抛 feishu_unreachable", async () => {
    vi.useFakeTimers();
    const { feishu, connector } = setup();
    feishu.onApi(hang);
    const error = thrown(search(connector));
    let settled = false;
    void error.then(() => (settled = true));
    await vi.advanceTimersByTimeAsync(9_999);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect((await error).message).toBe("feishu_unreachable");
    expect(feishu.calls()[0]!.signal?.aborted).toBe(true);
  });

  test("换令牌拖 4 秒、查询不应答：也是从调用起 10 秒", async () => {
    vi.useFakeTimers();
    const { feishu, connector } = setup();
    feishu.onToken(() => new Promise((resolve) => setTimeout(() => resolve(tokenOk()), 4_000)));
    feishu.onApi(hang);
    const error = thrown(search(connector));
    let settled = false;
    void error.then(() => (settled = true));
    await vi.advanceTimersByTimeAsync(9_999);
    expect(settled).toBe(false);
    expect(feishu.calls()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect((await error).message).toBe("feishu_unreachable");
  });

  test("换令牌一直不应答：5 秒时抛 feishu_auth_failed", async () => {
    vi.useFakeTimers();
    const { feishu, connector } = setup();
    feishu.onToken(hang);
    const error = thrown(search(connector));
    let settled = false;
    void error.then(() => (settled = true));
    await vi.advanceTimersByTimeAsync(4_999);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect((await error).message).toBe("feishu_auth_failed");
  });
});

describe("feishu-connector 验收 6: 上限和错误码的边界", () => {
  test("返回的行数正好等于 limit：成功", async () => {
    const { feishu, connector } = setup();
    feishu.onApi(() =>
      searchOk([
        { record_id: "rec1", fields: {} },
        { record_id: "rec2", fields: {} },
      ]),
    );
    const result = (await search(connector, { limit: 2 })) as { data: unknown[] };
    expect(result.data).toHaveLength(2);
  });

  test.each([-1, 1.5, 1e21])("飞书的 code 是 %d：报错里不带它", async (code) => {
    const { feishu, connector } = setup();
    feishu.onApi(() => json({ code, msg: "SENTINEL-msg-4d1b" }));
    const error = await thrown(search(connector));
    expect(error.message).toBe("feishu_rejected");
  });
});

describe("feishu-connector 验收 11: 读不出 code 时看 HTTP 状态码", () => {
  const plain = (status: number) => () =>
    new Response("<html>slow down</html>", { status, headers: { "x-tt-logid": "L1" } });

  test("HTTP 429 且响应体不是 JSON：写是 retryable、读是 feishu_busy", async () => {
    const { feishu, connector } = setup();
    feishu.onApi(plain(429));
    expect(await deliver(connector)).toEqual({
      kind: "retryable",
      message: "feishu_busy",
      response: { reason: "feishu_busy", log_id: "L1" },
    });
    expect((await thrown(search(connector))).message).toBe("feishu_busy");
  });

  test("HTTP 404 且响应体不是 JSON：rejected、feishu_rejected", async () => {
    const { feishu, connector } = setup();
    feishu.onApi(plain(404));
    expect(await deliver(connector)).toMatchObject({
      kind: "rejected",
      message: "feishu_rejected",
    });
  });
});

describe("feishu-connector 验收 14: 令牌无效的应答来得晚", () => {
  test("别的请求已经换过令牌：不丢新令牌，换令牌总共两次", async () => {
    const NEW = "t-SENTINEL-token-new";
    const { feishu, connector } = setup();
    feishu.onToken((_request, index) => tokenOk(index === 0 ? TOKEN : NEW));
    let late!: ReturnType<typeof gate>;
    feishu.onApi((request, index) => {
      if (request.headers.authorization === `Bearer ${NEW}`) return searchOk([]);
      if (index === 0) return failure(99991663);
      late = gate(request);
      return late.promise;
    });
    const first = search(connector);
    const second = search(connector);
    expect(await first).toEqual({ data: [] });
    expect(feishu.tokens()).toHaveLength(2);
    late.open(failure(99991663));
    expect(await second).toEqual({ data: [] });
    expect(feishu.tokens()).toHaveLength(2);
    expect(feishu.calls()).toHaveLength(4);
  });
});

describe("feishu-connector 验收 16: 三条消息交错时也一次只发一个", () => {
  function gated() {
    const { feishu, connector } = setup();
    const gates: ReturnType<typeof gate>[] = [];
    feishu.onApi((request) => {
      const entry = gate(request);
      gates.push(entry);
      return entry.promise;
    });
    const send = (key: string, signal?: AbortSignal) =>
      deliver(connector, message({ outboxId: key, idempotencyKey: key }), signal ? { signal } : {});
    const sent = () =>
      creates(feishu).map((request) => new URL(request.url).searchParams.get("client_token"));
    return { gates, send, sent };
  }

  test("排在中间的那条离队以后，后来的仍然等最前面那条", async () => {
    const { gates, send, sent } = gated();
    const first = send("k1");
    await settle();
    const controller = new AbortController();
    const second = send("k2", controller.signal);
    await settle();
    controller.abort();
    expect((await second).kind).toBe("retryable");
    const third = send("k3");
    await settle();
    expect(sent()).toEqual(["k1"]);
    gates[0]!.open(createOk("rec1"));
    await first;
    await settle();
    expect(sent()).toEqual(["k1", "k3"]);
    gates[1]!.open(createOk("rec3"));
    expect((await third).kind).toBe("delivered");
  });

  test("第一条结束、第二条在路上时来的第三条，等第二条", async () => {
    const { gates, send, sent } = gated();
    const first = send("k1");
    const second = send("k2");
    await settle();
    gates[0]!.open(createOk("rec1"));
    await first;
    await settle();
    expect(sent()).toEqual(["k1", "k2"]);
    const third = send("k3");
    await settle();
    expect(sent()).toEqual(["k1", "k2"]);
    gates[1]!.open(createOk("rec2"));
    await second;
    await settle();
    expect(sent()).toEqual(["k1", "k2", "k3"]);
    gates[2]!.open(createOk("rec3"));
    expect((await third).kind).toBe("delivered");
  });
});

describe("feishu-connector 验收 17: 等令牌的时候也受 deadline 管", () => {
  test("换令牌拖 4 秒、deadline 是 1 秒后：1 秒时 retryable，之后也不发新增请求", async () => {
    vi.useFakeTimers();
    const { feishu, connector } = setup();
    feishu.onToken(() => new Promise((resolve) => setTimeout(() => resolve(tokenOk()), 4_000)));
    feishu.onApi(() => createOk("recXYZ"));
    const result = deliver(connector, message(), { deadlineMs: 1_000 });
    let settled = false;
    void result.then(() => (settled = true));
    await vi.advanceTimersByTimeAsync(999);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await result).toEqual({
      kind: "retryable",
      message: "feishu_unreachable",
      response: { reason: "feishu_unreachable" },
    });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(creates(feishu)).toHaveLength(0);
  });
});

describe("write-row-check 验收 10: 飞书新建的前像和写结果、发件箱内容一致", () => {
  /** A transaction that records every call made on it and keeps what was put in the outbox. */
  function spyTx() {
    const enqueued: { payload: { fields: Record<string, unknown> } }[] = [];
    const query = vi.fn(async () => ({ rows: [], rowCount: 0 }));
    const enqueue = vi.fn(async (item: (typeof enqueued)[number]) => {
      enqueued.push(item);
      return { outboxId: "outbox-1" };
    });
    const tx = { tenantId: "t1", readOnly: false, query, enqueue } as unknown as Tx;
    return { tx, enqueued, query, enqueue };
  }
  const columns = ["asset_id", "summary", "due"];
  const call = (args: Record<string, unknown>, tool = "feishu_work_orders_create") => ({
    tool,
    args,
    traceId: "trace",
  });

  test.each([
    { asset_id: "BG-01", summary: "更换劈刀", due: "2026-12-11T08:00:00.000Z" },
    { asset_id: "BG-01", summary: "更换劈刀" },
  ])("输入合法时三者相同，前像不碰 tx：%j", async (args) => {
    const { feishu, connector } = setup();
    const before = spyTx();
    const image = await connector.preimage!(call(args), caller, before.tx);
    expect(before.query).not.toHaveBeenCalled();
    expect(before.enqueue).not.toHaveBeenCalled();

    const after = spyTx();
    const { data } = await connector.execute(call(args), caller, after.tx);
    expect(after.enqueued).toHaveLength(1);
    const fields = after.enqueued[0]!.payload.fields;
    const padded = Object.fromEntries(
      columns.map((name) => [name, Object.hasOwn(fields, name) ? fields[name] : null]),
    );
    expect(image).toEqual(data);
    expect(image).toEqual(padded);
    expect(feishu.requests).toHaveLength(0);
  });

  test("输入不合法、租户不对、查询工具：前像是 undefined", async () => {
    const { feishu, connector } = setup();
    const { tx, query, enqueue } = spyTx();
    const cases: [Record<string, unknown>, Principal, string?][] = [
      [{ asset_id: "BG-01" }, caller],
      [{ asset_id: "BG-01", summary: "更换劈刀", due: "2026-13-45T00:00:00.000Z" }, caller],
      [
        { asset_id: "BG-01", summary: "更换劈刀" },
        { ...caller, tenantId: "t2" },
      ],
      [{}, caller, "feishu_downtime_search"],
    ];
    for (const [args, who, tool] of cases)
      expect(await connector.preimage!(call(args, tool), who, tx)).toBeUndefined();
    expect(query).not.toHaveBeenCalled();
    expect(enqueue).not.toHaveBeenCalled();
    expect(feishu.requests).toHaveLength(0);
  });
});
