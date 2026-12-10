import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, test } from "vitest";

// maintenance-workorder spec「接口」第 3 节：facts.py、draft.py 读取数目录（和 demo-data/factory/ 同格式）。
const skillDir = resolve("skill-packs/manufacturing/skills/breakdown-diagnosis");
const exportsDir = resolve("demo-data/factory");
const temps: string[] = [];
afterAll(() => {
  for (const dir of temps) rmSync(dir, { recursive: true, force: true });
});

function run(script: string, args: string[], env: Record<string, string> = {}, cwd?: string) {
  const result = spawnSync("python3", ["-I", join(skillDir, "scripts", script), ...args], {
    encoding: "utf8",
    cwd,
    env: { PATH: process.env.PATH ?? "", ...env },
  });
  return { code: result.status, stdout: result.stdout, stderr: result.stderr.trim() };
}

type Row = Record<string, string | null>;
interface Facts {
  fetched_at: string | null;
  fetched_at_local: string | null;
  unavailable: { table: string; status: string; masked: string[] }[];
  asset: Row | null;
  own_history: Row[];
  sibling_hits: Row[];
  symptom_hits: Row[];
  note_groups: {
    text: string;
    work_orders: string[];
    assets: string[];
    makes: string[];
    template: boolean;
  }[];
  open_orders: Row[];
  ongoing_downtime: Row[];
  pm_plans: Row[];
  safety_hits: { table: string; source_ref: string; maintenance_wo?: string; keywords: string[] }[];
  figures: { figure: string; value: unknown; source: string; filter: string }[];
}

function facts(asset: string, terms: string[], dir = exportsDir): Facts {
  const result = run("facts.py", [
    "--exports",
    dir,
    "--asset",
    asset,
    ...terms.flatMap((t) => ["--term", t]),
  ]);
  expect(result.stderr).toBe("");
  expect(result.code).toBe(0);
  return JSON.parse(result.stdout) as Facts;
}

function refused(script: string, args: string[], reason: string) {
  const result = run(script, args);
  expect(result.code).not.toBe(0);
  expect(result.stdout).toBe("");
  expect(result.stderr).toBe(reason);
}

const wo = (rows: Row[]) => rows.map((r) => r.maintenance_wo).sort();
const figure = (f: Facts, name: string) => f.figures.find((row) => row.figure === name)!;
const threeBreaks = ["MWO-2610-001", "MWO-2611-007", "MWO-2611-010"];

function copyExports(): string {
  const dir = mkdtempSync(join(tmpdir(), "breakdown-"));
  temps.push(dir);
  cpSync(exportsDir, dir, { recursive: true });
  return dir;
}

