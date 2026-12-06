import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createFeishuConnector } from "../../packages/connectors/src/feishu.js";

/**
 * Loads the factory demo data into a Feishu Bitable app, checks it, cleans it, and writes a local
 * systems file pointing at it. Spec: docs/features/factory-demo-feishu-load/spec.md.
 */
export interface FeishuLoadIo {
  /** Only FEISHU_APP_ID and FEISHU_APP_SECRET are read. */
  env: NodeJS.ProcessEnv;
  /** Defaults to the global one; tests pass a fake Feishu. */
  fetch?: typeof fetch;
  /** The wait before a retry; tests pass one that does not wait. */
  sleep?: (ms: number) => Promise<void>;
  stdout: (text: string) => void;
  stderr: (text: string) => void;
}

type Kind = "date" | "moment" | "int" | "decimal" | "select" | "text";
interface Column {
  name: string;
  kind: Kind;
  /** The Chinese name from factory-demo-data「表和列」, written as the column's description. */
  label: string;
  options?: readonly string[];
}
interface TableSpec {
  name: string;
  columns: readonly Column[];
}

const c = (name: string, label: string, kind: Kind = "text"): Column => ({ name, kind, label });
const SITE = c("site", "厂区");
const REF = c("source_ref", "出处");

/** The nine tables, in the order they are created. Column names and order are the CSV headers. */
const TABLES: readonly TableSpec[] = [
  {
    name: "site_profile",
    columns: [
      SITE,
      c("timezone", "时区"),
      c("day_start", "生产日起点"),
      c("shift_pattern", "班次"),
      c("cross_midnight_rule", "跨零点归属"),
      c("currency", "币种"),
      REF,
    ],
  },
  {
    name: "assets",
    columns: [
      SITE,
      c("asset_id", "设备编号"),
      c("asset_name", "设备名称"),
      c("make", "品牌"),
      c("model", "型号"),
      c("line", "产线"),
      c("location", "位置"),
      c("commissioned_date", "投产日期", "date"),
      REF,
    ],
  },
  {
    name: "parts",
    columns: [
      SITE,
      c("part_number", "料号"),
      c("description", "物料名称"),
      c("uom", "单位"),
      c("std_cost", "单颗标准成本", "decimal"),
      c("currency", "币种"),
      REF,
    ],
  },
  {
    name: "production_work_orders",
    columns: [
      SITE,
      c("production_wo", "生产工单号"),
      c("part_number", "料号"),
      c("qty_ordered", "计划数量", "int"),
      c("uom", "单位"),
      c("due_date", "交期", "date"),
      c("status", "状态"),
      REF,
    ],
  },
  {
    name: "plan",
    columns: [
      SITE,
      c("part_number", "料号"),
      c("plan_date", "计划日期", "date"),
      c("planned_qty", "计划数量", "int"),
      c("uom", "单位"),
      REF,
    ],
  },
  {
    name: "production_output",
    columns: [
      SITE,
      c("production_wo", "生产工单号"),
      c("part_number", "料号"),
      c("asset_id", "测试机编号"),
      c("production_day", "生产日", "date"),
      c("shift", "班次"),
      c("qty_good", "测试合格数", "int"),
      c("qty_scrap", "测试不良数", "int"),
      c("uom", "单位"),
      REF,
    ],
  },
  {
    name: "downtime_events",
    columns: [
      SITE,
      c("asset_id", "设备编号"),
      c("started_at", "开始", "moment"),
      c("ended_at", "结束", "moment"),
      c("duration_minutes", "时长分钟", "int"),
      c("reason_code", "原因代码"),
      c("reason_text", "原因说明"),
      c("production_wo", "被打断的生产工单"),
      c("shift", "班次"),
      c("production_day", "生产日", "date"),
      REF,
    ],
  },
  {
    name: "maintenance_work_orders",
    columns: [
      SITE,
      c("maintenance_wo", "维修工单号"),
      c("asset_id", "设备编号"),
      { name: "type", kind: "select", label: "类型", options: ["故障维修", "计划保养"] },
      c("description", "报修或保养内容"),
      c("opened_date", "开单日期", "date"),
      c("closed_date", "完工日期", "date"),
      { name: "status", kind: "select", label: "状态", options: ["待处理", "处理中", "已完成"] },
      c("technician", "维修人"),
      c("close_out_note", "结单备注"),
      REF,
    ],
  },
  {
    name: "pm_plans",
    columns: [
      SITE,
      c("pm_plan_id", "保养计划编号"),
      c("asset_id", "设备编号"),
      c("task", "保养项目"),
      c("interval_days", "周期天数", "int"),
      c("last_done_date", "上次完成", "date"),
      REF,
    ],
  },
];

const FEISHU_TYPE: Record<Kind, number> = {
  text: 1,
  int: 2,
  decimal: 2,
  select: 3,
  date: 5,
  moment: 5,
};
const CONNECTOR_TYPE: Record<Kind, "text" | "number" | "select" | "date"> = {
  text: "text",
  int: "number",
  decimal: "number",
  select: "select",
  date: "date",
  moment: "date",
};

