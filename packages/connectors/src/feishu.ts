import { z, type ZodType } from "zod";
import type { Connector, DeliveryOutcome, ToolSpec } from "../../core/src/types.js";

/** One thing wrong in the settings. It has no room for free text, so no value can leak. */
export interface FeishuSettingsProblem {
  /** Keys and indexes below the settings; empty when the settings themselves are the problem. */
  path: readonly (string | number)[];
  reason: "unknown_key" | "invalid_shape";
  /** Only with unknown_key: the key that is not known. */
  key?: string;
}

type FieldType = "text" | "number" | "select" | "date";
interface Field {
  name: string;
  column: string;
  type: FieldType;
  options?: string[];
  required?: boolean;
  filterable?: boolean;
}
interface Table {
  name: string;
  appToken: string;
  tableId: string;
  fields: Field[];
  writable?: boolean;
}
interface Settings {
  appId: string;
  tenantId: string;
  tables: Table[];
}

type Path = readonly (string | number)[];

const FIELD_TYPES: readonly string[] = ["text", "number", "select", "date"];
const MAX_TEXT = 10_000;

function plainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown, min: number, max: number): value is string {
  return typeof value === "string" && value.length >= min && value.length <= max;
}

function matches(value: unknown, pattern: RegExp): value is string {
  return typeof value === "string" && pattern.test(value);
}

function optionalBoolean(value: unknown): boolean {
  return value === undefined || typeof value === "boolean";
}

/**
 * Every problem in the settings at once. Never throws, whatever JSON value it gets, and never
 * puts a value from the settings in what it returns: only where, one of two reasons, a key name.
 */
export function checkFeishuSettings(settings: unknown): FeishuSettingsProblem[] {
  const problems: FeishuSettingsProblem[] = [];
  const invalid = (path: Path): void => void problems.push({ path, reason: "invalid_shape" });
  const unknownKeys = (value: Record<string, unknown>, known: string[], path: Path): void => {
    for (const key of Object.keys(value))
      if (!known.includes(key)) problems.push({ path, reason: "unknown_key", key });
  };
  /** `seen` holds the values met so far: a second one is a problem at the later place. */
  const unique = (value: unknown, ok: boolean, seen: Set<string>, path: Path): void => {
    if (!ok || typeof value !== "string" || seen.has(value)) invalid(path);
    if (typeof value === "string") seen.add(value);
  };

  const field = (value: unknown, path: Path, names: Set<string>, columns: Set<string>): void => {
    if (!plainObject(value)) return invalid(path);
    unknownKeys(value, ["name", "column", "type", "options", "required", "filterable"], path);
    unique(
      value.name,
      matches(value.name, /^[a-z][a-z0-9_]{0,31}$/) && value.name !== "record_id",
      names,
      [...path, "name"],
    );
    unique(value.column, text(value.column, 1, 100), columns, [...path, "column"]);
    if (typeof value.type !== "string" || !FIELD_TYPES.includes(value.type))
      invalid([...path, "type"]);
    else if (value.type === "select") {
      const options = value.options;
      const ok =
        Array.isArray(options) &&
        options.length >= 1 &&
        options.length <= 100 &&
        options.every((option) => text(option, 1, 100)) &&
        new Set(options).size === options.length;
      if (!ok) invalid([...path, "options"]);
    } else if (value.options !== undefined) invalid([...path, "options"]);
    if (!optionalBoolean(value.required)) invalid([...path, "required"]);
    if (!optionalBoolean(value.filterable)) invalid([...path, "filterable"]);
  };

  const table = (value: unknown, path: Path, names: Set<string>): void => {
    if (!plainObject(value)) return invalid(path);
    unknownKeys(value, ["name", "appToken", "tableId", "fields", "writable"], path);
    unique(value.name, matches(value.name, /^[a-z][a-z0-9_]{0,23}$/), names, [...path, "name"]);
    if (!matches(value.appToken, /^[A-Za-z0-9]{8,64}$/)) invalid([...path, "appToken"]);
    if (!matches(value.tableId, /^tbl[A-Za-z0-9]{8,32}$/)) invalid([...path, "tableId"]);
    const fields = value.fields;
    if (!Array.isArray(fields) || fields.length < 1 || fields.length > 64)
      invalid([...path, "fields"]);
    else {
      const fieldNames = new Set<string>();
      const columns = new Set<string>();
      fields.forEach((item, index) => field(item, [...path, "fields", index], fieldNames, columns));
    }
    if (!optionalBoolean(value.writable)) invalid([...path, "writable"]);
  };

  if (!plainObject(settings)) return [{ path: [], reason: "invalid_shape" }];
  unknownKeys(settings, ["appId", "tenantId", "tables"], []);
  if (!matches(settings.appId, /^cli_[a-z0-9]{8,32}$/)) invalid(["appId"]);
  if (!text(settings.tenantId, 1, 128)) invalid(["tenantId"]);
  const tables = settings.tables;
  if (!Array.isArray(tables) || tables.length < 1 || tables.length > 32) invalid(["tables"]);
  else {
    const names = new Set<string>();
    tables.forEach((item, index) => table(item, ["tables", index], names));
  }
  return problems;
}

