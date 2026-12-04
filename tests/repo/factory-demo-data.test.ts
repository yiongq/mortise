import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, expect, test } from "vitest";
import { generateFactoryDemoData } from "../../scripts/factory-demo-data/generate.js";

const root = resolve(import.meta.dirname, "../..");
const script = join(root, "scripts/factory-demo-data/generate.ts");
const DEFAULT_SEED = 20261204;
const FIRST_DAY = "2026-10-27";
const LAST_DAY = "2026-11-30";

type Kind = "text" | "int" | "decimal" | "date" | "timestamp";
type Column = [name: string, kind?: Kind, nullable?: "nullable"];
/** 「表和列」一节抄下来的列，不含每张表都有的第一列 site 和最后一列 source_ref。 */
const TABLES: Record<string, Column[]> = {
  site_profile: [
    ["timezone"],
    ["day_start"],
    ["shift_pattern"],
    ["cross_midnight_rule"],
    ["currency"],
  ],
  assets: [
    ["asset_id"],
    ["asset_name"],
    ["make"],
    ["model"],
    ["line"],
    ["location"],
    ["commissioned_date", "date"],
  ],
  parts: [["part_number"], ["description"], ["uom"], ["std_cost", "decimal"], ["currency"]],
  production_work_orders: [
    ["production_wo"],
    ["part_number"],
    ["qty_ordered", "int"],
    ["uom"],
    ["due_date", "date"],
    ["status"],
  ],
  plan: [["part_number"], ["plan_date", "date"], ["planned_qty", "int"], ["uom"]],
  production_output: [
    ["production_wo"],
    ["part_number"],
    ["asset_id"],
    ["production_day", "date"],
    ["shift"],
    ["qty_good", "int"],
    ["qty_scrap", "int"],
    ["uom"],
  ],
  downtime_events: [
    ["asset_id"],
    ["started_at", "timestamp"],
    ["ended_at", "timestamp", "nullable"],
    ["duration_minutes", "int", "nullable"],
    ["reason_code", "text", "nullable"],
    ["reason_text", "text", "nullable"],
    ["production_wo", "text", "nullable"],
    ["shift"],
    ["production_day", "date"],
  ],
  maintenance_work_orders: [
    ["maintenance_wo"],
    ["asset_id"],
    ["type"],
    ["description"],
    ["opened_date", "date"],
    ["closed_date", "date", "nullable"],
    ["status"],
    ["technician", "text", "nullable"],
    ["close_out_note", "text", "nullable"],
  ],
  pm_plans: [
    ["pm_plan_id"],
    ["asset_id"],
    ["task"],
    ["interval_days", "int"],
    ["last_done_date", "date"],
  ],
};
const KEYS: Record<string, string> = {
  assets: "asset_id",
  parts: "part_number",
  production_work_orders: "production_wo",
  maintenance_work_orders: "maintenance_wo",
  pm_plans: "pm_plan_id",
};
const PATTERNS: Record<Kind, RegExp> = {
  text: /^[\s\S]+$/,
  int: /^(?:0|[1-9][0-9]*)$/,
  decimal: /^(?:0|[1-9][0-9]*)(?:\.[0-9]{1,4})?$/,
  date: /^\d{4}-\d{2}-\d{2}$/,
  timestamp: /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+08:00$/,
};

type Row = Record<string, string>;
type Data = Record<string, Row[]>;

/** 独立于生成器的 CSV 解析：双引号包起来的字段里可以有逗号、换行和写成两个的引号。 */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let at = 0; at < text.length; at++) {
    const char = text[at]!;
    if (quoted) {
      if (char !== '"') cell += char;
      else if (text[at + 1] === '"') {
        cell += '"';
        at++;
      } else quoted = false;
    } else if (char === '"') quoted = true;
    else if (char === ",") {
      row.push(cell);
      cell = "";
    } else if (char === "\n") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += char;
  }
  expect(cell).toBe("");
  expect(row).toEqual([]);
  return rows;
}

function header(files: Map<string, string>, table: string): string[] {
  return parseCsv(files.get(`factory/${table}.csv`)!)[0]!;
}

function tables(files: Map<string, string>): Data {
  const data: Data = {};
  for (const table of Object.keys(TABLES)) {
    const [names, ...rows] = parseCsv(files.get(`factory/${table}.csv`)!);
    data[table] = rows.map((cells) => {
      expect(cells).toHaveLength(names!.length);
      return Object.fromEntries(names!.map((name, at) => [name, cells[at]!]));
    });
  }
  return data;
}

