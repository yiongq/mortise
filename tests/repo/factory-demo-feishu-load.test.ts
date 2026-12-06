import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterAll, afterEach, expect, test } from "vitest";
import { loadSystemsConfig } from "../../packages/server/src/systems.js";
import { runFeishuLoad } from "../../scripts/factory-demo-data/feishu-load.js";
import {
  APP_ID,
  APP_TOKEN,
  MSG,
  SECRET,
  TOKEN,
  createFakeBitable,
  failure,
  type FakeBitable,
  type FakeRequest,
} from "../support/fake-bitable.js";

const root = resolve(import.meta.dirname, "../..");
const DATA = join(root, "demo-data/factory");
const SCRIPT = join(root, "scripts/factory-demo-data/feishu-load.ts");
const SAMPLE = join(root, "skill-packs/manufacturing/examples/systems.json");
const ENV = { FEISHU_APP_ID: APP_ID, FEISHU_APP_SECRET: SECRET };
const API = `https://open.feishu.cn/open-apis/bitable/v1/apps/${APP_TOKEN}/tables`;
const temp = mkdtempSync(join(tmpdir(), "feishu-load-"));
afterAll(() => rmSync(temp, { recursive: true, force: true }));

/** spec「接口」第 2 节的类型表，测试里独立写一份。 */
const NAMES = [
  "site_profile",
  "assets",
  "parts",
  "production_work_orders",
  "plan",
  "production_output",
  "downtime_events",
  "maintenance_work_orders",
  "pm_plans",
];
const DATES = [
  "commissioned_date",
  "due_date",
  "plan_date",
  "production_day",
  "opened_date",
  "closed_date",
  "last_done_date",
];
const MOMENTS = ["started_at", "ended_at"];
const INTS = [
  "qty_ordered",
  "planned_qty",
  "qty_good",
  "qty_scrap",
  "duration_minutes",
  "interval_days",
];
const SELECTS: Record<string, Record<string, string[]>> = {
  maintenance_work_orders: {
    type: ["故障维修", "计划保养"],
    status: ["待处理", "处理中", "已完成"],
  },
};
type Kind = "date" | "moment" | "int" | "decimal" | "select" | "text";
function kindOf(table: string, column: string): Kind {
  if (SELECTS[table]?.[column]) return "select";
  if (DATES.includes(column)) return "date";
  if (MOMENTS.includes(column)) return "moment";
  if (INTS.includes(column)) return "int";
  if (column === "std_cost") return "decimal";
  return "text";
}
const FEISHU_TYPE: Record<Kind, number> = {
  text: 1,
  int: 2,
  decimal: 2,
  select: 3,
  date: 5,
  moment: 5,
};

function csv(
  table: string,
  directory = DATA,
): { header: string[]; rows: Record<string, string>[] } {
  const text = readFileSync(join(directory, `${table}.csv`), "utf8");
  expect(text).not.toContain('"'); // 演示数据里没有要加引号的格子，这里按逗号切就行
  const [head, ...lines] = text.trimEnd().split("\n");
  const header = head!.split(",");
  return {
    header,
    rows: lines.map((line) =>
      Object.fromEntries(line.split(",").map((cell, at) => [header[at]!, cell])),
    ),
  };
}
const csvCount = (table: string): number => csv(table).rows.length;

/** 一行 CSV 写进飞书时该有的样子（空格子不写）。 */
function expectedFields(table: string, row: Record<string, string>): Record<string, unknown> {
  const fields: Record<string, unknown> = {};
  for (const [column, text] of Object.entries(row)) {
    if (text === "") continue;
    const kind = kindOf(table, column);
    fields[column] =
      kind === "date"
        ? Date.parse(`${text}T00:00:00+08:00`)
        : kind === "moment"
          ? Date.parse(text)
          : kind === "int" || kind === "decimal"
            ? Number(text)
            : text;
  }
  return fields;
}

/** 「等于 CSV」而且没有空行。 */
function expectEqualsCsv(fake: FakeBitable, table: string): void {
  const records = fake.table(table).records;
  const demo = records.filter(
    (record) =>
      typeof record.fields.source_ref === "string" &&
      record.fields.source_ref.startsWith("synthetic/"),
  );
  const { rows } = csv(table);
  expect(demo.length, table).toBe(rows.length);
  expect(
    records.filter((record) => Object.keys(record.fields).length === 0),
    table,
  ).toEqual([]);
  for (const row of rows) {
    const matches = demo.filter((record) => record.fields.source_ref === row.source_ref);
    expect(matches.length, row.source_ref).toBe(1);
    expect(matches[0]!.fields, row.source_ref).toEqual(expectedFields(table, row));
  }
}
const expectAllEqualCsv = (fake: FakeBitable): void =>
  NAMES.forEach((name) => expectEqualsCsv(fake, name));

interface Ran {
  code: number;
  out: any;
  stdout: string;
  stderr: string;
  sleeps: number[];
}
async function run(fake: FakeBitable, argv: string[], env: NodeJS.ProcessEnv = ENV): Promise<Ran> {
  let stdout = "";
  let stderr = "";
  const sleeps: number[] = [];
  const code = await runFeishuLoad(argv, {
    env,
    fetch: fake.fetch,
    sleep: async (ms) => void sleeps.push(ms),
    stdout: (text) => void (stdout += text),
    stderr: (text) => void (stderr += text),
  });
  return { code, out: stdout === "" ? undefined : JSON.parse(stdout), stdout, stderr, sleeps };
}
const load = (fake: FakeBitable, ...more: string[]): Promise<Ran> =>
  run(fake, ["load", "--app-token", APP_TOKEN, ...more]);
