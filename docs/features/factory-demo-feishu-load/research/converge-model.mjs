// 评审用的小模型：照 spec「接口」第 3、4、6 节把 load 写成最简形状，对一个内存里的假飞书，
// 在各种初始状态、每个写请求处注入故障，看紧接着不带故障再跑一次能不能收敛到「等于 CSV」。
// 跑法：node docs/features/factory-demo-feishu-load/research/converge-model.mjs
// 只模拟行的归类和增删，不模拟列类型、令牌、地址；每行的「清单里各列的值」压成一个字符串 v。

const SIZES = {
  site_profile: 1, assets: 13, parts: 3, production_work_orders: 15, plan: 105,
  production_output: 208, downtime_events: 46, maintenance_work_orders: 19, pm_plans: 19,
};
const TABLES = Object.keys(SIZES);
const CSV = Object.fromEntries(
  TABLES.map((t) => [t, Array.from({ length: SIZES[t] }, (_, i) => ({ ref: `synthetic/${t}/${i + 1}`, v: `${t}#${i + 1}` }))]),
);
const RETRY_WAITS = [1, 2, 4, 8, 16];
const BUDGET = 200;

// ---------- 随机数（固定种子） ----------
function rng(seed) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}

// ---------- 假飞书 ----------
class Fake {
  constructor({ ids = "seq", seed = 1, defaultRows = 0, deleteMissing = "fail" } = {}) {
    this.tables = new Map(); // name -> { id, rows: [{id, ref, v}] }
    this.seq = 0;
    this.ids = ids;
    this.rand = rng(seed);
    this.defaultRows = defaultRows;
    this.deleteMissing = deleteMissing; // "fail"：含不存在的编号整批失败；"skip"：只跳过那条
    this.fault = null; // { n, mode }
    this.writes = 0;
    this.sends = 0;
    this.readSends = 0;
    this.writeSends = 0;
  }
  newId() {
    if (this.ids === "seq") return `rec${String(++this.seq).padStart(6, "0")}`;
    const abc = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
    let s = "rec";
    for (let i = 0; i < 10; i++) s += abc[Math.floor(this.rand() * abc.length)];
    return s;
  }
  clone() {
    const f = Object.assign(Object.create(Fake.prototype), this);
    f.tables = new Map([...this.tables].map(([k, t]) => [k, { id: t.id, rows: t.rows.map((r) => ({ ...r })) }]));
    return f;
  }
  // 一次「发送」：kind 是 read 或 write；apply 是真改状态的函数，返回应答
  send(kind, apply, isRetry) {
    this.sends++;
    if (kind === "read") this.readSends++;
    else this.writeSends++;
    if (kind === "write" && !isRetry) this.writes++;
    const f = this.fault;
    if (kind === "write" && f && this.writes === f.n) {
      if (f.mode === "fail") return { code: 1254000 }; // 不可重试，没写
      if (f.mode === "applied-fail") { apply(); return { code: 1254000 }; } // 写了，应答说失败
      if (f.mode === "applied-timeout") { const r = apply(); if (r && r.code) return r; return { timeout: true }; } // 写了，应答超时；重发也照写
    }
    return apply();
  }
  listTables() { return [...this.tables].map(([name, t]) => ({ name, id: t.id })); }
  createTable(name) {
    if (this.tables.has(name)) return { code: 1254013 };
    const t = { id: `tbl${String(this.tables.size + 1).padStart(10, "0")}`, rows: [] };
    for (let i = 0; i < this.defaultRows; i++) t.rows.push({ id: this.newId(), ref: null, v: null });
    this.tables.set(name, t);
    return { code: 0, table_id: t.id };
  }
  batchCreate(name, rows) {
    const t = this.tables.get(name);
    for (const r of rows) t.rows.push({ id: this.newId(), ref: r.ref, v: r.v });
    return { code: 0 };
  }
  batchDelete(name, ids) {
    const t = this.tables.get(name);
    const have = new Set(t.rows.map((r) => r.id));
    if (this.deleteMissing === "fail" && ids.some((id) => !have.has(id))) return { code: 1254043 };
    const kill = new Set(ids);
    t.rows = t.rows.filter((r) => !kill.has(r.id));
    return { code: 0 };
  }
}

// ---------- 照 spec 写的 load ----------
class Exit extends Error { constructor(code, why) { super(why); this.code = code; } }