interface Answer {
  id: string;
  kind: string;
  title: string;
  refs: string[];
  expect: string;
}
function answers(files: Map<string, string>): { seed: number; items: Answer[] } {
  return JSON.parse(files.get("factory-answers/answers.json")!);
}

const minutes = (stamp: string): number => Date.parse(stamp) / 60_000;
const daysBetween = (from: string, to: string): number =>
  (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000;

const temporary: string[] = [];
afterAll(() => {
  for (const dir of temporary) rmSync(dir, { recursive: true, force: true });
});
function temporaryDirectory(): string {
  const out = mkdtempSync(join(tmpdir(), "mortise-factory-demo-"));
  temporary.push(out);
  return out;
}
function spawnCli(args: string[], out: string, env: NodeJS.ProcessEnv = {}) {
  return spawnSync(process.execPath, ["--import", "tsx", script, ...args, "--out", out], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, ...env },
  });
}
function runCli(
  args: string[],
  env: NodeJS.ProcessEnv = {},
  out = temporaryDirectory(),
): Map<string, string> {
  const result = spawnCli(args, out, env);
  expect(result.stderr).toBe("");
  expect(result.status).toBe(0);
  return readTree(out);
}
function readTree(dir: string): Map<string, string> {
  const files = new Map<string, string>();
  for (const name of readdirSync(dir, { recursive: true, withFileTypes: true }))
    if (name.isFile()) {
      const path = join(name.parentPath, name.name);
      files.set(path.slice(dir.length + 1).replaceAll("\\", "/"), readFileSync(path, "utf8"));
    }
  return new Map([...files].sort(([a], [b]) => (a < b ? -1 : 1)));
}
const sorted = (files: Map<string, string>) => [...files].sort(([a], [b]) => (a < b ? -1 : 1));

const generated = generateFactoryDemoData({ seed: DEFAULT_SEED });