const clean = (fake: FakeBitable, ...more: string[]): Promise<Ran> =>
  run(fake, ["clean", "--app-token", APP_TOKEN, ...more]);
const verify = (fake: FakeBitable): Promise<Ran> => run(fake, ["verify", "--app-token", APP_TOKEN]);

function expectNoLeak(ran: Ran): void {
  for (const text of [ran.stdout, ran.stderr])
    for (const marker of [SECRET, TOKEN, MSG]) expect(text).not.toContain(marker);
}

/** 起点：表格里只有清单外的 notes 表，2 行。公共收尾在 afterEach 里查。 */
const watched: { fake: FakeBitable; notesId: string; notes: string }[] = [];
function newFake(options: { blankRowsOnCreate?: number } = {}): FakeBitable {
  const fake = createFakeBitable(options);
  const notes = fake.addTable("notes", [{ field_name: "title", type: 1 }]);
  fake.addRow("notes", { title: "第一条" });
  fake.addRow("notes", { title: "第二条" });
  watched.push({ fake, notesId: notes.table_id, notes: JSON.stringify(notes.records) });
  return fake;
}
afterEach(() => {
  for (const { fake, notesId, notes } of watched.splice(0)) {
    expect(fake.unexpected).toEqual([]);
    expect(fake.redirected).toEqual([]);
    expect(fake.requests.filter((request) => request.tableId === notesId)).toEqual([]);
    expect(JSON.stringify(fake.table("notes").records)).toBe(notes);
  }
});

async function loadedFake(options: { blankRowsOnCreate?: number } = {}): Promise<FakeBitable> {
  const fake = newFake(options);
  const ran = await load(fake);
  expect(ran.code).toBe(0);
  return fake;
}
const kinds = (requests: readonly FakeRequest[], kind: string): FakeRequest[] =>
  requests.filter((request) => request.kind === kind);
const since = (fake: FakeBitable, start: number): FakeRequest[] => fake.requests.slice(start);
function writesSince(fake: FakeBitable, start: number): FakeRequest[] {
  return since(fake, start).filter((request) =>
    ["create_table", "batch_create", "batch_delete"].includes(request.kind),
  );
}
const deletedIds = (requests: readonly FakeRequest[]): string[] =>
  kinds(requests, "batch_delete").flatMap(
    (request) => JSON.parse(request.body).records as string[],
  );

/** 验收 4 的改坏法。返回被改的行，便于对比编号。 */
function corrupt(fake: FakeBitable): void {
  const downtime = fake.table("downtime_events").records[0]!;
  downtime.fields.reason_text = "被人改过的原因";
  fake.table("plan").records.splice(3, 1);
  const output = fake.table("production_output").records[5]!;
  fake.addRow("production_output", output.fields);
  fake.addRow("assets", {});
  fake.addRow("assets", {});
  fake.addRow("parts", { site: "演示封测厂", source_ref: "synthetic/parts/99" });
}

function plainField(name: string, type: number, property: Record<string, unknown> | null = null) {
  return { field_name: name, type, property };
}
/** 按清单的样子在假飞书里手建一张表，`change` 可以改掉某一列。 */
function addManifestTable(
  fake: FakeBitable,
  table: string,
  change: (column: string) => ReturnType<typeof plainField> | null | undefined = () => undefined,
): void {
  const fields = csv(table).header.flatMap((column) => {
    const changed = change(column);
    if (changed === null) return [];
    if (changed) return [changed];
    const kind = kindOf(table, column);
    const property =
      kind === "select" ? { options: SELECTS[table]![column]!.map((name) => ({ name })) } : null;
    return [plainField(column, FEISHU_TYPE[kind], property)];
  });
  fake.addTable(table, fields);
}

test("factory-demo-feishu-load 验收 1: dry-run 一行不写", async () => {
  const fake = newFake();
  const ran = await load(fake, "--dry-run");
  expect(ran.code).toBe(0);
  expect(fake.writes()).toEqual([]);
  expect(Object.keys(ran.out.tables)).toEqual(NAMES);
  let total = 0;
  for (const name of NAMES) {
    expect(ran.out.tables[name]).toMatchObject({
      created: true,
      table_id: null,
      added: csvCount(name),
    });
    total += ran.out.tables[name].added;
  }
  expect(total).toBe(429);
  expect(ran.out).toMatchObject({ command: "load", dry_run: true, result: "ok" });

  // 表都已存在而且被改坏时，dry-run 照样一行不写，只报打算加删的条数
  const loaded = await loadedFake();
  corrupt(loaded);
  const start = loaded.requests.length;
  const again = await load(loaded, "--dry-run");
  expect(again.code).toBe(0);
  expect(writesSince(loaded, start)).toEqual([]);
  expect(again.out.tables.assets).toMatchObject({ created: false, deleted: 2, added: 0 });
  expect(again.out.tables.downtime_events).toMatchObject({ deleted: 1, added: 1 });
});

