// 挑刺评审用的模型：把 spec「接口」第 5、6 节和核心发件箱重试的规矩写成可跑的小程序，试各种先后顺序。
// 跑法：node docs/features/feishu-connector/research/queue-model.mjs
// 不依赖任何包，不连网；时间是虚拟的，结果每次都一样。
// 每个场景打印 OK（规矩守住了）或 VIOLATION（照 spec 字面能写出、却破了某条规矩或某个承诺的实现）。

// ---------- 虚拟时钟 ----------
class Sim {
  constructor() {
    this.now = 0;
    this.q = [];
    this.seq = 0;
  }
  at(t, fn) {
    this.q.push({ t, s: this.seq++, fn });
  }
  sleep(ms) {
    return new Promise((resolve) => this.at(this.now + Math.max(0, ms), resolve));
  }
  async run() {
    for (;;) {
      await new Promise((r) => setImmediate(r));
      if (!this.q.length) return;
      this.q.sort((a, b) => a.t - b.t || a.s - b.s);
      const e = this.q.shift();
      this.now = Math.max(this.now, e.t);
      e.fn();
    }
  }
}
const line = (s) => console.log(s);
const verdict = (ok, what) => line(`  ${ok ? "OK       " : "VIOLATION"} ${what}`);

// ---------- 假飞书：新增要处理 latency 毫秒；客户端中止后飞书那边照样处理完（会落库） ----------
function makeFeishu(sim, latency) {
  const f = { sent: [], landed: [], active: new Map(), maxServerOverlap: new Map() };
  f.create = (appToken, id, signal) =>
    new Promise((resolve, reject) => {
      f.sent.push({ t: sim.now, appToken, id, afterAbort: false });
      const n = (f.active.get(appToken) ?? 0) + 1;
      f.active.set(appToken, n);
      f.maxServerOverlap.set(appToken, Math.max(f.maxServerOverlap.get(appToken) ?? 0, n));
      let settled = false;
      sim.at(sim.now + latency(id), () => {
        f.active.set(appToken, f.active.get(appToken) - 1);
        f.landed.push({ id, t: sim.now });
        if (!settled) {
          settled = true;
          resolve({ code: 0 });
        }
      });
      signal.addEventListener(
        "abort",
        () => {
          if (!settled) {
            settled = true;
            reject(new Error("aborted"));
          }
        },
        { once: true },
      );
    });
  return f;
}

// ---------- 同一个 appToken 的写排队（接口 §5 最后一段） ----------
// keyOf：按什么排队；leaveOnSignal：排队时 o.signal 中止了是否离队（spec 没写）。
function makeQueue(sim, { keyOf, leaveOnSignal }) {
  const tails = new Map();
  return async function acquire(msg, limit, signal) {
    const key = keyOf(msg);
    const prev = tails.get(key) ?? Promise.resolve();
    let release;
    const mine = new Promise((r) => (release = r));
    tails.set(
      key,
      prev.then(() => mine),
    );
    const racers = [prev.then(() => "turn"), sim.sleep(limit - sim.now).then(() => "deadline")];
    if (leaveOnSignal)
      racers.push(
        new Promise((r) =>
          signal.aborted ? r("abort") : signal.addEventListener("abort", () => r("abort")),
        ),
      );
    const why = await Promise.race(racers);
    if (why !== "turn") {
      prev.then(() => release()); // 离队：前一个结束后直接放行后面的人
      return null;
    }
    return release;
  };
}

