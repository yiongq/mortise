/**
 * An in-memory Feishu Bitable app, passed to runFeishuLoad as `fetch`. It answers the token
 * request and the six business requests of factory-demo-feishu-load (spec「接口」第 6 节), and
 * records every request. Anything else is answered 404 and kept in `unexpected`.
 *
 * Behaviours of the real Feishu it copies (evidence.md, probes P1 to P3, 2026-12-06):
 * - A table created with `fields` has exactly those columns, in the order given, the first one
 *   primary, select options in the order given, descriptions read back as strings; no default
 *   column. It has no rows unless `blankRowsOnCreate` says otherwise (P1: 0).
 * - Search returns text cells as `[{ text, type: "text" }]`, numbers and dates as numbers, select
 *   cells as strings; an empty cell has no key in `fields` (P2). With `field_names` only those
 *   columns come back. Paging is by `page_size` (at most 500) and `page_token`.
 * - batch_create checks every value against its column's type; one bad value fails the whole
 *   batch with 1254061 and writes nothing (P2). A select value not among the options adds it.
 * - batch_delete skips ids that do not exist without an error; the answer lists only the rows it
 *   deleted, each with `deleted: true` (P3).
 * - Creating a table whose name is taken fails with 1254013 (E1).
 * - A request without the token it handed out fails with 99991663; every failure carries a `msg`
 *   (here a marker text that must never be printed).
 */

export const TOKEN_URL = "https://accounts.feishu.cn/oauth/v3/token";
export const APP_TOKEN = "FakeAppToken0001";
export const APP_ID = "cli_fakeloadapp01";
export const SECRET = "SENTINEL-load-secret-5b7d";
export const TOKEN = "t-SENTINEL-load-token-3a9c";
export const MSG = "SENTINEL-load-msg-8f1e";
const API = `https://open.feishu.cn/open-apis/bitable/v1/apps/`;

export type Kind =
  | "token"
  | "list_tables"
  | "create_table"
  | "list_fields"
  | "search"
  | "batch_create"
  | "batch_delete"
  | "unknown";
export const WRITES: readonly Kind[] = ["create_table", "batch_create", "batch_delete"];

export interface FakeRequest {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string;
  redirect: unknown;
  kind: Kind;
  /** The table the request names, if any. */
  tableId?: string;
}
export interface FakeField {
  field_id: string;
  field_name: string;
  type: number;
  property: Record<string, unknown> | null;
  description: string;
  is_primary: boolean;
}
export interface FakeRecord {
  record_id: string;
  /** As written: text and select as strings, numbers and dates as numbers. */
  fields: Record<string, unknown>;
}
export interface FakeTable {
  table_id: string;
  name: string;
  fields: FakeField[];
  records: FakeRecord[];
}

/**
 * What a fault does with a request: answer it in place of the fake; time out ("timeout"); do the
 * work and then time out ("apply-then-timeout"); redirect to `to`. Undefined lets it through.
 */
export type FaultResult =
  | Response
  | "timeout"
  | "apply-then-timeout"
  | { redirect: string }
  | undefined;
export type Fault = (request: FakeRequest, at: { index: number; write: number }) => FaultResult;

export function failure(code: number, status = 200): Response {
  return new Response(JSON.stringify({ code, msg: MSG }), {
    status,
    headers: { "content-type": "application/json" },
  });
}
function ok(data: unknown): Response {
  // Successful answers carry the marker too: no `msg` may be printed, whatever the outcome.
  return new Response(JSON.stringify({ code: 0, msg: MSG, data }), {
    headers: { "content-type": "application/json" },
  });
}
const timeout = (): DOMException =>
  new DOMException("The operation was aborted due to timeout", "TimeoutError");

/** Ids that look like Feishu's and whose order is not the order they were made in. */
function idMaker(prefix: string, length: number) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  let state = prefix === "rec" ? 0x2545f491 : prefix === "tbl" ? 0x1b873593 : 0x7feb352d;
  return (): string => {
    let id = prefix;
    for (let at = 0; at < length; at++) {
      state = (Math.imul(state, 1103515245) + 12345) >>> 0;
      id += alphabet[(state >>> 16) % alphabet.length];
    }
    return id;
  };
}

function readValue(field: FakeField, value: unknown): unknown {
  return field.type === 1 && typeof value === "string" ? [{ text: value, type: "text" }] : value;
}