function classify(r) {
  if (typeof r.ref === "string" && r.ref.startsWith("synthetic/")) return "synthetic";
  if (typeof r.ref === "string" && r.ref.startsWith("mortise/")) return "skill";
  if (r.ref == null && r.v == null) return "empty";
  return "other";
}

function request(fake, ctx, kind, apply) {
  // 第 6 节：可重试的情形最多重发 5 次；请求数超过 200 停下
  for (let attempt = 0; ; attempt++) {
    if (ctx.sent >= BUDGET) throw new Exit(15, "budget");
    ctx.sent++;
    const r = fake.send(kind, apply, attempt > 0);
    const retryable = r.timeout || ctx.busy?.(kind, ctx);
    if (!retryable && r.code && r.code !== 0) throw new Exit(13, `code ${r.code}`);
    if (!retryable) return r;
    if (attempt === RETRY_WAITS.length) throw new Exit(13, "retries");
  }
}

function plan(rows, csv) {
  const byRef = new Map(csv.map((c) => [c.ref, c]));
  const del = [];
  const keep = new Map(); // ref -> kept id
  const equal = new Map(); // ref -> [ids]
  for (const r of rows) {
    const k = classify(r);
    if (k === "empty") { del.push(r.id); continue; }
    if (k !== "synthetic") continue;
    const c = byRef.get(r.ref);
    if (!c || c.v !== r.v) { del.push(r.id); continue; }
    if (!equal.has(r.ref)) equal.set(r.ref, []);
    equal.get(r.ref).push(r.id);
  }
  for (const [ref, ids] of equal) {
    ids.sort(); // 「record_id 字典序最小」，按 UTF-16 码元
    keep.set(ref, ids[0]);
    del.push(...ids.slice(1));
  }
  const add = csv.filter((c) => !keep.has(c.ref));
  return { del, add };
}

function load(fake, opts = {}) {
  const ctx = { sent: 1, busy: opts.busy }; // 换令牌算 1 个
  const out = {};
  try {
    // 1. 读
    const listed = request(fake, ctx, "read", () => ({ code: 0, items: fake.listTables() })).items;
    const existing = new Map(listed.map((t) => [t.name, t.id]));
    const read = new Map();
    for (const t of TABLES) {
      if (!existing.has(t)) continue;
      request(fake, ctx, "read", () => ({ code: 0 })); // 列出字段
      const rows = fake.tables.get(t).rows.map((r) => ({ ...r }));
      const pages = Math.max(1, Math.ceil(rows.length / 500));
      for (let p = 0; p < pages; p++) request(fake, ctx, "read", () => ({ code: 0 }));
      read.set(t, rows);
    }
    // 2. 查（模型里列都对，略）
    // 3. 建
    for (const t of TABLES) {
      if (existing.has(t)) continue;
      out[t] = { created: true };
      if (opts.dryRun) continue;
      request(fake, ctx, "write", () => fake.createTable(t));
    }
    // 4. 修：只用第 1 步读到的行；新建的表当作空
    for (const t of TABLES) {
      const { del, add } = plan(read.get(t) ?? [], CSV[t]);
      out[t] = { ...out[t], deleted: del.length, added: add.length };
      if (opts.dryRun) continue;
      for (let i = 0; i < del.length; i += 500) {
        const chunk = del.slice(i, i + 500);
        request(fake, ctx, "write", () => fake.batchDelete(t, chunk));
      }
      for (let i = 0; i < add.length; i += 500) {
        const chunk = add.slice(i, i + 500);
        request(fake, ctx, "write", () => fake.batchCreate(t, chunk));
      }
    }
    if (opts.dryRun) return { code: 0, out, sent: ctx.sent };
    // 5. 核：照 verify 再读一遍（列出数据表 + 每张表一次查询；连接器另换一次令牌）
    ctx.sent++;
    request(fake, ctx, "read", () => ({ code: 0 }));
    let problem = null;
    for (const t of TABLES) {
      request(fake, ctx, "read", () => ({ code: 0 }));
      const why = differs(fake, t);
      if (why && why !== "skill_only") problem ??= `${t}:${why}`;
    }
    if (problem) return { code: 14, out, sent: ctx.sent, problem };
    return { code: 0, out, sent: ctx.sent };
  } catch (e) {
    if (e instanceof Exit) return { code: e.code, out, sent: ctx.sent, problem: e.message };
    throw e;
  }
}