const TOKEN_URL = "https://accounts.feishu.cn/oauth/v3/token";
const API = "https://open.feishu.cn/open-apis/bitable/v1/apps/";
const REQUEST_LIMIT_MS = 15_000;
const MAX_REQUESTS = 200;
const WAITS_MS = [1000, 2000, 4000, 8000, 16000];
const BATCH = 500;
const BUSY_CODES: readonly number[] = [99991400, 1254290, 1254291, 1254607, 1255040];
const FORBIDDEN_CODES: readonly number[] = [99991663, 99991672, 1254302, 1254304];
const QUOTA_EXCEEDED = 99991403;
const APP_ID = /^cli_[a-z0-9]{8,32}$/;
const APP_TOKEN = /^[A-Za-z0-9]{8,64}$/;
const TABLE_ID = /^tbl[A-Za-z0-9]{8,32}$/;
const RECORD_ID = /^rec[A-Za-z0-9]{6,40}$/;
const TENANT = "factory-demo";
const REPOSITORY = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

type Result =
  | "ok"
  | "schema_mismatch"
  | "mismatch"
  | "feishu_forbidden"
  | "feishu_failed"
  | "budget_exceeded";
const EXIT: Record<Result, number> = {
  ok: 0,
  schema_mismatch: 11,
  feishu_forbidden: 12,
  feishu_failed: 13,
  mismatch: 14,
  budget_exceeded: 15,
};

/** Ends the run. Its text is written to stderr: never a secret, a token or Feishu's `msg`. */
class Stop extends Error {
  constructor(
    readonly exit: number,
    message: string,
  ) {
    super(message);
  }
}
const usage = (why: string): Stop => new Stop(2, why);
const failed = (why: string): Stop => new Stop(EXIT.feishu_failed, why);

function plainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// ---------------------------------------------------------------------------------------------
// Arguments

type Command = "load" | "verify" | "clean" | "config";
interface Args {
  command: Command;
  appToken: string;
  data?: string;
  dryRun: boolean;
  rows: "synthetic" | "skill";
  template?: string;
  out?: string;
}

const OPTIONS: Record<Command, readonly string[]> = {
  load: ["--app-token", "--data", "--dry-run"],
  verify: ["--app-token", "--data"],
  clean: ["--app-token", "--rows", "--dry-run"],
  config: ["--app-token", "--template", "--out"],
};

function parseArgs(argv: readonly string[]): Args {
  const values = argv[0] === "--" ? argv.slice(1) : argv;
  const command = values[0];
  if (command !== "load" && command !== "verify" && command !== "clean" && command !== "config")
    throw usage("子命令要是 load、verify、clean 或 config");
  const given = new Map<string, string>();
  for (let at = 1; at < values.length; at++) {
    const option = values[at]!;
    if (!OPTIONS[command].includes(option)) throw usage(`${command} 不认识这个选项`);
    if (given.has(option)) throw usage(`${option} 只能给一次`);
    if (option === "--dry-run") {
      given.set(option, "");
      continue;
    }
    const value = values[at + 1];
    if (value === undefined || value.startsWith("--")) throw usage(`${option} 缺值`);
    given.set(option, value);
    at++;
  }
  const appToken = given.get("--app-token");
  if (appToken === undefined) throw usage("缺 --app-token");
  if (!APP_TOKEN.test(appToken)) throw usage("--app-token 只能是 8 到 64 个字母或数字");
  const rows = given.get("--rows") ?? "synthetic";
  if (rows !== "synthetic" && rows !== "skill") throw usage("--rows 只能是 synthetic 或 skill");
  if (command === "config" && (!given.has("--template") || !given.has("--out")))
    throw usage("config 要 --template 和 --out");
  return {
    command,
    appToken,
    data: given.get("--data"),
    dryRun: given.has("--dry-run"),
    rows,
    template: given.get("--template"),
    out: given.get("--out"),
  };
}

// ---------------------------------------------------------------------------------------------
// CSV

type Value = string | number | null;
interface CsvRow {
  ref: string;
  /** Values as written to Feishu, by column name; null for an empty cell. */
  values: Record<string, Value>;
}
type Data = Map<string, CsvRow[]>;

/** RFC 4180: quoted cells may hold commas, quotes (doubled) and line breaks. */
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
    } else if (char === '"' && cell === "") quoted = true;
    else if (char === ",") {
      row.push(cell);
      cell = "";
    } else if (char === "\n" || char === "\r") {
      if (char === "\r" && text[at + 1] === "\n") at++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += char;
  }
  if (quoted) throw usage("CSV 的引号没有闭合");
  if (cell !== "" || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

function validTimeZone(name: string): boolean {
  if (!/^[A-Za-z]+(?:[/_+-][A-Za-z0-9]+)*$/.test(name)) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: name });
    return true;
  } catch {
    return false;
  }
}

/** Milliseconds of UTC midnight of a real YYYY-MM-DD day, or undefined. */
function utcDay(year: number, month: number, day: number): number | undefined {
  const moment = new Date(Date.UTC(year, month - 1, day));
  return moment.getUTCFullYear() === year &&
    moment.getUTCMonth() === month - 1 &&
    moment.getUTCDate() === day
    ? moment.getTime()
    : undefined;
}