async function expectFreshLoad(blank: number): Promise<void> {
  const fake = newFake({ blankRowsOnCreate: blank });
  const ran = await load(fake);
  expect(ran.code).toBe(0);
  expect(ran.out.result).toBe("ok");
  expect(
    fake.tables
      .map((table) => table.name)
      .filter((name) => name !== "notes")
      .sort(),
  ).toEqual([...NAMES].sort());
  for (const name of NAMES) {
    const table = fake.table(name);
    const { header } = csv(name);
    expect(table.fields.map((field) => field.field_name)).toEqual(header);
    expect(table.fields[0]!.is_primary).toBe(true);
    for (const field of table.fields) {
      const kind = kindOf(name, field.field_name);
      expect(field.type, field.field_name).toBe(FEISHU_TYPE[kind]);
      expect(field.description, field.field_name).not.toBe("");
      if (kind === "date") expect(field.property).toMatchObject({ date_formatter: "yyyy/MM/dd" });
      if (kind === "moment")
        expect(field.property).toMatchObject({ date_formatter: "yyyy-MM-dd HH:mm" });
      if (kind === "int") expect(field.property).toMatchObject({ formatter: "0" });
      if (kind === "decimal") expect(field.property).toMatchObject({ formatter: "0.0000" });
      if (kind === "select")
        expect(
          (field.property!.options as { name: string }[]).map((option) => option.name),
        ).toEqual(SELECTS[name]![field.field_name]);
    }
    expect(table.records.length).toBe(csvCount(name));
    expectEqualsCsv(fake, name);
    expect(ran.out.tables[name]).toMatchObject({
      created: true,
      table_id: table.table_id,
      added: csvCount(name),
      deleted: blank,
    });
    // 新增请求里每批的行序等于 CSV 的行序
    const sent = kinds(fake.requests, "batch_create")
      .filter((request) => request.tableId === table.table_id)
      .flatMap((request) =>
        JSON.parse(request.body).records.map((record: any) => record.fields.source_ref),
      );
    expect(sent).toEqual(csv(name).rows.map((row) => row.source_ref));
  }
  // 抽查写死的几格
  const assets = fake.table("assets").records;
  const commissioned = assets.filter((record) => record.fields.commissioned_date !== undefined);
  expect(csv("assets").rows.some((row) => row.commissioned_date === "2021-03-18")).toBe(true);
  for (const record of commissioned)
    if (
      csv("assets").rows.find((row) => row.source_ref === record.fields.source_ref)!
        .commissioned_date === "2021-03-18"
    )
      expect(record.fields.commissioned_date).toBe(1615996800000);
  const firstDowntime = fake
    .table("downtime_events")
    .records.find((record) => record.fields.source_ref === "synthetic/downtime_events/1")!;
  expect(firstDowntime.fields.started_at).toBe(1793059920000);
  expect(firstDowntime.fields).not.toHaveProperty("production_wo"); // CSV 里这格是空的
  const firstPart = fake
    .table("parts")
    .records.find((record) => record.fields.source_ref === "synthetic/parts/1")!;
  expect(firstPart.fields.std_cost).toBe(0.0862);
}

test("factory-demo-feishu-load 验收 2: 空表格装出 9 张表", async () => {
  await expectFreshLoad(0);
  await expectFreshLoad(3);
});

test("factory-demo-feishu-load 验收 3: 重跑零写入", async () => {
  const fake = await loadedFake();
  const start = fake.requests.length;
  const ran = await load(fake);
  expect(ran.code).toBe(0);
  expect(writesSince(fake, start)).toEqual([]);
  for (const name of NAMES)
    expect(ran.out.tables[name]).toMatchObject({ added: 0, deleted: 0, created: false });
});

test("factory-demo-feishu-load 验收 4: 改坏的行恢复", async () => {
  const fake = await loadedFake();
  const idsBefore = new Map(
    NAMES.map((name) => [
      name,
      new Map(
        fake.table(name).records.map((record) => [record.fields.source_ref, record.record_id]),
      ),
    ]),
  );
  const changedDowntime = fake.table("downtime_events").records[0]!.fields.source_ref;
  const duplicated = fake.table("production_output").records[5]!;
  const removedPlan = fake.table("plan").records[3]!.fields.source_ref;
  corrupt(fake);
  const copy = fake.table("production_output").records.at(-1)!;
  expect(copy.fields.source_ref).toBe(duplicated.fields.source_ref);
  // 让编号大的那条先被读到，看留下的是不是编号小的那条
  const records = fake.table("production_output").records;
  const [larger] = [duplicated, copy].sort((a, b) => (a.record_id < b.record_id ? 1 : -1));
  records.splice(records.indexOf(larger!), 1);
  records.unshift(larger!);
  const ran = await load(fake);
  expect(ran.code).toBe(0);
  expectAllEqualCsv(fake);
  const counts = Object.fromEntries(
    NAMES.map((name) => [name, [ran.out.tables[name].deleted, ran.out.tables[name].added]]),
  );
  expect(counts).toEqual({
    site_profile: [0, 0],
    assets: [2, 0],
    parts: [1, 0],
    production_work_orders: [0, 0],
    plan: [0, 1],
    production_output: [1, 0],
    downtime_events: [1, 1],
    maintenance_work_orders: [0, 0],
    pm_plans: [0, 0],
  });
  for (const name of NAMES)
    for (const record of fake.table(name).records) {
      const ref = record.fields.source_ref;
      const before = idsBefore.get(name)!.get(ref);
      if (ref === changedDowntime || ref === removedPlan) continue; // 改过的行、删掉又加回来的行
      if (ref === duplicated.fields.source_ref) {
        // 复制的那一对留下一条：值都相等时留 record_id 字典序最小的（第 4 节第 4 步）
        expect(record.record_id).toBe([duplicated.record_id, copy.record_id].sort()[0]);
        continue;
      }
      expect(record.record_id, String(ref)).toBe(before);
    }
});

