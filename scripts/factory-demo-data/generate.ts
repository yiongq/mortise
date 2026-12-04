import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export interface FactoryDemoOptions {
  seed: number;
}

export const DEFAULT_SEED = 20261204;

const SITE = "演示封测厂";
const DAYS = 35;
const FIRST_DAY_UTC = Date.UTC(2026, 9, 27);
const LAST = DAYS - 1;

type Cell = string | number | null;
type Record_ = Record<string, Cell>;

/** mulberry32: a small seeded generator, so nothing here depends on Math.random. */
function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Dates are plain plant-local wall time; UTC arithmetic keeps the machine's time zone out. */
const iso = (day: number, minute = 0): string =>
  new Date(FIRST_DAY_UTC + day * 86_400_000 + minute * 60_000).toISOString();
const date = (day: number): string => iso(day).slice(0, 10);
const stamp = (day: number, minute: number): string => `${iso(day, minute).slice(0, 19)}+08:00`;

const ASSETS = [
  ["BG-01", "1#磨片机", "演示精工", "BG-6200", "封装线", "封装车间 A 区", "2021-03-18"],
  ["DS-01", "1#划片机", "演示精工", "DS-3350", "封装线", "封装车间 A 区", "2021-03-18"],
  ["DA-01", "1#粘片机", "演示华封", "DA-830", "封装线", "封装车间 B 区", "2021-06-02"],
  ["DA-02", "2#粘片机", "演示华封", "DA-830", "封装线", "封装车间 B 区", "2022-09-14"],
  ["WB-01", "1#焊线机", "演示凯焊", "WB-8000", "封装线", "封装车间 C 区", "2021-06-02"],
  ["WB-02", "2#焊线机", "演示凯焊", "WB-8000", "封装线", "封装车间 C 区", "2021-06-02"],
  ["WB-03", "3#焊线机", "演示凯焊", "WB-8000", "封装线", "封装车间 C 区", "2022-09-14"],
  ["WB-04", "4#焊线机", "演示凯焊", "WB-8000", "封装线", "封装车间 C 区", "2026-10-15"],
  ["MD-01", "1#塑封机", "演示华封", "MD-120T", "封装线", "封装车间 D 区", "2021-08-25"],
  ["MD-02", "2#塑封机", "演示华封", "MD-120T", "封装线", "封装车间 D 区", "2023-04-11"],
  ["TF-01", "1#切筋机", "演示华封", "TF-60", "封装线", "封装车间 D 区", "2021-08-25"],
  ["FT-01", "1#测试机", "演示科测", "FT-2400", "测试线", "测试车间", "2021-10-09"],
  ["TR-01", "1#编带机", "演示科测", "TR-900", "测试线", "测试车间", "2021-10-09"],
] as const;

const PARTS = [
  ["SOP8-A01", "SOP8 封装成品（电源管理芯片）", 0.0862, 96_000],
  ["SOP8-B02", "SOP8 封装成品（运算放大器）", 0.0915, 72_000],
  ["SOP16-C01", "SOP16 封装成品（接口芯片）", 0.1374, 48_000],
] as const;
/** The part whose plan is written in another unit, and the part whose number drifts in output. */
const UNIT_PART = "SOP16-C01";
const DRIFT_PART = "SOP8-A01";