/** How far `timeZone` is ahead of UTC at `moment`, in milliseconds. */
function offsetAt(format: Intl.DateTimeFormat, moment: number): number {
  const parts = Object.fromEntries(
    format.formatToParts(new Date(moment)).map((part) => [part.type, part.value]),
  );
  const local = Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
    Number(parts.hour) % 24,
    Number(parts.minute),
    Number(parts.second),
  );
  return local - Math.floor(moment / 1000) * 1000;
}

function converter(timeZone: string) {
  const format = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  /** The value written to Feishu, or undefined when the text is not of the column's kind. */
  return (column: Column, text: string): Value | undefined => {
    switch (column.kind) {
      case "text":
        return text;
      case "select":
        return column.options!.includes(text) ? text : undefined;
      case "int":
        return /^-?\d{1,15}$/.test(text) ? Number(text) : undefined;
      case "decimal":
        return /^-?\d{1,15}(?:\.\d{1,4})?$/.test(text) ? Number(text) : undefined;
      case "date": {
        const parts = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
        const day = parts && utcDay(Number(parts[1]), Number(parts[2]), Number(parts[3]));
        if (day === undefined || day === null) return undefined;
        // Midnight of that day in the factory's zone; the second pass settles a DST change.
        let moment = day - offsetAt(format, day);
        moment = day - offsetAt(format, moment);
        return moment;
      }
      case "moment": {
        const parts =
          /^(\d{4})-(\d{2})-(\d{2})T([01]\d|2[0-3]):([0-5]\d):00(?:Z|[+-](?:0\d|1[0-4]):[0-5]\d)$/.exec(
            text,
          );
        if (!parts || utcDay(Number(parts[1]), Number(parts[2]), Number(parts[3])) === undefined)
          return undefined;
        const moment = Date.parse(text);
        return Number.isNaN(moment) ? undefined : moment;
      }
    }
  };
}

/** Reads the nine CSVs by name and nothing else in the directory. */
function readData(directory: string): Data {
  const raw = new Map<string, string[][]>();
  for (const table of TABLES) {
    let text: string;
    try {
      text = readFileSync(join(directory, `${table.name}.csv`), "utf8");
    } catch {
      throw usage(`读不到 ${table.name}.csv`);
    }
    const rows = parseCsv(text);
    const header = rows[0] ?? [];
    if (header.join(",") !== table.columns.map((column) => column.name).join(","))
      throw usage(`${table.name}.csv 的表头和清单不一致`);
    rows.slice(1).forEach((row, at) => {
      if (row.length !== header.length) throw usage(`${table.name}.csv 第 ${at + 2} 行的格数不对`);
    });
    raw.set(table.name, rows.slice(1));
  }
  const profile = raw.get("site_profile")!;
  const zoneAt = TABLES[0]!.columns.findIndex((column) => column.name === "timezone");
  const timeZone = profile.length === 1 ? profile[0]![zoneAt]! : "";
  if (!validTimeZone(timeZone)) throw usage("site_profile.csv 的 timezone 不是合法的时区名");
  const convert = converter(timeZone);

  const data: Data = new Map();
  for (const table of TABLES) {
    const refs = new Set<string>();
    const rows = raw.get(table.name)!.map((cells, at) => {
      const values: Record<string, Value> = {};
      table.columns.forEach((column, index) => {
        const text = cells[index]!;
        if (text === "") values[column.name] = null;
        else {
          const value = convert(column, text);
          if (value === undefined)
            throw usage(`${table.name}.csv 第 ${at + 2} 行 ${column.name} 翻不成该列的类型`);
          values[column.name] = value;
        }
      });
      const ref = values.source_ref;
      if (typeof ref !== "string" || !ref.startsWith("synthetic/") || refs.has(ref))
        throw usage(
          `${table.name}.csv 第 ${at + 2} 行的 source_ref 缺失、重复或不以 synthetic/ 开头`,
        );
      refs.add(ref);
      return { ref, values };
    });
    data.set(table.name, rows);
  }
  return data;
}

// ---------------------------------------------------------------------------------------------
// Feishu requests

interface Client {
  requests: number;
  /** Set when a request was refused for the budget, even if the refusal was swallowed. */
  exceeded: boolean;
  fetch: typeof fetch;
  token: string | undefined;
}

function createClient(io: FeishuLoadIo): Client {
  const base = io.fetch ?? fetch;
  const client: Client = {
    requests: 0,
    exceeded: false,
    token: undefined,
    // Every request goes through here, the connector's too: counted, and never following a
    // redirect, which would carry the body and headers to wherever it points.
    fetch: ((input: string | URL | Request, init?: RequestInit) => {
      if (client.requests >= MAX_REQUESTS) {
        client.exceeded = true;
        return Promise.reject(new Stop(EXIT.budget_exceeded, `请求数到了上限 ${MAX_REQUESTS}`));
      }
      client.requests++;
      return base(input, { ...init, redirect: "error" });
    }) as typeof fetch,
  };
  return client;
}

type Attempt = { ok: true; data: unknown } | { ok: false; retry: string };

async function exchange(
  client: Client,
  url: string,
  init: RequestInit,
): Promise<{ status: number; body: unknown } | undefined> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_LIMIT_MS);
  try {
    const response = await client.fetch(url, { ...init, signal: controller.signal });
    const text = await response.text();
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      body = undefined;
    }
    return { status: response.status, body };
  } catch (error) {
    if (error instanceof Stop) throw error;
    // What fetch says may quote the request, so it is dropped.
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}

