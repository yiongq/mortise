import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, expect, test } from "vitest";
import {
  FETCH_SCRIPT,
  PULSE_TABLES,
  factoryDir,
  SKILL_FETCH_SCRIPT,
  demoResponder,
  factoryCsv,
  filesIn,
  leaked,
  makeCa,
  mortiseOk,
  readReport,
  runScript,
  startFake,
  startProxy,
  type FakeServer,
  type TestCa,
} from "./support.js";

// morning-brief spec「接口」第 2 节：取数脚本。对着假的 Mortise 工具接口、假代理跑 `python3 -I`。
const PLATFORM = "SENTINEL-platform-credential-7f3a91";
const ACTOR = "SENTINEL.actor.token-c20e84d5";
const SECRETS = { 平台凭证: PLATFORM, 调用者令牌: ACTOR };
const ALL_TABLES = [...PULSE_TABLES, "pm_plans"];

let scratch: string;
let ca: TestCa;
let tls: FakeServer;
let plain: FakeServer;

beforeAll(async () => {
  scratch = mkdtempSync(join(tmpdir(), "mortise-fetch-"));
  ca = makeCa(join(scratch, "ca"));
  tls = await startFake({ tls: { key: ca.serverKey, cert: ca.serverCert } });
  plain = await startFake();
});
afterAll(async () => {
  await tls?.close();
  await plain?.close();
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});
beforeEach(() => {
  for (const server of [tls, plain]) {
    server.seen.length = 0;
    server.responder = demoResponder();
  }
});

let counter = 0;
const outDir = (): string => join(scratch, `out-${counter++}`);
const plainUrl = (): string => `http://127.0.0.1:${plain.port}`;
const tlsUrl = (): string => `https://localhost:${tls.port}`;
const credentials = (url: string | undefined, extra: Record<string, string | undefined> = {}) => ({
  MORTISE_URL: url,
  MORTISE_PLATFORM_TOKEN: PLATFORM,
  MORTISE_ACTOR_TOKEN: ACTOR,
  ...extra,
});
const tablesOf = (names: readonly string[]): string[] => ["--tables", names.join(",")];
const toolOf = (url: string): string => /\/api\/v1\/tools\/([^/?]+)$/.exec(url)?.[1] ?? url;

async function settle(done: () => boolean): Promise<void> {
  for (let i = 0; i < 40 && !done(); i++) await new Promise((r) => setTimeout(r, 50));
  await new Promise((r) => setTimeout(r, 150));
}

test("写出的 CSV 和演示数据逐字节相同：9 张表，日期给飞书日期和文本两种", async () => {
  for (const dates of ["feishu", "text"] as const) {
    plain.seen.length = 0;
    plain.responder = demoResponder({ dates });
    const out = outDir();
    const result = await runScript(
      ["--out", out, ...tablesOf(["assets", ...ALL_TABLES.filter((t) => t !== "assets")])],
      credentials(plainUrl()),
    );
    expect(result.code, `${dates}: ${result.stderr}`).toBe(0);
    for (const table of ALL_TABLES)
      expect(filesIn(out).get(`${table}.csv`)?.equals(factoryCsv(table)), `${dates} ${table}`).toBe(
        true,
      );
    const manifest = JSON.parse(readFileSync(join(factoryDir, "manifest.json"), "utf8")) as {
      tables: Record<string, number>;
    };
    const report = readReport(out);
    for (const table of ALL_TABLES) {
      expect(report.tables[table]?.status, table).toBe("ok");
      expect(report.tables[table]?.rows, table).toBe(manifest.tables[table]);
      expect(report.tables[table]).not.toHaveProperty("masked");
    }
    expect(Object.keys(report.tables)).toEqual([
      "site_profile",
      "assets",
      ...ALL_TABLES.filter((t) => t !== "site_profile" && t !== "assets"),
    ]);
    expect(report.mortise_url_host).toBe(`127.0.0.1:${plain.port}`);
    expect(report.fetched_at).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
    expect(Object.keys(report)).toEqual(["fetched_at", "mortise_url_host", "tables"]);
  }
});