describe("facts.py", () => {
  test("maintenance-workorder 验收 4: 同型号检索", () => {
    const f = facts("WB-04", ["断线"]);
    expect(f.own_history).toEqual([]);
    expect(wo(f.sibling_hits)).toEqual(threeBreaks);
    expect(figure(f, "own_history").value).toBe(0);
    expect(figure(f, "own_history").filter).toContain("WB-04");
    expect(f.unavailable).toEqual([]);
    expect(f.fetched_at).toBeNull();
    expect(f.fetched_at_local).toBeNull();
    // 别的型号上的「断线」工单不算同型号。
    const other = copyExports();
    writeFileSync(
      join(other, "maintenance_work_orders.csv"),
      readFileSync(join(other, "maintenance_work_orders.csv"), "utf8") +
        "演示封测厂,MWO-T-9,DA-01,故障维修,断线,2026-11-01,,已完成,,,t/9\n",
    );
    expect(wo(facts("WB-04", ["断线"], other).sibling_hits)).toEqual(threeBreaks);
    // 本机的工单不算同型号的。
    expect(facts("WB-03", ["断线"]).sibling_hits.filter((r) => r.asset_id === "WB-03")).toEqual([]);
  });

  test("maintenance-workorder 验收 5: 本机历史和模板备注", () => {
    const f = facts("WB-03", ["断线"]);
    expect(wo(f.symptom_hits)).toEqual(threeBreaks);
    // own_history 按开单日期从新到旧，按顺序比。
    expect(f.own_history.map((r) => r.maintenance_wo)).toEqual([
      "MWO-2611-019",
      "MWO-2611-010",
      "MWO-2611-007",
      "MWO-2611-003",
      "MWO-2610-001",
    ]);
    expect(wo(f.open_orders)).toEqual(["MWO-2611-019"]);
    expect(f.ongoing_downtime).toHaveLength(1);
    expect(f.pm_plans).toContainEqual(
      expect.objectContaining({ task: "更换劈刀", interval_days: "14" }),
    );
    const template = f.note_groups.find((g) => g.text === "已处理，恢复生产。")!;
    expect(template.assets).toHaveLength(4);
    expect(template.makes).toHaveLength(3);
    expect(template.template).toBe(true);
    expect(f.note_groups.filter((g) => g.template)).toHaveLength(1);
    // 边界：同一句备注正好跨 2 个品牌就算模板，同品牌的 2 台不算（spec「接口」第 3 节 note_groups）。
    const edge = copyExports();
    writeFileSync(
      join(edge, "maintenance_work_orders.csv"),
      readFileSync(join(edge, "maintenance_work_orders.csv"), "utf8") +
        [
          "演示封测厂,MWO-T-1,BG-01,故障维修,x,2026-11-01,,已完成,,两品牌备注,t/1",
          "演示封测厂,MWO-T-2,FT-01,故障维修,x,2026-11-01,,已完成,,两品牌备注,t/2",
          "演示封测厂,MWO-T-3,BG-01,故障维修,x,2026-11-01,,已完成,,同品牌备注,t/3",
          "演示封测厂,MWO-T-4,DS-01,故障维修,x,2026-11-01,,已完成,,同品牌备注,t/4",
        ].join("\n") +
        "\n",
    );
    const groups = facts("WB-03", ["断线"], edge).note_groups;
    expect(groups.find((g) => g.text === "两品牌备注")!.template).toBe(true);
    expect(groups.find((g) => g.text === "同品牌备注")!.template).toBe(false);
    for (const [key, value] of Object.entries(f))
      if (Array.isArray(value) && key !== "unavailable" && key !== "figures")
        expect(figure(f, key).value).toBe(value.length);

    const args = ["--exports", exportsDir, "--asset", "WB-03", "--term", "断线"];
    expect(run("facts.py", args).stdout).toBe(
      run("facts.py", args, { TZ: "America/New_York" }).stdout,
    );
    expect(run("facts.py", args).stdout).toBe(run("facts.py", args, {}, tmpdir()).stdout);

    // 同一天开的单按工单号升序，和 CSV 行序无关。
    const sameDay = copyExports();
    writeFileSync(
      join(sameDay, "maintenance_work_orders.csv"),
      readFileSync(join(sameDay, "maintenance_work_orders.csv"), "utf8") +
        "演示封测厂,MWO-T-B,WB-03,计划保养,x,2026-12-01,,待处理,,,t/b\n" +
        "演示封测厂,MWO-T-A,WB-03,计划保养,x,2026-12-01,,待处理,,,t/a\n",
    );
    expect(
      facts("WB-03", ["断线"], sameDay)
        .own_history.slice(0, 3)
        .map((r) => r.maintenance_wo),
    ).toEqual(["MWO-T-A", "MWO-T-B", "MWO-2611-019"]);

    expect(wo(facts("WB-03", ["断线报警"]).symptom_hits)).toEqual(threeBreaks);
    const split = facts("WB-03", ["断线", "报警"]);
    expect(wo(split.symptom_hits)).toEqual(threeBreaks);
    expect(figure(split, "dropped_terms").value).toEqual(["报警"]);
    refused(
      "facts.py",
      ["--exports", exportsDir, "--asset", "WB-03", "--term", "报警"],
      "no_terms_left",
    );
  });

  test("maintenance-workorder 验收 6: 安全关键词预筛", () => {
    const f = facts("MD-02", ["联锁"]);
    expect(f.safety_hits).toHaveLength(2);
    expect(f.safety_hits).toContainEqual({
      table: "maintenance_work_orders",
      source_ref: "synthetic/maintenance_work_orders/8",
      maintenance_wo: "MWO-2611-008",
      keywords: ["联锁", "短接"],
    });
    expect(f.safety_hits).toContainEqual({
      table: "downtime_events",
      source_ref: "synthetic/downtime_events/20",
      keywords: ["联锁"],
    });
    expect(facts("BG-01", ["磨轮"]).safety_hits).toEqual([]);

    // 逐列匹配：「联」在 description 末尾、「锁」在 close_out_note 开头，拼起来才会命中，不能算
    const straddle = copyExports();
    const orders = join(straddle, "maintenance_work_orders.csv");
    const original = "MWO-2611-018,MD-02,计划保养,清模并润模,2026-11-29,,待处理,,,";
    expect(readFileSync(orders, "utf8")).toContain(original);
    writeFileSync(
      orders,
      readFileSync(orders, "utf8").replace(
        original,
        "MWO-2611-018,MD-02,计划保养,清模后复查安全门联,2026-11-29,,待处理,,锁开关外观正常,",
      ),
    );
    expect(facts("MD-02", ["联锁"], straddle).safety_hits).toEqual(f.safety_hits);

    // 症状词也逐列匹配：「断」在 description 末尾、「线」在 close_out_note 开头，不能把 MWO-2611-003 算进来
    const split = copyExports();
    const splitOrders = join(split, "maintenance_work_orders.csv");
    const before003 =
      "轨道卡料，引线框架送不进,2026-11-06,2026-11-06,已完成,演示维修工-09,已处理，恢复生产。,";
    expect(readFileSync(splitOrders, "utf8")).toContain(before003);
    writeFileSync(
      splitOrders,
      readFileSync(splitOrders, "utf8").replace(
        before003,
        "轨道卡料，送料爪折断,2026-11-06,2026-11-06,已完成,演示维修工-09,线夹已紧固，恢复生产。,",
      ),
    );
    expect(wo(facts("WB-03", ["断线"], split).symptom_hits)).toEqual(threeBreaks);
  });

  test("maintenance-workorder 验收 7: 脚本的边界", () => {
    const none = facts("XX-99", ["断线"]);
    expect(none.asset).toBeNull();
    for (const key of [
      "own_history",
      "sibling_hits",
      "symptom_hits",
      "open_orders",
      "ongoing_downtime",
      "pm_plans",
      "safety_hits",
    ] as const)
      expect(none[key]).toEqual([]);
    expect(none.note_groups.length).toBeGreaterThan(0);

    const big = copyExports();
    const csv = readFileSync(join(big, "pm_plans.csv"), "utf8");
    const [header, first] = csv.split("\n");
    // demo-data 五张表合计 98 行；补到 2,501 行。
    writeFileSync(
      join(big, "pm_plans.csv"),
      [header, ...csv.split("\n").slice(1).filter(Boolean), ...Array(2501 - 98).fill(first)].join(
        "\n",
      ) + "\n",
    );
    refused("facts.py", ["--exports", big, "--asset", "WB-03", "--term", "断线"], "too_many_rows");
    writeFileSync(
      join(big, "pm_plans.csv"),
      [header, ...csv.split("\n").slice(1).filter(Boolean), ...Array(2500 - 98).fill(first)].join(
        "\n",
      ) + "\n",
    );
    facts("WB-03", ["断线"], big);

    const base = ["--exports", exportsDir, "--asset", "WB-03"];
    refused("facts.py", base, "bad_terms");
    refused(
      "facts.py",
      [
        ...base,
        ...["甲", "乙", "丙", "丁", "戊", "己", "庚", "辛", "壬"].flatMap((t) => ["--term", t]),
      ],
      "bad_terms",
    );
    refused("facts.py", [...base, "--term", "断".repeat(21)], "bad_terms");
    refused("facts.py", [...base, "--term", "，。"], "bad_terms");
    // 上限本身能过：8 个词、20 个字的词。
    facts("WB-03", ["甲", "乙", "丙", "丁", "戊", "己", "庚", "辛"]);
    facts("WB-03", ["断".repeat(20)]);
    refused(
      "facts.py",
      ["--exports", join(tmpdir(), "no-such-breakdown-dir"), "--asset", "WB-03", "--term", "断线"],
      "bad_input",
    );

    const hidden = copyExports();
    rmSync(join(hidden, "maintenance_work_orders.csv"));
    const tables = Object.fromEntries(
      ["site_profile", "assets", "downtime_events", "maintenance_work_orders", "pm_plans"].map(
        (t) => [t, t === "maintenance_work_orders" ? { status: "not_visible" } : { status: "ok" }],
      ),
    );
    writeFileSync(
      join(hidden, "fetch_report.json"),
      JSON.stringify({ fetched_at: "2026-12-06T08:00:00+08:00", mortise_url_host: "x", tables }),
    );
    const h = facts("WB-03", ["断线"], hidden);
    expect(h.unavailable).toEqual([
      { table: "maintenance_work_orders", status: "not_visible", masked: [] },
    ]);
    for (const key of ["own_history", "symptom_hits", "sibling_hits", "open_orders"] as const) {
      expect(h[key]).toEqual([]);
      expect(figure(h, key).value).toBeNull();
      expect(figure(h, key).filter).toContain("看不到 maintenance_work_orders");
    }
    expect(h.ongoing_downtime).toHaveLength(1);
    expect(h.fetched_at).toBe("2026-12-06T08:00:00+08:00");
    // 给人看的取数时间：厂区当地时间，不带 T、Z；取数脚本写的是 UTC 时刻
    expect(h.fetched_at_local).toBe("2026-12-06 08:00");
    writeFileSync(
      join(hidden, "fetch_report.json"),
      JSON.stringify({ fetched_at: "2026-12-07T00:24:57Z", mortise_url_host: "x", tables }),
    );
    expect(facts("WB-03", ["断线"], hidden).fetched_at_local).toBe("2026-12-07 08:24");
    // 看不到工厂档案就定不了时区：当地时间给 null，不猜一个时区
    writeFileSync(
      join(hidden, "fetch_report.json"),
      JSON.stringify({
        fetched_at: "2026-12-07T00:24:57Z",
        mortise_url_host: "x",
        tables: { ...tables, site_profile: { status: "not_visible" } },
      }),
    );
    const noZone = facts("WB-03", ["断线"], hidden);
    expect(noZone.fetched_at).toBe("2026-12-07T00:24:57Z");
    expect(noZone.fetched_at_local).toBeNull();

    // 看不到设备表就分不出模板：note_groups 为空、value 为 null。
    const noAssets = copyExports();
    rmSync(join(noAssets, "assets.csv"));
    const na = facts("WB-03", ["断线"], noAssets);
    expect(na.note_groups).toEqual([]);
    expect(figure(na, "note_groups").value).toBeNull();
    expect(figure(na, "sibling_hits").value).toBeNull();

    // 被抹掉的列可以缺：品牌被抹掉时同样分不出模板。
    const masked = copyExports();
    const assetsCsv = readFileSync(join(masked, "assets.csv"), "utf8")
      .split("\n")
      .map((line) =>
        line
          .split(",")
          .filter((_, i) => i !== 3)
          .join(","),
      )
      .join("\n");
    writeFileSync(join(masked, "assets.csv"), assetsCsv);
    const okTables = Object.fromEntries(
      ["site_profile", "assets", "downtime_events", "maintenance_work_orders", "pm_plans"].map(
        (t) => [t, t === "assets" ? { status: "ok", masked: ["make"] } : { status: "ok" }],
      ),
    );
    writeFileSync(join(masked, "fetch_report.json"), JSON.stringify({ tables: okTables }));
    const m = facts("WB-03", ["断线"], masked);
    expect(m.unavailable).toEqual([{ table: "assets", status: "ok", masked: ["make"] }]);
    expect(m.note_groups).toEqual([]);
    expect(figure(m, "note_groups").filter).toContain("assets.make 被抹掉");
    expect(wo(m.sibling_hits)).toEqual([]);

    // fetch_report.json 结构不对一律 bad_input。
    const broken = copyExports();
    for (const report of [
      { tables: [] },
      { tables: { assets: "ok" } },
      { tables: { assets: { status: "ok", masked: "make" } } },
    ]) {
      writeFileSync(join(broken, "fetch_report.json"), JSON.stringify(report));
      refused("facts.py", ["--exports", broken, "--asset", "WB-03", "--term", "断线"], "bad_input");
    }

    // CSV 不是 UTF-8 也是 bad_input
    const encoded = copyExports();
    const assets = join(encoded, "assets.csv");
    writeFileSync(
      assets,
      // 列数对的一行，只有第一格是 GBK 的「设备」：只能是解码那一步拦下
      Buffer.concat([
        readFileSync(assets),
        Buffer.from([0xc9, 0xe8, 0xb1, 0xb8]),
        Buffer.from(",XX-77,x,x,x,x,x,2026-01-01,t/x\n"),
      ]),
    );
    refused("facts.py", ["--exports", encoded, "--asset", "WB-03", "--term", "断线"], "bad_input");

    const partial = facts("MD-02", ["联锁"], hidden);
    expect(partial.safety_hits).toEqual([
      { table: "downtime_events", source_ref: "synthetic/downtime_events/20", keywords: ["联锁"] },
    ]);
    expect(figure(partial, "safety_hits").value).toBe(1);
    expect(figure(partial, "safety_hits").filter).toContain("看不到 maintenance_work_orders");
  });
});