// deliver 按 spec：时限 = min(开始 + 15 秒, o.deadline)，排队时间算在内；o.signal 中止请求跟着中止。
function makeConnector(sim, feishu, queueOpts) {
  const acquire = makeQueue(sim, queueOpts);
  const clientInflight = new Map();
  const maxClient = new Map();
  async function deliver(msg, o) {
    const limit = Math.min(sim.now + 15_000, o.deadline);
    const release = await acquire(msg, limit, o.signal);
    if (!release) return { kind: "retryable", sent: false };
    try {
      if (sim.now >= limit || (queueOpts.leaveOnSignal && o.signal.aborted))
        return { kind: "retryable", sent: false };
      const ctrl = new AbortController();
      o.signal.addEventListener("abort", () => ctrl.abort(), { once: true });
      sim.at(limit, () => ctrl.abort());
      const n = (clientInflight.get(msg.appToken) ?? 0) + 1;
      clientInflight.set(msg.appToken, n);
      maxClient.set(msg.appToken, Math.max(maxClient.get(msg.appToken) ?? 0, n));
      const sentAfterAbort = o.signal.aborted;
      try {
        await feishu.create(msg.appToken, msg.id, ctrl.signal);
        return { kind: "delivered", sent: true, sentAfterAbort };
      } catch {
        return { kind: "retryable", sent: true, sentAfterAbort };
      } finally {
        clientInflight.set(msg.appToken, clientInflight.get(msg.appToken) - 1);
      }
    } finally {
      release();
    }
  }
  return { deliver, maxClient };
}
const opts = (sim, deadlineInMs, abortAtMs) => {
  const signal = new AbortController();
  if (abortAtMs !== undefined) sim.at(sim.now + abortAtMs, () => signal.abort());
  return { deadline: sim.now + deadlineInMs, signal: signal.signal };
};

// ================= 一、写排队 =================
async function queueKeyScenario(keyName, keyOf) {
  // 验收 16 原样：work_orders 两条；再加一张 appToken 不同的可写表
  let sim = new Sim();
  let feishu = makeFeishu(sim, () => 3000);
  let c = makeConnector(sim, feishu, { keyOf, leaveOnSignal: true });
  const wo = (id) => ({ id, table: "work_orders", appToken: "bascnBBBB2222", tableId: "tblBBBB2222" });
  const other = { id: "n1", table: "new_table", appToken: "bascnCCCC3333", tableId: "tblCCCC3333" };
  await Promise.all([
    sim.run(),
    c.deliver(wo("a"), opts(sim, 30_000)),
    c.deliver(wo("b"), opts(sim, 30_000)),
  ]);
  const serial = feishu.sent[1].t >= 3000;
  sim = new Sim();
  feishu = makeFeishu(sim, () => 3000);
  c = makeConnector(sim, feishu, { keyOf, leaveOnSignal: true });
  await Promise.all([
    sim.run(),
    c.deliver(wo("a"), opts(sim, 30_000)),
    c.deliver(other, opts(sim, 30_000)),
  ]);
  const parallel = feishu.sent.every((s) => s.t === 0);
  // 验收 16 没试的：两张可写表共用一个 appToken（同一个多维表格里的两张数据表）
  sim = new Sim();
  feishu = makeFeishu(sim, () => 3000);
  c = makeConnector(sim, feishu, { keyOf, leaveOnSignal: true });
  const sibling = { id: "s1", table: "work_orders_2", appToken: "bascnBBBB2222", tableId: "tblBBBB9999" };
  await Promise.all([
    sim.run(),
    c.deliver(wo("a"), opts(sim, 30_000)),
    c.deliver(sibling, opts(sim, 30_000)),
  ]);
  const shared = c.maxClient.get("bascnBBBB2222");
  line(`- 排队键 = ${keyName}`);
  verdict(serial && parallel, `验收 16 两个场景都通过（同表串行=${serial}，不同 appToken 并行=${parallel}）`);
  verdict(shared <= 1, `两张表共用 appToken 时，客户端同时在途的新增请求最多 ${shared} 个（规矩：1 个）`);
}

async function signalWhileQueued(leaveOnSignal) {
  // 前一条占 4 秒；后一条 deadline 10 秒后，signal 在 1 秒时中止（验收 17 只试了「请求已发出后」中止）
  const sim = new Sim();
  const feishu = makeFeishu(sim, (id) => (id === "first" ? 4000 : 3000));
  const c = makeConnector(sim, feishu, { keyOf: (m) => m.appToken, leaveOnSignal });
  const m = (id) => ({ id, appToken: "bascnBBBB2222" });
  const [, , second] = await Promise.all([
    sim.run(),
    c.deliver(m("first"), opts(sim, 30_000)),
    c.deliver(m("second"), opts(sim, 10_000, 1000)),
  ]);
  const sentAt = feishu.sent.find((s) => s.id === "second")?.t;
  line(`- 排队时 o.signal 中止，${leaveOnSignal ? "离队" : "不离队、轮到时只看 deadline（spec 字面允许）"}`);
  verdict(
    !second.sent,
    second.sent
      ? `signal 在 1000ms 已中止，这条仍在 ${sentAt}ms 发出新增请求，结果 ${second.kind}`
      : `signal 中止后没有发请求，结果 ${second.kind}`,
  );
}