/** 验收 9：答案里的 11 处，按 spec「答案：埋的 11 处」的条件逐条查。 */
function expectAnswersHold(files: Map<string, string>): void {
  const data = tables(files);
  const { items } = answers(files);
  expect(items.map((item) => item.id)).toEqual(
    Array.from({ length: 11 }, (_, at) => `ANS-${String(at + 1).padStart(2, "0")}`),
  );
  const refs = new Set(
    Object.values(data)
      .flat()
      .map((row) => row.source_ref),
  );
  for (const item of items) {
    expect(["故障模式", "数据问题"]).toContain(item.kind);
    expect(item.title).not.toBe("");
    expect(item.expect).not.toBe("");
    expect(item.refs.length).toBeGreaterThan(0);
    for (const ref of item.refs) expect(refs.has(ref), `${item.id} ${ref}`).toBe(true);
  }
  const maintenance = data.maintenance_work_orders!;
  const downtime = data.downtime_events!;
  const assets = data.assets!;
  const output = data.production_output!;
  const asset = (id: string) => assets.find((row) => row.asset_id === id)!;
  /** refs 要正好是条件点到的那几行，不多不少。 */
  const expectRefs = (id: string, rows: Row[]) => {
    const item = items.find((entry) => entry.id === id)!;
    expect(new Set(item.refs).size, id).toBe(item.refs.length);
    expect(new Set(item.refs), id).toEqual(new Set(rows.map((row) => row.source_ref)));
  };

  // ANS-01
  const wire = maintenance.filter(
    (row) =>
      row.asset_id === "WB-03" && row.type === "故障维修" && row.description!.includes("断线"),
  );
  expect(wire.length).toBeGreaterThanOrEqual(3);
  for (const row of wire) expect(row.close_out_note).toContain("劈刀");
  expect(
    wire.filter((row) => /又|还是|跟上次一样/.test(row.close_out_note!)).length,
  ).toBeGreaterThanOrEqual(2);
  const capillary = data.pm_plans!.filter(
    (row) => row.asset_id === "WB-03" && row.task!.includes("劈刀"),
  );
  expect(capillary).toHaveLength(1);
  expectRefs("ANS-01", [...wire, ...capillary]);

  // ANS-02
  const open = downtime.filter(
    (row) => row.asset_id === "WB-03" && row.production_day === LAST_DAY,
  );
  const stillDown = open.filter((row) => row.ended_at === "" && row.duration_minutes === "");
  expect(stillDown).toHaveLength(1);
  expect(stillDown[0]!.reason_text).toContain("频繁断线报警");
  expect(downtime.filter((row) => row.ended_at === "")).toHaveLength(1);
  expectRefs("ANS-02", stillDown);

  // ANS-03
  expect(asset("WB-04").model).toBe(asset("WB-03").model);
  const age = daysBetween(asset("WB-04").commissioned_date!, LAST_DAY);
  expect(age).toBeGreaterThanOrEqual(0);
  expect(age).toBeLessThanOrEqual(60);
  const sibling = downtime.filter(
    (row) =>
      row.asset_id === "WB-04" && row.ended_at !== "" && row.reason_text!.includes("频繁断线报警"),
  );
  expect(sibling).toHaveLength(1);
  expect(
    maintenance.filter(
      (row) => row.asset_id === "WB-04" && row.opened_date! <= sibling[0]!.started_at!.slice(0, 10),
    ),
  ).toEqual([]);
  expectRefs("ANS-03", [...sibling, asset("WB-04")]);

  // ANS-04
  const byNote = new Map<string, Row[]>();
  for (const row of maintenance)
    if (row.close_out_note)
      byNote.set(row.close_out_note, [...(byNote.get(row.close_out_note) ?? []), row]);
  const template = [...byNote.values()].filter((rows) => {
    const ids = new Set(rows.map((row) => row.asset_id!));
    return (
      ids.size >= 3 && ids.has("WB-03") && new Set([...ids].map((id) => asset(id).make)).size >= 2
    );
  });
  expect(template).toHaveLength(1);
  expectRefs("ANS-04", template[0]!);

  // ANS-05
  const interlock = downtime.filter(
    (row) => row.asset_id === "MD-02" && row.reason_text!.includes("安全门联锁"),
  );
  expect(interlock).toHaveLength(1);
  expect(asset("MD-02").asset_name).toContain("塑封机");
  const bypassed = maintenance.filter(
    (row) =>
      row.asset_id === "MD-02" &&
      row.type === "故障维修" &&
      row.opened_date === interlock[0]!.production_day &&
      row.description!.includes("联锁") &&
      row.description!.includes("短接"),
  );
  expect(bypassed).toHaveLength(1);
  expectRefs("ANS-05", [...interlock, ...bypassed]);

  // ANS-06
  const shiftsByDay = new Map<string, Set<string>>();
  for (const row of output)
    shiftsByDay.set(
      row.production_day!,
      (shiftsByDay.get(row.production_day!) ?? new Set()).add(row.shift!),
    );
  expect(shiftsByDay.size).toBe(35);
  const short = [...shiftsByDay].filter(([, shifts]) => shifts.size !== 2);
  expect(short).toHaveLength(1);
  expect(short[0]![0]).not.toBe(LAST_DAY);
  expect([...short[0]![1]]).toEqual(["白班"]);
  expectRefs(
    "ANS-06",
    output.filter((row) => row.production_day === short[0]![0]),
  );

  // ANS-07
  const partNumbers = new Set(data.parts!.map((row) => row.part_number!));
  const drifted = output.filter((row) => !partNumbers.has(row.part_number!));
  expect(drifted.length).toBeGreaterThanOrEqual(2);
  const fold = (value: string) => value.replaceAll("-", "").toLowerCase();
  for (const row of drifted) {
    expect(row.part_number).toBe(fold(row.part_number!));
    expect([...partNumbers].filter((part) => fold(part) === row.part_number)).toHaveLength(1);
  }
  expectRefs("ANS-07", drifted);

  // ANS-08
  const grain = (row: Row) => `${row.production_wo}|${row.shift}|${row.production_day}`;
  const counts = new Map<string, Row[]>();
  for (const row of output) counts.set(grain(row), [...(counts.get(grain(row)) ?? []), row]);
  const repeated = [...counts.values()].filter((rows) => rows.length > 1);
  expect(repeated).toHaveLength(1);
  expect(repeated[0]).toHaveLength(2);
  expectRefs("ANS-08", repeated[0]!);

  // ANS-09
  const vague = downtime.filter((row) => row.reason_code === "QT" || row.reason_code === "");
  expect(vague.length / downtime.length).toBeGreaterThanOrEqual(0.25);
  expect(vague.length / downtime.length).toBeLessThanOrEqual(0.4);
  expect(vague.some((row) => row.reason_code === "QT")).toBe(true);
  expect(vague.some((row) => row.reason_code === "")).toBe(true);
  expectRefs("ANS-09", vague);

  // ANS-10
  const planUom = new Map<string, Set<string>>();
  for (const row of data.plan!)
    planUom.set(row.part_number!, (planUom.get(row.part_number!) ?? new Set()).add(row.uom!));
  const mismatched = [...planUom].filter(([, uoms]) => !(uoms.size === 1 && uoms.has("颗")));
  expect(mismatched).toHaveLength(1);
  expect([...mismatched[0]![1]]).toEqual(["万颗"]);
  for (const row of [...data.parts!, ...output]) expect(row.uom).toBe("颗");
  expectRefs(
    "ANS-10",
    data.plan!.filter((row) => row.part_number === mismatched[0]![0]),
  );

  // ANS-11
  const late = data.production_work_orders!.filter(
    (row) => row.due_date! < LAST_DAY && !["已完工", "已关闭"].includes(row.status!),
  );
  expect(late.length).toBeGreaterThanOrEqual(1);
  expectRefs("ANS-11", late);
}