test("先取 site_profile 且只取一次，其余照 --tables 的顺序各一次，请求照规定的样子发", async () => {
  const out = outDir();
  const result = await runScript(
    ["--out", out, ...tablesOf(["assets", "site_profile", "parts", "assets"])],
    credentials(plainUrl()),
  );
  expect(result.code).toBe(0);
  expect(plain.seen.map((seen) => toolOf(seen.url))).toEqual([
    "feishu_site_profile_search",
    "feishu_assets_search",
    "feishu_parts_search",
  ]);
  for (const seen of plain.seen) {
    expect(seen.method).toBe("POST");
    expect(seen.headers.authorization).toBe(`Bearer ${PLATFORM}`);
    expect(seen.headers["x-actor-token"]).toBe(ACTOR);
    expect(seen.headers["content-type"]).toMatch(/^application\/json/);
    expect(JSON.parse(seen.body)).toEqual({ limit: 500 });
  }
  expect([...filesIn(out).keys()].sort()).toEqual([
    "assets.csv",
    "fetch_report.json",
    "parts.csv",
    "site_profile.csv",
  ]);
  expect(Object.keys(readReport(out).tables)).toEqual(["site_profile", "assets", "parts"]);

  plain.seen.length = 0;
  plain.responder = demoResponder({ prefix: "demo_" });
  const custom = await runScript(
    ["--out", outDir(), ...tablesOf(["site_profile", "assets"])],
    credentials(plainUrl(), { MORTISE_TOOL_PREFIX: "demo_" }),
  );
  expect(custom.code, custom.stderr).toBe(0);
  expect(plain.seen.map((seen) => toolOf(seen.url))).toEqual([
    "demo_site_profile_search",
    "demo_assets_search",
  ]);
});

test("照应答记每张表的状态：ok、refused、not_visible、failed", async () => {
  const answers: Record<string, ReturnType<typeof demoResponder>> = {};
  plain.responder = (seen) => {
    const table = /feishu_([a-z_]+)_search$/.exec(seen.url)?.[1] ?? "";
    switch (table) {
      case "assets":
        return { status: 404, body: { code: "not_found", traceId: "c".repeat(32) } };
      case "parts":
        return {
          body: mortiseOk("parts", {
            maskedFields: ["std_cost", "unit_price"],
            drop: ["std_cost"],
          }),
        };
      case "production_work_orders":
        return { body: { kind: "refusal", reason: "row_denied", rule: "SENTINEL-rule" } };
      case "plan":
        return {
          status: 500,
          headers: { "x-trace-id": "d".repeat(32) },
          body: { kind: "error", message: "工具执行失败", traceId: "d".repeat(32) },
        };
      case "production_output":
        return { raw: "<html>not json</html>" };
      case "downtime_events":
        return { body: { kind: "pending", reason: "approval_required" } };
      case "maintenance_work_orders":
        return { body: { kind: "ok", data: [], maskedFields: [] } };
      default:
        return (answers.default ??= demoResponder())(seen);
    }
  };
  const out = outDir();
  const result = await runScript(
    ["--out", out, ...tablesOf(PULSE_TABLES)],
    credentials(plainUrl()),
  );
  expect(result.code, result.stderr).toBe(0);
  const { tables } = readReport(out);
  expect(tables.site_profile).toMatchObject({ status: "ok", rows: 1 });
  expect(tables.assets).toEqual({ status: "not_visible", trace_id: "c".repeat(32) });
  expect(tables.parts).toEqual({ status: "ok", rows: 3, masked: ["std_cost"] });
  expect(tables.production_work_orders).toEqual({ status: "refused", reason: "row_denied" });
  expect(tables.plan).toEqual({ status: "failed", reason: "HTTP 500", trace_id: "d".repeat(32) });
  expect(tables.production_output?.status).toBe("failed");
  expect(tables.downtime_events?.status).toBe("failed");
  expect(tables.maintenance_work_orders).toMatchObject({ status: "ok", rows: 0 });
  const files = filesIn(out);
  for (const table of [
    "assets",
    "production_work_orders",
    "plan",
    "production_output",
    "downtime_events",
  ])
    expect(files.has(`${table}.csv`), table).toBe(false);
  // 一行都没有时只写表头；被抹掉的列不写
  expect(files.get("maintenance_work_orders.csv")?.toString("utf8")).toBe(
    "site,maintenance_wo,asset_id,type,description,opened_date,closed_date,status,technician,close_out_note,source_ref\n",
  );
  expect(files.get("parts.csv")?.toString("utf8").split("\n")[0]).toBe(
    "site,part_number,description,uom,currency,source_ref",
  );
  expect(leaked(result, out, { ...SECRETS, 规则文字: "SENTINEL-rule" })).toEqual([]);

  // 不是 not_found 的 404（路径写错、代理回的页面）不是「看不到」：记 failed
  for (const body of [{ code: "route_missing" }, undefined]) {
    plain.responder = (seen) =>
      seen.url.endsWith("feishu_assets_search")
        ? body
          ? { status: 404, body }
          : { status: 404, raw: "<html>Not Found</html>" }
        : demoResponder()(seen);
    const other = outDir();
    const res = await runScript(
      ["--out", other, ...tablesOf(["site_profile", "assets"])],
      credentials(plainUrl()),
    );
    expect(res.code, res.stderr).toBe(0);
    expect(readReport(other).tables.assets, JSON.stringify(body)).toMatchObject({
      status: "failed",
      reason: "HTTP 404",
    });
  }
});