async function abortedRequestStillProcessing() {
  // 前一条的请求被时限中止，槽位放出；飞书那边它还在处理，下一条就发出去了
  const sim = new Sim();
  const feishu = makeFeishu(sim, (id) => (id === "slow" ? 20_000 : 3000));
  const c = makeConnector(sim, feishu, { keyOf: (m) => m.appToken, leaveOnSignal: true });
  const m = (id) => ({ id, appToken: "bascnBBBB2222" });
  const later = (async () => {
    await sim.sleep(5000); // 下一条 5 秒后才进来，它自己的 15 秒到 20 秒
    return c.deliver(m("next"), opts(sim, 60_000));
  })();
  const [, slow] = await Promise.all([sim.run(), c.deliver(m("slow"), opts(sim, 30_000)), later]);
  line("- 前一条请求在 15 秒时限上被中止（飞书处理要 20 秒），5 秒时进来排队的下一条随即发出");
  verdict(
    c.maxClient.get("bascnBBBB2222") <= 1,
    `客户端在途最多 ${c.maxClient.get("bascnBBBB2222")} 个（spec 的规矩只管这一侧）`,
  );
  verdict(
    feishu.maxServerOverlap.get("bascnBBBB2222") <= 1,
    `飞书那边同时在处理 ${feishu.maxServerOverlap.get("bascnBBBB2222")} 个写（E8 要避免的情形）；中止的那条结果 ${slow.kind}，但它在 ${feishu.landed.find((l) => l.id === "slow").t}ms 落库了`,
  );
}

async function workerBatch() {
  // 后台进程一轮最多认领 10 条，deadline = 认领时刻 + 30 秒（outbox.ts createOutboxWorker：leaseMs/2）
  // 新增一次 2.5–3.7 秒（evidence P3）。取 3.7 秒。
  const sim = new Sim();
  const feishu = makeFeishu(sim, () => 3700);
  const c = makeConnector(sim, feishu, { keyOf: (m) => m.appToken, leaveOnSignal: true });
  const msgs = Array.from({ length: 10 }, (_, i) => ({ id: `m${i + 1}`, appToken: "bascnBBBB2222" }));
  const results = await Promise.all([sim.run(), ...msgs.map((m) => c.deliver(m, opts(sim, 30_000)))]);
  const r = results.slice(1);
  const delivered = r.filter((x) => x.kind === "delivered").length;
  const sentAborted = r.filter((x) => x.kind === "retryable" && x.sent).length;
  const neverSent = r.filter((x) => !x.sent).length;
  line("- 后台一轮认领同一个多维表格的 10 条，每条 3.7 秒，核心给的 deadline 30 秒，连接器自己的 15 秒从进 deliver 算起");
  line(
    `  信息      投递成功 ${delivered}，发出后在 15 秒上被中止（飞书可能已落库、结果不明）${sentAborted}，排队到 15 秒没发 ${neverSent}；` +
      `后两类都在核心的 30 秒之前返回 retryable，核心照常记一次失败、按 60 秒起的间隔往后排`,
  );
}

async function inlineBurst() {
  // 服务里内联投递：deadline = 提交后 10 秒（governance.ts afterWriteCommit）。四个人同时被批、同时重调新增。
  const sim = new Sim();
  const feishu = makeFeishu(sim, () => 3700);
  const c = makeConnector(sim, feishu, { keyOf: (m) => m.appToken, leaveOnSignal: true });
  const msgs = Array.from({ length: 4 }, (_, i) => ({ id: `i${i + 1}`, appToken: "bascnBBBB2222" }));
  const r = (await Promise.all([sim.run(), ...msgs.map((m) => c.deliver(m, opts(sim, 10_000)))])).slice(1);
  line("- 服务里同时内联投递 4 条（deadline 10 秒），每条 3.7 秒");
  line(
    `  信息      投递成功 ${r.filter((x) => x.kind === "delivered").length}，发出后被中止 ${r.filter((x) => x.kind === "retryable" && x.sent).length}，没发 ${r.filter((x) => !x.sent).length}；` +
      `核心在 10 秒上自己中止并记 unknown，租约（10+30 秒）过后由后台进程接着投`,
  );
}