function differs(fake, t) {
  const tb = fake.tables.get(t);
  if (!tb) return "missing_table";
  const rows = tb.rows;
  if (rows.some((r) => classify(r) === "other")) return "other_rows";
  if (rows.some((r) => classify(r) === "empty")) return "empty_rows";
  const demo = rows.filter((r) => classify(r) === "synthetic");
  if (demo.length !== CSV[t].length) return "rows_differ";
  const byRef = new Map(CSV[t].map((c) => [c.ref, c.v]));
  const seen = new Set();
  for (const r of demo) {
    if (byRef.get(r.ref) !== r.v || seen.has(r.ref)) return "rows_differ";
    seen.add(r.ref);
  }
  return null;
}

function demoEqualsCsv(fake) {
  for (const t of TABLES) {
    const tb = fake.tables.get(t);
    if (!tb) return `${t}: missing`;
    const demo = tb.rows.filter((r) => classify(r) === "synthetic");
    const byRef = new Map(CSV[t].map((c) => [c.ref, c.v]));
    const seen = new Set();
    for (const r of demo) {
      if (byRef.get(r.ref) !== r.v) return `${t}: bad ${r.ref}`;
      if (seen.has(r.ref)) return `${t}: dup ${r.ref}`;
      seen.add(r.ref);
    }
    if (seen.size !== CSV[t].length) return `${t}: count ${seen.size}`;
    if (tb.rows.some((r) => classify(r) === "empty")) return `${t}: empty rows`;
  }
  return null;
}

function foreignSnapshot(fake) {
  return JSON.stringify(TABLES.map((t) => (fake.tables.get(t)?.rows ?? [])
    .filter((r) => ["skill", "other"].includes(classify(r))).map((r) => [r.id, r.ref, r.v]).sort()));
}

// ---------- 初始状态 ----------
function s0(o) { return new Fake(o); }
function s2(o) { const f = new Fake(o); load(f); return f; }
function s4(o) {
  const f = s2(o);
  const de = f.tables.get("downtime_events").rows; de[4].v = "改过的说明";
  const pl = f.tables.get("plan").rows; pl.splice(7, 1);
  const po = f.tables.get("production_output").rows; const orig = po[10]; po.push({ ...orig, id: f.newId() });
  const as = f.tables.get("assets").rows; as.push({ id: f.newId(), ref: null, v: null }, { id: f.newId(), ref: null, v: null });
  f.tables.get("parts").rows.push({ id: f.newId(), ref: "synthetic/parts/99", v: "x" });
  return { f, origId: orig.id };
}
function sRandom(o, seed, withForeign) {
  const f = s2(o);
  const r = rng(seed);
  const n = 1 + Math.floor(r() * 25);
  for (let i = 0; i < n; i++) {
    const t = TABLES[Math.floor(r() * TABLES.length)];
    const rows = f.tables.get(t).rows;
    const pick = () => rows[Math.floor(r() * rows.length)];
    const op = Math.floor(r() * (withForeign ? 8 : 6));
    if (op === 0 && rows.length) pick().v = `bad${i}`;
    else if (op === 1 && rows.length) rows.splice(Math.floor(r() * rows.length), 1);
    else if (op === 2 && rows.length) { const x = pick(); rows.push({ ...x, id: f.newId() }); }
    else if (op === 3) rows.push({ id: f.newId(), ref: null, v: null });
    else if (op === 4) rows.push({ id: f.newId(), ref: `synthetic/${t}/9${i}`, v: "x" });
    else if (op === 5 && rows.length) { const x = pick(); x.ref = CSV[t][Math.floor(r() * CSV[t].length)].ref; }
    else if (op === 6) rows.push({ id: f.newId(), ref: `mortise/${i}`, v: "skill" });
    else if (op === 7) rows.push({ id: f.newId(), ref: null, v: `collab${i}` });
  }
  return f;
}

// ---------- 实验 ----------
const report = [];
const log = (s) => report.push(s);

