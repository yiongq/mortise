// morning-brief 取数脚本的测试辅助：起 python 子进程、造假服务端、造假代理、造测试 CA、
// 按 demo-data/factory 生成「Mortise 的应答」和「飞书的应答」。不含任何断言。
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer, type IncomingHttpHeaders, type Server } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import net from "node:net";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
export const packDir = join(root, "skill-packs/manufacturing");
export const FETCH_SCRIPT = join(packDir, "shared/scripts/mortise_fetch.py");
export const SKILL_FETCH_SCRIPT = join(
  packDir,
  "skills/morning-plant-pulse/scripts/mortise_fetch.py",
);
export const factoryDir = join(root, "demo-data/factory");
export const systemsExampleFile = join(packDir, "examples/systems.json");
export const requestExampleFile = join(packDir, "examples/request-config.json");

/** 晨报要取的 8 张表，顺序同晨报 SKILL.md。 */
export const PULSE_TABLES = [
  "site_profile",
  "assets",
  "parts",
  "production_work_orders",
  "plan",
  "production_output",
  "downtime_events",
  "maintenance_work_orders",
] as const;

// 列的类型照 factory-demo-data spec「接口」，写在这里是测试自己的一份，不从脚本里读。
const DATE_COLUMNS: Record<string, string[]> = {
  assets: ["commissioned_date"],
  production_work_orders: ["due_date"],
  plan: ["plan_date"],
  production_output: ["production_day"],
  downtime_events: ["production_day"],
  maintenance_work_orders: ["opened_date", "closed_date"],
  pm_plans: ["last_done_date"],
};
const MOMENT_COLUMNS: Record<string, string[]> = { downtime_events: ["started_at", "ended_at"] };
const NUMBER_COLUMNS: Record<string, string[]> = {
  parts: ["std_cost"],
  production_work_orders: ["qty_ordered"],
  plan: ["planned_qty"],
  production_output: ["qty_good", "qty_scrap"],
  downtime_events: ["duration_minutes"],
  pm_plans: ["interval_days"],
};

export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") {
      row.push(cell);
      cell = "";
    } else if (c === "\n") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += c;
  }
  return rows;
}

export function factoryCsv(table: string): Buffer {
  return readFileSync(join(factoryDir, `${table}.csv`));
}

/** 演示数据一张表：列名、每行一个对象（空格子是 null）。 */
export function factoryTable(table: string): {
  columns: string[];
  rows: Record<string, string | null>[];
} {
  const [columns, ...body] = parseCsv(factoryCsv(table).toString("utf8"));
  return {
    columns: columns!,
    rows: body.map((line) =>
      Object.fromEntries(columns!.map((name, i) => [name, line[i] === "" ? null : line[i]!])),
    ),
  };
}

const SHANGHAI = "+08:00";
/** 配置样例里的单选列。 */
const SELECT_COLUMNS: Record<string, string[]> = { maintenance_work_orders: ["type", "status"] };

/** 飞书日期列：日期给工厂时区那天零点的毫秒数，时刻给那一刻的毫秒数。 */
function feishuCell(table: string, column: string, value: string | null): unknown {
  if (value === null) return undefined;
  if (DATE_COLUMNS[table]?.includes(column)) return Date.parse(`${value}T00:00:00${SHANGHAI}`);
  if (MOMENT_COLUMNS[table]?.includes(column)) return Date.parse(value);
  if (NUMBER_COLUMNS[table]?.includes(column)) return Number(value);
  // 单选列飞书回的是选项名字符串（factory-demo-feishu-load evidence P2）。
  if (SELECT_COLUMNS[table]?.includes(column)) return value;
  return [{ text: value, type: "text" }];
}

/** 飞书记录搜索应答里的 items：末尾再带一条全空的记录（飞书真会返回）。 */
export function feishuItems(
  table: string,
): { record_id: string; fields: Record<string, unknown> }[] {
  const { rows } = factoryTable(table);
  const items = rows.map((row, i) => ({
    record_id: `rec${table}${i + 1}`,
    fields: Object.fromEntries(
      Object.entries(row)
        .map(([column, value]) => [column, feishuCell(table, column, value)] as const)
        .filter(([, value]) => value !== undefined),
    ),
  }));
  items.push({ record_id: `rec${table}Empty`, fields: {} });
  return items;
}