// ================= 二、令牌（接口 §6） =================
function makeTokens(sim, auth, { cacheFailure = false, invalidate = "unconditional", fallback = false } = {}) {
  let cached = null;
  let inflight = null;
  let refreshes = 0;
  function refresh() {
    if (!inflight) {
      refreshes++;
      const p = auth().then((r) => (cached = { token: r.token, exp: sim.now + r.ttl * 1000 }));
      inflight = p;
      p.then(
        () => inflight === p && (inflight = null),
        () => {
          if (!cacheFailure && inflight === p) inflight = null;
        },
      );
    }
    return inflight;
  }
  return {
    get refreshes() {
      return refreshes;
    },
    async get() {
      if (cached && cached.exp - sim.now >= 300_000) return cached.token;
      try {
        return (await refresh()).token;
      } catch (e) {
        if (fallback && cached && cached.exp > sim.now) return cached.token;
        throw e;
      }
    },
    invalidate(failed) {
      if (invalidate === "unconditional" || cached?.token === failed) cached = null;
    },
  };
}

async function tokenFailureCached(cacheFailure) {
  const sim = new Sim();
  let up = false;
  let n = 0;
  const auth = async () => {
    await sim.sleep(250);
    if (!up) throw new Error("HTTP 500");
    return { token: `t${++n}`, ttl: 7200 };
  };
  const tokens = makeTokens(sim, auth, { cacheFailure });
  const query = async () => {
    try {
      await tokens.get();
      return "ok";
    } catch {
      return "feishu_auth_failed";
    }
  };
  const results = [];
  const script = (async () => {
    results.push(await query()); // 验收 14 的「换令牌失败」：这一次抛 feishu_auth_failed
    await sim.sleep(1000);
    up = true; // 飞书恢复
    results.push(await query());
  })();
  await Promise.all([sim.run(), script]);
  line(`- 换令牌失败后${cacheFailure ? "把失败的那次结果留在「同一时刻只换一次」的共享结果里" : "不留"}`);
  verdict(results[0] === "feishu_auth_failed", `验收 14 那一步：第一次调用 ${results[0]}`);
  verdict(results[1] === "ok", `飞书恢复后的下一次调用：${results[1]}，换令牌请求共发了 ${tokens.refreshes} 次`);
}

async function concurrent99991663(invalidate) {
  // 两个读同时带着令牌 T1 发出；两个都收到 99991663，第二个的应答到得晚，前一个已经换好了新令牌
  const sim = new Sim();
  let n = 0;
  const auth = async () => {
    await sim.sleep(250);
    return { token: `t${++n}`, ttl: 7200 };
  };
  const tokens = makeTokens(sim, auth, { invalidate });
  const run = async (replyAfter) => {
    const t = await tokens.get();
    await sim.sleep(replyAfter);
    tokens.invalidate(t); // 飞书说 99991663
    await tokens.get(); // 重换一次再重发
  };
  await Promise.all([sim.run(), run(100), run(700)]);
  line(`- 两个请求先后收到 99991663，${invalidate === "unconditional" ? "收到就丢缓存（spec 字面）" : "只在缓存的还是失败的那个令牌时才丢"}`);
  verdict(tokens.refreshes <= 2, `换令牌共 ${tokens.refreshes} 次（第一次取令牌 1 次 + 失效后理想是再 1 次）`);
}

async function earlyRefreshFails(fallback) {
  const sim = new Sim();
  let up = true;
  const auth = async () => {
    await sim.sleep(250);
    if (!up) throw new Error("HTTP 500");
    return { token: "t1", ttl: 7200 };
  };
  const tokens = makeTokens(sim, auth, { fallback });
  let result;
  const script = (async () => {
    await tokens.get();
    await sim.sleep(6_901_000); // 离到期 299 秒，令牌还有效
    up = false;
    try {
      await tokens.get();
      result = "ok（用还有效的旧令牌）";
    } catch {
      result = "feishu_auth_failed";
    }
  })();
  await Promise.all([sim.run(), script]);
  line(`- 离到期不到 5 分钟时换令牌失败，${fallback ? "旧令牌还有效就先用它" : "照 spec：读抛错"}`);
  verdict(result.startsWith("ok"), `这次调用：${result}`);
}

