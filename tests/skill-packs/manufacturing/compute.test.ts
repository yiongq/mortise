import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, test } from "vitest";

// morning-brief spec「接口」第 4 节的计算脚本，验收 4 到 7、13。
// 数据是 demo-data/factory/，答案（refs）只在这里读，技能包和脚本都不碰答案目录。
const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const SCRIPT = join(
  root,
  "skill-packs/manufacturing/skills/morning-plant-pulse/scripts/pulse_compute.py",
);
const FACTORY = join(root, "demo-data/factory");
const DAY = "2026-11-30";
const RUN_TIME = "2026-12-01T08:00:00+08:00";
const OUTPUTS = ["day_records.json", "figures.csv", "pulse_model.json"];
const NOT_COMPUTABLE = "not computable";
const PULSE_TABLE_NAMES = [
  "site_profile",
  "assets",
  "parts",
  "production_work_orders",
  "plan",
  "production_output",
  "downtime_events",
  "maintenance_work_orders",
];

// 输出是 JSON，层次深，字段随脚本走；这里不另写类型。
// oxlint-disable-next-line typescript/no-explicit-any
type Json = any;

const answers = JSON.parse(
  readFileSync(join(root, "demo-data/factory-answers/answers.json"), "utf8"),
) as { items: { id: string; refs: string[] }[] };

const scratch: string[] = [];
function tempDir(label: string): string {
  const dir = mkdtempSync(join(tmpdir(), `mb-${label}-`));
  scratch.push(dir);
  return dir;
}
afterAll(() => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});