async function withSkillAndOtherRow() {
  const fake = await loadedFake();
  const skill = fake.addRow("maintenance_work_orders", {
    source_ref: "mortise/abc",
    asset_id: "WB-03",
  });
  const other = fake.addRow("maintenance_work_orders", { asset_id: "WB-04" });
  // 出处只是长得像的行也是其它行；另放一个空行，看各子命令删不删它
  const lookalikes = [
    fake.addRow("maintenance_work_orders", { source_ref: "synthetic-notes/1" }),
    fake.addRow("maintenance_work_orders", { source_ref: "mortise-x/1" }),
  ];
  const blank = fake.addRow("assets", {});
  return { fake, skill, other, lookalikes, blank };
}
const ids = (fake: FakeBitable, table: string): string[] =>
  fake.table(table).records.map((record) => record.record_id);

test("factory-demo-feishu-load 验收 5: 不是脚本的行不碰", async () => {
  {
    const { fake, skill, other, lookalikes, blank } = await withSkillAndOtherRow();
    const start = fake.requests.length;
    const ran = await load(fake);
    expect(ran.code).toBe(14);
    expect(ran.out.tables.maintenance_work_orders.problem).toBe("other_rows");
    for (const kept of [skill, other, ...lookalikes])
      expect(ids(fake, "maintenance_work_orders")).toContain(kept.record_id);
    expectAllEqualCsv(fake);
    expect(deletedIds(since(fake, start))).toEqual([blank.record_id]);
  }
  {
    const { fake, skill, other, lookalikes } = await withSkillAndOtherRow();
    const start = fake.requests.length;
    const ran = await clean(fake);
    expect(ran.code).toBe(0);
    expect(ids(fake, "maintenance_work_orders").sort()).toEqual(
      [skill, other, ...lookalikes].map((record) => record.record_id).sort(),
    );
    for (const name of NAMES.filter((item) => item !== "maintenance_work_orders"))
      expect(fake.table(name).records).toEqual([]); // assets 的空行也删了
    for (const kept of [other, ...lookalikes])
      expect(deletedIds(since(fake, start))).not.toContain(kept.record_id);
  }
  {
    const { fake, skill, other, lookalikes, blank } = await withSkillAndOtherRow();
    const start = fake.requests.length;
    const ran = await clean(fake, "--rows", "skill");
    expect(ran.code).toBe(0);
    expect(ids(fake, "maintenance_work_orders")).not.toContain(skill.record_id);
    for (const kept of [other, ...lookalikes])
      expect(ids(fake, "maintenance_work_orders")).toContain(kept.record_id);
    expect(ids(fake, "assets")).toContain(blank.record_id);
    expect(deletedIds(since(fake, start))).toEqual([skill.record_id]);
  }
});

test("factory-demo-feishu-load 验收 6: clean 留表留编号", async () => {
  const fake = await loadedFake();
  const before = new Map(
    fake.tables.map((table) => [
      table.name,
      { id: table.table_id, fields: JSON.stringify(table.fields) },
    ]),
  );
  let start = fake.requests.length;
  const dry = await clean(fake, "--dry-run");
  expect(dry.code).toBe(0);
  expect(writesSince(fake, start)).toEqual([]);
  for (const name of NAMES) expect(dry.out.tables[name].deleted).toBe(csvCount(name));
  const ran = await clean(fake);
  expect(ran.code).toBe(0);
  for (const name of NAMES) {
    const table = fake.table(name);
    expect(table.table_id).toBe(before.get(name)!.id);
    expect(JSON.stringify(table.fields)).toBe(before.get(name)!.fields);
    expect(table.records).toEqual([]);
    expect(ran.out.tables[name].deleted).toBe(csvCount(name));
  }
  start = fake.requests.length;
  const again = await load(fake);
  expect(again.code).toBe(0);
  expectAllEqualCsv(fake);
  for (const name of NAMES) expect(fake.table(name).table_id).toBe(before.get(name)!.id);
  expect(kinds(since(fake, start), "create_table")).toEqual([]);

  // 少一张表时 clean 照常清别的表
  const partial = await loadedFake();
  partial.removeTable("pm_plans");
  const cleaned = await clean(partial);
  expect(cleaned.code).toBe(0);
  expect(cleaned.out.tables.pm_plans.table_id).toBeNull();
  for (const name of NAMES.filter((item) => item !== "pm_plans"))
    expect(partial.table(name).records).toEqual([]);
});