test("工厂时区：site_profile 优先，取不到用 --site-tz，都没有退出 12 且一个文件不留", async () => {
  // site_profile 看不到、没给 --site-tz：退出 12，只发了 site_profile 那一个请求
  plain.responder = (seen) =>
    seen.url.endsWith("feishu_site_profile_search")
      ? { status: 404, body: { code: "not_found" } }
      : demoResponder()(seen);
  const none = outDir();
  const noTz = await runScript(["--out", none, ...tablesOf(PULSE_TABLES)], credentials(plainUrl()));
  expect(noTz.code).toBe(12);
  expect(plain.seen).toHaveLength(1);
  expect(filesIn(none).size).toBe(0);
  expect(leaked(noTz, none, SECRETS)).toEqual([]);

  // 给了 --site-tz：照它换算
  plain.seen.length = 0;
  const shanghai = outDir();
  const withTz = await runScript(
    ["--out", shanghai, "--site-tz", "Asia/Shanghai", ...tablesOf(PULSE_TABLES)],
    credentials(plainUrl()),
  );
  expect(withTz.code).toBe(0);
  expect(readReport(shanghai).tables.site_profile?.status).toBe("not_visible");
  expect(filesIn(shanghai).has("site_profile.csv")).toBe(false);
  for (const table of ["assets", "downtime_events", "maintenance_work_orders"])
    expect(filesIn(shanghai).get(`${table}.csv`)?.equals(factoryCsv(table)), table).toBe(true);

  // 换成纽约，日期和时刻跟着换（2026-10-27 08:12 +08:00 是纽约的前一天晚上，夏令时 -04:00）
  plain.seen.length = 0;
  const newYork = outDir();
  const other = await runScript(
    [
      "--out",
      newYork,
      "--site-tz",
      "America/New_York",
      ...tablesOf(["site_profile", "downtime_events"]),
    ],
    credentials(plainUrl()),
  );
  expect(other.code).toBe(0);
  const lines = filesIn(newYork).get("downtime_events.csv")!.toString("utf8").split("\n");
  expect(lines[1]).toContain("2026-10-26T20:12:00-04:00,2026-10-26T20:49:00-04:00,37");
  expect(lines[1]).toContain(",2026-10-26,synthetic/downtime_events/1");

  // site_profile 里的时区不认识：退回 --site-tz；两个都不认识：12
  plain.responder = (seen) => {
    if (!seen.url.endsWith("feishu_site_profile_search")) return demoResponder()(seen);
    const ok = mortiseOk("site_profile") as { data: Record<string, unknown>[] };
    ok.data[0]!.timezone = "Mars/Olympus";
    return { body: ok };
  };
  const fallback = await runScript(
    ["--out", outDir(), "--site-tz", "Asia/Shanghai", ...tablesOf(["site_profile", "assets"])],
    credentials(plainUrl()),
  );
  expect(fallback.code).toBe(0);
  const bad = await runScript(
    ["--out", outDir(), "--site-tz", "Not/AZone", ...tablesOf(["site_profile", "assets"])],
    credentials(plainUrl()),
  );
  expect(bad.code).toBe(12);
});