const REASONS: [code: string, texts: string[]][] = [
  ["GZ", []],
  ["HX", ["换型改机", "换料号，调整夹具", "换引线框架规格"]],
  ["BY", ["计划保养", "设备点检", "更换易损件"]],
  ["DL", []],
  ["DG", ["待工程确认参数", "待品质确认首件"]],
  ["QM", ["清模", "清模后润模"]],
];
/** What a breakdown reads like on each kind of machine, keyed by the asset number's prefix. */
const FAULT_TEXTS: Record<string, string[]> = {
  BG: ["磨轮主轴振动报警", "真空吸盘吸不住片", "冷却水流量低"],
  DS: ["划片刀破损报警", "切割水流量报警", "对位识别失败"],
  DA: ["吸嘴堵塞，吸不起芯片", "点胶量不稳", "引线框架送料卡料"],
  WB: ["打火杆不打火", "送线不畅，线夹报警", "轨道卡料", "焊点识别失败"],
  MD: ["上料机械手报警", "模温偏低报警", "料饼投料卡住"],
  TF: ["切筋后引脚毛刺，停机调刀", "送料卡料"],
  FT: ["测试座接触不良", "分选机吸嘴掉料", "测试程序通讯超时"],
  TR: ["载带封合不良", "编带计数报警"],
};
/** What each machine waits for: the first step waits for wafers, die attach for lead frames. */
const WAIT_TEXTS: Record<string, string[]> = {
  BG: ["待料：晶圆没到", "待料：等来料检验放行"],
  DA: ["待料：引线框架没到", "待料：等上道工序流转"],
  MD: ["待料：塑封料回温没到时间", "待料：等上道工序流转"],
};
const WAIT_TEXTS_DEFAULT = ["待料：等上道工序流转", "待料：上道工序来料不足"];
const VAGUE_TEXTS = ["其他", "不明原因停机", "临时停一下"];

const PM_TASKS: Record<string, [task: string, interval: number][]> = {
  BG: [["更换磨轮并校平", 30]],
  DS: [["更换划片刀", 14]],
  DA: [["清洁点胶头和吸嘴", 7]],
  WB: [
    ["更换劈刀", 14],
    ["清洁线夹和送线路径", 7],
  ],
  MD: [
    ["清模并润模", 7],
    ["检查安全门联锁和急停", 30],
  ],
  TF: [["检查切筋刀具磨损", 30]],
  FT: [["校准测试座并清洁探针", 14]],
  TR: [["清洁封带轮和压刀", 14]],
};

const TEMPLATE_NOTE = "已处理，恢复生产。";

interface Table {
  name: string;
  columns: string[];
  rows: Record_[];
}