async function withRetries(
  io: FeishuLoadIo,
  what: string,
  attempt: () => Promise<Attempt>,
): Promise<unknown> {
  const sleep = io.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
  for (let resent = 0; ; resent++) {
    const result = await attempt();
    if (result.ok) return result.data;
    if (resent === WAITS_MS.length) throw failed(`${what}：${result.retry}，重发 5 次后仍不行`);
    io.stderr(`${what}：${result.retry}，${WAITS_MS[resent]! / 1000} 秒后重发\n`);
    await sleep(WAITS_MS[resent]!);
  }
}

async function requestToken(io: FeishuLoadIo, client: Client, appId: string, secret: string) {
  const data = await withRetries(io, "换令牌", async () => {
    const reply = await exchange(client, TOKEN_URL, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "client_credentials",
        client_id: appId,
        client_secret: secret,
      }).toString(),
    });
    if (!reply) return { ok: false, retry: "超时或连不上" };
    if (reply.status >= 500 && reply.status <= 599)
      return { ok: false, retry: `HTTP ${reply.status}` };
    return { ok: true, data: reply.body };
  });
  if (
    !plainObject(data) ||
    data.code !== 0 ||
    typeof data.access_token !== "string" ||
    data.access_token === ""
  )
    throw new Stop(EXIT.feishu_forbidden, "飞书不给令牌，查 FEISHU_APP_ID、FEISHU_APP_SECRET");
  client.token = data.access_token;
}