describe("给人看的说法", () => {
  test("skill-output-alignment 验收 13: figures 每一行有中文说法，写入协议和技能说明照着写", () => {
    const f = facts("WB-03", ["断线"]) as unknown as { figures: Record<string, unknown>[] };
    expect(f.figures.length).toBeGreaterThanOrEqual(9);
    const labels = f.figures.map((row) => String(row.label ?? ""));
    for (const [i, row] of f.figures.entries()) {
      expect(Object.keys(row).sort()).toEqual(["figure", "filter", "label", "source", "value"]);
      expect(labels[i], String(row.figure)).toMatch(/^[\u4e00-\u9fff][\u4e00-\u9fff、，（）]+$/);
    }
    expect(new Set(labels).size).toBe(labels.length);

    const skill = readFileSync(join(skillDir, "SKILL.md"), "utf8");
    expect(skill).toContain("数字｜值｜来自哪张表｜怎么筛的");
    expect(skill).toContain("不写 `figure` 那个键名");
    expect(skill).toContain("不显示 `source_ref` 和完整的防重值");
    expect(skill).toContain("核对码：<`check_code`>");
    expect(skill).toContain("opened_date_local");
    const shared = readFileSync(
      resolve("skill-packs/manufacturing/shared/write-protocol.md"),
      "utf8",
    );
    expect(readFileSync(join(skillDir, "reference/write-protocol.md"), "utf8")).toBe(shared);
    expect(shared).toContain("新增一行");
    expect(shared).toContain("核对码");
    expect(shared.split("已投递")).toHaveLength(2);
    expect(shared).toContain("不说「已投递」");
    // 批准覆盖的范围和参数从哪抄，跟「回复里不显示防重值」对得上
    expect(shared).not.toContain("写全每一列的值和防重值");
    expect(shared).toContain("参数照这张草稿的记录文件里的 `draft` 原样抄");
    // 给人看的每一项照 draft 原文印：用户批的那段话就是写进去的那段话
    expect(skill).not.toContain("可读子集");
    expect(skill).toContain("一字不差：不缩写、不改写、不换说法、不拆成条目");
    expect(skill).toContain("先把 `description` 定稿，写好第 8 段的记录文件");
    expect(shared).toContain("不指缩写、改写任何一个值");
    expect(shared).toContain("再把记录文件里的值原样印给用户");
    // 取数时间写当地时间；空的泛词行不印；表名说中文
    expect(skill).toContain("`fetched_at_local`");
    expect(skill).toContain("`value` 是空列表时不印这一行");
    expect(skill).toContain("已在飞书『维修保养工单』表新增一行");
    expect(shared).toContain("不用英文表名");
  });
});