const TYPE_NAMES: Record<FieldType, string> = {
  text: "文本",
  number: "数字",
  select: "单选",
  date: "日期",
};

function describeFields(table: Table): string {
  return table.fields
    .map((field) => {
      const options = field.options ? `，选项：${field.options.join("、")}` : "";
      return `${field.name}（${TYPE_NAMES[field.type]}${options}）`;
    })
    .join("；");
}

/** Only shapes the server's tool-schema compiler knows; the rest is checked in `execute`. */
function searchTool(table: Table): ToolSpec {
  const filterable = table.fields.filter((field) => field.filterable).map((field) => field.name);
  const shape: Record<string, ZodType> = {
    limit: z.number().int().min(1).max(500).optional(),
  };
  // An enum of nothing is not a shape the server accepts, so a table with no column to filter
  // on gets no `where` at all.
  if (filterable.length > 0) {
    const value = z.string().min(1).max(MAX_TEXT).optional();
    const day = z.string().min(10).max(10).optional();
    shape.where = z
      .array(
        z.strictObject({
          field: z.enum(filterable as [string, ...string[]]),
          equals: value,
          on: day,
          from: day,
          before: day,
        }),
      )
      .max(8)
      .optional();
  }
  const conditions =
    filterable.length > 0
      ? `能当查询条件的列：${filterable.join("、")}。文本、数字、单选列用 equals（数字写成字符串）；日期列用 on，或 from（含当天）、before（不含当天），格式 YYYY-MM-DD。`
      : "这张表没有能当查询条件的列。";
  return {
    name: `feishu_${table.name}_search`,
    description: `查询飞书多维表格里的「${table.name}」表。列：${describeFields(table)}。${conditions}最多返回 500 行，超过会报错，请加条件。`,
    input: z.strictObject(shape),
    output: z.unknown(),
    effect: "read",
  };
}

function createTool(table: Table): ToolSpec {
  const shape: Record<string, ZodType> = {};
  for (const field of table.fields) {
    const value: ZodType =
      field.type === "number"
        ? z.number()
        : field.type === "select"
          ? z.enum(field.options as [string, ...string[]])
          : field.type === "date"
            ? z.string().min(24).max(24)
            : z.string().min(1).max(MAX_TEXT);
    shape[field.name] = field.required ? value : value.optional();
  }
  const required = table.fields.filter((field) => field.required).map((field) => field.name);
  return {
    name: `feishu_${table.name}_create`,
    description: `往飞书多维表格里的「${table.name}」表加一条记录，需人工审批。列：${describeFields(table)}。${
      required.length > 0 ? `必填：${required.join("、")}。` : ""
    }日期写成 YYYY-MM-DDTHH:mm:ss.sssZ 的 UTC 时刻；不写的列留空，至少写一列。`,
    input: z.strictObject(shape),
    output: z.unknown(),
    effect: "write",
  };
}

const TOKEN_URL = "https://accounts.feishu.cn/oauth/v3/token";
const API = "https://open.feishu.cn/open-apis/bitable/v1/apps/";
const READ_LIMIT_MS = 10_000;
const TOKEN_LIMIT_MS = 5_000;
/** A token this close to its end is replaced before the next use. */
const TOKEN_MARGIN_MS = 5 * 60_000;
const WRITE_LIMIT_MS = 15_000;
/** Feishu's own guard against a second row was only measured to hold this long. */
const OUTCOME_LIMIT_MS = 3_600_000;
export const MAX_TIMER_MS = 2_147_483_647;
const TOKEN_INVALID = 99991663;
/** "Same API requests are submitted repeatedly": the row of an earlier attempt is there. */
const DUPLICATE = 1254608;