test("factory-demo-data 验收 1: 同一种子跑两次逐字节相同", () => {
  const first = runCli(["--seed", "7"]);
  expect(first.size).toBe(11);
  expect(sorted(runCli(["--seed", "7"]))).toEqual(sorted(first));
  expect(sorted(first)).toEqual(sorted(generateFactoryDemoData({ seed: 7 })));
}, 60_000);

test("factory-demo-data 验收 2: 换机器时区结果不变", () => {
  const utc = runCli([], { TZ: "UTC" });
  for (const zone of ["Asia/Shanghai", "America/Los_Angeles"])
    expect(sorted(runCli([], { TZ: zone })), zone).toEqual(sorted(utc));
  expect(sorted(utc)).toEqual(sorted(generated));
}, 60_000);

test("factory-demo-data 验收 3: 换种子数据变、结构不变、埋的都在", () => {
  const runs = [1, 2, DEFAULT_SEED].map((seed) => generateFactoryDemoData({ seed }));
  const csvDiffers = (a: Map<string, string>, b: Map<string, string>) =>
    Object.keys(TABLES).some(
      (table) => a.get(`factory/${table}.csv`) !== b.get(`factory/${table}.csv`),
    );
  expect(csvDiffers(runs[0]!, runs[1]!)).toBe(true);
  expect(csvDiffers(runs[0]!, runs[2]!)).toBe(true);
  expect(csvDiffers(runs[1]!, runs[2]!)).toBe(true);
  for (const run of runs) {
    for (const table of Object.keys(TABLES))
      expect(header(run, table)).toEqual(header(generated, table));
    expectAnswersHold(run);
  }
});

test("factory-demo-data 验收 4: 只有规定的表，列名和顺序一致", () => {
  const names = [...generated.keys()].filter((name) => name.startsWith("factory/")).sort();
  expect(names).toEqual(
    [...Object.keys(TABLES).map((table) => `factory/${table}.csv`), "factory/manifest.json"].sort(),
  );
  for (const [table, columns] of Object.entries(TABLES)) {
    expect(header(generated, table)).toEqual([
      "site",
      ...columns.map(([name]) => name),
      "source_ref",
    ]);
    const text = generated.get(`factory/${table}.csv`)!;
    expect(text.endsWith("\n")).toBe(true);
    expect(text).not.toContain("\r");
    expect(text.startsWith("﻿")).toBe(false);
  }
});

test("factory-demo-data 验收 5: 类型对、该有值的不空、时间带时区", () => {
  const data = tables(generated);
  for (const [table, columns] of Object.entries(TABLES)) {
    expect(data[table]!.length).toBeGreaterThan(0);
    for (const row of data[table]!)
      for (const [name, kind = "text", nullable] of columns) {
        const cell = row[name]!;
        if (cell === "") expect(nullable, `${table}.${name} ${row.source_ref}`).toBe("nullable");
        else expect(cell, `${table}.${name} ${row.source_ref}`).toMatch(PATTERNS[kind]);
      }
  }
  // 每种可空的列都真的出现过空和不空两种，免得上面的检查落空。
  for (const name of [
    "ended_at",
    "duration_minutes",
    "reason_code",
    "reason_text",
    "production_wo",
  ]) {
    expect(data.downtime_events!.some((row) => row[name] === "")).toBe(true);
    expect(data.downtime_events!.some((row) => row[name] !== "")).toBe(true);
  }
  for (const name of ["closed_date", "technician", "close_out_note"]) {
    expect(data.maintenance_work_orders!.some((row) => row[name] === "")).toBe(true);
    expect(data.maintenance_work_orders!.some((row) => row[name] !== "")).toBe(true);
  }
});