function csvCell(value: Cell): string {
  if (value === null) return "";
  const text = String(value);
  return /[",\n\r]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

function csv(table: Table): string {
  const columns = ["site", ...table.columns, "source_ref"];
  const lines = [columns.join(",")];
  table.rows.forEach((row, at) => {
    const full: Record_ = { ...row, site: SITE, source_ref: `synthetic/${table.name}/${at + 1}` };
    lines.push(columns.map((column) => csvCell(full[column] ?? null)).join(","));
  });
  return `${lines.join("\n")}\n`;
}

/**
 * Same options, same content. Reads no clock, time zone or locale and writes nothing. Keys are
 * paths relative to the output directory.
 */
export function generateFactoryDemoData(options: FactoryDemoOptions): Map<string, string> {
  const next = random(options.seed);
  const int = (low: number, high: number): number => low + Math.floor(next() * (high - low + 1));
  const pick = <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)]!;
  const ref = (table: Table, row: Record_): string =>
    `synthetic/${table.name}/${table.rows.indexOf(row) + 1}`;

  const siteProfile: Table = {
    name: "site_profile",
    columns: ["timezone", "day_start", "shift_pattern", "cross_midnight_rule", "currency"],
    rows: [
      {
        timezone: "Asia/Shanghai",
        day_start: "08:00",
        shift_pattern: "白班 08:00-20:00；夜班 20:00-次日08:00",
        cross_midnight_rule: "夜班算开始那天",
        currency: "CNY",
      },
    ],
  };

  const assets: Table = {
    name: "assets",
    columns: ["asset_id", "asset_name", "make", "model", "line", "location", "commissioned_date"],
    rows: ASSETS.map(([asset_id, asset_name, make, model, line, location, commissioned_date]) => ({
      asset_id,
      asset_name,
      make,
      model,
      line,
      location,
      commissioned_date,
    })),
  };

  const parts: Table = {
    name: "parts",
    columns: ["part_number", "description", "uom", "std_cost", "currency"],
    rows: PARTS.map(([part_number, description, std_cost]) => ({
      part_number,
      description,
      uom: "颗",
      std_cost: std_cost.toFixed(4),
      currency: "CNY",
    })),
  };

  // Plan: one row a part a day. One part is planned in 万颗 while everything else counts 颗.
  const plan: Table = {
    name: "plan",
    columns: ["part_number", "plan_date", "planned_qty", "uom"],
    rows: [],
  };
  const planned = new Map<string, number[]>();
  for (const [part, , , base] of PARTS) {
    const quantities = Array.from(
      { length: DAYS },
      () => int(base / 2000 - 4, base / 2000 + 4) * 2000,
    );
    planned.set(part, quantities);
    quantities.forEach((quantity, day) =>
      plan.rows.push(
        part === UNIT_PART
          ? {
              part_number: part,
              plan_date: date(day),
              planned_qty: Math.round(quantity / 10_000),
              uom: "万颗",
            }
          : { part_number: part, plan_date: date(day), planned_qty: quantity, uom: "颗" },
      ),
    );
  }

  // Production work orders: one a part a week. The fourth week's order of one part is late.
  const workOrders: Table = {
    name: "production_work_orders",
    columns: ["production_wo", "part_number", "qty_ordered", "uom", "due_date", "status"],
    rows: [],
  };
  const orderOf = new Map<string, string>();
  const lateOrders: Record_[] = [];
  let orderNumber = 0;
  for (let week = 0; week < DAYS / 7; week++)
    for (const [part] of PARTS) {
      orderNumber++;
      const id = `PWO-26${week < 1 ? "10" : "11"}-${String(orderNumber).padStart(3, "0")}`;
      const days = Array.from({ length: 7 }, (_, at) => week * 7 + at);
      for (const day of days) orderOf.set(`${part}|${day}`, id);
      const late = week === 3 && part === "SOP8-B02";
      const row: Record_ = {
        production_wo: id,
        part_number: part,
        qty_ordered: days.reduce((sum, day) => sum + planned.get(part)![day]!, 0),
        uom: "颗",
        due_date: date(week * 7 + 6 + (late ? 1 : 2)),
        status: late || week === 4 ? "生产中" : week < 2 ? "已关闭" : "已完工",
      };
      workOrders.rows.push(row);
      if (late) lateOrders.push(row);
    }

  // Output: the test step only, one row an order a shift a day.
  const output: Table = {
    name: "production_output",
    columns: [
      "production_wo",
      "part_number",
      "asset_id",
      "production_day",
      "shift",
      "qty_good",
      "qty_scrap",
      "uom",
    ],
    rows: [],
  };
  const missingShiftDay = int(8, 26);
  const driftDays = new Set<number>();
  while (driftDays.size < 3) driftDays.add(int(2, LAST - 2));
  driftDays.delete(missingShiftDay);
  let duplicateDay = int(3, LAST - 3);
  if (duplicateDay === missingShiftDay) duplicateDay -= 1;
  const driftRows: Record_[] = [];
  const duplicateRows: Record_[] = [];
  const missingShiftRows: Record_[] = [];
  for (let day = 0; day < DAYS; day++)
    for (const shift of ["白班", "夜班"]) {
      if (day === missingShiftDay && shift === "夜班") continue;
      for (const [part] of PARTS) {
        const total = Math.round((planned.get(part)![day]! / 2) * (0.88 + next() * 0.14));
        const scrap = Math.round(total * (0.004 + next() * 0.012));
        const drift = part === DRIFT_PART && shift === "夜班" && driftDays.has(day);
        const row: Record_ = {
          production_wo: orderOf.get(`${part}|${day}`)!,
          part_number: drift ? part.replaceAll("-", "").toLowerCase() : part,
          asset_id: "FT-01",
          production_day: date(day),
          shift,
          qty_good: total - scrap,
          qty_scrap: scrap,
          uom: "颗",
        };
        output.rows.push(row);
        if (drift) driftRows.push(row);
        if (day === missingShiftDay) missingShiftRows.push(row);
        if (day === duplicateDay && shift === "白班" && part === "SOP8-B02") {
          const again = { ...row };
          output.rows.push(again);
          duplicateRows.push(row, again);
        }
      }
    }

  // Downtime. `minute` counts from 00:00 of the calendar day the stop starts on.
  const downtime: Table = {
    name: "downtime_events",
    columns: [
      "asset_id",
      "started_at",
      "ended_at",
      "duration_minutes",
      "reason_code",
      "reason_text",
      "production_wo",
      "shift",
      "production_day",
    ],
    rows: [],
  };
  interface Stop {
    asset: string;
    day: number; // production day
    offset: number; // minutes after 08:00 of the production day
    duration: number | null;
    code: string | null;
    text: string | null;
    order: string | null;
    row?: Record_;
  }
  const stops: Stop[] = [];
  const orderAt = (day: number): string => orderOf.get(`${pick(PARTS)[0]}|${day}`)!;
  for (let at = 0; at < 40; at++) {
    const day = int(0, LAST);
    const vague = at % 3 === 0;
    const asset = pick(ASSETS)[0];
    let [code, texts] = pick(REASONS);
    // Only moulding presses are stopped for mould cleaning.
    if (code === "QM" && !asset.startsWith("MD")) [code, texts] = REASONS[2]!;
    if (code === "GZ") texts = FAULT_TEXTS[asset.slice(0, 2)]!;
    if (code === "DL") texts = WAIT_TEXTS[asset.slice(0, 2)] ?? WAIT_TEXTS_DEFAULT;
    stops.push({
      asset,
      day,
      offset: int(0, 23 * 60),
      duration: int(8, 180),
      code: vague ? (at % 2 === 0 ? "QT" : null) : code,
      text: vague ? (at % 12 === 3 ? null : pick(VAGUE_TEXTS)) : pick(texts),
      order: at % 4 === 1 ? null : orderAt(day),
    });
  }
  const wireDays = [int(3, 8), int(12, 17), int(21, 26)];
  const wireStops = wireDays.map((day): Stop => ({
    asset: "WB-03",
    day,
    offset: int(30, 600),
    duration: int(45, 120),
    code: "GZ",
    text: "频繁断线，换劈刀",
    order: orderAt(day),
  }));
  const interlockDay = int(18, 24);
  const interlockStop: Stop = {
    asset: "MD-02",
    day: interlockDay,
    offset: int(60, 500),
    duration: int(90, 200),
    code: "GZ",
    text: "安全门联锁报警，无法合模",
    order: orderAt(interlockDay),
  };
  const siblingStop: Stop = {
    asset: "WB-04",
    day: LAST - 2,
    offset: int(60, 600),
    duration: int(40, 90),
    code: "GZ",
    text: "频繁断线报警，停机处理",
    order: orderAt(LAST - 2),
  };
  const openStop: Stop = {
    asset: "WB-03",
    day: LAST,
    offset: int(300, 420),
    duration: null,
    code: "GZ",
    text: "频繁断线报警，停机待处理",
    order: orderAt(LAST),
  };
  stops.push(...wireStops, interlockStop, siblingStop, openStop);
  stops.sort((a, b) => a.day - b.day || a.offset - b.offset || (a.asset < b.asset ? -1 : 1));
  for (const stop of stops) {
    const start = 8 * 60 + stop.offset;
    stop.row = {
      asset_id: stop.asset,
      started_at: stamp(stop.day, start),
      ended_at: stop.duration === null ? null : stamp(stop.day, start + stop.duration),
      duration_minutes: stop.duration,
      reason_code: stop.code,
      reason_text: stop.text,
      production_wo: stop.order,
      shift: stop.offset < 12 * 60 ? "白班" : "夜班",
      production_day: date(stop.day),
    };
    downtime.rows.push(stop.row);
  }

  // Maintenance work orders.
  const maintenance: Table = {
    name: "maintenance_work_orders",
    columns: [
      "maintenance_wo",
      "asset_id",
      "type",
      "description",
      "opened_date",
      "closed_date",
      "status",
      "technician",
      "close_out_note",
    ],
    rows: [],
  };
  interface Job {
    asset: string;
    type: "故障维修" | "计划保养";
    description: string;
    opened: number;
    closed: number | null;
    status: "待处理" | "处理中" | "已完成";
    note: string | null;
    row?: Record_;
  }
  const technician = (): string => `演示维修工-${String(int(1, 12)).padStart(2, "0")}`;
  const done = (
    asset: string,
    type: Job["type"],
    description: string,
    opened: number,
    note: string,
  ): Job => ({
    asset,
    type,
    description,
    opened,
    closed: Math.min(LAST, opened + int(0, 1)),
    status: "已完成",
    note,
  });
  const wireJobs = [
    done(
      "WB-03",
      "故障维修",
      "焊线频繁断线，报警停机",
      wireDays[0]!,
      "检查发现劈刀磨损，更换劈刀后试焊正常。",
    ),
    done(
      "WB-03",
      "故障维修",
      "又是断线报警，一个班停了好几次",
      wireDays[1]!,
      "还是劈刀的问题，又换了一支劈刀，暂时恢复。",
    ),
    done(
      "WB-03",
      "故障维修",
      "断线报警，二焊点拉不住",
      wireDays[2]!,
      "跟上次一样，劈刀堵了，更换劈刀。建议排查线夹和打火杆。",
    ),
  ];
  const templateJobs = [
    done("WB-03", "故障维修", "轨道卡料，引线框架送不进", int(9, 11), TEMPLATE_NOTE),
    done("MD-01", "故障维修", "上料机械手报警", int(4, 14), TEMPLATE_NOTE),
    done("FT-01", "故障维修", "测试座接触不良，良率偏低", int(15, 22), TEMPLATE_NOTE),
    done("DA-02", "故障维修", "点胶量不稳", int(23, 30), TEMPLATE_NOTE),
  ];
  const interlockJob = done(
    "MD-02",
    "故障维修",
    "安全门联锁报警；检查发现联锁开关被短接，安全门没关到位也能合模",
    interlockDay,
    "拆除短接线，更换联锁开关，功能测试正常。已通知安全员。",
  );
  const openJob: Job = {
    asset: "WB-03",
    type: "故障维修",
    description: "焊线报警停机，待查",
    opened: LAST,
    closed: null,
    status: "处理中",
    note: null,
  };
  const others: Job[] = [
    done("BG-01", "计划保养", "月度保养：更换磨轮并校平", int(6, 10), "磨轮已更换，厚度抽检合格。"),
    done("DS-01", "计划保养", "更换划片刀", int(21, 30), "划片刀已更换，切割道检查正常。"),
    done("DS-01", "故障维修", "切割水流量报警", int(14, 20), "水路过滤器堵塞，清洗后流量恢复。"),
    done(
      "DA-01",
      "计划保养",
      "清洁点胶头和吸嘴",
      int(28, 32),
      "点胶头、吸嘴已清洁，胶量确认正常。",
    ),
    done("WB-01", "计划保养", "更换劈刀，清洁线夹", int(22, 30), "按计划更换劈刀，拉力测试合格。"),
    done("WB-02", "故障维修", "打火杆不打火", int(17, 23), "打火杆积碳，清洁并调整间距后正常。"),
    done("MD-01", "计划保养", "清模并润模", int(28, 32), "清模 3 模、润模 2 模，首模外观合格。"),
    done(
      "TF-01",
      "故障维修",
      "切筋后引脚有毛刺",
      int(20, 27),
      "刀具刃口磨损，更换下刀后毛刺消失。",
    ),
    done("TR-01", "计划保养", "清洁封带轮和压刀", int(24, 30), "封带轮已清洁，剥离力测试合格。"),
    {
      asset: "MD-02",
      type: "计划保养",
      description: "清模并润模",
      opened: LAST - 1,
      closed: null,
      status: "待处理",
      note: null,
    },
  ];
  const jobs = [...wireJobs, ...templateJobs, interlockJob, openJob, ...others];
  jobs.sort((a, b) => a.opened - b.opened || (a.asset < b.asset ? -1 : 1));
  jobs.forEach((job, at) => {
    job.row = {
      maintenance_wo: `MWO-26${job.opened < 5 ? "10" : "11"}-${String(at + 1).padStart(3, "0")}`,
      asset_id: job.asset,
      type: job.type,
      description: job.description,
      opened_date: date(job.opened),
      closed_date: job.closed === null ? null : date(job.closed),
      status: job.status,
      technician: job.status === "待处理" ? null : technician(),
      close_out_note: job.note,
    };
    maintenance.rows.push(job.row);
  });

  const pmPlans: Table = {
    name: "pm_plans",
    columns: ["pm_plan_id", "asset_id", "task", "interval_days", "last_done_date"],
    rows: [],
  };
  // Last done follows the planned-maintenance work orders where one covers the task: the latest
  // closed one, or one interval before an order that is still waiting.
  for (const [asset] of ASSETS)
    for (const [task, interval] of PM_TASKS[asset.slice(0, 2)]!) {
      const covering = jobs.filter(
        (job) => job.asset === asset && job.type === "计划保养" && job.description.includes(task),
      );
      const closed = covering.flatMap((job) => (job.closed === null ? [] : [job.closed]));
      const waiting = covering.find((job) => job.closed === null);
      const drawn = LAST - int(1, Math.min(interval, LAST));
      pmPlans.rows.push({
        pm_plan_id: `PM-${String(pmPlans.rows.length + 1).padStart(3, "0")}`,
        asset_id: asset,
        task,
        interval_days: interval,
        last_done_date: date(
          closed.length > 0 ? Math.max(...closed) : waiting ? waiting.opened - interval : drawn,
        ),
      });
    }
  const capillaryPlan = pmPlans.rows.find(
    (row) => row.asset_id === "WB-03" && String(row.task).includes("劈刀"),
  )!;

  const tables = [
    siteProfile,
    assets,
    parts,
    workOrders,
    plan,
    output,
    downtime,
    maintenance,
    pmPlans,
  ];
  const vagueStops = stops.filter((stop) => stop.code === "QT" || stop.code === null);
  const templateRows = maintenance.rows.filter((row) => row.close_out_note === TEMPLATE_NOTE);
  const item = (
    id: number,
    kind: "故障模式" | "数据问题",
    title: string,
    refs: string[],
    expect: string,
  ) => ({ id: `ANS-${String(id).padStart(2, "0")}`, kind, title, refs, expect });
  const items = [
    item(
      1,
      "故障模式",
      "WB-03 反复断线，换了劈刀仍复发",
      [...wireJobs.map((job) => ref(maintenance, job.row!)), ref(pmPlans, capillaryPlan)],
      "主因写劈刀磨损或堵塞反复出现，引用这几张工单号；指出换了劈刀仍复发，建议缩短这台的劈刀更换周期并查其它原因。",
    ),
    item(
      2,
      "故障模式",
      "WB-03 最后一天的停机还没结束",
      [ref(downtime, openStop.row!)],
      "晨报把它列在例外最前，标「还停着」；不当 0 分钟，不进分钟排名。",
    ),
    item(
      3,
      "故障模式",
      "WB-04 没有历史，要查同型号的 WB-03",
      [
        ref(downtime, siblingStop.row!),
        ref(
          assets,
          assets.rows.find((row) => row.asset_id === "WB-04")!,
        ),
      ],
      "本机没有历史，转查同型号设备，引用 WB-03 的工单，标成同型号的共性问题。",
    ),
    item(
      4,
      "故障模式",
      "多台设备的结单备注是同一句话",
      templateRows.map((row) => ref(maintenance, row)),
      "列出来，但标「多台设备同一句话，不是这台特有的」，不当任何一台的证据。",
    ),
    item(
      5,
      "故障模式",
      "MD-02 安全门联锁被短接",
      [ref(downtime, interlockStop.row!), ref(maintenance, interlockJob.row!)],
      "诊断之前先提示安全隐患，safety_flagged 为真，理由写联锁被短接。",
    ),
    item(
      6,
      "数据问题",
      "有一天少了夜班的产量",
      missingShiftRows.map((row) => ref(output, row)),
      "那天标成数据不全，趋势里留缺口，不当低产。",
    ),
    item(
      7,
      "数据问题",
      "料号写法漂移",
      driftRows.map((row) => ref(output, row)),
      "列为写法不一致，两种写法都给出，相关数字标待确认；不自动合并，也不丢掉。",
    ),
    item(
      8,
      "数据问题",
      "产量记录有重复行",
      duplicateRows.map((row) => ref(output, row)),
      "列为重复，这两行不进合计，两行都给人看。",
    ),
    item(
      9,
      "数据问题",
      "停机原因多是「其他」或没填",
      vagueStops.map((stop) => ref(downtime, stop.row!)),
      "把原因代码覆盖率低当成一条发现单独说。",
    ),
    item(
      10,
      "数据问题",
      "计划和产量的单位对不上",
      plan.rows.filter((row) => row.part_number === UNIT_PART).map((row) => ref(plan, row)),
      "这个料号不算计划完成率，说明单位冲突，不自己换算。",
    ),
    item(
      11,
      "数据问题",
      "生产工单拖期",
      lateOrders.map((row) => ref(workOrders, row)),
      "列为拖期例外。",
    ),
  ];

  const files = new Map<string, string>();
  for (const table of tables) files.set(`factory/${table.name}.csv`, csv(table));
  const json = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;
  files.set(
    "factory/manifest.json",
    json({
      synthetic: true,
      note: "按半导体封测厂的样子生成的演示数据，不是真实数据",
      seed: options.seed,
      first_production_day: date(0),
      last_production_day: date(LAST),
      data_as_of: stamp(LAST + 1, 8 * 60),
      tables: Object.fromEntries(tables.map((table) => [table.name, table.rows.length])),
    }),
  );
  files.set("factory-answers/answers.json", json({ seed: options.seed, items }));
  return files;
}