export type Reason =
  | "feishu_wrong_tenant"
  | "feishu_invalid_input"
  | "feishu_too_many_rows"
  | "feishu_bad_value"
  | "feishu_auth_failed"
  | "feishu_busy"
  | "feishu_unreachable"
  | "feishu_quota_exceeded"
  | "feishu_forbidden"
  | "feishu_rejected"
  | "feishu_unknown_operation"
  | "feishu_unknown_table"
  | "feishu_outcome_unknown";

const RETRYABLE: readonly Reason[] = ["feishu_busy", "feishu_unreachable", "feishu_auth_failed"];

/** The result of a delivery that did not get through. Nothing Feishu wrote goes in. */
export function undelivered(reason: Reason, code?: number, logId?: string): DeliveryOutcome {
  return {
    kind: RETRYABLE.includes(reason) ? "retryable" : "rejected",
    message: reason,
    response: {
      reason,
      ...(code === undefined ? {} : { code }),
      ...(logId === undefined ? {} : { log_id: logId }),
    },
  };
}

/**
 * The only error this connector throws on purpose. Its text is a reason word and, at most, a
 * Feishu error code: nothing Feishu wrote, no secret, no token. It has no own enumerable
 * property and no cause, so nothing else rides along when it is logged.
 */
export class FeishuError extends Error {
  readonly #reason: Reason;
  readonly #code: number | undefined;
  constructor(reason: Reason, code?: number) {
    super(code === undefined ? reason : `${reason} ${code}`);
    this.#reason = reason;
    this.#code = code;
  }
  get reason(): Reason {
    return this.#reason;
  }
  get code(): number | undefined {
    return this.#code;
  }
}

/** What is taken from an answer: the status, the `code` and `data` of a JSON body, a trace id. */
export interface Reply {
  status: number;
  code: number | undefined;
  data: unknown;
  logId: string | undefined;
}

const BUSY_CODES: readonly number[] = [99991400, 1254290, 1254291, 1254607, 1255040];
const FORBIDDEN_CODES: readonly number[] = [TOKEN_INVALID, 99991672, 1254302, 1254304];

/** Undefined when the answer is a success. The `code` decides whenever there is one. */
export function failureOf(reply: Reply): Reason | undefined {
  const { code, status } = reply;
  if (code === 0) return undefined;
  if (code === undefined)
    return status === 429 || (status >= 500 && status <= 599) ? "feishu_busy" : "feishu_rejected";
  if (BUSY_CODES.includes(code)) return "feishu_busy";
  if (code === 99991403) return "feishu_quota_exceeded";
  if (FORBIDDEN_CODES.includes(code)) return "feishu_forbidden";
  return "feishu_rejected";
}

/** Ends with `feishu_unreachable` as soon as `signal` aborts, whatever `promise` does. */
export function until<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const abort = (): void => reject(new FeishuError("feishu_unreachable"));
    if (signal.aborted) abort();
    else signal.addEventListener("abort", abort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

/** The moment of noon UTC on a YYYY-MM-DD day, or undefined when it is not a real day. */
function noonOf(day: string): number | undefined {
  const parts = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!parts) return undefined;
  const [year, month, date] = [Number(parts[1]), Number(parts[2]), Number(parts[3])];
  const moment = new Date(Date.UTC(year, month - 1, date, 12));
  return moment.getUTCFullYear() === year &&
    moment.getUTCMonth() === month - 1 &&
    moment.getUTCDate() === date
    ? moment.getTime()
    : undefined;
}

interface Search {
  limit: number;
  filter: Record<string, unknown> | undefined;
}