/**
 * Mortise 工具接口对一张表的 200 应答（连接器已把飞书的值转成配置的类型）：
 * 文本是字符串，数字是数字，飞书日期列是 UTC 的 ISO 时刻。`dates: "text"` 时日期和时刻列按文本给，
 * 值和 CSV 里一样。
 */
export function mortiseOk(
  table: string,
  options: { dates?: "feishu" | "text"; maskedFields?: string[]; drop?: string[] } = {},
): unknown {
  const { rows } = factoryTable(table);
  const dropped = new Set(options.drop ?? []);
  const data = rows.map((row, i) => {
    const out: Record<string, unknown> = { record_id: `rec${i + 1}` };
    for (const [column, value] of Object.entries(row)) {
      if (dropped.has(column)) continue;
      if (value === null) out[column] = null;
      else if (NUMBER_COLUMNS[table]?.includes(column)) out[column] = Number(value);
      else if (options.dates !== "text" && DATE_COLUMNS[table]?.includes(column))
        out[column] = new Date(Date.parse(`${value}T00:00:00${SHANGHAI}`)).toISOString();
      else if (options.dates !== "text" && MOMENT_COLUMNS[table]?.includes(column))
        out[column] = new Date(Date.parse(value)).toISOString();
      else out[column] = value;
    }
    return out;
  });
  data.push({
    record_id: "recEmpty",
    ...Object.fromEntries(Object.keys(rows[0] ?? {}).map((column) => [column, null])),
  });
  return { kind: "ok", data, maskedFields: options.maskedFields ?? [] };
}

export interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

/** 用干净的环境起 `python3 -I`：宿主机的代理变量不带进去，要测的变量由调用方自己给。 */
export function runScript(
  args: string[],
  env: Record<string, string | undefined>,
  options: { script?: string; timeoutMs?: number } = {},
): Promise<RunResult> {
  const clean: Record<string, string> = { PATH: process.env.PATH ?? "/usr/bin:/bin" };
  for (const [name, value] of Object.entries(env)) if (value !== undefined) clean[name] = value;
  return new Promise((resolveRun, reject) => {
    const child = spawn("python3", ["-I", options.script ?? FETCH_SCRIPT, ...args], {
      env: clean,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => (stdout += chunk));
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => (stderr += chunk));
    const timer = setTimeout(() => child.kill("SIGKILL"), options.timeoutMs ?? 60_000);
    child.on("error", reject);
    child.on("close", (code) => {
      clearTimeout(timer);
      resolveRun({ code, stdout, stderr });
    });
  });
}

/** 目录里所有文件（相对路径 → 内容），不存在时是空表。 */
export function filesIn(dir: string): Map<string, Buffer> {
  const found = new Map<string, Buffer>();
  const walk = (current: string, prefix: string): void => {
    let names: string[];
    try {
      names = readdirSync(current);
    } catch {
      return;
    }
    for (const name of names) {
      const path = join(current, name);
      if (statSync(path).isDirectory()) walk(path, `${prefix}${name}/`);
      else found.set(`${prefix}${name}`, readFileSync(path));
    }
  };
  walk(dir, "");
  return found;
}

export function readReport(dir: string): {
  fetched_at: string;
  mortise_url_host: string;
  tables: Record<string, Record<string, unknown>>;
} {
  return JSON.parse(readFileSync(join(dir, "fetch_report.json"), "utf8"));
}

/** 标准输出、标准错误和取数目录里所有文件，拼成一个字符串，给「这些值不该出现」的断言用。 */
export function everythingWritten(result: RunResult, dir: string): string {
  return [
    result.stdout,
    result.stderr,
    ...[...filesIn(dir)].map(([name, content]) => `${name}\n${content.toString("latin1")}`),
  ].join("\n");
}