test("factory-demo-feishu-load 验收 7: 列对不上不写", async () => {
  const cases: [string, (fake: FakeBitable) => void, string][] = [
    [
      "plan",
      (fake) => addManifestTable(fake, "plan", (column) => (column === "uom" ? null : undefined)),
      "missing_column",
    ],
    [
      "plan",
      (fake) =>
        addManifestTable(fake, "plan", (column) =>
          column === "planned_qty" ? plainField(column, 1) : undefined,
        ),
      "wrong_type",
    ],
    [
      "maintenance_work_orders",
      (fake) =>
        addManifestTable(fake, "maintenance_work_orders", (column) =>
          column === "status"
            ? plainField(column, 3, { options: [{ name: "待处理" }, { name: "已完成" }] })
            : undefined,
        ),
      "missing_option",
    ],
  ];
  for (const [table, setup, problem] of cases) {
    const fake = newFake();
    setup(fake);
    const ran = await load(fake);
    expect(ran.code, problem).toBe(11);
    expect(fake.writes(), problem).toEqual([]);
    expect(ran.out.tables[table].problem).toBe(problem);
    expect(ran.out.result).toBe("schema_mismatch");
    const cleaned = await clean(fake);
    expect(cleaned.code, problem).toBe(11);
    expect(fake.writes(), problem).toEqual([]);
  }

  const fake = await loadedFake();
  fake.table("plan").fields.push({
    field_id: "fldExtra0001",
    field_name: "备注",
    type: 1,
    property: null,
    description: "",
    is_primary: false,
  });
  const status = fake
    .table("maintenance_work_orders")
    .fields.find((field) => field.field_name === "status")!;
  (status.property!.options as { name: string }[]).push({ name: "已取消" });
  let start = fake.requests.length;
  let ran = await load(fake);
  expect(ran.code).toBe(0);
  expect(writesSince(fake, start)).toEqual([]);
  const note = fake.addRow("plan", { 备注: "协作者自己加的" });
  start = fake.requests.length;
  ran = await load(fake);
  expect(ran.code).toBe(14);
  expect(ran.out.tables.plan.problem).toBe("blank_rows");
  expect(fake.table("plan").records).toContainEqual(note);
  ran = await clean(fake);
  expect(ran.code).toBe(0);
  expect(fake.table("plan").records).toEqual([note]);
  expect(deletedIds(since(fake, start))).not.toContain(note.record_id);
});

/** 从 `prepare` 的状态起，对第 1 到最后一个写请求各注入一次不可重试的错误，再不带故障重跑。 */
async function everyWriteFails(prepare: () => Promise<FakeBitable>): Promise<void> {
  const probe = await prepare();
  const start = probe.requests.length;
  expect((await load(probe)).code).toBe(0);
  const total = writesSince(probe, start).length;
  expect(total).toBeGreaterThan(0);
  for (let n = 1; n <= total; n++) {
    const fake = await prepare();
    let seen = 0;
    fake.setFault((request) =>
      ["create_table", "batch_create", "batch_delete"].includes(request.kind) && ++seen === n
        ? failure(1254000)
        : undefined,
    );
    const failed = await load(fake);
    expect(failed.code, `N=${n}`).not.toBe(0);
    expectNoLeak(failed);
    fake.setFault(undefined);
    const again = await load(fake);
    expect(again.code, `N=${n}`).toBe(0);
    expectAllEqualCsv(fake);
  }
}

test("factory-demo-feishu-load 验收 8: 中途失败后重跑收敛", async () => {
  await everyWriteFails(async () => newFake());
  await everyWriteFails(async () => newFake({ blankRowsOnCreate: 3 }));
  await everyWriteFails(async () => {
    const fake = await loadedFake();
    corrupt(fake);
    return fake;
  });
  // 每一个批量新增：它和它的每次重发都写进去了但应答都超时
  for (const name of NAMES) {
    const fake = newFake();
    fake.setFault((request) =>
      request.kind === "batch_create" &&
      fake.tables.find((table) => table.table_id === request.tableId)?.name === name
        ? "apply-then-timeout"
        : undefined,
    );
    const failed = await load(fake);
    expect(failed.code, name).not.toBe(0);
    const copies = fake
      .table(name)
      .records.filter((record) => record.fields.source_ref === csv(name).rows[0]!.source_ref);
    expect(copies.length, name).toBe(6);
    fake.setFault(undefined);
    expect((await load(fake)).code, name).toBe(0);
    expectAllEqualCsv(fake);
  }
}, 60_000); // 约 100 次完整装载

test("factory-demo-feishu-load 验收 9: 重试、串行和请求上限", async () => {
  const planFields = (fake: FakeBitable, request: FakeRequest): boolean =>
    request.kind === "list_fields" && request.tableId === fake.table("plan").table_id;
  async function withFault(answers: (count: number) => Response | undefined) {
    const fake = await loadedFake();
    let count = 0;
    fake.setFault((request) => (planFields(fake, request) ? answers(++count) : undefined));
    const ran = await load(fake);
    expect(fake.maxInFlight()).toBe(1);
    expectNoLeak(ran);
    return { ran, count: () => count };
  }
  {
    const { ran, count } = await withFault((n) => (n <= 3 ? failure(1254291) : undefined));
    expect(ran.code).toBe(0);
    expect(count()).toBe(4);
    expect(ran.sleeps).toEqual([1000, 2000, 4000]);
  }
  {
    const { ran, count } = await withFault((n) => (n <= 6 ? failure(1254291) : undefined));
    expect(ran.code).toBe(13);
    expect(count()).toBe(6);
  }
  {
    const { ran, count } = await withFault(() => failure(99991403));
    expect(ran.code).toBe(13);
    expect(count()).toBe(1);
  }
  {
    const { ran } = await withFault(() => failure(1254302));
    expect(ran.code).toBe(12);
  }
  for (const busy of [() => failure(99991400), () => failure(1255040), () => failure(0, 429)]) {
    const noCode = (): Response => new Response(JSON.stringify({ msg: MSG }), { status: 429 });
    const answer = busy().status === 429 ? noCode : busy;
    const { ran, count } = await withFault((n) => (n === 1 ? answer() : undefined));
    expect(ran.code).toBe(0);
    expect(count()).toBe(2);
    expect(ran.sleeps).toEqual([1000]);
  }
  {
    // 读不出 code、HTTP 又不是 429 或 5xx：不重发，退出码 13，msg 不进输出
    const { ran, count } = await withFault(
      () => new Response(JSON.stringify({ msg: MSG }), { status: 400 }),
    );
    expect(ran.code).toBe(13);
    expect(count()).toBe(1);
  }
  const fake = await loadedFake();
  const start = fake.requests.length;
  fake.setFault((request) =>
    request.kind === "search" && request.tableId === fake.table("plan").table_id
      ? new Response(
          JSON.stringify({
            code: 0,
            data: { items: [], has_more: true, page_token: "again&page_size=1" },
          }),
        )
      : undefined,
  );
  const ran = await load(fake);
  expect(ran.code).toBe(15);
  expect(ran.out.result).toBe("budget_exceeded");
  expect(ran.out.requests).toBeLessThanOrEqual(200);
  expect(since(fake, start).length).toBe(200); // 正好发到上限才停
  // page_token 编码后再拼进地址
  const pages = kinds(since(fake, start), "search").filter((request) =>
    request.url.includes("page_token"),
  );
  expect(pages.length).toBeGreaterThan(0);
  for (const request of pages)
    expect(new URL(request.url).searchParams.get("page_token")).toBe("again&page_size=1");
  expect(fake.maxInFlight()).toBe(1);
  expectNoLeak(ran);
});