/** Checks the arguments of a search and turns them into Feishu's filter. */
function parseSearch(table: Table, args: unknown): Search {
  const bad = (): never => {
    throw new FeishuError("feishu_invalid_input");
  };
  if (!plainObject(args)) return bad();
  for (const key of Object.keys(args)) if (key !== "where" && key !== "limit") bad();
  // `null` is not "left out": only a missing key gets the default.
  const limit = args.limit === undefined ? 100 : args.limit;
  if (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1 || limit > 500)
    return bad();
  const where = args.where === undefined ? [] : args.where;
  if (!Array.isArray(where) || where.length > 8) return bad();
  const conditions: unknown[] = [];
  const children: unknown[] = [];
  for (const condition of where as unknown[]) {
    if (!plainObject(condition)) return bad();
    const keys = Object.keys(condition);
    for (const key of keys) {
      if (!["field", "equals", "on", "from", "before"].includes(key)) bad();
      if (typeof condition[key] !== "string") bad();
    }
    const field = table.fields.find((item) => item.filterable && item.name === condition.field);
    if (!field) return bad();
    const has = (key: string): boolean => Object.hasOwn(condition, key);
    const date = (key: string): [string, string] => {
      const moment = noonOf(condition[key] as string);
      return moment === undefined ? bad() : ["ExactDate", String(moment)];
    };
    const entry = (operator: string, value: string[]): Record<string, unknown> => ({
      field_name: field.column,
      operator,
      value,
    });
    if (field.type === "date") {
      if (has("equals") || keys.length < 2 || (has("on") && keys.length !== 2)) return bad();
      if (has("on")) conditions.push(entry("is", date("on")));
      if (has("before")) conditions.push(entry("isLess", date("before")));
      // Feishu's isGreater is strictly after midnight of that day, so the day itself is added.
      if (has("from"))
        children.push({
          conjunction: "or",
          conditions: [entry("is", date("from")), entry("isGreater", date("from"))],
        });
      continue;
    }
    if (keys.length !== 2 || !has("equals")) return bad();
    const equals = condition.equals as string;
    if (equals.length < 1 || equals.length > MAX_TEXT) return bad();
    if (field.type === "number" && !/^-?\d{1,20}(\.\d{1,20})?$/.test(equals)) return bad();
    if (field.type === "select" && !field.options?.includes(equals)) return bad();
    conditions.push(entry("is", [equals]));
  }
  const filter =
    where.length === 0
      ? undefined
      : { conjunction: "and", conditions, ...(children.length > 0 ? { children } : {}) };
  return { limit, filter };
}

const MOMENT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

/** The moment a YYYY-MM-DDTHH:mm:ss.sssZ text names, or undefined when there is no such one. */
function momentOf(value: string): number | undefined {
  if (!MOMENT.test(value)) return undefined;
  const moment = new Date(value);
  return !Number.isNaN(moment.getTime()) && moment.toISOString() === value
    ? moment.getTime()
    : undefined;
}

/**
 * Checks the columns of a new record against the settings and gives them back, in the order they
 * came. Used for the arguments of a create and again for what the outbox hands to `deliver`.
 */
function parseRecord(table: Table, value: unknown): Record<string, unknown> {
  const bad = (): never => {
    throw new FeishuError("feishu_invalid_input");
  };
  if (!plainObject(value)) return bad();
  const keys = Object.keys(value);
  if (keys.length === 0) return bad();
  for (const key of keys) {
    const field = table.fields.find((item) => item.name === key);
    if (!field) return bad();
    const given = value[key];
    const ok =
      field.type === "text"
        ? text(given, 1, MAX_TEXT)
        : field.type === "number"
          ? typeof given === "number" && Number.isFinite(given)
          : field.type === "select"
            ? typeof given === "string" && field.options?.includes(given) === true
            : typeof given === "string" && momentOf(given) !== undefined;
    if (!ok) return bad();
  }
  for (const field of table.fields)
    if (field.required && !Object.hasOwn(value, field.name)) return bad();
  return value;
}

/** The row a create writes: every configured column, null where nothing was given. */
function newRow(table: Table, given: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    table.fields.map((field) => [
      field.name,
      Object.hasOwn(given, field.name) ? given[field.name] : null,
    ]),
  );
}