/** One business request; the answer's `data` when its `code` is 0. */
async function call(
  io: FeishuLoadIo,
  client: Client,
  what: string,
  method: "GET" | "POST",
  url: string,
  body?: unknown,
): Promise<Record<string, unknown>> {
  const data = await withRetries(io, what, async () => {
    const reply = await exchange(client, url, {
      method,
      headers: {
        authorization: `Bearer ${client.token}`,
        ...(body === undefined ? {} : { "content-type": "application/json; charset=utf-8" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (!reply) return { ok: false, retry: "超时或连不上" };
    const code =
      plainObject(reply.body) && Number.isSafeInteger(reply.body.code)
        ? (reply.body.code as number)
        : undefined;
    if (code === 0) return { ok: true, data: (reply.body as Record<string, unknown>).data };
    if (code === undefined) {
      if (reply.status === 429 || (reply.status >= 500 && reply.status <= 599))
        return { ok: false, retry: `HTTP ${reply.status}` };
      throw failed(`${what}：飞书的应答读不出 code（HTTP ${reply.status}）`);
    }
    if (BUSY_CODES.includes(code)) return { ok: false, retry: `飞书忙（${code}）` };
    if (code === QUOTA_EXCEEDED) throw failed(`${what}：月调用量用完（${code}）`);
    if (FORBIDDEN_CODES.includes(code))
      throw new Stop(EXIT.feishu_forbidden, `${what}：飞书不认凭据或没权限（${code}）`);
    throw failed(`${what}：飞书返回错误码 ${code}`);
  });
  return plainObject(data) ? data : {};
}

interface Page {
  items: unknown[];
  next: string | undefined;
}
function pageOf(data: Record<string, unknown>, what: string): Page {
  const items = data.items ?? [];
  if (!Array.isArray(items)) throw failed(`${what}：飞书的应答形状不对`);
  const more = data.has_more === true;
  const token = data.page_token;
  if (more && (typeof token !== "string" || token === ""))
    throw failed(`${what}：飞书说还有下一页却没给 page_token`);
  return { items, next: more ? (token as string) : undefined };
}
const pageQuery = (size: number, token: string | undefined): string =>
  `page_size=${size}${token === undefined ? "" : `&page_token=${encodeURIComponent(token)}`}`;

async function listTables(io: FeishuLoadIo, client: Client, appToken: string) {
  const ids = new Map<string, string>();
  let token: string | undefined;
  do {
    const data = await call(
      io,
      client,
      "列出数据表",
      "GET",
      `${API}${appToken}/tables?${pageQuery(100, token)}`,
    );
    const page = pageOf(data, "列出数据表");
    for (const item of page.items) {
      if (!plainObject(item) || typeof item.name !== "string") continue;
      if (typeof item.table_id !== "string" || !TABLE_ID.test(item.table_id))
        throw failed("列出数据表：飞书返回的数据表编号格式不对");
      ids.set(item.name, item.table_id);
    }
    token = page.next;
  } while (token !== undefined);
  return ids;
}

interface FeishuField {
  name: string;
  type: unknown;
  options: string[];
}
async function listFields(
  io: FeishuLoadIo,
  client: Client,
  appToken: string,
  table: string,
  tableId: string,
) {
  const fields: FeishuField[] = [];
  let token: string | undefined;
  do {
    const what = `列出 ${table} 的字段`;
    const data = await call(
      io,
      client,
      what,
      "GET",
      `${API}${appToken}/tables/${tableId}/fields?${pageQuery(100, token)}`,
    );
    const page = pageOf(data, what);
    for (const item of page.items) {
      if (!plainObject(item) || typeof item.field_name !== "string") continue;
      const property = plainObject(item.property) ? item.property : {};
      const options = Array.isArray(property.options)
        ? property.options.flatMap((option: unknown) =>
            plainObject(option) && typeof option.name === "string" ? [option.name] : [],
          )
        : [];
      fields.push({ name: item.field_name, type: item.type, options });
    }
    token = page.next;
  } while (token !== undefined);
  return fields;
}

interface FeishuRow {
  id: string;
  fields: Record<string, unknown>;
}
async function readRows(
  io: FeishuLoadIo,
  client: Client,
  appToken: string,
  table: string,
  tableId: string,
) {
  const rows: FeishuRow[] = [];
  let token: string | undefined;
  do {
    const what = `读 ${table} 的行`;
    // No field_names: every column comes back, so a row with values only in extra columns is
    // not taken for an empty one.
    const data = await call(
      io,
      client,
      what,
      "POST",
      `${API}${appToken}/tables/${tableId}/records/search?${pageQuery(500, token)}`,
      {},
    );
    const page = pageOf(data, what);
    for (const item of page.items) {
      if (
        !plainObject(item) ||
        typeof item.record_id !== "string" ||
        !RECORD_ID.test(item.record_id)
      )
        throw failed(`${what}：飞书返回的记录编号格式不对`);
      rows.push({ id: item.record_id, fields: plainObject(item.fields) ? item.fields : {} });
    }
    token = page.next;
  } while (token !== undefined);
  return rows;
}

// ---------------------------------------------------------------------------------------------
// Rows

const BAD = Symbol("bad");

/** A cell as Feishu's search returns it, as the value written for its kind, BAD when it is not. */
function readCell(kind: Kind, raw: unknown): Value | typeof BAD {
  if (raw === undefined || raw === null) return null;
  switch (FEISHU_TYPE[kind]) {
    case 1: {
      let text: string;
      if (typeof raw === "string") text = raw;
      else if (Array.isArray(raw)) {
        text = "";
        for (const segment of raw as unknown[]) {
          if (!plainObject(segment) || typeof segment.text !== "string") return BAD;
          text += segment.text;
        }
      } else return BAD;
      return text === "" ? null : text;
    }
    case 3:
      return typeof raw === "string" ? (raw === "" ? null : raw) : BAD;
    default:
      return typeof raw === "number" && Number.isFinite(raw) ? raw : BAD;
  }
}

function hasValue(raw: unknown): boolean {
  return !(
    raw === undefined ||
    raw === null ||
    raw === "" ||
    (Array.isArray(raw) && raw.length === 0)
  );
}

type RowClass = "synthetic" | "skill" | "empty" | "other";
function classify(row: FeishuRow): RowClass {
  const ref = readCell("text", row.fields.source_ref);
  if (typeof ref === "string" && ref.startsWith("synthetic/")) return "synthetic";
  if (typeof ref === "string" && ref.startsWith("mortise/")) return "skill";
  if (!Object.values(row.fields).some(hasValue)) return "empty";
  return "other";
}

function sameAsCsv(table: TableSpec, row: FeishuRow, csv: CsvRow): boolean {
  return table.columns.every(
    (column) => readCell(column.kind, row.fields[column.name]) === csv.values[column.name],
  );
}

interface Repair {
  remove: string[];
  add: CsvRow[];
}

/** What to delete and add so the demo rows equal the CSV and no empty row is left. */
function repairOf(table: TableSpec, rows: readonly FeishuRow[], csv: readonly CsvRow[]): Repair {
  const byRef = new Map<string, FeishuRow[]>();
  const remove: string[] = [];
  for (const row of rows) {
    const kind = classify(row);
    if (kind === "empty") remove.push(row.id);
    if (kind !== "synthetic") continue;
    const ref = readCell("text", row.fields.source_ref) as string;
    byRef.set(ref, [...(byRef.get(ref) ?? []), row]);
  }
  const wanted = new Map(csv.map((row) => [row.ref, row]));
  const add: CsvRow[] = [];
  for (const [ref, group] of byRef) {
    const expected = wanted.get(ref);
    const keep = expected
      ? group
          .filter((row) => sameAsCsv(table, row, expected))
          .map((row) => row.id)
          .sort()[0]
      : undefined;
    for (const row of group) if (row.id !== keep) remove.push(row.id);
  }
  for (const row of csv) {
    const group = byRef.get(row.ref) ?? [];
    if (!group.some((item) => sameAsCsv(table, item, row))) add.push(row);
  }
  return { remove, add };
}

// ---------------------------------------------------------------------------------------------
// Output

interface TableOut {
  table_id: string | null;
  created: boolean;
  rows: Record<RowClass, number>;
  added: number;
  deleted: number;
  problem?: string;
  refs?: string[];
}
interface Output {
  command: Command;
  dry_run: boolean;
  requests: number;
  tables: Record<string, TableOut>;
  result: Result;
}

const zeroRows = (): Record<RowClass, number> => ({ synthetic: 0, skill: 0, empty: 0, other: 0 });
function countRows(rows: readonly FeishuRow[]): Record<RowClass, number> {
  const counts = zeroRows();
  for (const row of rows) counts[classify(row)]++;
  return counts;
}

// ---------------------------------------------------------------------------------------------
// Commands

interface Run {
  io: FeishuLoadIo;
  args: Args;
  client: Client;
  appId: string;
  secret: string;
  output: Output;
}

interface Snapshot {
  ids: Map<string, string>;
  rows: Map<string, FeishuRow[]>;
}

/** Steps 1 and 2 of load: read everything, then refuse a table whose columns do not fit. */
async function readAndCheck(run: Run): Promise<Snapshot> {
  const { io, client, args, output } = run;
  const all = await listTables(io, client, args.appToken);
  const ids = new Map<string, string>();
  const rows = new Map<string, FeishuRow[]>();
  let mismatch = false;
  for (const table of TABLES) {
    const id = all.get(table.name);
    if (id === undefined) continue;
    ids.set(table.name, id);
    output.tables[table.name]!.table_id = id;
    const fields = await listFields(io, client, args.appToken, table.name, id);
    const problem = schemaProblem(table, fields);
    if (problem) {
      output.tables[table.name]!.problem = problem;
      mismatch = true;
    }
    const read = await readRows(io, client, args.appToken, table.name, id);
    rows.set(table.name, read);
    output.tables[table.name]!.rows = countRows(read);
    io.stderr(`读了 ${table.name}：${read.length} 行\n`);
  }
  if (mismatch) throw new Stop(EXIT.schema_mismatch, "表格里有表的列和清单对不上，一行没写");
  return { ids, rows };
}

function schemaProblem(table: TableSpec, fields: readonly FeishuField[]): string | undefined {
  for (const column of table.columns) {
    const field = fields.find((item) => item.name === column.name);
    if (!field) return "missing_column";
    if (field.type !== FEISHU_TYPE[column.kind]) return "wrong_type";
    if (column.options && !column.options.every((option) => field.options.includes(option)))
      return "missing_option";
  }
  return undefined;
}

function fieldDefinition(column: Column): Record<string, unknown> {
  const property =
    column.kind === "int"
      ? { formatter: "0" }
      : column.kind === "decimal"
        ? { formatter: "0.0000" }
        : column.kind === "date"
          ? { date_formatter: "yyyy/MM/dd", auto_fill: false }
          : column.kind === "moment"
            ? { date_formatter: "yyyy-MM-dd HH:mm", auto_fill: false }
            : column.kind === "select"
              ? { options: column.options!.map((name) => ({ name })) }
              : undefined;
  return {
    field_name: column.name,
    type: FEISHU_TYPE[column.kind],
    ...(property ? { property } : {}),
    description: { disable_sync: true, text: column.label },
  };
}

function recordOf(table: TableSpec, row: CsvRow): Record<string, unknown> {
  const fields: Record<string, unknown> = {};
  for (const column of table.columns) {
    const value = row.values[column.name];
    if (value !== null && value !== undefined) fields[column.name] = value;
  }
  return { fields };
}

async function deleteRows(run: Run, table: string, tableId: string, ids: readonly string[]) {
  let deleted = 0;
  for (let at = 0; at < ids.length; at += BATCH) {
    const data = await call(
      run.io,
      run.client,
      `删 ${table} 的行`,
      "POST",
      `${API}${run.args.appToken}/tables/${tableId}/records/batch_delete`,
      { records: ids.slice(at, at + BATCH) },
    );
    const records = Array.isArray(data.records) ? data.records : [];
    deleted += records.filter((record) => plainObject(record) && record.deleted === true).length;
  }
  return deleted;
}

async function load(run: Run, data: Data): Promise<void> {
  const { io, client, args, output } = run;
  const snapshot = await readAndCheck(run);
  // Step 3: every missing table first, in the order of the list.
  for (const table of TABLES) {
    if (snapshot.ids.has(table.name)) continue;
    const out = output.tables[table.name]!;
    out.created = true;
    if (args.dryRun) continue;
    const created = await call(
      io,
      client,
      `建 ${table.name}`,
      "POST",
      `${API}${args.appToken}/tables`,
      { table: { name: table.name, fields: table.columns.map(fieldDefinition) } },
    );
    if (typeof created.table_id !== "string" || !TABLE_ID.test(created.table_id))
      throw failed(`建 ${table.name}：飞书返回的数据表编号格式不对`);
    snapshot.ids.set(table.name, created.table_id);
    out.table_id = created.table_id;
    io.stderr(`建了 ${table.name}\n`);
    // A new table may come with empty rows.
    snapshot.rows.set(
      table.name,
      await readRows(io, client, args.appToken, table.name, created.table_id),
    );
  }
  // Step 4: table by table, deletes before adds.
  for (const table of TABLES) {
    const out = output.tables[table.name]!;
    const id = snapshot.ids.get(table.name);
    const rows = snapshot.rows.get(table.name) ?? [];
    const repair = repairOf(table, rows, data.get(table.name)!);
    if (args.dryRun || id === undefined) {
      out.deleted = repair.remove.length;
      out.added = repair.add.length;
      continue;
    }
    out.deleted = await deleteRows(run, table.name, id, repair.remove);
    for (let at = 0; at < repair.add.length; at += BATCH) {
      const batch = repair.add.slice(at, at + BATCH);
      await call(
        io,
        client,
        `往 ${table.name} 新增`,
        "POST",
        `${API}${args.appToken}/tables/${id}/records/batch_create`,
        { records: batch.map((row) => recordOf(table, row)) },
      );
      out.added += batch.length;
    }
    if (repair.remove.length + repair.add.length > 0)
      io.stderr(`修了 ${table.name}：删 ${out.deleted}，加 ${out.added}\n`);
  }
  if (args.dryRun) return;
  await check(run, data, snapshot.ids, false);
}

/** Reads the nine tables back through the Feishu connector and compares them with the CSV. */
async function check(
  run: Run,
  data: Data,
  ids: ReadonlyMap<string, string>,
  countRowsHere: boolean,
): Promise<void> {
  const { client, args, output } = run;
  const present = TABLES.filter((table) => ids.has(table.name));
  const connector =
    present.length === 0
      ? undefined
      : createFeishuConnector({
          settings: {
            appId: run.appId,
            tenantId: TENANT,
            tables: present.map((table) => ({
              name: table.name,
              appToken: args.appToken,
              tableId: ids.get(table.name),
              fields: table.columns.map((column) => ({
                name: column.name,
                column: column.name,
                type: CONNECTOR_TYPE[column.kind],
                ...(column.options ? { options: [...column.options] } : {}),
              })),
            })),
          },
          env: { FEISHU_APP_SECRET: run.secret },
          fetch: client.fetch,
        });
  const tx = new Proxy(
    {},
    {
      get() {
        throw new Error("tx_not_available");
      },
    },
  ) as Parameters<NonNullable<typeof connector>["execute"]>[2];
  let mismatch = false;
  for (const table of TABLES) {
    const out = output.tables[table.name]!;
    if (!connector || !ids.has(table.name)) {
      out.problem = "missing_table";
      mismatch = true;
      continue;
    }
    let read: unknown;
    try {
      read = (
        await connector.execute(
          {
            tool: `feishu_${table.name}_search`,
            args: { limit: 500 },
            traceId: "factory-demo-load",
          },
          { tenantId: TENANT, userId: "factory-demo-load", role: "loader", via: "script" },
          tx,
        )
      ).data;
    } catch (error) {
      if (client.exceeded) throw new Stop(EXIT.budget_exceeded, `请求数到了上限 ${MAX_REQUESTS}`);
      const reason = /^feishu_[a-z_]+/.exec(error instanceof Error ? error.message : "");
      out.problem = reason ? reason[0] : "feishu_failed";
      mismatch = true;
      continue;
    }
    if (client.exceeded) throw new Stop(EXIT.budget_exceeded, `请求数到了上限 ${MAX_REQUESTS}`);
    const verdict = compare(table, Array.isArray(read) ? read : [], data.get(table.name)!);
    if (countRowsHere) out.rows = verdict.rows;
    if (verdict.problem) {
      out.problem = verdict.problem;
      if (verdict.refs.length > 0) out.refs = verdict.refs;
      mismatch = true;
    }
  }
  if (mismatch) throw new Stop(EXIT.mismatch, "飞书里的表和 CSV 不一致");
}

/** The value the connector gives for a CSV value. */
function connectorValue(column: Column, value: Value): Value {
  if (value === null) return null;
  return column.kind === "date" || column.kind === "moment"
    ? new Date(value as number).toISOString()
    : value;
}

function compare(table: TableSpec, read: readonly unknown[], csv: readonly CsvRow[]) {
  const rows = zeroRows();
  const byRef = new Map<string, Record<string, unknown>[]>();
  let strays = 0;
  for (const item of read) {
    const row = plainObject(item) ? item : {};
    const ref = row.source_ref;
    if (typeof ref === "string" && ref.startsWith("synthetic/")) {
      rows.synthetic++;
      byRef.set(ref, [...(byRef.get(ref) ?? []), row]);
    } else if (typeof ref === "string" && ref.startsWith("mortise/")) rows.skill++;
    else if (table.columns.every((column) => row[column.name] === null || row[column.name] === ""))
      rows.empty++;
    else rows.other++;
  }
  const wanted = new Set(csv.map((row) => row.ref));
  for (const ref of byRef.keys()) if (!wanted.has(ref)) strays++;
  const differ: string[] = [];
  for (const expected of csv) {
    const group = byRef.get(expected.ref) ?? [];
    const same =
      group.length === 1 &&
      table.columns.every((column) => {
        const got = group[0]![column.name];
        return (got === "" ? null : got) === connectorValue(column, expected.values[column.name]!);
      });
    if (!same) differ.push(expected.ref);
  }
  const problem =
    rows.other > 0
      ? "other_rows"
      : rows.empty > 0
        ? "blank_rows"
        : differ.length > 0 || strays > 0
          ? "rows_differ"
          : undefined;
  return { rows, problem, refs: differ.slice(0, 20) };
}

async function verify(run: Run, data: Data): Promise<void> {
  const ids = await listTables(run.io, run.client, run.args.appToken);
  const known = new Map<string, string>();
  for (const table of TABLES) {
    const id = ids.get(table.name);
    if (id === undefined) continue;
    known.set(table.name, id);
    run.output.tables[table.name]!.table_id = id;
  }
  await check(run, data, known, true);
}

async function clean(run: Run): Promise<void> {
  const { args, output } = run;
  const snapshot = await readAndCheck(run);
  const target: RowClass[] = args.rows === "skill" ? ["skill"] : ["synthetic", "empty"];
  for (const table of TABLES) {
    const id = snapshot.ids.get(table.name);
    if (id === undefined) continue;
    const doomed = snapshot.rows
      .get(table.name)!
      .filter((row) => target.includes(classify(row)))
      .map((row) => row.id);
    output.tables[table.name]!.deleted = args.dryRun
      ? doomed.length
      : await deleteRows(run, table.name, id, doomed);
  }
}

interface Template {
  value: Record<string, unknown>;
  tables: Record<string, unknown>[];
}

/** Checks the template before any request is sent. */
function readTemplate(args: Args): Template {
  const template = resolve(args.template!);
  const out = resolve(args.out!);
  if (out === template || existsSync(out)) throw usage("--out 已存在或就是 --template");
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(template, "utf8"));
  } catch {
    throw usage("--template 读不到或不是 JSON");
  }
  const systems = plainObject(value) && Array.isArray(value.systems) ? value.systems : [];
  const entry = systems.find((item) => plainObject(item) && item.connector === "feishu");
  const settings = plainObject(entry) && plainObject(entry.settings) ? entry.settings : undefined;
  if (!settings || !Array.isArray(settings.tables) || !settings.tables.every(plainObject))
    throw usage("--template 里没有 connector 为 feishu、带 settings.tables 的一条");
  for (const table of settings.tables as Record<string, unknown>[])
    if (!TABLES.some((item) => item.name === table.name))
      throw new Stop(EXIT.schema_mismatch, "模板里有清单外的表");
  return { value: value as Record<string, unknown>, tables: settings.tables };
}

async function config(run: Run, template: Template): Promise<void> {
  const ids = await listTables(run.io, run.client, run.args.appToken);
  const entry = (template.value.systems as Record<string, unknown>[]).find(
    (item) => plainObject(item) && item.connector === "feishu",
  )!;
  const settings = entry.settings as Record<string, unknown>;
  for (const table of template.tables) {
    const id = ids.get(table.name as string);
    if (id === undefined) {
      run.output.tables[table.name as string]!.problem = "missing_table";
      throw new Stop(EXIT.schema_mismatch, "飞书里缺模板里的表");
    }
    run.output.tables[table.name as string]!.table_id = id;
    table.appToken = run.args.appToken;
    table.tableId = id;
  }
  settings.appId = run.appId;
  writeFileSync(resolve(run.args.out!), `${JSON.stringify(template.value, null, 2)}\n`, {
    flag: "wx",
  });
  run.io.stderr("写好了本机配置\n");
}

/** Returns the exit code. Never calls process.exit and reads nothing but argv, io and its files. */
export async function runFeishuLoad(argv: readonly string[], io: FeishuLoadIo): Promise<number> {
  let args: Args;
  let data: Data | undefined;
  let template: Template | undefined;
  try {
    args = parseArgs(argv);
    if (args.command === "load" || args.command === "verify")
      data = readData(
        args.data === undefined ? join(REPOSITORY, "demo-data/factory") : resolve(args.data),
      );
  } catch (error) {
    io.stderr(`${error instanceof Stop ? error.message : "用法错误"}\n`);
    return 2;
  }
  const appId = io.env.FEISHU_APP_ID;
  const secret = io.env.FEISHU_APP_SECRET;
  if (!appId || !APP_ID.test(appId) || !secret) {
    io.stderr("要设 FEISHU_APP_ID（cli_ 开头）和 FEISHU_APP_SECRET\n");
    return 10;
  }
  if (args.command === "config")
    try {
      template = readTemplate(args);
    } catch (error) {
      const stop = error as Stop;
      io.stderr(`${stop.message}\n`);
      return stop.exit;
    }

  const client = createClient(io);
  const output: Output = {
    command: args.command,
    dry_run: args.dryRun,
    requests: 0,
    tables: Object.fromEntries(
      TABLES.map((table) => [
        table.name,
        { table_id: null, created: false, rows: zeroRows(), added: 0, deleted: 0 },
      ]),
    ),
    result: "ok",
  };
  const run: Run = { io, args, client, appId, secret, output };
  let exit = 0;
  try {
    await requestToken(io, client, appId, secret);
    if (args.command === "load") await load(run, data!);
    else if (args.command === "verify") await verify(run, data!);
    else if (args.command === "clean") await clean(run);
    else await config(run, template!);
  } catch (error) {
    if (!(error instanceof Stop)) throw error;
    io.stderr(`${error.message}\n`);
    exit = error.exit;
    output.result =
      (Object.keys(EXIT) as Result[]).find((key) => EXIT[key] === exit) ?? "feishu_failed";
  }
  output.requests = client.requests;
  io.stdout(`${JSON.stringify(output)}\n`);
  return exit;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  void runFeishuLoad(process.argv.slice(2), {
    env: {
      FEISHU_APP_ID: process.env.FEISHU_APP_ID,
      FEISHU_APP_SECRET: process.env.FEISHU_APP_SECRET,
    },
    stdout: (text) => process.stdout.write(text),
    stderr: (text) => process.stderr.write(text),
  }).then((code) => {
    process.exitCode = code;
  });