// A. 各初始状态 × 每个写请求 × 三种故障，紧接着不带故障再跑
function sweep(label, mk, fakeOpts) {
  let cases = 0, bad = [];
  const base = mk(fakeOpts);
  const probe = base.clone();
  const w0 = probe.writes; load(probe); const W = probe.writes - w0;
  for (const mode of ["fail", "applied-fail", "applied-timeout"]) {
    for (let n = 1; n <= W; n++) {
      const f = base.clone();
      const foreign = foreignSnapshot(f);
      f.fault = { n: f.writes + n, mode };
      const r1 = load(f);
      f.fault = null;
      const r2 = load(f);
      cases++;
      const eq = demoEqualsCsv(f);
      const hasOther = TABLES.some((t) => f.tables.get(t)?.rows.some((x) => classify(x) === "other"));
      const okCode = hasOther ? r2.code === 14 && /other_rows/.test(r2.problem) : r2.code === 0;
      if (r1.code === 0 && mode !== "applied-timeout") bad.push(`${mode} n=${n}: 第一次竟然 0`);
      if (eq || !okCode || foreignSnapshot(f) !== foreign)
        bad.push(`${mode} n=${n}: 第二次 code=${r2.code} ${r2.problem ?? ""} eq=${eq} foreign=${foreignSnapshot(f) === foreign}`);
    }
  }
  log(`${label}: 写请求 ${W} 个，试了 ${cases} 种中断，不收敛 ${bad.length} 种${bad.length ? "：" + bad.slice(0, 3).join("；") : ""}`);
}
for (const del of ["fail", "skip"]) {
  sweep(`空表格（删不存在的编号=${del}）`, s0, { deleteMissing: del });
  sweep(`装好后（删不存在的编号=${del}）`, s2, { deleteMissing: del });
  sweep(`验收 4 改坏后（删不存在的编号=${del}）`, (o) => s4(o).f, { deleteMissing: del });
  for (let seed = 1; seed <= 40; seed++) {
    sweep(`随机改坏 #${seed}（删不存在的编号=${del}，含技能行和其它行=${seed % 2 === 0}）`, (o) => sRandom(o, seed, seed % 2 === 0), { deleteMissing: del });
  }
}

// B. 验收 3：装好后重跑零写入
{
  const f = s2({});
  const w = f.writes; const r = load(f);
  log(`验收 3：装好后重跑 code=${r.code}，写请求 ${f.writes - w} 个，请求数 ${r.sent}`);
}

// C. 验收 4 的 deleted/added 和「没被改坏的行 record_id 不变」
{
  const { f } = s4({});
  const r = load(f);
  const pick = ["downtime_events", "plan", "production_output", "assets", "parts"];
  log(`验收 4：code=${r.code}；` + pick.map((t) => `${t} 删 ${r.out[t].deleted} 增 ${r.out[t].added}`).join("，"));
  let lost = 0; const N = 200;
  for (let seed = 1; seed <= N; seed++) {
    const { f: g, origId } = s4({ ids: "random", seed });
    load(g);
    if (!g.tables.get("production_output").rows.some((x) => x.id === origId)) lost++;
  }
  log(`验收 4 用随机的记录编号（真飞书那样）跑 ${N} 次：被复制的那条原始行被删掉、留下的是复制品 ${lost} 次`);
}

// D. 新建的表自带空行（探针 P1 问的情形）
for (const k of [1, 3]) {
  const f = s0({ defaultRows: k });
  const r1 = load(f);
  const r2 = load(f);
  log(`新表自带 ${k} 条空行：第一次 load code=${r1.code} ${r1.problem ?? ""}；第二次 code=${r2.code}`);
}

// E. 验收 9 末尾那种情形：每个读请求都要重发 5 次（前 5 次 1254291，第 6 次成功）
for (const [label, mk] of [["空表格上 load", s0], ["装好后 load", s2], ["验收 4 改坏后 load", (o) => s4(o).f]]) {
  const f = mk({});
  // 直接算：读请求数 × 6 + 写请求数 + 令牌（脚本自己 1 次、连接器 1 次）
  const g = f.clone(); load(g);
  const reads = g.readSends - f.readSends, writes = g.writeSends - f.writeSends;
  const tokens = 2;
  log(`验收 9「每个读请求都重发 5 次」·${label}：读 ${reads} 个 ×6 + 写 ${writes} + 令牌 ${tokens} = ${reads * 6 + writes + tokens}，上限 ${BUDGET}`);
}

console.log(report.join("\n"));