test("factory-demo-feishu-load 验收 10: 凭据只去两个地址", async () => {
  {
    const fake = newFake();
    const ran = await load(fake);
    expect(ran.code).toBe(0);
    for (const request of fake.requests) {
      const where = [request.url, JSON.stringify(request.headers), request.body];
      if (request.kind === "token") {
        expect(new URLSearchParams(request.body).get("client_secret")).toBe(SECRET);
        expect(request.url + JSON.stringify(request.headers)).not.toContain(SECRET);
      } else expect(where.join("\n")).not.toContain(SECRET);
      const { authorization, ...rest } = request.headers;
      expect(request.url + JSON.stringify(rest) + request.body).not.toContain(TOKEN);
      if (request.kind === "token") expect(authorization).toBeUndefined();
      else {
        expect(request.url.startsWith(API)).toBe(true);
        expect(authorization).toBe(`Bearer ${TOKEN}`);
      }
      expect(request.redirect).toBe("error");
    }
    expectNoLeak(ran);
  }
  {
    const fake = newFake();
    let tries = 0;
    fake.setFault((request) =>
      request.kind === "list_tables"
        ? (tries++, { redirect: "https://elsewhere.example/steal" })
        : undefined,
    );
    const ran = await load(fake);
    expect(ran.code).toBe(13);
    expect(tries).toBe(6);
    expect(fake.redirected).toEqual([]);
    expectNoLeak(ran);
  }
  const zero: [string[], NodeJS.ProcessEnv, number][] = [
    [["load", "--app-token", APP_TOKEN], { FEISHU_APP_ID: APP_ID }, 10],
    [
      ["load", "--app-token", APP_TOKEN],
      { FEISHU_APP_ID: "app_bad", FEISHU_APP_SECRET: SECRET },
      10,
    ],
    [["load", "--app-token", "abc/defghij"], ENV, 2],
    [["load", "--app-token", `${APP_TOKEN}/../../im/v1/messages`], ENV, 2],
    [["load"], ENV, 2],
    [["upload", "--app-token", APP_TOKEN], ENV, 2],
  ];
  for (const [argv, env, code] of zero) {
    const fake = newFake();
    const ran = await run(fake, argv, env);
    expect(ran.code, argv.join(" ")).toBe(code);
    expect(fake.requests).toEqual([]);
    expectNoLeak(ran);
  }
  {
    const fake = newFake();
    fake.setFault((request) =>
      request.kind === "list_tables"
        ? new Response(
            JSON.stringify({
              code: 0,
              data: { items: [{ table_id: "../../im", name: "plan" }], has_more: false },
            }),
          )
        : undefined,
    );
    const ran = await load(fake);
    expect(ran.code).toBe(13);
    expect(fake.requests.filter((request) => request.url.includes(".."))).toEqual([]);
    expectNoLeak(ran);
  }
  // 开头像、后面带别的东西的编号，不管来自哪种应答，都不拼进地址
  const badIds: [string, (fake: FakeBitable) => (request: FakeRequest) => Response | undefined][] =
    [
      [
        "列出数据表的 table_id",
        () => (request) =>
          request.kind === "list_tables"
            ? new Response(
                JSON.stringify({
                  code: 0,
                  data: { items: [{ table_id: "tbl12345678/../../im", name: "plan" }] },
                }),
              )
            : undefined,
      ],
      [
        "建表应答的 table_id",
        () => (request) =>
          request.kind === "create_table"
            ? new Response(JSON.stringify({ code: 0, data: { table_id: "tbl12345678/../../im" } }))
            : undefined,
      ],
      [
        "读行应答的 record_id",
        (fake) => (request) =>
          request.kind === "search" && request.tableId === fake.table("plan").table_id
            ? new Response(
                JSON.stringify({
                  code: 0,
                  data: { items: [{ record_id: "rec123456/../x", fields: {} }], has_more: false },
                }),
              )
            : undefined,
      ],
    ];
  for (const [why, fault] of badIds) {
    const fake = why.startsWith("读行") ? await loadedFake() : newFake();
    const start = fake.requests.length;
    fake.setFault(fault(fake));
    const ran = await load(fake);
    expect(ran.code, why).toBe(13);
    expect(since(fake, start).filter((request) => request.url.includes(".."))).toEqual([]);
    expect(deletedIds(since(fake, start)), why).toEqual([]);
    expectNoLeak(ran);
  }
});