test("表名、前缀、--out 不合规是用法错误（退出 2），不发请求", async () => {
  const cases: string[][] = [
    ["--tables", "../escape"],
    ["--tables", "assets,not_a_table"],
    ["--tables", ""],
    ["--tables", "assets/../parts"],
  ];
  for (const args of cases) {
    const result = await runScript(["--out", outDir(), ...args], credentials(plainUrl()));
    expect(result.code, args.join(" ")).toBe(2);
  }
  const prefix = await runScript(
    ["--out", outDir(), ...tablesOf(["assets"])],
    credentials(plainUrl(), { MORTISE_TOOL_PREFIX: "../x/" }),
  );
  expect(prefix.code).toBe(2);
  const file = join(scratch, "a-file");
  writeFileSync(file, "x");
  const notDir = await runScript(["--out", file, ...tablesOf(["assets"])], credentials(plainUrl()));
  expect(notDir.code).toBe(2);
  expect(plain.seen).toHaveLength(0);
});

test("晨报目录里的 mortise_fetch.py 和 shared 里的源头逐字节相同，且能跑", async () => {
  expect(readFileSync(SKILL_FETCH_SCRIPT).equals(readFileSync(FETCH_SCRIPT))).toBe(true);
  const out = outDir();
  const result = await runScript(
    ["--out", out, ...tablesOf(["site_profile"])],
    credentials(plainUrl()),
    {
      script: SKILL_FETCH_SCRIPT,
    },
  );
  expect(result.code).toBe(0);
});