/** 哪些值出现在了输出或文件里（只回标签，不回值）。 */
export function leaked(result: RunResult, dir: string, secrets: Record<string, string>): string[] {
  const text = everythingWritten(result, dir);
  return Object.entries(secrets)
    .filter(([, value]) => text.includes(value))
    .map(([label]) => label);
}

export interface Seen {
  method: string;
  url: string;
  headers: IncomingHttpHeaders;
  body: string;
}
export interface Reply {
  status?: number;
  headers?: Record<string, string>;
  body?: unknown;
  /** 原样发出去的正文，盖过 body。 */
  raw?: string;
}
export type Responder = (seen: Seen) => Reply;

export interface FakeServer {
  port: number;
  seen: Seen[];
  responder: Responder;
  /** 只有 https 的假服务端有：握手失败的次数。 */
  tlsFailures: () => number;
  close: () => Promise<void>;
}

/** 假的 Mortise 工具接口：记下每个请求，应答由 `responder` 定。 */
export async function startFake(
  options: { tls?: { key: string; cert: string } } = {},
): Promise<FakeServer> {
  const seen: Seen[] = [];
  let tlsFailures = 0;
  const fake: FakeServer = {
    port: 0,
    seen,
    responder: () => ({ status: 404, body: { code: "not_found" } }),
    tlsFailures: () => tlsFailures,
    close: () => Promise.resolve(),
  };
  const handler: Parameters<typeof createHttpServer>[1] = (req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const item: Seen = {
        method: req.method ?? "",
        url: req.url ?? "",
        headers: req.headers,
        body: Buffer.concat(chunks).toString("utf8"),
      };
      seen.push(item);
      const reply = fake.responder(item);
      res.writeHead(reply.status ?? 200, {
        "content-type": "application/json",
        ...reply.headers,
      });
      res.end(reply.raw ?? JSON.stringify(reply.body ?? {}));
    });
  };
  const server: Server = options.tls
    ? (createHttpsServer(options.tls, handler).on("tlsClientError", () => {
        tlsFailures++;
      }) as unknown as Server)
    : createHttpServer(handler);
  await new Promise<void>((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
  fake.port = (server.address() as net.AddressInfo).port;
  fake.close = () =>
    new Promise<void>((resolveClose) => {
      server.closeAllConnections();
      server.close(() => resolveClose());
    });
  return fake;
}

/** 按 `/api/v1/tools/<前缀><表>_search` 回演示数据的应答。 */
export function demoResponder(
  options: Parameters<typeof mortiseOk>[1] & { prefix?: string } = {},
): Responder {
  const prefix = options.prefix ?? "feishu_";
  return (seen) => {
    const table = new RegExp(`^/api/v1/tools/${prefix}([a-z_]+)_search$`).exec(seen.url)?.[1];
    if (!table) return { status: 404, body: { code: "not_found" } };
    return { body: mortiseOk(table, options), headers: { "x-trace-id": "a".repeat(32) } };
  };
}

export interface FakeProxy {
  port: number;
  /** 收到的每个请求头部（CONNECT 行加请求头）。 */
  heads: string[];
  connections: () => number;
  /** 隧道里来回走过的所有字节（应该是加密的，看不到凭据）。 */
  tunneled: () => Buffer;
  close: () => Promise<void>;
}

/** 假的 HTTP 代理：`reject` 给了就对 CONNECT 回这个状态码，否则真的建隧道。 */
export async function startProxy(options: { reject?: number } = {}): Promise<FakeProxy> {
  const heads: string[] = [];
  const sockets = new Set<net.Socket>();
  const bytes: Buffer[] = [];
  let connections = 0;
  const server = net.createServer((socket) => {
    connections++;
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => socket.destroy());
    let buffered = Buffer.alloc(0);
    const onData = (chunk: Buffer): void => {
      buffered = Buffer.concat([buffered, chunk]);
      const end = buffered.indexOf("\r\n\r\n");
      if (end < 0) return;
      socket.off("data", onData);
      socket.pause();
      const head = buffered.subarray(0, end).toString("latin1");
      const rest = buffered.subarray(end + 4);
      heads.push(head);
      const target = /^CONNECT (\S+) HTTP\//.exec(head)?.[1];
      if (!target || options.reject !== undefined) {
        socket.end(
          `HTTP/1.1 ${options.reject ?? 400} Refused\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`,
        );
        return;
      }
      const colon = target.lastIndexOf(":");
      const upstream = net.connect(Number(target.slice(colon + 1)), target.slice(0, colon), () => {
        sockets.add(upstream);
        socket.write("HTTP/1.1 200 Connection established\r\n\r\n");
        if (rest.length > 0) upstream.write(rest);
        socket.on("data", (data: Buffer) => bytes.push(data));
        upstream.on("data", (data: Buffer) => bytes.push(data));
        socket.pipe(upstream);
        upstream.pipe(socket);
        socket.resume();
      });
      upstream.on("close", () => sockets.delete(upstream));
      upstream.on("error", () => socket.destroy());
      socket.on("close", () => upstream.destroy());
    };
    socket.on("data", onData);
  });
  await new Promise<void>((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
  return {
    port: (server.address() as net.AddressInfo).port,
    heads,
    connections: () => connections,
    tunneled: () => Buffer.concat(bytes),
    close: () =>
      new Promise<void>((resolveClose) => {
        for (const socket of sockets) socket.destroy();
        server.close(() => resolveClose());
      }),
  };
}

export interface TestCa {
  caPem: string;
  /** 另一个不相干的 CA，给「证书不被信任」用。 */
  otherCaPem: string;
  serverKey: string;
  serverCert: string;
}

/** 用 openssl 命令行造一个测试 CA、一张只写了 localhost 的服务器证书和一个不相干的 CA。 */
export function makeCa(dir: string): TestCa {
  mkdirSync(dir, { recursive: true });
  const openssl = (...args: string[]): void => {
    execFileSync("openssl", args, { cwd: dir, stdio: "pipe" });
  };
  const caConfig = (name: string): string =>
    `[req]\ndistinguished_name=dn\nprompt=no\nx509_extensions=ext\n[dn]\nCN=${name}\n[ext]\nbasicConstraints=critical,CA:TRUE\nkeyUsage=critical,keyCertSign,cRLSign\nsubjectKeyIdentifier=hash\n`;
  for (const [name, label] of [
    ["ca", "Mortise Test CA"],
    ["other", "Unrelated Test CA"],
  ] as const) {
    writeFileSync(join(dir, `${name}.cnf`), caConfig(label));
    openssl(
      "req",
      "-x509",
      "-newkey",
      "ec",
      "-pkeyopt",
      "ec_paramgen_curve:prime256v1",
      "-nodes",
      "-keyout",
      `${name}.key`,
      "-out",
      `${name}.pem`,
      "-days",
      "2",
      "-config",
      `${name}.cnf`,
    );
  }
  writeFileSync(
    join(dir, "server.ext"),
    "basicConstraints=CA:FALSE\nkeyUsage=digitalSignature\nextendedKeyUsage=serverAuth\nsubjectKeyIdentifier=hash\nauthorityKeyIdentifier=keyid:always\nsubjectAltName=DNS:localhost\n",
  );
  openssl(
    "req",
    "-newkey",
    "ec",
    "-pkeyopt",
    "ec_paramgen_curve:prime256v1",
    "-nodes",
    "-keyout",
    "server.key",
    "-out",
    "server.csr",
    "-subj",
    "/CN=localhost",
  );
  openssl(
    "x509",
    "-req",
    "-in",
    "server.csr",
    "-CA",
    "ca.pem",
    "-CAkey",
    "ca.key",
    "-CAcreateserial",
    "-out",
    "server.pem",
    "-days",
    "2",
    "-extfile",
    "server.ext",
  );
  const read = (name: string): string => readFileSync(join(dir, name), "utf8");
  return {
    caPem: join(dir, "ca.pem"),
    otherCaPem: join(dir, "other.pem"),
    serverKey: read("server.key"),
    serverCert: read("server.pem"),
  };
}

export const sha256 = (text: string): string => createHash("sha256").update(text).digest("hex");