test("factory-demo-feishu-load 验收 11: verify 走连接器", async () => {
  {
    const fake = await loadedFake();
    const start = fake.requests.length;
    const ran = await verify(fake);
    expect(ran.code).toBe(0);
    const sent = since(fake, start);
    expect(sent.length).toBe(12);
    expect(kinds(sent, "token").length).toBe(2);
    expect(kinds(sent, "list_tables").length).toBe(1);
    const searches = kinds(sent, "search");
    expect(searches.length).toBe(9);
    for (const request of searches) {
      expect(JSON.parse(request.body)).toHaveProperty("field_names");
      expect(new URL(request.url).searchParams.get("page_size")).toBe("500");
    }
    for (const name of NAMES) expect(ran.out.tables[name].rows.synthetic).toBe(csvCount(name));
  }
  const cases: [string, (fake: FakeBitable) => void, number, string | undefined, string?][] = [
    [
      "plan",
      (fake) => {
        fake
          .table("plan")
          .records.find(
            (record) => record.fields.source_ref === "synthetic/plan/7",
          )!.fields.planned_qty = 1;
      },
      14,
      "rows_differ",
    ],
    [
      "production_output",
      (fake) => {
        for (let at = csvCount("production_output"); at < 501; at++)
          fake.addRow("production_output", { source_ref: `synthetic/production_output/x${at}` });
      },
      14,
      "feishu_too_many_rows",
    ],
    ["pm_plans", (fake) => void fake.addRow("pm_plans", { source_ref: "mortise/x" }), 0, undefined],
    ["pm_plans", (fake) => void fake.addRow("pm_plans", { source_ref: "x/1" }), 14, "other_rows"],
    ["pm_plans", (fake) => void fake.addRow("pm_plans", {}), 14, "blank_rows"],
    [
      "pm_plans",
      (fake) => {
        fake.addRow("pm_plans", {});
        fake.addRow("pm_plans", { source_ref: "x/1" });
      },
      14,
      "other_rows",
    ],
    ["parts", (fake) => fake.removeTable("parts"), 14, "missing_table"],
    [
      "production_output",
      (fake) =>
        void fake.addRow("production_output", fake.table("production_output").records[0]!.fields),
      14,
      "rows_differ",
    ],
    [
      "parts",
      (fake) => void fake.addRow("parts", { site: "演示封测厂", source_ref: "synthetic/parts/99" }),
      14,
      "rows_differ",
    ],
  ];
  for (const [table, change, code, problem] of cases) {
    const fake = await loadedFake();
    const fakeFirstRef = fake.table("production_output").records[0]!.fields.source_ref;
    change(fake);
    const ran = await verify(fake);
    expect(ran.code, problem).toBe(code);
    expect(ran.out.tables[table].problem).toBe(problem);
    if (problem === "rows_differ" && table === "plan")
      expect(ran.out.tables[table].refs).toEqual(["synthetic/plan/7"]);
    if (problem === "rows_differ" && table === "production_output")
      expect(ran.out.tables[table].refs).toEqual([fakeFirstRef]);
    if (code === 0) expect(ran.out.tables[table].rows.skill).toBe(1);
    expectNoLeak(ran);
  }
});

test("factory-demo-feishu-load 验收 12: config 生成本机配置", async () => {
  const fake = await loadedFake();
  const directory = mkdtempSync(join(temp, "config-"));
  const template = join(directory, "template.json");
  copyFileSync(SAMPLE, template);
  const templateText = readFileSync(template, "utf8");
  const out = join(directory, "systems.local.json");
  const start = fake.requests.length;
  const ran = await run(fake, [
    "config",
    "--app-token",
    APP_TOKEN,
    "--template",
    template,
    "--out",
    out,
  ]);
  expect(ran.code).toBe(0);
  expect(new Set(since(fake, start).map((request) => request.kind))).toEqual(
    new Set(["token", "list_tables"]),
  );
  const written = readFileSync(out, "utf8");
  expect(() => loadSystemsConfig(written)).not.toThrow();
  expect(written).not.toContain(SECRET);
  expect(written).not.toContain(TOKEN);
  const result = JSON.parse(written);
  const original = JSON.parse(templateText);
  const entry = result.systems.find((item: any) => item.connector === "feishu");
  const originalEntry = original.systems.find((item: any) => item.connector === "feishu");
  expect(entry.settings.appId).toBe(APP_ID);
  entry.settings.appId = originalEntry.settings.appId;
  entry.settings.tables.forEach((table: any, at: number) => {
    expect(table.appToken).toBe(APP_TOKEN);
    expect(table.tableId).toBe(fake.table(table.name).table_id);
    table.appToken = originalEntry.settings.tables[at].appToken;
    table.tableId = originalEntry.settings.tables[at].tableId;
  });
  expect(result).toEqual(original);
  expectNoLeak(ran);

  for (const target of [template, out]) {
    const before = readFileSync(target, "utf8");
    const again = await run(fake, [
      "config",
      "--app-token",
      APP_TOKEN,
      "--template",
      template,
      "--out",
      target,
    ]);
    expect(again.code).toBe(2);
    expect(readFileSync(target, "utf8")).toBe(before);
  }
  const extra = JSON.parse(templateText);
  extra.systems[0].settings.tables.push({
    ...extra.systems[0].settings.tables[0],
    name: "inventory",
  });
  const extraTemplate = join(directory, "extra.json");
  writeFileSync(extraTemplate, JSON.stringify(extra));
  const extraOut = join(directory, "extra.local.json");
  const refused = await run(fake, [
    "config",
    "--app-token",
    APP_TOKEN,
    "--template",
    extraTemplate,
    "--out",
    extraOut,
  ]);
  expect(refused.code).toBe(11);
  expect(existsSync(extraOut)).toBe(false);

  fake.removeTable("plan");
  const missingOut = join(directory, "missing.local.json");
  const missing = await run(fake, [
    "config",
    "--app-token",
    APP_TOKEN,
    "--template",
    template,
    "--out",
    missingOut,
  ]);
  expect(missing.code).toBe(11);
  expect(missing.out.tables.plan.problem).toBe("missing_table");
  expect(existsSync(missingOut)).toBe(false);
});