function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else quoted = false;
      } else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") {
      row.push(cell);
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += ch;
  }
  if (cell !== "" || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

function csvCell(value: string): string {
  return /[",\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}

function readTable(dir: string, table: string): Record<string, string>[] {
  const [header, ...rows] = parseCsv(readFileSync(join(dir, `${table}.csv`), "utf8"));
  return rows.map((row) => Object.fromEntries(header!.map((name, i) => [name, row[i] ?? ""])));
}

function readJson(dir: string, name: string): Json {
  return JSON.parse(readFileSync(join(dir, name), "utf8"));
}

type Figure = { id: string; figure: string; value: string; unit: string; period: string };
function readFigures(dir: string): Map<string, Figure> {
  const [header, ...rows] = parseCsv(readFileSync(join(dir, "figures.csv"), "utf8"));
  expect(header).toEqual(["id", "figure", "value", "unit", "period", "source", "filter"]);
  const figures = new Map<string, Figure>();
  for (const row of rows) {
    const fig: Figure = {
      id: row[0]!,
      figure: row[1]!,
      value: row[2]!,
      unit: row[3]!,
      period: row[4]!,
    };
    expect(figures.has(fig.id), `figures.csv 里 id 重复: ${fig.id}`).toBe(false);
    figures.set(fig.id, fig);
  }
  return figures;
}

function runPulse(exportsDir: string, outDir: string, cwd?: string, day: string | null = DAY) {
  return spawnSync(
    "python3",
    [
      "-I",
      SCRIPT,
      "--exports",
      exportsDir,
      "--out",
      outDir,
      ...(day ? ["--day", day] : []),
      "--run-time",
      RUN_TIME,
    ],
    { encoding: "utf8", cwd, timeout: 60_000 },
  );
}

function runOk(exportsDir: string, outDir: string, cwd?: string, day: string | null = DAY): void {
  const res = runPulse(exportsDir, outDir, cwd, day);
  expect(res.status, `exit ${res.status}\n${res.stderr}`).toBe(0);
  expect(readdirSync(resolve(cwd ?? process.cwd(), outDir)).sort()).toEqual(OUTPUTS);
}

const refsOf = (id: string): string[] =>
  [...answers.items.find((item) => item.id === id)!.refs].sort();
const sortedRefs = (x: Json): string[] => [...(x.source_refs ?? [])].sort();
const withRefs = (list: Json[], refs: string[]): Json[] =>
  list.filter((x) => JSON.stringify(sortedRefs(x)) === JSON.stringify(refs));
/** 答案里的 ref（synthetic/<表>/<行号>）对应的数据行。 */
function rowOf(ref: string): Record<string, string> {
  const [, table, n] = ref.split("/");
  return readTable(FACTORY, table!)[Number(n) - 1]!;
}
const num = (text: string | undefined): number => {
  expect(text, "figures.csv 里缺这一行").toBeDefined();
  return Number(text);
};

describe("晨报计算脚本", () => {
  test("morning-brief 验收 4: 计算脚本跑演示数据认出 7 个埋点", () => {
    const out = tempDir("a4");
    runOk(FACTORY, out);
    const model = readJson(out, "pulse_model.json");
    const days: Json[] = readJson(out, "day_records.json");
    const figures = readFigures(out);

    // ANS-02：还停着的停机，refs 相等，分钟为 null，按分钟排名的各条都不含它
    const ongoing = withRefs(
      model.exceptions.items.filter((x: Json) => x.kind === "machine_down"),
      refsOf("ANS-02"),
    );
    expect(ongoing).toHaveLength(1);
    expect(ongoing[0].detail.minutes).toBeNull();
    expect(model.downtime.window.ongoing).toBe(1);
    // 那台设备当天只有这一条还没结束的停机：分钟数算不出，不写成 0
    const downAsset = rowOf(refsOf("ANS-02")[0]!).asset_id!;
    expect(figures.get(`dt.${DAY}.asset.${downAsset}.minutes`)?.value).toBe(NOT_COMPUTABLE);
    for (const window of ["day", "week", "month", "window"]) {
      for (const ranking of ["by_asset", "by_code"]) {
        for (const entry of model.downtime[window][ranking]) {
          expect(entry.source_refs).not.toContain(refsOf("ANS-02")[0]);
        }
      }
    }

    // ANS-06：2026-11-22 数据不全，缺口里有「夜班」；别的天都齐
    const short = days.find((d) => d.production_day === "2026-11-22")!;
    expect(short.data_complete).toBe(false);
    expect(short.gaps.join("；")).toContain("夜班");
    expect(sortedRefs(short)).toEqual(refsOf("ANS-06"));
    expect(days.filter((d) => !d.data_complete).map((d) => d.production_day)).toEqual([
      "2026-11-22",
    ]);

    // ANS-07：写法不一致，两种写法都在，待确认
    const drift = withRefs(model.data_problems.numbered, refsOf("ANS-07"));
    expect(drift).toHaveLength(1);
    const squash = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, "");
    const spelled = rowOf(refsOf("ANS-07")[0]!).part_number!;
    const canonical = readTable(FACTORY, "parts")
      .map((r) => r.part_number!)
      .find((p) => squash(p) === squash(spelled))!;
    expect(spelled).not.toBe(canonical);
    expect(drift[0].class).toBe(2);
    expect([drift[0].verbatim, drift[0].canonical]).toEqual([spelled, canonical]);
    expect(drift[0].status).toBe("proposed, awaiting approval");

    // ANS-08：重复行，两行都不进产量合计
    const dup = withRefs(model.data_problems.numbered, refsOf("ANS-08"));
    expect(dup).toHaveLength(1);
    expect(dup[0].class).toBe(8);
    const dupRows = refsOf("ANS-08").map(rowOf);
    const dupDay = dupRows[0]!.production_day!;
    expect(model.periods.month.held_out_rows).toBe(2);
    expect(model.periods.month.held_out_good).toBe(
      dupRows.reduce((sum, r) => sum + Number(r.qty_good), 0),
    );
    const sameDay = readTable(FACTORY, "production_output").filter(
      (r) => r.production_day === dupDay && !refsOf("ANS-08").includes(r.source_ref!),
    );
    expect(days.find((d) => d.production_day === dupDay)!.actual_qty).toEqual({
      颗: sameDay.reduce((sum, r) => sum + Number(r.qty_good), 0),
    });

    // ANS-09：没归因的停机单列一条，按全部数据算 14 次，共 46 次
    const window = model.downtime.window;
    expect(window.uncoded_events).toBe(14);
    expect(window.events).toBe(46);
    expect(window.uncoded.events).toBe(14);
    expect(window.uncoded.of_events).toBe(46);
    expect(sortedRefs(window.uncoded)).toEqual(refsOf("ANS-09"));
    expect(window.by_code.map((c: Json) => c.key)).not.toContain("QT");
    expect(window.by_code.map((c: Json) => c.key)).not.toContain("(blank)");
    expect(figures.get("dt.window.uncoded_events")!.value).toBe("14");
    expect(figures.get("dt.window.events")!.value).toBe("46");

    // ANS-10：单位冲突，refs 相等，完成率是 null
    const conflicts = model.data_problems.waiting_on_decision.unit_conflicts;
    const conflictPart = rowOf(refsOf("ANS-10")[0]!).part_number!;
    expect(Object.keys(conflicts)).toEqual([conflictPart]);
    expect(sortedRefs(conflicts[conflictPart])).toEqual(refsOf("ANS-10"));
    expect(withRefs(model.data_problems.numbered, refsOf("ANS-10"))).toHaveLength(1);
    const part = model.today.parts[conflictPart];
    expect(part.status).toBe("not comparable, unit conflict");
    expect(part.completion_pct).toBeNull();
    expect(part.variance_pct).toBeNull();
    expect(model.periods.month.parts[conflictPart].completion_pct).toBeNull();
    for (const field of ["completion_pct", "variance_pct", "variance"]) {
      expect(figures.get(`out.${DAY}.${conflictPart}.${field}`)?.value).toBe("not computable");
    }

    // ANS-11：拖期的那张工单
    const late = withRefs(model.exceptions.late_jobs, refsOf("ANS-11"));
    expect(late).toHaveLength(1);
    expect(late[0].work_order).toBe(rowOf(refsOf("ANS-11")[0]!).production_wo);
  }, 60_000);

  test("morning-brief 验收 5: 拖期和单位冲突没有误报", () => {
    const out = tempDir("a5");
    runOk(FACTORY, out);
    const model = readJson(out, "pulse_model.json");
    const figures = readFigures(out);

    expect(model.exceptions.late_jobs.map((x: Json) => x.work_order)).toEqual([
      rowOf(refsOf("ANS-11")[0]!).production_wo,
    ]);
    expect(model.exceptions.late_undeterminable).toEqual([]);
    expect(figures.get("exc.late")!.value).toBe("1");

    const conflictPart = rowOf(refsOf("ANS-10")[0]!).part_number;
    expect(Object.keys(model.data_problems.waiting_on_decision.unit_conflicts)).toEqual([
      conflictPart,
    ]);
    expect(model.data_problems.numbered.filter((x: Json) => x.class === "units")).toHaveLength(1);
    // 别的料号没有被判成单位冲突
    for (const [name, p] of Object.entries<Json>(model.today.parts)) {
      if (name !== conflictPart) expect(p.status).not.toBe("not comparable, unit conflict");
    }
  }, 60_000);

  test("morning-brief 验收 6: 同一输入两次输出相同，小计等于合计", () => {
    const outA = tempDir("a6a");
    const outB = tempDir("a6b");
    runOk(FACTORY, outA);
    runOk(FACTORY, outB);
    for (const name of OUTPUTS) {
      expect(readFileSync(join(outA, name)).equals(readFileSync(join(outB, name))), name).toBe(
        true,
      );
    }

    const figures = readFigures(outA);
    const ids = [...figures.keys()];

    // 各料号的良品数加起来等于全厂良品合计（按单位分开，不跨单位加）
    const goodRows = ids.filter((id) => new RegExp(`^out\\.${DAY}\\.[^.]+\\.good$`).test(id));
    const parts = new Set(readTable(FACTORY, "parts").map((r) => r.part_number));
    expect(goodRows.length).toBe(parts.size);
    const byUnit = new Map<string, number>();
    for (const id of goodRows) {
      const fig = figures.get(id)!;
      byUnit.set(fig.unit, (byUnit.get(fig.unit) ?? 0) + num(fig.value));
    }
    const totals = ids.filter((id) => id.startsWith(`out.${DAY}.total.good.`));
    expect(totals.length).toBe(byUnit.size);
    for (const id of totals) {
      const fig = figures.get(id)!;
      expect(num(fig.value), id).toBe(byUnit.get(fig.unit));
    }
    const csvGood = readTable(FACTORY, "production_output")
      .filter((r) => r.production_day === DAY)
      .reduce((sum, r) => sum + Number(r.qty_good), 0);
    expect(num(figures.get(`out.${DAY}.total.good.颗`)?.value)).toBe(csvGood);

    // 各设备、各原因的停机分钟加起来等于停机总分钟（还停着的那条没有分钟，不在里面）
    const perLabel = new Map<string, { assets: number; codes: number }>();
    for (const id of ids) {
      const m = /^dt\.(.+)\.(asset|code)\.[^.]+\.minutes$/.exec(id);
      if (!m) continue;
      const sums = perLabel.get(m[1]!) ?? { assets: 0, codes: 0 };
      perLabel.set(m[1]!, sums);
      // 只有「还停着」的设备没有分钟：写「not computable」，不进加总
      if (figures.get(id)!.value === NOT_COMPUTABLE) continue;
      if (m[2] === "asset") sums.assets += num(figures.get(id)!.value);
      else sums.codes += num(figures.get(id)!.value);
    }
    expect(perLabel.size).toBeGreaterThanOrEqual(3);
    for (const [label, sums] of perLabel) {
      if (figures.get(`dt.${label}.minutes`)?.value === NOT_COMPUTABLE) continue;
      const total = num(figures.get(`dt.${label}.minutes`)?.value);
      expect(sums.assets, `${label}: 设备分钟`).toBe(total);
      const uncoded = num(figures.get(`dt.${label}.uncoded_minutes`)?.value);
      expect(sums.codes + uncoded, `${label}: 原因分钟`).toBe(total);
    }
    expect(num(figures.get("dt.window.ongoing")?.value)).toBe(1);
  }, 60_000);

  test("morning-brief 验收 7: 看不到的表和列不当 0", () => {
    const baseOut = tempDir("a7base");
    runOk(FACTORY, baseOut);
    const base = readFigures(baseOut);
    // 对照：数据齐的时候这些数有值，下面的 null 是因为数据看不到，不是别的原因
    expect(num(base.get(`scrapusd.${DAY}.total`)?.value)).toBeGreaterThan(0);
    expect(num(base.get("maint.records")?.value)).toBe(19);

    const input = tempDir("a7in");
    cpSync(FACTORY, input, { recursive: true });
    rmSync(join(input, "maintenance_work_orders.csv"));
    const [header, ...rows] = parseCsv(readFileSync(join(input, "parts.csv"), "utf8"));
    const drop = header!.indexOf("std_cost");
    expect(drop).toBeGreaterThanOrEqual(0);
    writeFileSync(
      join(input, "parts.csv"),
      [header!, ...rows.filter((r) => r.length > 1)]
        .map((r) =>
          r
            .filter((_, i) => i !== drop)
            .map(csvCell)
            .join(","),
        )
        .join("\n") + "\n",
    );
    const counts = JSON.parse(readFileSync(join(FACTORY, "manifest.json"), "utf8")).tables;
    const tables: Record<string, Json> = {};
    for (const name of [
      "site_profile",
      "assets",
      "parts",
      "production_work_orders",
      "plan",
      "production_output",
      "downtime_events",
    ]) {
      tables[name] = { status: "ok", rows: counts[name] };
    }
    tables.parts.masked = ["std_cost"];
    tables.maintenance_work_orders = { status: "not_visible" };
    writeFileSync(
      join(input, "fetch_report.json"),
      JSON.stringify({ fetched_at: RUN_TIME, mortise_url_host: "mortise.test", tables }),
    );

    const out = tempDir("a7out");
    runOk(input, out);
    const model = readJson(out, "pulse_model.json");
    const figures = readFigures(out);

    // 报废折成钱、维修历史：JSON 里是 null，figures.csv 里是 not computable
    expect(model.today.scrap_priced_usd).toBeNull();
    expect(model.periods.month.scrap_priced_usd).toBeNull();
    expect(model.today.scrap.length).toBeGreaterThan(0);
    for (const s of model.today.scrap) {
      expect(s.scrap_usd).toBeNull();
      expect(s.scrap).toEqual(expect.any(Number)); // 报废数量照常有
    }
    expect(model.exceptions.maintenance_history).toBeNull();
    const priced = [...figures.keys()].filter((id) => id.startsWith("scrapusd."));
    expect(priced.length).toBeGreaterThan(0);
    for (const id of priced) expect(figures.get(id)!.value, id).toBe("not computable");
    const maint = [...figures.keys()].filter((id) => id.startsWith("maint."));
    expect(maint).toContain("maint.records");
    for (const id of maint) expect(figures.get(id)!.value, id).toBe("not computable");

    // context.unavailable 列出这两项，和因此算不出的数
    const unavailable: Json[] = model.context.unavailable;
    const table = unavailable.find((u) => u.table === "maintenance_work_orders");
    const column = unavailable.find((u) => u.table === "parts" && u.column === "std_cost");
    expect(table).toMatchObject({ status: "not_visible" });
    expect(column).toMatchObject({ status: "masked" });
    expect(unavailable).toHaveLength(2);
    expect(table.not_computable.length).toBeGreaterThan(0);
    expect(column.not_computable.length).toBeGreaterThan(0);

    // 缺列不影响认表：料号的单位冲突照样认出，别的数照常
    const conflictPart = rowOf(refsOf("ANS-10")[0]!).part_number;
    expect(Object.keys(model.data_problems.waiting_on_decision.unit_conflicts)).toEqual([
      conflictPart,
    ]);
    expect(model.exceptions.late_jobs).toHaveLength(1);
    expect(num(figures.get(`out.${DAY}.total.good.颗`)?.value)).toBe(
      num(base.get(`out.${DAY}.total.good.颗`)?.value),
    );
    // 取不到的东西不是 0：没有任何一个金额或维修数字被写成 0
    expect(JSON.stringify(model.today.scrap_priced_usd)).toBe("null");
    const records: Json[] = readJson(out, "day_records.json");
    for (const rec of records) expect(rec.loss_usd.scrap).toBeNull();
  }, 60_000);

  test("morning-brief 验收 13: 计算脚本在只有演示数据副本的目录里跑，结果同验收 4", () => {
    expect(readFileSync(SCRIPT, "utf8")).not.toContain("factory-answers");

    const reference = tempDir("a13ref");
    runOk(FACTORY, reference);

    // 一个只有副本的目录：没有仓库、没有答案目录；相对路径调用
    const sandbox = tempDir("a13");
    cpSync(FACTORY, join(sandbox, "exports"), { recursive: true });
    mkdirSync(join(sandbox, "brief-output"));
    runOk("exports", "brief-output", sandbox);
    expect(readdirSync(sandbox).sort()).toEqual(["brief-output", "exports"]);

    for (const name of OUTPUTS) {
      expect(
        readFileSync(join(reference, name)).equals(
          readFileSync(join(sandbox, "brief-output", name)),
        ),
        name,
      ).toBe(true);
    }
    // 答案目录压根不在这个目录里，7 个埋点照样认得出
    expect(existsSync(join(sandbox, "demo-data"))).toBe(false);
    const model = readJson(join(sandbox, "brief-output"), "pulse_model.json");
    expect(withRefs(model.exceptions.late_jobs, refsOf("ANS-11"))).toHaveLength(1);
    expect(sortedRefs(model.downtime.window.uncoded)).toEqual(refsOf("ANS-09"));
  }, 60_000);

  test("morning-brief 计算脚本: 接口第 4 节的约定（币种、故障维修、单位参照、只有还停着的停机）", () => {
    const baseOut = tempDir("c4base");
    runOk(FACTORY, baseOut);
    const base = readFigures(baseOut);

    // 金额的单位取 site_profile.currency，不写死 USD
    const currency = readTable(FACTORY, "site_profile")[0]!.currency!;
    expect(currency).not.toBe("USD");
    const money = [...base.keys()].filter((id) => id.startsWith("scrapusd."));
    expect(money.length).toBeGreaterThan(0);
    for (const id of money) expect(base.get(id)!.unit, id).toBe(currency);
    expect(readJson(baseOut, "pulse_model.json").context.currency).toBe(currency);

    // 维修类型「故障维修」算抢修
    const breakdowns = readTable(FACTORY, "maintenance_work_orders").filter(
      (r) => r.type === "故障维修",
    ).length;
    expect(breakdowns).toBeGreaterThan(0);
    expect(num(base.get("maint.corrective")?.value)).toBe(breakdowns);

    // 料号主表没有单位列：单位参照取产量表多数行的单位、标「未确认」，单位冲突照样认出
    const noUom = tempDir("c4uom");
    cpSync(FACTORY, noUom, { recursive: true });
    const [header, ...rows] = parseCsv(readFileSync(join(noUom, "parts.csv"), "utf8"));
    const drop = header!.indexOf("uom");
    expect(drop).toBeGreaterThanOrEqual(0);
    writeFileSync(
      join(noUom, "parts.csv"),
      [header!, ...rows.filter((r) => r.length > 1)]
        .map((r) =>
          r
            .filter((_, i) => i !== drop)
            .map(csvCell)
            .join(","),
        )
        .join("\n") + "\n",
    );
    const uomOut = tempDir("c4uomout");
    runOk(noUom, uomOut);
    const uomModel = readJson(uomOut, "pulse_model.json");
    expect(uomModel.context.unit_reference).not.toBe("item master");
    expect(uomModel.context.unit_reference).toContain("unconfirmed");
    const conflictPart = rowOf(refsOf("ANS-10")[0]!).part_number;
    expect(Object.keys(uomModel.data_problems.waiting_on_decision.unit_conflicts)).toEqual([
      conflictPart,
    ]);

    // 当天只剩一条还没结束的停机：当天停机总分钟算不出（null），不是 0
    const onlyOngoing = tempDir("c4down");
    cpSync(FACTORY, onlyOngoing, { recursive: true });
    const [dtHeader, ...dtRows] = parseCsv(
      readFileSync(join(onlyOngoing, "downtime_events.csv"), "utf8"),
    );
    const dayCol = dtHeader!.indexOf("production_day");
    const endCol = dtHeader!.indexOf("ended_at");
    const kept = dtRows.filter((r) => r.length > 1 && (r[dayCol] !== DAY || r[endCol] === ""));
    expect(kept.filter((r) => r[dayCol] === DAY)).toHaveLength(1);
    writeFileSync(
      join(onlyOngoing, "downtime_events.csv"),
      [dtHeader!, ...kept].map((r) => r.map(csvCell).join(",")).join("\n") + "\n",
    );
    const downOut = tempDir("c4downout");
    runOk(onlyOngoing, downOut);
    const day = (readJson(downOut, "day_records.json") as Json[]).find((r) =>
      String(r.record_key).endsWith(`_${DAY}`),
    );
    expect(day).toBeDefined();
    expect(day!.downtime_minutes_total).toBeNull();
  }, 60_000);

  test("morning-brief 计算脚本: 拖期的两条边界，取数报告说抹掉的列不用", () => {
    const lateRow = rowOf(refsOf("ANS-11")[0]!);
    const lateWo = lateRow.production_wo!;
    const baseOut = tempDir("edge-base");
    runOk(FACTORY, baseOut);
    const baseLate = (readJson(baseOut, "pulse_model.json").exceptions.late_jobs as Json[]).find(
      (x) => x.work_order === lateWo,
    );
    expect(baseLate).toBeDefined();
    expect(baseLate!.due < DAY).toBe(true);

    // 改这张工单的一列，其余照抄演示数据，返回这次的拖期工单号
    const lateWith = (label: string, column: string, value: string): string[] => {
      const input = tempDir(`edge-${label}`);
      cpSync(FACTORY, input, { recursive: true });
      const [header, ...rows] = parseCsv(
        readFileSync(join(input, "production_work_orders.csv"), "utf8"),
      );
      const woCol = header!.indexOf("production_wo");
      const col = header!.indexOf(column);
      expect(col).toBeGreaterThanOrEqual(0);
      const kept = rows.filter((r) => r.length > 1);
      expect(kept.filter((r) => r[woCol] === lateWo)).toHaveLength(1);
      for (const r of kept) if (r[woCol] === lateWo) r[col] = value;
      writeFileSync(
        join(input, "production_work_orders.csv"),
        [header!, ...kept].map((r) => r.map(csvCell).join(",")).join("\n") + "\n",
      );
      const out = tempDir(`edge-${label}-out`);
      runOk(input, out);
      return (readJson(out, "pulse_model.json").exceptions.late_jobs as Json[]).map(
        (x) => x.work_order,
      );
    };
    // 交期正好是当天：算到期（「交期在当天或之前」）
    expect(lateWith("due", "due_date", DAY)).toContain(lateWo);
    // 良品数正好等于订单量：不算拖期
    expect(lateWith("qty", "qty_ordered", String(baseLate!.good))).not.toContain(lateWo);

    // 取数报告说 std_cost 被抹掉了，文件里却还有这一列：照报告当作看不到，报废不折成钱
    const masked = tempDir("edge-masked");
    cpSync(FACTORY, masked, { recursive: true });
    const counts = JSON.parse(readFileSync(join(FACTORY, "manifest.json"), "utf8")).tables;
    const tables: Record<string, Json> = {};
    for (const name of PULSE_TABLE_NAMES) tables[name] = { status: "ok", rows: counts[name] };
    tables.parts.masked = ["std_cost"];
    writeFileSync(
      join(masked, "fetch_report.json"),
      JSON.stringify({ fetched_at: RUN_TIME, mortise_url_host: "mortise.test", tables }),
    );
    const maskedOut = tempDir("edge-masked-out");
    runOk(masked, maskedOut);
    const model = readJson(maskedOut, "pulse_model.json");
    expect(model.today.scrap_priced_usd).toBeNull();
    expect(
      model.context.unavailable.find((u: Json) => u.table === "parts" && u.column === "std_cost"),
    ).toMatchObject({ status: "masked" });
  }, 60_000);

  test("morning-brief 计算脚本: 自检不过退出 2，不留下半套输出，也删掉上次的输出", () => {
    const out = tempDir("a2");
    runOk(FACTORY, out);
    // 让真的 check() 记一条不过的自检（其余照常算），看脚本怎么收场
    const harness = [
      "import importlib.util, sys",
      "spec = importlib.util.spec_from_file_location('pulse_compute', sys.argv[1])",
      "mod = importlib.util.module_from_spec(spec)",
      "spec.loader.exec_module(mod)",
      "original = mod.Pulse.check",
      "state = {'forced': False}",
      "def check(self, ok, what):",
      "    if not state['forced']:",
      "        state['forced'] = True",
      "        original(self, False, 'forced failure for the test')",
      "    original(self, ok, what)",
      "mod.Pulse.check = check",
      "sys.exit(mod.main(sys.argv[2:]))",
    ].join("\n");
    const res = spawnSync(
      "python3",
      [
        "-I",
        "-c",
        harness,
        SCRIPT,
        "--exports",
        FACTORY,
        "--out",
        out,
        "--day",
        DAY,
        "--run-time",
        RUN_TIME,
      ],
      { encoding: "utf8", timeout: 60_000 },
    );
    expect(res.status, res.stderr).toBe(2);
    expect(res.stderr).toContain("forced failure for the test");
    expect(readdirSync(out)).toEqual([]);
  }, 60_000);

  test("morning-brief 计算脚本: 参数写错退出 64，不写任何输出", () => {
    const out = join(tempDir("a64"), "never-created");
    const res = spawnSync("python3", ["-I", SCRIPT, "--out", out, "--no-such-flag"], {
      encoding: "utf8",
    });
    expect(res.status).toBe(64);
    expect(existsSync(out)).toBe(false);
  });
});