/** One cell as Feishu sends it, turned into the value of the configured type. */
function cell(field: Field, value: unknown): unknown {
  const bad = (): never => {
    throw new FeishuError("feishu_bad_value");
  };
  if (value === undefined || value === null) return null;
  switch (field.type) {
    case "text": {
      if (!Array.isArray(value)) return bad();
      let joined = "";
      for (const segment of value as unknown[]) {
        if (!plainObject(segment) || typeof segment.text !== "string") return bad();
        joined += segment.text;
      }
      return joined;
    }
    case "number":
      return typeof value === "number" && Number.isFinite(value) ? value : bad();
    case "select":
      return typeof value === "string" ? value : bad();
    case "date": {
      if (typeof value !== "number") return bad();
      const moment = new Date(value);
      return Number.isNaN(moment.getTime()) ? bad() : moment.toISOString();
    }
  }
}

/**
 * The app token and one business request, shared by everything that talks to Feishu as the app.
 * The token is fetched when first needed, cached, and replaced once Feishu says it is not valid.
 */
export function createFeishuTransport(options: {
  appId: string;
  secret: string | undefined;
  fetch?: typeof fetch;
  now?: () => number;
}): { call(url: string, body: string, signal: AbortSignal): Promise<Reply> } {
  const secret = options.secret;
  const now = options.now ?? Date.now;
  const settings = { appId: options.appId };
  // Every request carries `redirect: "error"`: fetch would follow a redirect and send the body,
  // the secret included, to wherever it points.
  const post = (url: string, init: RequestInit): Promise<Response> =>
    (options.fetch ?? fetch)(url, { ...init, method: "POST", redirect: "error" });

  let cached: { token: string; expiresAt: number } | undefined;
  let pending: Promise<string> | undefined;

  async function requestToken(): Promise<string> {
    if (!secret) throw new FeishuError("feishu_auth_failed");
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TOKEN_LIMIT_MS);
    try {
      const response = await post(TOKEN_URL, {
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "client_credentials",
          client_id: settings.appId,
          client_secret: secret,
        }).toString(),
        signal: controller.signal,
      });
      const body: unknown = JSON.parse(await response.text());
      if (
        plainObject(body) &&
        body.code === 0 &&
        typeof body.access_token === "string" &&
        body.access_token !== "" &&
        typeof body.expires_in === "number" &&
        Number.isFinite(body.expires_in) &&
        body.expires_in > 0
      ) {
        cached = { token: body.access_token, expiresAt: now() + body.expires_in * 1000 };
        return cached.token;
      }
    } catch {
      // What fetch or the parser says may quote the request or the answer, so it is dropped.
    } finally {
      clearTimeout(timer);
    }
    throw new FeishuError("feishu_auth_failed");
  }

  /** At most one request for a token is on its way; every caller that needs one waits for it. */
  function token(signal: AbortSignal): Promise<string> {
    if (cached && cached.expiresAt - now() >= TOKEN_MARGIN_MS) return Promise.resolve(cached.token);
    pending ??= requestToken().finally(() => {
      pending = undefined;
    });
    return until(pending, signal);
  }

  async function send(url: string, body: string, bearer: string, signal: AbortSignal) {
    let response: Response;
    let text: string;
    try {
      response = await until(
        post(url, {
          headers: {
            authorization: `Bearer ${bearer}`,
            "content-type": "application/json; charset=utf-8",
          },
          body,
          signal,
        }),
        signal,
      );
      text = await until(response.text(), signal);
    } catch {
      throw new FeishuError("feishu_unreachable");
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = undefined;
    }
    const reply: Reply = {
      status: response.status,
      // Anything but a plain whole number is treated as no code at all, so the text of an error
      // can only ever end in digits.
      code:
        plainObject(parsed) &&
        typeof parsed.code === "number" &&
        Number.isSafeInteger(parsed.code) &&
        parsed.code >= 0
          ? parsed.code
          : undefined,
      data: plainObject(parsed) ? parsed.data : undefined,
      logId: response.headers.get("x-tt-logid") ?? undefined,
    };
    return reply;
  }

  /** One business request. Told the token is not valid, it gets a new one and sends once more. */
  async function call(url: string, body: string, signal: AbortSignal): Promise<Reply> {
    let bearer = await token(signal);
    let reply = await send(url, body, bearer, signal);
    if (reply.code === TOKEN_INVALID) {
      // Another request may have replaced the token already; then that one is kept.
      if (cached?.token === bearer) cached = undefined;
      bearer = await token(signal);
      reply = await send(url, body, bearer, signal);
    }
    return reply;
  }

  return { call };
}