export function createFakeBitable(options: { blankRowsOnCreate?: number } = {}) {
  const tables: FakeTable[] = [];
  const requests: FakeRequest[] = [];
  const unexpected: FakeRequest[] = [];
  const redirected: string[] = [];
  const newRecord = idMaker("rec", 14);
  const newTable = idMaker("tbl", 16);
  const newField = idMaker("fld", 10);
  let inFlight = 0;
  let maxInFlight = 0;
  let writes = 0;
  let fault: Fault | undefined;

  const table = (name: string): FakeTable => {
    const found = tables.find((item) => item.name === name);
    if (!found) throw new Error(`no table ${name}`);
    return found;
  };

  function addTable(
    name: string,
    fields: { field_name: string; type: number; property?: Record<string, unknown> | null }[],
  ): FakeTable {
    const created: FakeTable = {
      table_id: newTable(),
      name,
      fields: fields.map((field, at) => ({
        field_id: newField(),
        field_name: field.field_name,
        type: field.type,
        property: field.property ?? null,
        description: "",
        is_primary: at === 0,
      })),
      records: [],
    };
    tables.push(created);
    return created;
  }

  function addRow(name: string, fields: Record<string, unknown>): FakeRecord {
    const record = { record_id: newRecord(), fields: { ...fields } };
    table(name).records.push(record);
    return record;
  }

  function route(url: string, method: string): { kind: Kind; tableId?: string } {
    if (url === TOKEN_URL) return { kind: method === "POST" ? "token" : "unknown" };
    if (!url.startsWith(API)) return { kind: "unknown" };
    const parsed = new URL(url);
    const parts = parsed.pathname.split("/").slice(5);
    // parts: [appToken, "tables", tableId?, "fields" | "records", "search" | ...]
    if (parts[1] !== "tables") return { kind: "unknown" };
    if (parts.length === 2)
      return {
        kind: method === "GET" ? "list_tables" : method === "POST" ? "create_table" : "unknown",
      };
    const tableId = parts[2];
    const rest = parts.slice(3).join("/");
    const kind: Kind =
      method === "GET" && rest === "fields"
        ? "list_fields"
        : method === "POST" && rest === "records/search"
          ? "search"
          : method === "POST" && rest === "records/batch_create"
            ? "batch_create"
            : method === "POST" && rest === "records/batch_delete"
              ? "batch_delete"
              : "unknown";
    return { kind, tableId };
  }

  function page<T>(
    items: T[],
    url: URL,
    max: number,
  ): { items: T[]; has_more: boolean; page_token?: string } {
    const size = Math.min(Number(url.searchParams.get("page_size") ?? 20) || 20, max);
    const token = url.searchParams.get("page_token");
    const start = token === null ? 0 : Number(token.slice(1));
    const slice = items.slice(start, start + size);
    const more = start + size < items.length;
    return { items: slice, has_more: more, ...(more ? { page_token: `p${start + size}` } : {}) };
  }

  function answer(request: FakeRequest): Response {
    if (request.kind === "token") {
      const form = new URLSearchParams(request.body);
      if (form.get("client_id") !== APP_ID || form.get("client_secret") !== SECRET)
        return failure(10003);
      return new Response(
        JSON.stringify({ code: 0, access_token: TOKEN, expires_in: 7200, token_type: "Bearer" }),
      );
    }
    if (request.kind === "unknown") return failure(404, 404);
    if (request.headers.authorization !== `Bearer ${TOKEN}`) return failure(99991663);
    const url = new URL(request.url);
    if (url.pathname.split("/")[5] !== APP_TOKEN) return failure(91402);
    const body: Record<string, unknown> = request.body === "" ? {} : JSON.parse(request.body);
    if (request.kind === "list_tables")
      return ok(
        page(
          tables.map((item) => ({ table_id: item.table_id, name: item.name, revision: 1 })),
          url,
          100,
        ),
      );
    if (request.kind === "create_table") {
      const spec = body.table as { name: string; fields: Record<string, unknown>[] };
      if (tables.some((item) => item.name === spec.name)) return failure(1254013);
      const created = addTable(
        spec.name,
        spec.fields.map((field) => ({
          field_name: field.field_name as string,
          type: field.type as number,
          property: (field.property as Record<string, unknown>) ?? null,
        })),
      );
      spec.fields.forEach((field, at) => {
        const description = field.description as { text?: string } | undefined;
        created.fields[at]!.description = description?.text ?? "";
      });
      for (let at = 0; at < (options.blankRowsOnCreate ?? 0); at++) addRow(spec.name, {});
      return ok({
        table_id: created.table_id,
        default_view_id: "vewFake0001",
        field_id_list: created.fields.map((field) => field.field_id),
      });
    }
    const target = tables.find((item) => item.table_id === request.tableId);
    if (!target) return failure(1254004);
    if (request.kind === "list_fields")
      return ok(
        page(
          target.fields.map((field) => ({ ...field, ui_type: "Text" })),
          url,
          100,
        ),
      );
    if (request.kind === "search") {
      const names = Array.isArray(body.field_names) ? (body.field_names as string[]) : undefined;
      const items = target.records.map((record) => ({
        record_id: record.record_id,
        fields: Object.fromEntries(
          Object.entries(record.fields).flatMap(([name, value]) => {
            const field = target.fields.find((item) => item.field_name === name);
            if (!field || (names && !names.includes(name))) return [];
            return [[name, readValue(field, value)]];
          }),
        ),
      }));
      const result = page(items, url, 500);
      return ok({ ...result, total: items.length });
    }
    if (request.kind === "batch_create") {
      const records = body.records as { fields: Record<string, unknown> }[];
      if (records.length > 1000) return failure(1254104);
      for (const record of records)
        for (const [name, value] of Object.entries(record.fields)) {
          const field = target.fields.find((item) => item.field_name === name);
          if (!field) return failure(1254045);
          const fits =
            field.type === 1 || field.type === 3
              ? typeof value === "string"
              : typeof value === "number";
          if (!fits) return failure(1254061);
        }
      const created = records.map((record) => {
        for (const [name, value] of Object.entries(record.fields)) {
          const field = target.fields.find((item) => item.field_name === name)!;
          if (field.type === 3) {
            const property = (field.property ??= {});
            const known = (property.options ??= []) as { name: string }[];
            if (!known.some((option) => option.name === value))
              known.push({ name: value as string });
          }
        }
        const made = { record_id: newRecord(), fields: { ...record.fields } };
        target.records.push(made);
        return made;
      });
      return ok({ records: created });
    }
    // batch_delete
    const ids = body.records as string[];
    if (ids.length > 500) return failure(1254104);
    const deleted = ids.flatMap((id) => {
      const at = target.records.findIndex((record) => record.record_id === id);
      if (at < 0) return [];
      target.records.splice(at, 1);
      return [{ record_id: id, deleted: true }];
    });
    return ok({ records: deleted });
  }

  const fetch = async (input: unknown, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const request: FakeRequest = {
      url,
      method,
      headers: Object.fromEntries(new Headers(init?.headers).entries()),
      body: typeof init?.body === "string" ? init.body : "",
      redirect: init?.redirect,
      ...route(url, method),
    };
    requests.push(request);
    if (request.kind === "unknown") unexpected.push(request);
    inFlight++;
    maxInFlight = Math.max(maxInFlight, inFlight);
    try {
      // A turn of the event loop, so a second request sent before this one ends would overlap.
      await new Promise((resolve) => setImmediate(resolve));
      const isWrite = WRITES.includes(request.kind);
      const at = { index: requests.length - 1, write: isWrite ? writes : -1 };
      if (isWrite) writes++;
      const decided = fault?.(request, at);
      if (decided instanceof Response) return decided;
      if (decided === "timeout") throw timeout();
      if (decided && typeof decided === "object") {
        // Like Node's fetch: with redirect "error" a redirect fails; otherwise it is followed.
        if (init?.redirect === "error") throw new TypeError("fetch failed");
        redirected.push(decided.redirect);
        return failure(0);
      }
      const response = answer(request);
      if (decided === "apply-then-timeout") throw timeout();
      return response;
    } finally {
      inFlight--;
    }
  };

  return {
    fetch: fetch as unknown as typeof globalThis.fetch,
    tables,
    requests,
    unexpected,
    redirected,
    table,
    addTable,
    addRow,
    removeTable(name: string): void {
      tables.splice(tables.indexOf(table(name)), 1);
    },
    maxInFlight: (): number => maxInFlight,
    writes: (): FakeRequest[] => requests.filter((request) => WRITES.includes(request.kind)),
    setFault(next: Fault | undefined): void {
      fault = next;
    },
  };
}
export type FakeBitable = ReturnType<typeof createFakeBitable>;