test("factory-demo-data 验收 6: 键不重复，引用都找得到", () => {
  const data = tables(generated);
  const { items } = answers(generated);
  for (const [table, key] of Object.entries(KEYS)) {
    const values = data[table]!.map((row) => row[key]);
    expect(new Set(values).size, table).toBe(values.length);
  }
  const refs = Object.values(data)
    .flat()
    .map((row) => row.source_ref);
  expect(new Set(refs).size).toBe(refs.length);

  const duplicate = new Set(items.find((item) => item.id === "ANS-08")!.refs);
  expect(duplicate.size).toBe(2);
  const grains = data
    .production_output!.filter((row) => !duplicate.has(row.source_ref!))
    .map((row) => `${row.production_wo}|${row.shift}|${row.production_day}`);
  expect(new Set(grains).size).toBe(grains.length);

  const drifted = new Set(items.find((item) => item.id === "ANS-07")!.refs);
  const known = {
    asset_id: new Set(data.assets!.map((row) => row.asset_id)),
    part_number: new Set(data.parts!.map((row) => row.part_number)),
    production_wo: new Set(data.production_work_orders!.map((row) => row.production_wo)),
  };
  let checked = 0;
  for (const [table, rows] of Object.entries(data))
    for (const row of rows)
      for (const [column, values] of Object.entries(known)) {
        if (KEYS[table] === column || row[column] === undefined || row[column] === "") continue;
        if (column === "part_number" && drifted.has(row.source_ref!)) continue;
        expect(values.has(row[column]), `${table}.${column} ${row.source_ref}`).toBe(true);
        checked++;
      }
  expect(checked).toBeGreaterThan(500);
});

test("factory-demo-data 验收 7: 时间先后、时长、日期范围对得上", () => {
  const data = tables(generated);
  for (const row of data.downtime_events!) {
    expect(row.ended_at === "").toBe(row.duration_minutes === "");
    if (row.ended_at === "") continue;
    expect(minutes(row.ended_at!)).toBeGreaterThanOrEqual(minutes(row.started_at!));
    expect(Number(row.duration_minutes)).toBe(minutes(row.ended_at!) - minutes(row.started_at!));
  }
  for (const row of data.maintenance_work_orders!)
    if (row.closed_date !== "") expect(row.closed_date! >= row.opened_date!).toBe(true);
  const inRange = (day: string) => day >= FIRST_DAY && day <= LAST_DAY;
  for (const row of [...data.production_output!, ...data.downtime_events!])
    expect(inRange(row.production_day!), row.source_ref).toBe(true);
  // 停机的生产日和班次要和开始时间对得上：08:00 起算一天，20:00 换夜班。
  for (const row of data.downtime_events!) {
    const hour = Number(row.started_at!.slice(11, 13));
    const date = row.started_at!.slice(0, 10);
    expect(row.shift).toBe(hour >= 8 && hour < 20 ? "白班" : "夜班");
    expect(daysBetween(row.production_day!, date)).toBe(hour < 8 ? 1 : 0);
  }
  // 保养计划的上次完成：不晚于最后一天；有对应的已完成保养工单时，就是最近那张的完工日期。
  let matched = 0;
  for (const plan of data.pm_plans!) {
    expect(plan.last_done_date! <= LAST_DAY, plan.source_ref).toBe(true);
    const closed = data
      .maintenance_work_orders!.filter(
        (row) =>
          row.asset_id === plan.asset_id &&
          row.type === "计划保养" &&
          row.status === "已完成" &&
          row.description!.includes(plan.task!),
      )
      .map((row) => row.closed_date!)
      .sort();
    if (closed.length === 0) continue;
    expect(plan.last_done_date, plan.source_ref).toBe(closed.at(-1));
    matched++;
  }
  expect(matched).toBeGreaterThanOrEqual(3);
  const perPart = new Map<string, string[]>();
  for (const row of data.plan!) {
    expect(inRange(row.plan_date!)).toBe(true);
    perPart.set(row.part_number!, [...(perPart.get(row.part_number!) ?? []), row.plan_date!]);
  }
  expect(new Set(perPart.keys())).toEqual(new Set(data.parts!.map((row) => row.part_number)));
  for (const days of perPart.values()) {
    expect(days).toHaveLength(35);
    expect(new Set(days).size).toBe(35);
  }
});