describe("draft.py", () => {
  test("maintenance-workorder 验收 8: 草稿的防重值和日期", () => {
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
    const draft = (now: string, dir = exportsDir) => {
      const result = run("draft.py", ["--exports", dir, "--now", now]);
      expect(result.stderr).toBe("");
      expect(result.code).toBe(0);
      return JSON.parse(result.stdout) as Record<string, string>;
    };
    const a = draft("2026-12-05T17:00:00.000Z");
    const b = draft("2026-12-05T17:00:00.000Z");
    for (const d of [a, b]) {
      expect(d.idempotency_key).toMatch(uuid);
      expect(d.opened_date).toBe("2026-12-05T16:00:00.000Z");
      expect(d.site).toBe("演示封测厂");
      expect(d.source_ref).toBe(`mortise/${d.idempotency_key}`);
    }
    expect(a.idempotency_key).not.toBe(b.idempotency_key);
    expect(draft("2026-12-05T15:59:59.000Z").opened_date).toBe("2026-12-04T16:00:00.000Z");
    // skill-output-alignment 验收 13：给人看的当地日期，和 opened_date 是同一天
    expect(a.opened_date_local).toBe("2026-12-06");
    expect(draft("2026-12-05T15:59:59.000Z").opened_date_local).toBe("2026-12-05");
    expect(Object.keys(a).sort()).toEqual(
      [
        "check_code",
        "idempotency_key",
        "opened_date",
        "opened_date_local",
        "site",
        "source_ref",
      ].sort(),
    );
    // 核对码是防重值的前 8 位，换了防重值就跟着变
    for (const d of [a, b]) expect(d.check_code).toBe(d.idempotency_key!.slice(0, 8));
    expect(a.check_code).not.toBe(b.check_code);

    const empty = mkdtempSync(join(tmpdir(), "breakdown-"));
    temps.push(empty);
    refused(
      "draft.py",
      ["--exports", empty, "--now", "2026-12-05T17:00:00.000Z"],
      "no_site_profile",
    );
  });
});