/**
 * A connector for Feishu Bitable tables. Sends nothing while it is built, and does not need the
 * secret in `env` until a call needs a token.
 */
export function createFeishuConnector(options: {
  /** Must have passed checkFeishuSettings. */
  settings: unknown;
  /** Only FEISHU_APP_SECRET is read. */
  env: NodeJS.ProcessEnv;
  /** Defaults to the global one; tests pass a fake Feishu. */
  fetch?: typeof fetch;
  /** Milliseconds; defaults to Date.now. */
  now?: () => number;
}): Connector {
  if (checkFeishuSettings(options.settings).length > 0) throw new Error("feishu_invalid_settings");
  const settings = options.settings as Settings;
  const now = options.now ?? Date.now;
  const { call } = createFeishuTransport({
    appId: settings.appId,
    secret: options.env.FEISHU_APP_SECRET,
    ...(options.fetch ? { fetch: options.fetch } : {}),
    now,
  });

  const tools: ToolSpec[] = [];
  const searches = new Map<string, Table>();
  /** Tables a record may be added to, under the name of their tool. */
  const creates = new Map<string, Table>();
  for (const table of settings.tables) {
    const search = searchTool(table);
    tools.push(search);
    searches.set(search.name, table);
    if (table.writable) {
      const create = createTool(table);
      tools.push(create);
      creates.set(create.name, table);
    }
  }

  async function search(table: Table, args: unknown): Promise<{ data: unknown }> {
    const { limit, filter } = parseSearch(table, args);
    const url = `${API}${table.appToken}/tables/${table.tableId}/records/search?page_size=${limit}`;
    const body = JSON.stringify({
      field_names: table.fields.map((field) => field.column),
      ...(filter ? { filter } : {}),
    });
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), READ_LIMIT_MS);
    let reply: Reply;
    try {
      reply = await call(url, body, controller.signal);
    } finally {
      clearTimeout(timer);
    }
    const failed = failureOf(reply);
    if (failed) throw new FeishuError(failed, reply.code);
    const data = plainObject(reply.data) ? reply.data : {};
    const items = data.items ?? [];
    if (!Array.isArray(items)) throw new FeishuError("feishu_bad_value");
    if (data.has_more === true || items.length > limit)
      throw new FeishuError("feishu_too_many_rows");
    const rows = (items as unknown[]).map((item) => {
      if (!plainObject(item) || typeof item.record_id !== "string")
        throw new FeishuError("feishu_bad_value");
      const fields = plainObject(item.fields) ? item.fields : {};
      const row: Record<string, unknown> = { record_id: item.record_id };
      for (const field of table.fields)
        row[field.name] = cell(
          field,
          Object.hasOwn(fields, field.column) ? fields[field.column] : undefined,
        );
      return row;
    });
    return { data: rows };
  }

  /** The last write of each Bitable app, as a promise that ends when that write is over. */
  const tails = new Map<string, Promise<void>>();

  /**
   * Runs `work` once every earlier write to the same Bitable app is over: Feishu does not take
   * two writes to one app at a time. A caller whose `signal` aborts while waiting leaves the
   * line without running `work`; the ones behind it still wait for the ones before it.
   */
  async function inTurn<T>(key: string, signal: AbortSignal, work: () => Promise<T>): Promise<T> {
    const before = tails.get(key) ?? Promise.resolve();
    let done!: () => void;
    const mine = new Promise<void>((resolve) => {
      done = resolve;
    });
    const tail = before.then(() => mine);
    tails.set(key, tail);
    void tail.then(() => {
      if (tails.get(key) === tail) tails.delete(key);
    });
    try {
      await until(before, signal);
      return await work();
    } finally {
      done();
    }
  }

  async function deliver(
    message: Parameters<NonNullable<Connector["deliver"]>>[0],
    limits: { deadline: Date; signal: AbortSignal },
  ): Promise<DeliveryOutcome> {
    if (message.tenantId !== settings.tenantId) return undelivered("feishu_wrong_tenant");
    if (message.operation !== "bitable.create") return undelivered("feishu_unknown_operation");
    const payload = message.payload;
    const table =
      plainObject(payload) && typeof payload.table === "string"
        ? creates.get(`feishu_${payload.table}_create`)
        : undefined;
    if (!table || !plainObject(payload)) return undelivered("feishu_unknown_table");
    const enqueuedAt = payload.enqueued_at;
    if (
      Object.keys(payload).some((key) => !["table", "fields", "enqueued_at"].includes(key)) ||
      typeof enqueuedAt !== "number" ||
      !Number.isFinite(enqueuedAt)
    )
      return undelivered("feishu_invalid_input");
    let given: Record<string, unknown>;
    try {
      given = parseRecord(table, payload.fields);
    } catch (error) {
      if (error instanceof FeishuError) return undelivered(error.reason);
      throw error;
    }
    if (now() - enqueuedAt > OUTCOME_LIMIT_MS) return undelivered("feishu_outcome_unknown");

    // In the order of the settings, not of the payload: the same message read back from the
    // database has its keys in another order, and Feishu wants the same bytes on a retry.
    const record = Object.fromEntries(
      table.fields
        .filter((field) => Object.hasOwn(given, field.name))
        .map((field) => {
          const value = given[field.name];
          return [field.column, field.type === "date" ? momentOf(value as string) : value];
        }),
    );
    const url = `${API}${table.appToken}/tables/${table.tableId}/records?client_token=${encodeURIComponent(message.idempotencyKey)}`;
    const body = JSON.stringify({ fields: record });

    const controller = new AbortController();
    const stop = (): void => controller.abort();
    if (limits.signal.aborted) stop();
    else limits.signal.addEventListener("abort", stop, { once: true });
    const untilDeadline = Math.min(
      Math.max(limits.deadline.getTime() - Date.now(), 0),
      MAX_TIMER_MS,
    );
    const deadline = setTimeout(stop, untilDeadline);
    try {
      const reply = await inTurn(table.appToken, controller.signal, async () => {
        // Counted from the moment this request has its turn, so waiting in line costs nothing.
        const limit = setTimeout(stop, WRITE_LIMIT_MS);
        try {
          return await call(url, body, controller.signal);
        } finally {
          clearTimeout(limit);
        }
      });
      const logId = reply.logId === undefined ? {} : { log_id: reply.logId };
      if (reply.code === DUPLICATE)
        return { kind: "delivered", response: { duplicate: true, ...logId } };
      const failed = failureOf(reply);
      if (failed) return undelivered(failed, reply.code, reply.logId);
      const created = plainObject(reply.data) ? reply.data.record : undefined;
      const recordId = plainObject(created) ? created.record_id : undefined;
      return {
        kind: "delivered",
        response: { ...(typeof recordId === "string" ? { record_id: recordId } : {}), ...logId },
      };
    } catch (error) {
      if (error instanceof FeishuError) return undelivered(error.reason);
      throw error;
    } finally {
      clearTimeout(deadline);
      limits.signal.removeEventListener("abort", stop);
    }
  }

  return {
    system: "feishu",
    tools: () => tools,
    async execute(toolCall, principal, tx) {
      const read = searches.get(toolCall.tool);
      const write = creates.get(toolCall.tool);
      if (!read && !write) throw new Error("feishu_unknown_tool");
      if (principal.tenantId !== settings.tenantId) throw new FeishuError("feishu_wrong_tenant");
      if (read) return search(read, toolCall.args);
      const table = write!;
      const given = parseRecord(table, toolCall.args);
      // Nothing is sent to Feishu here: the outbox delivers it once the write is approved.
      await tx.enqueue({
        system: "feishu",
        operation: "bitable.create",
        payload: { table: table.name, fields: { ...given }, enqueued_at: now() },
      });
      return { data: newRow(table, given) };
    },
    /**
     * For a create, the row it will write, so the core checks the row rules before approval.
     * Anything `execute` would refuse gives undefined, and `execute` refuses it as before.
     */
    async preimage(toolCall, principal) {
      const table = creates.get(toolCall.tool);
      if (!table || principal.tenantId !== settings.tenantId) return undefined;
      try {
        return newRow(table, parseRecord(table, toolCall.args));
      } catch (error) {
        if (error instanceof FeishuError) return undefined;
        throw error;
      }
    },
    deliver,
  };
}