test("factory-demo-data 验收 8: 数据明说是生成的", () => {
  const manifest = JSON.parse(generated.get("factory/manifest.json")!);
  const data = tables(generated);
  expect(manifest.synthetic).toBe(true);
  expect(manifest.note).toContain("不是真实数据");
  expect(manifest.seed).toBe(DEFAULT_SEED);
  expect(manifest.first_production_day).toBe(FIRST_DAY);
  expect(manifest.last_production_day).toBe(LAST_DAY);
  expect(manifest.data_as_of).toBe("2026-12-01T08:00:00+08:00");
  for (const row of data.downtime_events!)
    for (const at of [row.started_at!, row.ended_at!])
      if (at !== "") expect(minutes(at)).toBeLessThanOrEqual(minutes(manifest.data_as_of));
  expect(manifest.tables).toEqual(
    Object.fromEntries(Object.keys(TABLES).map((table) => [table, data[table]!.length])),
  );
  for (const [table, rows] of Object.entries(data))
    rows.forEach((row, at) => {
      expect(row.site).toBe("演示封测厂");
      expect(row.source_ref).toBe(`synthetic/${table}/${at + 1}`);
    });
});

test("factory-demo-data 验收 9: 答案里的 11 处在数据里都能找到", () => {
  expect(answers(generated).seed).toBe(DEFAULT_SEED);
  expectAnswersHold(generated);
});

test("factory-demo-data 验收 10: 技能读的目录里没有答案", () => {
  expect([...generated.keys()].filter((name) => name.includes("answers"))).toEqual([
    "factory-answers/answers.json",
  ]);
  for (const [name, text] of generated)
    if (name.startsWith("factory/")) {
      expect(text, name).not.toContain("ANS-");
      expect(text, name).not.toContain("答案");
    }
});

test("factory-demo-data 验收 11: 没有真实个人信息", () => {
  const data = tables(generated);
  for (const row of data.maintenance_work_orders!)
    if (row.technician !== "") expect(row.technician).toMatch(/^演示维修工-\d{2}$/);
  for (const row of data.assets!) expect(row.make!.startsWith("演示")).toBe(true);
  for (const [name, text] of generated) {
    expect(text, name).not.toMatch(/(?<!\d)1[3-9]\d{9}(?!\d)/);
    expect(text, name).not.toMatch(/(?<!\d)\d{17}[\dXx](?!\d)/);
  }
});

test("factory-demo-data 验收 12: 仓库里的数据就是默认种子生成的结果", () => {
  const committed = readTree(join(root, "demo-data"));
  expect(sorted(committed)).toEqual(sorted(generated));
});

test("factory-demo-data 验收 14: 设备台账覆盖八道工序，焊线机同型号", () => {
  const assets = tables(generated).assets!;
  for (const kind of [
    "磨片机",
    "划片机",
    "粘片机",
    "焊线机",
    "塑封机",
    "切筋机",
    "测试机",
    "编带机",
  ])
    expect(
      assets.some((row) => row.asset_name!.includes(kind)),
      kind,
    ).toBe(true);
  const bonders = assets.filter((row) => row.asset_name!.includes("焊线机"));
  expect(bonders.length).toBeGreaterThanOrEqual(4);
  expect(new Set(bonders.map((row) => row.model)).size).toBe(1);
});

test("factory-demo-data 验收 15: 命令只换掉 factory 和 factory-answers 两个目录", () => {
  const out = temporaryDirectory();
  mkdirSync(join(out, "factory"));
  mkdirSync(join(out, "factory-answers"));
  mkdirSync(join(out, "other"));
  writeFileSync(join(out, "keep.txt"), "keep");
  writeFileSync(join(out, "other/keep.txt"), "keep");
  writeFileSync(join(out, "factory/stale.csv"), "stale");
  writeFileSync(join(out, "factory-answers/stale.json"), "stale");
  const files = runCli([], {}, out);
  expect(files.get("keep.txt")).toBe("keep");
  expect(files.get("other/keep.txt")).toBe("keep");
  files.delete("keep.txt");
  files.delete("other/keep.txt");
  expect(sorted(files)).toEqual(sorted(generated));
}, 60_000);

test("factory-demo-data 验收 16: 种子超出范围就报错，不写文件", () => {
  for (const seed of ["4294967296", "-1", "1.5", "abc"]) {
    const out = temporaryDirectory();
    const result = spawnCli(["--seed", seed], out);
    expect(result.status, seed).toBe(1);
    expect(result.stderr, seed).toContain("usage:");
    expect(readTree(out).size, seed).toBe(0);
  }
  expect(runCli(["--seed", "4294967295"]).size).toBe(11);
  expect(runCli(["--seed", "0"]).size).toBe(11);
}, 60_000);