test("morning-brief 验收 11: 凭据不出现在输出里，重定向不跟", async () => {
  const tables = tablesOf(["site_profile", "assets", "parts"]);
  const tlsEnv = (extra: Record<string, string | undefined> = {}) =>
    credentials(tlsUrl(), { SSL_CERT_FILE: ca.caPem, ...extra });
  const directlyOk = async (
    label: string,
    env: Record<string, string | undefined>,
    server: FakeServer = tls,
  ) => {
    server.seen.length = 0;
    const out = outDir();
    const result = await runScript(["--out", out, ...tables], env);
    expect(result.code, `${label}: ${result.stderr}`).toBe(0);
    expect(server.seen, label).toHaveLength(3);
    expect(leaked(result, out, SECRETS), label).toEqual([]);
    return { out, result };
  };

  // 1. 重定向到另一个本机端口：那个端口 0 个请求，这张表 failed，凭据没出现在任何地方
  const trap = await startFake();
  try {
    plain.responder = (seen) =>
      seen.url.endsWith("feishu_assets_search")
        ? { status: 302, headers: { location: `http://127.0.0.1:${trap.port}/stolen` } }
        : demoResponder()(seen);
    const out = outDir();
    const redirected = await runScript(["--out", out, ...tables], credentials(plainUrl()));
    expect(redirected.code).toBe(0);
    expect(trap.seen).toHaveLength(0);
    expect(readReport(out).tables.assets).toEqual({ status: "failed", reason: "HTTP 302" });
    expect(filesIn(out).has("assets.csv")).toBe(false);
    expect(leaked(redirected, out, SECRETS)).toEqual([]);
    expect(plain.seen.map((seen) => toolOf(seen.url))).toEqual([
      "feishu_site_profile_search",
      "feishu_assets_search",
      "feishu_parts_search",
    ]);
  } finally {
    await trap.close();
  }
  plain.responder = demoResponder();

  // 2. 连不上、应答不是 JSON、超大应答：报错里没有凭据
  const refused = outDir();
  const closed = await startFake();
  const closedPort = closed.port;
  await closed.close();
  const noServer = await runScript(
    ["--out", refused, "--site-tz", "Asia/Shanghai", ...tables],
    credentials(`http://127.0.0.1:${closedPort}`),
  );
  expect(noServer.code).toBe(14);
  expect(Object.values(readReport(refused).tables).map((t) => t.status)).toEqual([
    "failed",
    "failed",
    "failed",
  ]);
  expect(Object.values(readReport(refused).tables).map((t) => t.reason)).toEqual([
    "连不上",
    "连不上",
    "连不上",
  ]);
  expect(leaked(noServer, refused, SECRETS)).toEqual([]);

  // 3. 地址是 http：代理变量指向本机假代理，代理 0 个请求，取数照常
  const proxy = await startProxy();
  try {
    const viaEnv = `http://127.0.0.1:${proxy.port}`;
    await directlyOk(
      "http 地址不走代理",
      {
        ...credentials(plainUrl()),
        HTTP_PROXY: viaEnv,
        HTTPS_PROXY: viaEnv,
        ALL_PROXY: viaEnv,
        http_proxy: viaEnv,
        https_proxy: viaEnv,
      },
      plain,
    );
    expect(proxy.connections()).toBe(0);
  } finally {
    await proxy.close();
  }

  // 4. https，HTTPS_PROXY 不是本机回环（或不是 http 方案、主机只是看着像回环）：直连，代理收不到
  const lookalike = await startProxy();
  try {
    for (const address of [
      "http://192.0.2.1:9",
      `http://127.0.0.1.invalid:${lookalike.port}`,
      `http://localhost.invalid:${lookalike.port}`,
      `http://127.0.0.1@evil.invalid:${lookalike.port}`,
      `https://127.0.0.1:${lookalike.port}`,
      `socks5://127.0.0.1:${lookalike.port}`,
      `127.0.0.1:${lookalike.port}`,
    ])
      await directlyOk(`HTTPS_PROXY=${address}`, tlsEnv({ HTTPS_PROXY: address }));
    expect(lookalike.connections()).toBe(0);
    // 大写的那个不是回环，小写的是：大写优先，所以还是直连
    await directlyOk(
      "大写优先",
      tlsEnv({
        HTTPS_PROXY: "http://192.0.2.1:9",
        https_proxy: `http://127.0.0.1:${lookalike.port}`,
      }),
    );
    expect(lookalike.connections()).toBe(0);
  } finally {
    await lookalike.close();
  }

  // 5. https，HTTPS_PROXY 是本机回环代理（带用户名口令）：只发 CONNECT，目标是 Mortise 的主机和端口
  const tunnel = await startProxy();
  try {
    const proxyAddress = `http://proxyuser:pa%40ss-ZZ99@127.0.0.1:${tunnel.port}`;
    const proxySecrets = {
      ...SECRETS,
      代理口令: "pa@ss-ZZ99",
      代理口令原样: "pa%40ss-ZZ99",
      代理用户名: "proxyuser",
      代理地址: `127.0.0.1:${tunnel.port}`,
      代理变量: proxyAddress,
    };
    const { out, result } = await directlyOk(
      "经本机回环代理",
      tlsEnv({ HTTPS_PROXY: proxyAddress }),
    );
    expect(tunnel.heads).toHaveLength(3);
    for (const head of tunnel.heads) {
      expect(head.split("\r\n")[0]).toMatch(
        new RegExp(`^CONNECT localhost:${tls.port} HTTP/1\\.[01]$`),
      );
      expect(head).toContain(
        `Proxy-Authorization: Basic ${Buffer.from("proxyuser:pa@ss-ZZ99").toString("base64")}`,
      );
      expect(head.includes(PLATFORM) || head.includes(ACTOR)).toBe(false);
    }
    // 隧道里走的是加密的 https：代理看不到凭据，也看不到工具名
    const bytes = tunnel.tunneled().toString("latin1");
    expect(bytes.includes(PLATFORM) || bytes.includes(ACTOR) || bytes.includes("feishu_")).toBe(
      false,
    );
    expect(leaked(result, out, proxySecrets)).toEqual([]);
    expect(tls.seen.every((seen) => seen.headers.authorization === `Bearer ${PLATFORM}`)).toBe(
      true,
    );

    // 小写的 https_proxy（大写没设）也认；大写的 NO_PROXY 优先于小写的
    tunnel.heads.length = 0;
    await directlyOk("小写 https_proxy", tlsEnv({ https_proxy: proxyAddress }));
    expect(tunnel.heads).toHaveLength(3);
    tunnel.heads.length = 0;
    await directlyOk(
      "大写 NO_PROXY 优先",
      tlsEnv({ https_proxy: proxyAddress, NO_PROXY: "other.invalid", no_proxy: "localhost" }),
    );
    expect(tunnel.heads).toHaveLength(3);

    // 6. 只设回环的 HTTP_PROXY 或 ALL_PROXY：代理 0 个请求，直连
    const before = tunnel.connections();
    await directlyOk(
      "只有 HTTP_PROXY",
      tlsEnv({ HTTP_PROXY: proxyAddress, http_proxy: proxyAddress }),
    );
    await directlyOk(
      "只有 ALL_PROXY",
      tlsEnv({ ALL_PROXY: proxyAddress, all_proxy: proxyAddress }),
    );
    // 7. Mortise 的主机在 NO_PROXY 里：直连
    await directlyOk(
      "NO_PROXY 里有这台主机",
      tlsEnv({ HTTPS_PROXY: proxyAddress, NO_PROXY: "localhost" }),
    );
    await directlyOk(
      "NO_PROXY 里有主机和端口",
      tlsEnv({ HTTPS_PROXY: proxyAddress, NO_PROXY: `other.invalid,localhost:${tls.port}` }),
    );
    await directlyOk(
      "小写 no_proxy",
      tlsEnv({ https_proxy: proxyAddress, no_proxy: ".localhost,localhost" }),
    );
    await directlyOk("NO_PROXY 是 *", tlsEnv({ HTTPS_PROXY: proxyAddress, NO_PROXY: "*" }));
    expect(tunnel.connections()).toBe(before);
  } finally {
    await tunnel.close();
  }

  // 8. 代理对 CONNECT 回非 2xx：各表 failed、退出 14（不是 13）；Mortise 那边一个请求都没收到
  for (const status of [403, 407, 502]) {
    const refusing = await startProxy({ reject: status });
    try {
      tls.seen.length = 0;
      const out = outDir();
      const result = await runScript(
        ["--out", out, "--site-tz", "Asia/Shanghai", ...tables],
        tlsEnv({ HTTPS_PROXY: `http://proxyuser:pa%40ss-ZZ99@127.0.0.1:${refusing.port}` }),
      );
      expect(result.code, `代理回 ${status}`).toBe(14);
      expect(Object.values(readReport(out).tables).map((t) => t.status)).toEqual([
        "failed",
        "failed",
        "failed",
      ]);
      expect(refusing.heads).toHaveLength(3);
      expect(tls.seen).toHaveLength(0);
      expect(filesIn(out).size).toBe(1);
      expect(
        leaked(result, out, {
          ...SECRETS,
          代理口令: "pa@ss-ZZ99",
          代理口令原样: "pa%40ss-ZZ99",
          代理地址: `127.0.0.1:${refusing.port}`,
        }),
      ).toEqual([]);
      for (const head of refusing.heads)
        expect(head.includes(PLATFORM) || head.includes(ACTOR)).toBe(false);
    } finally {
      await refusing.close();
    }
  }

  // 9. 证书不被信任、或主机名对不上：各表 failed、退出 14，不重试、不降级到不校验（服务端一个请求都没收到）。
  //    直连和经本机回环代理各跑一遍：代理那条路一样校验证书和主机名，冒充 Mortise 的一方拿不到凭据
  const wrongTrust = [
    ["证书由另一个 CA 签", tlsUrl(), ca.otherCaPem],
    ["主机名不在证书里", `https://127.0.0.1:${tls.port}`, ca.caPem],
  ] as const;
  const relay = await startProxy();
  try {
    for (const [trustLabel, url, trust] of wrongTrust) {
      for (const viaProxy of [false, true]) {
        const label = `${trustLabel}${viaProxy ? "（经本机回环代理）" : ""}`;
        const failuresBefore = tls.tlsFailures();
        const headsBefore = relay.heads.length;
        tls.seen.length = 0;
        const out = outDir();
        const result = await runScript(
          ["--out", out, "--site-tz", "Asia/Shanghai", ...tables],
          credentials(url, {
            SSL_CERT_FILE: trust,
            HTTPS_PROXY: viaProxy ? `http://127.0.0.1:${relay.port}` : undefined,
          }),
        );
        expect(result.code, label).toBe(14);
        expect(
          Object.values(readReport(out).tables).map((t) => t.status),
          label,
        ).toEqual(["failed", "failed", "failed"]);
        await settle(() => tls.tlsFailures() - failuresBefore >= 3);
        expect(tls.seen, label).toHaveLength(0);
        expect(tls.tlsFailures() - failuresBefore, `${label}：每张表只试一次`).toBe(3);
        expect(relay.heads.length - headsBefore, `${label}：走没走代理`).toBe(viaProxy ? 3 : 0);
        expect(leaked(result, out, SECRETS), label).toEqual([]);
      }
    }
    const relayed = relay.tunneled().toString("latin1");
    expect(relayed.includes(PLATFORM) || relayed.includes(ACTOR)).toBe(false);
  } finally {
    await relay.close();
  }
}, 120_000);