test("factory-demo-feishu-load 验收 13: 答案装不进去", async () => {
  const directory = mkdtempSync(join(temp, "data-"));
  for (const name of NAMES) copyFileSync(join(DATA, `${name}.csv`), join(directory, `${name}.csv`));
  const markers = ["MARKER-answers-6c1f", "MARKER-extra-2b8e"];
  writeFileSync(join(directory, "answers.json"), JSON.stringify({ secret: markers[0] }));
  writeFileSync(join(directory, "extra.csv"), `site,source_ref\n${markers[1]},synthetic/extra/1\n`);
  {
    const fake = newFake();
    const ran = await load(fake, "--data", directory);
    expect(ran.code).toBe(0);
    for (const request of fake.requests)
      for (const marker of markers) expect(request.url + request.body).not.toContain(marker);
  }
  for (const name of ["answers.json", "extra.csv"]) {
    rmSync(join(directory, name));
    mkdirSync(join(directory, name));
  }
  {
    const fake = newFake();
    expect((await load(fake, "--data", directory)).code).toBe(0);
    expectAllEqualCsv(fake);
  }
  // 脚本源码和它引入的 scripts/ 下的文件都不提答案目录
  const seen = new Set<string>();
  const queue = [SCRIPT];
  while (queue.length > 0) {
    const file = queue.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    const source = readFileSync(file, "utf8");
    expect(source, file).not.toContain("factory-answers");
    for (const [, path] of source.matchAll(/from "(\.[^"]+)"/g)) {
      const target = resolve(dirname(file), path!.replace(/\.js$/, ".ts"));
      if (target.startsWith(join(root, "scripts"))) queue.push(target);
    }
  }

  const broken: [string, (dir: string) => void][] = [
    ["少一个 CSV", (dir) => rmSync(join(dir, "pm_plans.csv"))],
    [
      "表头多一列",
      (dir) => {
        const file = join(dir, "parts.csv");
        const [head, ...rest] = readFileSync(file, "utf8").split("\n");
        writeFileSync(
          file,
          [`${head},extra`, ...rest.map((line) => (line === "" ? line : `${line},x`))].join("\n"),
        );
      },
    ],
    [
      "日期写成斜杠",
      (dir) => {
        const file = join(dir, "plan.csv");
        writeFileSync(file, readFileSync(file, "utf8").replace(/2026-11-30/, "2026/11/30"));
      },
    ],
  ];
  for (const [why, breakIt] of broken) {
    const dir = mkdtempSync(join(temp, "broken-"));
    for (const name of NAMES) copyFileSync(join(DATA, `${name}.csv`), join(dir, `${name}.csv`));
    breakIt(dir);
    const fake = newFake();
    const ran = await load(fake, "--data", dir);
    expect(ran.code, why).toBe(2);
    expect(fake.requests, why).toEqual([]);
  }
});

test("factory-demo-feishu-load 验收 14: 覆盖两份技能要的表和列", async () => {
  const dry = await load(newFake(), "--dry-run");
  const names = Object.keys(dry.out.tables);
  const morningBrief = [
    "site_profile",
    "assets",
    "parts",
    "production_work_orders",
    "plan",
    "production_output",
    "downtime_events",
    "maintenance_work_orders",
  ];
  const maintenance = [
    "site_profile",
    "assets",
    "downtime_events",
    "maintenance_work_orders",
    "pm_plans",
  ];
  for (const name of [...morningBrief, ...maintenance]) expect(names).toContain(name);
  const fake = await loadedFake();
  for (const name of names)
    expect(fake.table(name).fields.map((field) => field.field_name)).toEqual(csv(name).header);

  const sample = JSON.parse(readFileSync(SAMPLE, "utf8"));
  const entry = sample.systems.find((item: any) => item.connector === "feishu");
  const connectorType: Record<Kind, string> = {
    date: "date",
    moment: "date",
    int: "number",
    decimal: "number",
    select: "select",
    text: "text",
  };
  for (const table of entry.settings.tables) {
    expect(names).toContain(table.name);
    const header = csv(table.name).header;
    for (const field of table.fields) {
      expect(field.name).toBe(field.column);
      expect(header).toContain(field.column);
      const kind = kindOf(table.name, field.column);
      expect(field.type, `${table.name}.${field.column}`).toBe(connectorType[kind]);
      if (kind === "select") expect(field.options).toEqual(SELECTS[table.name]![field.column]);
    }
  }
});