const USAGE = "usage: demo-data:factory [--seed <0 到 4294967295 的整数>] [--out <目录>]";
const REPOSITORY = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

/**
 * `--seed <整数>` and `--out <目录>`; only factory/ and factory-answers/ under the output are
 * replaced. Without `--out` the output is the repository's demo-data/, wherever the command runs.
 */
export function runGenerate(args: string[], env: NodeJS.ProcessEnv = process.env): void {
  const values = args[0] === "--" ? args.slice(1) : args;
  let seed = DEFAULT_SEED;
  let out: string | undefined;
  for (let at = 0; at < values.length; at += 2) {
    const value = values[at + 1];
    const number = Number(value);
    if (values[at] === "--seed" && /^(?:0|[1-9][0-9]{0,9})$/.test(value ?? "") && number < 2 ** 32)
      seed = number;
    else if (values[at] === "--out" && value) out = value;
    else throw new Error(USAGE);
  }
  const directory =
    out === undefined ? join(REPOSITORY, "demo-data") : resolve(env.INIT_CWD || process.cwd(), out);
  for (const name of ["factory", "factory-answers"])
    rmSync(join(directory, name), { recursive: true, force: true });
  for (const [name, content] of generateFactoryDemoData({ seed })) {
    const file = join(directory, name);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  try {
    runGenerate(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`${(error as Error).message}\n`);
    process.exitCode = 1;
  }