function readWorstCase() {
  const token = 5,
    query = 10;
  line("- 读最长占着数据库连接多久（「代价」写的是最长 10 秒）");
  line(`  信息      「10 秒」若是整个 execute 的总时限：10 秒`);
  line(
    `  信息      若是每个请求各 10 秒（§4 写「这一步的请求时限 10 秒」，§6 换令牌另有 5 秒）：换令牌 ${token} + 查询 ${query} + 收到 99991663 后再换 ${token} + 重发 ${query} = ${2 * (token + query)} 秒`,
  );
}

// ================= 三、重试和防重（接口 §7 + 核心） =================
// 抄自 packages/core/src/delivery.ts → DEFAULT_RETRY、backoffMs
const DEFAULT_RETRY = { firstDelayMs: 60_000, maxDelayMs: 3_600_000, maxAttempts: 10 };
function backoffMs(retry, attempt) {
  const exponent = Math.max(0, attempt - 1);
  if (exponent >= Math.log2(retry.maxDelayMs / retry.firstDelayMs)) return retry.maxDelayMs;
  return Math.min(retry.maxDelayMs, retry.firstDelayMs * 2 ** exponent);
}
function retrySchedule() {
  const times = [0];
  for (let k = 1; k < DEFAULT_RETRY.maxAttempts; k++)
    times.push(times[k - 1] + backoffMs(DEFAULT_RETRY, k));
  const fmt = (ms) => `${Math.floor(ms / 3_600_000)}h${String(Math.floor((ms % 3_600_000) / 60_000)).padStart(2, "0")}m`;
  line("- 每次都得 retryable 时，第 k 次投递的时刻（相对第 1 次）：");
  line(`  ${times.map((t, i) => `#${i + 1} ${fmt(t)}`).join("  ")}`);
  line(`  信息      同一个 client_token 最晚在第 1 次之后 ${fmt(times.at(-1))} 还会再发（后台停机期间不算，停多久就再往后推多久）`);
  // evidence.md P3：同 token 同内容，紧接着重发 → code 0 原记录；隔 10 分 01 秒重发 → 1254608、没有 record_id。
  // 中间哪一刻从「重放」变成 1254608、多久以后 token 彻底失效（会建第二行），都还没测。
  const classify = (gapMs) =>
    gapMs >= 600_000
      ? "≥10 分钟：实测 1254608 → §7「其它 code」→ rejected feishu_rejected（发件箱标失败，表里已有这一行）；超出防重时长（未测）则写出第二行"
      : "<10 分钟：只测过「紧接着」（重放、delivered）和 10 分钟（1254608），这一段是哪种没测";
  line("- 第 k 次已落库、应答丢了（本地超时、1255040）→ 第 k+1 次带同一个 client_token 重发时，离第 k 次多久、会得到什么：");
  for (let k = 1; k < DEFAULT_RETRY.maxAttempts; k++) {
    const gap = backoffMs(DEFAULT_RETRY, k);
    line(`  第 ${k} 次 → 第 ${k + 1} 次：隔 ${fmt(gap)}，${classify(gap)}`);
  }
  verdict(false, "第 5 次起每一次重试都落在「≥10 分钟」这一段：照现在的 §7，已经写进飞书的消息会被标成失败、拿不到记录编号");
  line(
    `  信息      中间几次都没到飞书的防重那一步（1254290 限流、连不上、换不到令牌）时，落库那一次和后面某次的间隔最长是整段 ${fmt(times.at(-1))}，要对上的防重时长至少是这么长`,
  );
}

// PostgreSQL jsonb 读回对象时键按「UTF-8 字节长度，再按字节」排序；canonicalJson 按 JS 字符串排序。
// 用真 PostgreSQL（PGlite）实测的同一结论：research/jsonb-key-order.mjs。
const jsonbOrder = (obj) =>
  Object.fromEntries(
    Object.keys(obj)
      .sort((a, b) => Buffer.byteLength(a) - Buffer.byteLength(b) || Buffer.compare(Buffer.from(a), Buffer.from(b)))
      .map((k) => [k, obj[k]]),
  );
const canonicalOrder = (obj) => Object.fromEntries(Object.keys(obj).sort().map((k) => [k, obj[k]]));
function bodyKeyOrder() {
  const settings = [
    ["asset_id", "设备编号"],
    ["summary", "工单内容"],
    ["due", "计划日期"],
  ];
  const fields = { asset_id: "BG-01", summary: "更换劈刀", due: 1796428800000 };
  const naive = (payloadFields) => {
    const col = Object.fromEntries(settings);
    return JSON.stringify({ fields: Object.fromEntries(Object.entries(payloadFields).map(([k, v]) => [col[k], v])) });
  };
  const bySettings = (payloadFields) =>
    JSON.stringify({ fields: Object.fromEntries(settings.filter(([k]) => k in payloadFields).map(([k, c]) => [c, payloadFields[k]])) });
  const inline = canonicalOrder(fields); // governance.ts 入发件箱：JSON.parse(canonicalJson(payload))
  const worker = jsonbOrder(fields); // outbox.ts 认领：从 jsonb 列读回
  line("- 同一条消息：第 1 次在服务里内联投递，第 2 次由后台进程从数据库读出来投递");
  line(`  内联 payload.fields 键序：${Object.keys(inline).join(", ")}；后台：${Object.keys(worker).join(", ")}`);
  verdict(naive(inline) === naive(worker), `按 payload 的键序拼请求体，两次的字节相同吗：${naive(inline) === naive(worker)}`);
  verdict(bySettings(inline) === bySettings(worker), `按设置里 fields 的顺序拼，两次的字节相同吗：${bySettings(inline) === bySettings(worker)}`);
}

function settingsChangeBetweenAttempts() {
  // 第 1 次：请求发出、飞书落库、应答超时 → retryable。重启前把「工单内容」的 column 改成「内容」以对上飞书里改过的列名。
  // 第 2 次：同一个 client_token、请求体变了 → 飞书 1254608（evidence P3：同 token 不同内容）→ §7 表「其它 code」→ rejected。
  const classify = (code) =>
    [0].includes(code)
      ? "delivered"
      : [99991400, 1254290, 1254291, 1254607, 1255040].includes(code)
        ? "retryable feishu_busy"
        : code === 99991403
          ? "rejected feishu_quota_exceeded"
          : [99991663, 99991672, 1254302, 1254304].includes(code)
            ? "rejected feishu_forbidden"
            : "rejected feishu_rejected";
  line("- 两次投递之间改了设置里的 column（或把这一列从设置里删了）");
  verdict(false, `第 2 次飞书回 1254608 → ${classify(1254608)}；发件箱标成失败，可飞书表里已经有第 1 次写的那一行`);
  verdict(false, `删列或改了 options/required 时 → 第 1 步就 rejected feishu_invalid_input，同样标失败而表里可能已有那一行`);
  line(`  信息      1255006（文档：幂等键冲突）→ ${classify(1255006)}，和列名写错同一个原因词，运维分不出来`);
}

// ================= 跑 =================
line("一、同一个 appToken 的写排队（spec 接口 §5）");
await queueKeyScenario("appToken（spec）", (m) => m.appToken);
await queueKeyScenario("表别名（一个顺手的写法）", (m) => m.table);
await signalWhileQueued(false);
await signalWhileQueued(true);
await abortedRequestStillProcessing();
await workerBatch();
await inlineBurst();
line("");
line("二、令牌（spec 接口 §6）");
await tokenFailureCached(true);
await tokenFailureCached(false);
await concurrent99991663("unconditional");
await concurrent99991663("compare");
await earlyRefreshFails(false);
await earlyRefreshFails(true);
readWorstCase();
line("");
line("三、重试和防重（spec 接口 §7 + packages/core 的发件箱）");
retrySchedule();
bodyKeyOrder();
settingsChangeBetweenAttempts();