test("morning-brief 验收 12: 没有调用者令牌或地址不安全时不发请求", async () => {
  const tables = tablesOf(["site_profile", "assets"]);
  const quiet = async (label: string, env: Record<string, string | undefined>, code: number) => {
    const out = outDir();
    mkdirSync(out);
    const result = await runScript(["--out", out, ...tables], env);
    expect(result.code, `${label}: ${result.stderr}`).toBe(code);
    expect(plain.seen, label).toHaveLength(0);
    expect(filesIn(out).size, label).toBe(0);
    expect(leaked(result, out, SECRETS), label).toEqual([]);
  };

  // 调用者令牌没设、空串、只有空白：退出 10，MORTISE_URL 指向本机假服务端，它一个请求都没收到
  for (const actor of [undefined, "", "   ", "\t \n"])
    await quiet(
      `调用者令牌 ${JSON.stringify(actor)}`,
      credentials(plainUrl(), { MORTISE_ACTOR_TOKEN: actor }),
      10,
    );
  await quiet("平台凭证没设", credentials(plainUrl(), { MORTISE_PLATFORM_TOKEN: undefined }), 10);
  await quiet("平台凭证是空白", credentials(plainUrl(), { MORTISE_PLATFORM_TOKEN: " " }), 10);
  await quiet("令牌里有空格", credentials(plainUrl(), { MORTISE_ACTOR_TOKEN: "a b" }), 10);

  // 地址不合要求：退出 11
  for (const url of [
    "http://example.invalid",
    "http://localhost.example.com",
    `http://127.0.0.2:${plain.port}`,
    `http://0.0.0.0:${plain.port}`,
    `http://[::ffff:127.0.0.1]:${plain.port}`,
    `ftp://127.0.0.1:${plain.port}`,
    `http://user:secret-pw@127.0.0.1:${plain.port}`,
    `http://127.0.0.1:${plain.port}?x=1`,
    `http://127.0.0.1:${plain.port}/#frag`,
    `http://127.0.0.1\\@evil.invalid:${plain.port}`,
    "https://",
    "not a url",
    "",
    undefined,
  ])
    await quiet(`地址 ${JSON.stringify(url)}`, credentials(url), 11);

  // 本机回环的 http 地址是合要求的：localhost 能取到；[::1] 不报 11（假服务端没听 IPv6，所以连不上）
  const local = outDir();
  const viaLocalhost = await runScript(
    ["--out", local, ...tables],
    credentials(`http://localhost:${plain.port}`),
  );
  expect(viaLocalhost.code).toBe(0);
  const v6 = await runScript(
    ["--out", outDir(), "--site-tz", "Asia/Shanghai", ...tables],
    credentials(`http://[::1]:${plain.port}`),
  );
  expect(v6.code).toBe(14);
  plain.seen.length = 0;

  // Mortise 回 401 或 403：退出 13，取数目录里没有 CSV，也不写 fetch_report.json；已经取到的和旧的都不留
  for (const status of [401, 403]) {
    for (const failing of ["site_profile", "parts"]) {
      plain.seen.length = 0;
      plain.responder = (seen) =>
        seen.url.endsWith(`feishu_${failing}_search`)
          ? { status, body: { code: status === 401 ? "authentication_failed" : "access_denied" } }
          : demoResponder()(seen);
      const out = outDir();
      mkdirSync(out);
      writeFileSync(join(out, "parts.csv"), "stale\n");
      writeFileSync(join(out, "fetch_report.json"), "{}\n");
      const result = await runScript(
        ["--out", out, ...tablesOf(["site_profile", "assets", "parts", "plan"])],
        credentials(plainUrl()),
      );
      const label = `${status} 在 ${failing}`;
      expect(result.code, label).toBe(13);
      expect(filesIn(out).size, label).toBe(0);
      expect(plain.seen.length, label).toBe(failing === "site_profile" ? 1 : 3);
      expect(leaked(result, out, SECRETS), label).toEqual([]);
    }
  }
}, 120_000);
