import {
  createServer,
  type IncomingMessage,
  type Server as HttpServer,
  type ServerResponse,
} from "node:http";
import { getRequestListener } from "@hono/node-server";
import {
  createMcpHandler,
  INVALID_PARAMS,
  ProtocolError,
  Server,
  type CallToolResult,
  type Tool,
} from "@modelcontextprotocol/server";
import type {
  ApprovalDesk,
  createGovernance,
  Connector,
  Governance,
  Principal,
  ToolResult,
  ToolSpec,
} from "@mortise/core";
import { IdempotencyConflictError } from "@mortise/core";
import type { Pool } from "pg";
import { discovery, DISCOVERY, REGISTER, registerOAuthClient } from "./oauth-registration.js";
import { Hono, type Context } from "hono";
import { createOAuthGrants } from "./oauth-grants.js";
import { authenticatePlatform, authenticateRequest, bearerToken } from "./principal.js";
import { IdentityFailure } from "./token.js";
import {
  APPROVAL_STATUS_TOOL_NAME,
  normalizeHost,
  normalizeOrigin,
  type LoadedRequestConfig,
} from "./config.js";
import {
  authenticateMcp,
  ChallengedFailure,
  PRM_PATH,
  PRM_ROOT_PATH,
  protectedResource,
} from "./mcp-auth.js";
import { CALLBACK_UNUSABLE, type CallbackAnswer } from "./feishu-approval.js";
import { createToolTexts, type SystemLabels } from "./tool-labels.js";
import { compileToolInput } from "./tool-schema.js";
import { MCP_TOOL_RESULT_SCHEMA, safeToolResult, toMcpToolResult } from "./tool-results.js";
import { buildOpenApi, type OpenApiDialect } from "./openapi.js";
import { freshTraceId, logRequest, type RequestLog } from "./safe-log.js";
import { createTelemetry, type Telemetry } from "./telemetry.js";
import { oidcOrganizations } from "./web-oidc.js";

import {
  createWebRoutes,
  webResponseBoundary,
  webRoute,
  webErrorResponse,
  WEB_HEADERS,
  type WebFeatures,
  type WebRouteDependencies,
} from "./web-routes.js";

const MAX_HEADERS = 16 * 1024;
const MAX_ACTOR_TOKEN = 8 * 1024;
const MAX_BODY = 1024 * 1024;
export const FEISHU_CALLBACK_PATH = "/feishu/approval/callback";
/** Read no more than this of a Feishu callback, before anything is decrypted. */
const FEISHU_CALLBACK_BYTES = 64 * 1024;
const ERROR_TEXT = "Request failed";

const IDEMPOTENCY_KEY = /^[\x21-\x2b\x2d-\x7e]+$/;
const KEY_ARGUMENT = "idempotency_key";
const KEY_ARGUMENT_SCHEMA = {
  type: "string",
  minLength: 1,
  maxLength: 128,
  pattern: "^[\\x21-\\x2b\\x2d-\\x7e]+$",
};
const KEY_ARGUMENT_NOTE =
  "idempotency_key（可选）：防重值，24 小时内有效。同一次请求重试时填同一个值；要再提交一条新的请求时换一个新值，比如新的 UUID。";
const STATUS_TOOL = {
  name: APPROVAL_STATUS_TOOL_NAME,
  description:
    "查一张审批单的状态。只读，不会执行任何写入。写工具返回 pending 时给的 approvalId 填在这里。状态是 approved 且 consumed 为 false 时，由提交这条请求的人本人（不是审批人）用原来的参数和原来的 idempotency_key 再调一次那个写工具，才会执行；再调时如果得到 idempotency_conflict，换一个新的 idempotency_key 重新提交。状态是 expired 或 denied 时，要重新提交。",
  inputSchema: {
    type: "object",
    properties: { approval_id: { type: "string", minLength: 1, maxLength: 64 } },
    required: ["approval_id"],
    additionalProperties: false,
  },
};

function properties(schema: unknown): Record<string, unknown> {
  const value = (schema as { properties?: unknown }).properties;
  return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

/** The input schema MCP lists for a write tool: the connector's own plus the optional key. */
function withKeyArgument(schema: unknown): Record<string, unknown> {
  return {
    ...(schema as Record<string, unknown>),
    properties: { ...properties(schema), [KEY_ARGUMENT]: KEY_ARGUMENT_SCHEMA },
  };
}

export type RegisteredTool = {
  connector: Connector;
  spec: ToolSpec;
  compiled: ReturnType<typeof compileToolInput>;
};
export function compileToolRegistry(connectors: readonly Connector[]): Map<string, RegisteredTool> {
  const registry = new Map<string, RegisteredTool>();
  for (const connector of connectors) {
    for (const spec of connector.tools()) {
      if (!/^[a-z0-9_]{1,64}$/.test(spec.name) || registry.has(spec.name))
        throw new Error("Invalid tool registry.");
      registry.set(spec.name, { connector, spec, compiled: compileToolInput(spec.input) });
    }
  }
  return registry;
}
export interface HttpServiceOptions {
  pool?: Pool;
  oauthMetadata?: (url: string) => Promise<unknown>;
  config: LoadedRequestConfig;
  connectors: readonly Connector[];
  governance: Governance & Partial<Pick<ReturnType<typeof createGovernance>, "approvalMode">>;
  approvals: ApprovalDesk;
  registry?: ReadonlyMap<string, RegisteredTool>;
  ready?: () => Promise<boolean>;
  telemetry?: Telemetry;
  web?: WebRouteDependencies;
  /** What the pages call the tools; nothing outside the pages reads it. */
  labels?: SystemLabels;
  /** The clock mortise_approval_status reads to tell an approval that ran out. */
  now?: () => Date;
  /** Given only when `feishuApproval` is configured; otherwise the callback route does not exist. */
  feishuCallback?: (body: Uint8Array) => Promise<CallbackAnswer>;
}

type HttpVariables = {
  integrationId?: string;
  resultKind?: RequestLog["resultKind"];
  traceId?: string;
  body?: { bytes: Uint8Array; parsed?: unknown };
  callbackReason?: string;
};
export type HttpEnv = { Variables: HttpVariables; Bindings: { incoming?: IncomingMessage } };
type AppContext = Context<HttpEnv>;

function errorBody(code: string, status: number, traceId: string): Response {
  return Response.json({ code, message: ERROR_TEXT, traceId }, { status });
}

function method(value: string | undefined): RequestLog["method"] {
  return value === "GET" || value === "POST" || value === "DELETE" ? value : "UNKNOWN";
}

function webFeatures({ config, web }: HttpServiceOptions): WebFeatures {
  return {
    oidc: oidcOrganizations(config).length > 0,
    consent: !!config.oauth?.authorizationServer,
    interactive: !!web?.interactiveDemo,
  };
}

function route(value: string | undefined, oauth: boolean, features: WebFeatures): string {
  if (!value) return "unmatched";
  const path = value.split("?", 1)[0];
  if (path === "/mcp" || path === "/health/live" || path === "/health/ready") return path;
  if (oauth && (path === PRM_PATH || path === PRM_ROOT_PATH)) return path;
  if (path === "/api/openapi-3.1.json" || path === "/api/openapi-3.0.json") return path;
  if (/^\/api\/v1\/tools\/[^/]+$/.test(path)) return "/api/v1/tools/{tool}";
  if (/^\/api\/v1\/approvals\/[^/]+$/.test(path)) return "/api/v1/approvals/{id}";
  if (path === FEISHU_CALLBACK_PATH) return path;
  if (features.consent && (path === DISCOVERY || path === REGISTER || path === "/oauth/token"))
    return path;
  return webRoute(path, features) ?? "unmatched";
}

function rawHeaderCount(req: IncomingMessage, name: string): number {
  let count = 0;
  for (let i = 0; i < req.rawHeaders.length; i += 2)
    if (req.rawHeaders[i].toLowerCase() === name) count++;
  return count;
}

function safeNodeResponse(
  res: ServerResponse,
  status: number,
  traceId: string,
  code?: string,
): void {
  if (res.headersSent) {
    res.destroy();
    return;
  }
  const body = JSON.stringify({
    code:
      code ??
      (status === 413
        ? "payload_too_large"
        : status === 500
          ? "internal_error"
          : "request_rejected"),
    message: ERROR_TEXT,
    traceId,
  });
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body),
    "x-trace-id": traceId,
    ...(status === 401 ? { "www-authenticate": "Bearer" } : {}),
  });
  res.end(body);
}

function rawBoundary(req: IncomingMessage, config: LoadedRequestConfig): number | undefined {
  for (const name of ["authorization", "x-actor-token", "host", "origin"])
    if (rawHeaderCount(req, name) > 1)
      return name === "authorization" || name === "x-actor-token" ? 401 : 403;
  if (rawHeaderCount(req, "host") !== 1 || typeof req.headers.host !== "string") return 403;
  try {
    if (!config.allowedHosts.includes(normalizeHost(req.headers.host))) return 403;
    const origin = req.headers.origin;
    if (
      origin !== undefined &&
      (typeof origin !== "string" || !config.allowedOrigins.includes(normalizeOrigin(origin)))
    )
      return 403;
  } catch {
    return 403;
  }
  const actor = req.headers["x-actor-token"];
  if (typeof actor === "string" && Buffer.byteLength(actor) > MAX_ACTOR_TOKEN) return 401;
  if (Array.isArray(actor)) return 401;
  return undefined;
}

/** The Node adapter omits GET/HEAD bodies from Fetch Request; count their raw bytes here. */
function readGetHeadBody(req: IncomingMessage): Promise<boolean> {
  return new Promise((resolve, reject) => {
    let size = 0;
    function cleanup() {
      req.off("data", onData);
      req.off("end", onEnd);
      req.off("error", onError);
    }
    function onData(chunk: Buffer) {
      size += chunk.byteLength;
      if (size > MAX_BODY) {
        cleanup();
        req.pause();
        resolve(false);
      }
    }
    function onEnd() {
      cleanup();
      resolve(true);
    }
    function onError(error: Error) {
      cleanup();
      reject(error);
    }
    req.on("data", onData);
    req.once("end", onEnd);
    req.once("error", onError);
  });
}

async function limitedBody(
  request: Request,
  limit = MAX_BODY,
): Promise<{ bytes: Uint8Array; parsed?: unknown } | null> {
  if (!request.body) return { bytes: new Uint8Array() };
  const reader = request.body.getReader();
  let size = 0;
  const pieces: Uint8Array[] = [];
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    pieces.push(value);
  }
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const piece of pieces) {
    bytes.set(piece, at);
    at += piece.byteLength;
  }
  try {
    return { bytes, parsed: JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) };
  } catch {
    return { bytes };
  }
}

function metaTraceparent(body: unknown): unknown {
  if (body === null || typeof body !== "object" || Array.isArray(body)) return undefined;
  const params = (body as Record<string, unknown>).params;
  if (params === null || typeof params !== "object" || Array.isArray(params)) return undefined;
  const meta = (params as Record<string, unknown>)._meta;
  if (meta === null || typeof meta !== "object" || Array.isArray(meta)) return undefined;
  return (meta as Record<string, unknown>).traceparent;
}

function jsonError(code: string, status: number, traceId: string, challenge?: string): Response {
  const response = errorBody(code, status, traceId);
  response.headers.set("x-trace-id", traceId);
  if (challenge !== undefined) response.headers.set("www-authenticate", challenge);
  else if (status === 401) response.headers.set("www-authenticate", "Bearer");
  return response;
}

function sanitizeProtocolPayload(value: unknown): unknown {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return value;
  const record = value as Record<string, unknown>;
  if (!Object.hasOwn(record, "error")) return value;
  const error = record.error;
  if (error === null || typeof error !== "object" || Array.isArray(error)) return value;
  const code = (error as Record<string, unknown>).code;
  return {
    jsonrpc: "2.0",
    id: record.id ?? null,
    error: { code: typeof code === "number" ? code : -32603, message: "Protocol error" },
  };
}

async function sanitizeProtocolResponse(response: Response): Promise<Response> {
  if (!response.body) return response;
  const text = await response.text();
  const contentType = response.headers.get("content-type") ?? "";
  let safe = text;
  if (contentType.includes("text/event-stream")) {
    safe = text.replace(/^data: (.+)$/gm, (line, json: string) => {
      try {
        return `data: ${JSON.stringify(sanitizeProtocolPayload(JSON.parse(json)))}`;
      } catch {
        return line;
      }
    });
  } else if (contentType.includes("application/json")) {
    try {
      safe = JSON.stringify(sanitizeProtocolPayload(JSON.parse(text)));
    } catch {
      safe = JSON.stringify({
        jsonrpc: "2.0",
        id: null,
        error: { code: -32603, message: "Protocol error" },
      });
    }
  } else if (response.status >= 400) {
    safe = ERROR_TEXT;
  }
  const headers = new Headers(response.headers);
  headers.delete("content-length");
  return new Response(safe, { status: response.status, statusText: response.statusText, headers });
}

function apiJson(value: unknown, status: number, traceId: string): Response {
  const response = Response.json(value, { status });
  response.headers.set("x-trace-id", traceId);
  return response;
}

/** Fetch application; Node serving additionally enforces raw-header and wire-size limits. */
export function createHttpApp(options: HttpServiceOptions) {
  const { config, connectors, governance, approvals } = options;
  const telemetry = options.telemetry ?? createTelemetry();
  const registry = options.registry ?? compileToolRegistry(connectors);
  for (const integration of config.integrations)
    if (integration.tools.some((name) => !registry.has(name)))
      throw new Error("Invalid tool registry.");
  if (config.oauth?.tools.some((name) => !registry.has(name)))
    throw new Error("Invalid tool registry.");
  for (const [name, item] of registry)
    if (
      name === STATUS_TOOL.name ||
      (item.spec.effect === "write" &&
        Object.hasOwn(properties(item.compiled.jsonSchema), KEY_ARGUMENT))
    )
      throw new Error(`reserved_name ${name}`);
  // Built and checked once, before any port opens; requests never shape it.
  const resource = config.oauth ? protectedResource(config.oauth) : undefined;
  const authServer = config.oauth?.authorizationServer;
  if (
    authServer &&
    (!options.pool ||
      !config.web ||
      authServer.readTools.some((name) => registry.get(name)?.spec.effect !== "read"))
  )
    throw new Error("Invalid authorization server configuration.");
  const features = webFeatures(options);
  const routeOf = (path: string | undefined) => route(path, resource !== undefined, features);
  // Build both dialects at startup so an unsupported conversion cannot fail only on GET.
  const documents = new Map<string, ReturnType<typeof buildOpenApi>>();
  for (const integration of config.integrations)
    for (const dialect of ["3.1", "3.0"] as const)
      documents.set(
        `${integration.id}:${dialect}`,
        buildOpenApi(dialect, registry, integration, config.approvalBaseUrl),
      );

  const app = new Hono<HttpEnv>();
  app.onError((_error, c) => {
    let traceId = c.get("traceId");
    if (!traceId) {
      const span = telemetry.startRequest(routeOf(c.req.path), c.req.header("traceparent"));
      traceId = span.spanContext().traceId;
      c.set("traceId", traceId);
      span.setAttribute("http.status_code", 500);
      span.end();
    }
    return jsonError("internal_error", 500, traceId);
  });
  app.use("*", async (c, next) => {
    const started = performance.now();
    try {
      await next();
    } catch {
      c.res = jsonError("internal_error", 500, c.get("traceId") ?? freshTraceId());
    } finally {
      logRequest({
        time: new Date().toISOString(),
        method: method(c.req.method),
        route: routeOf(c.req.path),
        status: c.res.status,
        durationMs: Math.round(performance.now() - started),
        traceId: c.get("traceId") ?? freshTraceId(),
        ...(c.get("integrationId") ? { integrationId: c.get("integrationId") } : {}),
        ...(c.get("resultKind") ? { resultKind: c.get("resultKind") } : {}),
        ...(c.get("callbackReason") ? { reason: c.get("callbackReason") } : {}),
      });
    }
  });

  if (config.web) {
    if (!options.web) throw new Error("Web dependencies unavailable.");
    app.use("*", webResponseBoundary(telemetry, features));
  }

  app.use("*", async (c, next) => {
    function rejectBoundary(status: 401 | 403) {
      const span = telemetry.startRequest(routeOf(c.req.path), c.req.header("traceparent"));
      const traceId = span.spanContext().traceId;
      c.set("traceId", traceId);
      span.setAttribute("http.status_code", status);
      span.end();
      return jsonError(status === 401 ? "authentication_failed" : "access_denied", status, traceId);
    }
    // Fetch callers retain the same Host/Origin/actor-size boundary. Duplicate wire
    // headers and the raw header byte limit are additionally checked by Node.
    try {
      const host = c.req.header("host");
      const origin = c.req.header("origin");
      if (
        !host ||
        !config.allowedHosts.includes(normalizeHost(host)) ||
        (origin !== undefined && !config.allowedOrigins.includes(normalizeOrigin(origin)))
      )
        throw new Error();
    } catch {
      return rejectBoundary(403);
    }
    if (Buffer.byteLength(c.req.header("x-actor-token") ?? "") > MAX_ACTOR_TOKEN)
      return rejectBoundary(401);
    await next();
  });

  app.use("*", async (c, next) => {
    const callback = options.feishuCallback !== undefined && c.req.path === FEISHU_CALLBACK_PATH;
    const body = await limitedBody(
      c.req.raw,
      authServer && (c.req.path === REGISTER || c.req.path === "/oauth/token")
        ? 16384
        : callback
          ? FEISHU_CALLBACK_BYTES
          : config.web && webRoute(c.req.path, features) && c.req.method === "POST"
            ? 32 * 1024
            : MAX_BODY,
    );
    if (!body && callback) {
      c.set("traceId", freshTraceId());
      c.set("callbackReason", "invalid");
      c.res = Response.json({ message: CALLBACK_UNUSABLE, without_prefix: true }, { status: 400 });
      return;
    }
    if (!body) {
      const span = telemetry.startRequest(routeOf(c.req.path), c.req.header("traceparent"));
      const traceId = span.spanContext().traceId;
      c.set("traceId", traceId);
      span.setAttribute("http.status_code", 413);
      span.end();
      c.res = jsonError("payload_too_large", 413, traceId);
      return;
    }
    c.set("body", body);
    if (c.req.method !== "GET" && c.req.method !== "HEAD")
      c.req.raw = new Request(c.req.raw, {
        method: c.req.method,
        body: body.bytes.slice().buffer as ArrayBuffer,
      });
    await next();
  });

  const grants =
    authServer && resource && options.pool
      ? createOAuthGrants(
          options.pool,
          resource.oauth,
          options.web?.now ?? options.now ?? (() => new Date()),
        )
      : undefined;
  if (config.web && options.web) {
    const texts = createToolTexts(options.labels, registry);
    const oauthConsent =
      grants && resource && options.pool
        ? {
            grants,
            pool: options.pool,
            metadata: options.oauthMetadata,
            allowedTools(principal: Principal) {
              return resource.oauth.tools.flatMap((name) => {
                const { connector, spec } = registry.get(name)!;
                if (
                  !governance.allowedTools(connector, principal).some((tool) => tool.name === name)
                )
                  return [];
                const approvalMode =
                  spec.effect === "write"
                    ? governance.approvalMode?.(connector, principal, name)
                    : undefined;
                const label = texts.name(connector.system, name);
                return [{ name, label, effect: spec.effect, approvalMode }];
              });
            },
          }
        : undefined;
    app.route("/", createWebRoutes({ config, approvals, web: options.web, oauthConsent, texts }));
  }

  if (grants && resource && options.pool) {
    app.post("/oauth/token", async (c) => {
      if (
        c.req.header("authorization") !== undefined ||
        !/^application\/x-www-form-urlencoded(?:\s*;|$)/i.test(c.req.header("content-type") ?? "")
      )
        return Response.json(
          { error: "invalid_request" },
          { status: 400, headers: { "cache-control": "no-store" } },
        );
      return grants.exchange(new URLSearchParams(await c.req.text()));
    });
    const pool = options.pool;
    app.all(DISCOVERY, (c) =>
      c.req.method === "GET"
        ? c.json(discovery(resource.oauth.resource))
        : c.body(null, 405, { allow: "GET" }),
    );
    app.post(REGISTER, async (c) => {
      const response = await registerOAuthClient(
        pool,
        c.get("body")!.bytes,
        c.req.header("content-type"),
      );
      response.headers.set("cache-control", "no-store");
      return response;
    });
  }
  if (resource)
    for (const path of [PRM_PATH, PRM_ROOT_PATH])
      app.all(path, (c) => {
        const span = telemetry.startRequest(path, c.req.header("traceparent"));
        const traceId = span.spanContext().traceId;
        c.set("traceId", traceId);
        // No identity and no CORS: desktop clients are not browsers (spec 12 agent 自定).
        let response: Response;
        if (c.req.method === "GET")
          response = new Response(resource.document, {
            status: 200,
            headers: { "content-type": "application/json", "x-trace-id": traceId },
          });
        else {
          // HEAD included: under app.get, Hono would have answered it as a GET.
          response = jsonError("method_not_allowed", 405, traceId);
          response.headers.set("allow", "GET");
        }
        span.setAttribute("http.status_code", response.status);
        span.end();
        return response;
      });

  app.get("/health/live", (c) => {
    const span = telemetry.startRequest("/health/live", c.req.header("traceparent"));
    const traceId = span.spanContext().traceId;
    c.set("traceId", traceId);
    span.setAttribute("http.status_code", 200);
    span.end();
    return apiJson({ status: "ok" }, 200, traceId);
  });
  app.get("/health/ready", async (c) => {
    const span = telemetry.startRequest("/health/ready", c.req.header("traceparent"));
    const traceId = span.spanContext().traceId;
    c.set("traceId", traceId);
    let healthy = false;
    try {
      healthy = (await options.ready?.()) ?? true;
    } catch {
      /* fixed unavailable */
    }
    const status = healthy ? 200 : 503;
    span.setAttribute("http.status_code", status);
    span.end();
    return apiJson({ status: healthy ? "ok" : "unavailable" }, status, traceId);
  });

  async function authorized(c: AppContext, personalAllowed: boolean) {
    if (!authServer || !resource || !grants || c.req.header("x-actor-token") !== undefined) return;
    const token = bearerToken(c.req.header("authorization"));
    if (!token) return;
    const identity = await grants.authenticate(token, personalAllowed);
    if (!identity) return;
    const { clientId, personal, principal } = identity;
    c.set("integrationId", resource.oauth.id);
    return {
      principal: { ...principal, clientId },
      integrationId: resource.oauth.id,
      tools: personal ? authServer.readTools : resource.oauth.tools,
    };
  }

  const authenticate = (c: AppContext) => {
    const auth = authenticateRequest(config, {
      authorization: c.req.header("authorization"),
      actorToken: c.req.header("x-actor-token"),
    });
    c.set("integrationId", auth.integration.id);
    return auth;
  };

  function requestFailure(error: unknown, traceId: string): Response {
    const status = error instanceof IdentityFailure ? error.status : 500;
    return jsonError(
      status === 403
        ? "access_denied"
        : status === 401
          ? "authentication_failed"
          : "internal_error",
      status,
      traceId,
    );
  }

  async function openApi(c: AppContext, dialect: OpenApiDialect): Promise<Response> {
    const span = telemetry.startRequest(routeOf(c.req.path), c.req.header("traceparent"));
    const traceId = span.spanContext().traceId;
    c.set("traceId", traceId);
    let response: Response;
    try {
      const integration = authenticatePlatform(config, c.req.header("authorization"));
      c.set("integrationId", integration.id);
      response = apiJson(documents.get(`${integration.id}:${dialect}`), 200, traceId);
    } catch (error) {
      response = requestFailure(error, traceId);
    }
    response.headers.set("cache-control", "private, no-store");
    response.headers.set("vary", "Authorization");
    span.setAttribute("http.status_code", response.status);
    span.end();
    return response;
  }
  app.get("/api/openapi-3.1.json", (c) => openApi(c, "3.1"));
  app.get("/api/openapi-3.0.json", (c) => openApi(c, "3.0"));

  app.post("/api/v1/tools/:tool", async (c) => {
    const requestSpan = telemetry.startRequest("/api/v1/tools/{tool}", c.req.header("traceparent"));
    const traceId = requestSpan.spanContext().traceId;
    c.set("traceId", traceId);
    let response: Response;
    try {
      const identity = await authorized(c, true);
      const auth = identity
        ? { principal: identity.principal, integration: identity }
        : authenticate(c);
      const name = c.req.param("tool") ?? "";
      const item = registry.get(name);
      if (
        !item ||
        !auth.integration.tools.includes(name) ||
        !governance.allowedTools(item.connector, auth.principal).some((tool) => tool.name === name)
      ) {
        response = jsonError("not_found", 404, traceId);
      } else if (!/^application\/json(?:\s*;|$)/i.test(c.req.header("content-type") ?? "")) {
        response = jsonError("unsupported_media_type", 415, traceId);
      } else {
        const body = c.get("body")!;
        let args: Record<string, unknown>;
        try {
          args = item.compiled.parse(body.parsed);
        } catch {
          response = jsonError("invalid_request", 400, traceId);
          return response;
        }
        let idempotencyKey: string | undefined;
        if (item.spec.effect === "write") {
          if (c.env?.incoming && rawHeaderCount(c.env.incoming, "idempotency-key") > 1) {
            response = jsonError("invalid_request", 400, traceId);
            return response;
          }
          const raw = c.req.header("idempotency-key");
          if (raw !== undefined) {
            const trimmed = raw.replace(/^[\t ]+|[\t ]+$/g, "");
            if (trimmed && (trimmed.length > 128 || !IDEMPOTENCY_KEY.test(trimmed))) {
              response = jsonError("invalid_request", 400, traceId);
              return response;
            }
            if (trimmed) idempotencyKey = trimmed;
          }
        }
        const toolSpan = telemetry.startTool(name, requestSpan);
        toolSpan.setAttribute("tool.name", name);
        try {
          const result = await governance.invoke(item.connector, auth.principal, {
            tool: name,
            args,
            traceId,
            ...(idempotencyKey === undefined ? {} : { idempotencyKey }),
          });
          const safe = safeToolResult(result, traceId);
          c.set("resultKind", safe.kind);
          toolSpan.setAttribute("result.kind", safe.kind);
          response = apiJson(safe, safe.kind === "error" ? 500 : 200, traceId);
        } catch (error) {
          response =
            error instanceof IdempotencyConflictError
              ? jsonError("idempotency_conflict", 409, traceId)
              : apiJson(
                  safeToolResult({ kind: "error", message: "工具执行失败", traceId }, traceId),
                  500,
                  traceId,
                );
          if (!(error instanceof IdempotencyConflictError)) c.set("resultKind", "error");
          toolSpan.setAttribute(
            "result.kind",
            error instanceof IdempotencyConflictError ? "conflict" : "error",
          );
        } finally {
          toolSpan.end();
        }
      }
    } catch (error) {
      response = requestFailure(error, traceId);
    } finally {
      requestSpan.setAttribute("http.status_code", response!.status);
      requestSpan.end();
    }
    return response!;
  });

  app.all("/mcp", async (c) => {
    const httpTrace = c.req.header("traceparent");
    let auth: ReturnType<typeof authenticateMcp>;
    try {
      auth =
        (await authorized(c, false)) ??
        authenticateMcp(config, resource, {
          authorization: c.req.header("authorization"),
          actorToken: c.req.header("x-actor-token"),
        });
      c.set("integrationId", auth.integrationId);
    } catch (error) {
      const span = telemetry.startRequest("/mcp", httpTrace);
      const traceId = span.spanContext().traceId;
      c.set("traceId", traceId);
      const status = error instanceof IdentityFailure ? error.status : 500;
      span.setAttribute("http.status_code", status);
      span.end();
      return jsonError(
        status === 403
          ? "access_denied"
          : status === 401
            ? "authentication_failed"
            : "internal_error",
        status,
        traceId,
        error instanceof ChallengedFailure ? error.challenge : undefined,
      );
    }
    if (c.req.method !== "POST") {
      const span = telemetry.startRequest("/mcp", httpTrace);
      const traceId = span.spanContext().traceId;
      c.set("traceId", traceId);
      span.setAttribute("http.status_code", 405);
      span.end();
      return jsonError("method_not_allowed", 405, traceId);
    }
    const body = c.get("body")!;
    const requestSpan = telemetry.startRequest("/mcp", httpTrace, metaTraceparent(body.parsed));
    const traceId = requestSpan.spanContext().traceId;
    c.set("traceId", traceId);
    const allowed = () => {
      const visible = new Map<string, RegisteredTool>();
      for (const [name, item] of registry)
        if (
          auth.tools.includes(name) &&
          governance.allowedTools(item.connector, auth.principal).some((tool) => tool.name === name)
        )
          visible.set(name, item);
      return visible;
    };
    const handler = createMcpHandler(
      () => {
        const server = new Server(
          { name: "mortise", version: "0.0.0" },
          { capabilities: { tools: {} } },
        );
        server.setRequestHandler("tools/list", async () => ({
          tools: [
            ...[...allowed()].map(([name, item]) => {
              const write = item.spec.effect === "write";
              return {
                name,
                description: write
                  ? `${item.spec.description}\n${KEY_ARGUMENT_NOTE}`
                  : item.spec.description,
                inputSchema: (write
                  ? withKeyArgument(item.compiled.jsonSchema)
                  : item.compiled.jsonSchema) as Tool["inputSchema"],
                outputSchema: MCP_TOOL_RESULT_SCHEMA as Tool["outputSchema"],
              };
            }),
            {
              ...STATUS_TOOL,
              inputSchema: STATUS_TOOL.inputSchema as Tool["inputSchema"],
              outputSchema: MCP_TOOL_RESULT_SCHEMA as Tool["outputSchema"],
            },
          ],
        }));
        server.setRequestHandler("tools/call", async (request) => {
          const name = request.params.name;
          const item = name === STATUS_TOOL.name ? undefined : allowed().get(name);
          if (!item && name !== STATUS_TOOL.name)
            throw new ProtocolError(INVALID_PARAMS, "Tool unavailable");
          const toolSpan = telemetry.startTool(name, requestSpan);
          toolSpan.setAttribute("tool.name", name);
          const finish = (result: ToolResult, code?: "idempotency_conflict") => {
            const mapped = toMcpToolResult(result, traceId, code) as CallToolResult;
            const kind = mapped.isError ? "error" : result.kind;
            c.set("resultKind", kind);
            toolSpan.setAttribute("result.kind", kind);
            return server.projectCallToolResult(mapped, MCP_TOOL_RESULT_SCHEMA);
          };
          const invalid = () => finish({ kind: "error", message: "参数错误", traceId });
          const failed = (code?: "idempotency_conflict") =>
            finish({ kind: "error", message: "工具执行失败", traceId }, code);
          try {
            let input: unknown = request.params.arguments;
            if (!item) {
              const id = (input as { approval_id?: unknown } | undefined)?.approval_id;
              if (
                Object.keys(input ?? {}).some((key) => key !== "approval_id") ||
                typeof id !== "string" ||
                id.length < 1 ||
                id.length > 64
              )
                return invalid();
              try {
                const view = await approvals.getApproval(auth.principal, id);
                if (!view)
                  return finish({ kind: "ok", data: { status: "not_found" }, maskedFields: [] });
                const consumed = view.consumedAt !== undefined;
                const ranOut =
                  view.status === "approved" &&
                  !consumed &&
                  new Date(view.expiresAt).getTime() <= (options.now?.() ?? new Date()).getTime();
                return finish({
                  kind: "ok",
                  data: {
                    status: ranOut ? "expired" : view.status,
                    tool: view.tool,
                    expiresAt: view.expiresAt,
                    ...(view.decidedAt === undefined ? {} : { decidedAt: view.decidedAt }),
                    consumed,
                  },
                  maskedFields: [],
                });
              } catch {
                return failed();
              }
            }
            let idempotencyKey: string | undefined;
            if (
              item.spec.effect === "write" &&
              input !== null &&
              typeof input === "object" &&
              Object.hasOwn(input, KEY_ARGUMENT)
            ) {
              const { [KEY_ARGUMENT]: key, ...rest } = input as Record<string, unknown>;
              if (typeof key !== "string" || key.length > 128 || !IDEMPOTENCY_KEY.test(key))
                return invalid();
              idempotencyKey = key;
              input = rest;
            }
            let args: Record<string, unknown>;
            try {
              args = item.compiled.parse(input);
            } catch {
              return invalid();
            }
            try {
              return finish(
                await governance.invoke(item.connector, auth.principal, {
                  tool: name,
                  args,
                  traceId,
                  ...(idempotencyKey === undefined ? {} : { idempotencyKey }),
                }),
              );
            } catch (error) {
              return failed(
                error instanceof IdempotencyConflictError ? "idempotency_conflict" : undefined,
              );
            }
          } finally {
            toolSpan.end();
          }
        });
        return server;
      },
      { legacy: "stateless", maxRequestBodySize: MAX_BODY, onerror: () => undefined },
    );
    try {
      const rawResponse = await handler.fetch(
        c.req.raw,
        body.parsed === undefined ? undefined : { parsedBody: body.parsed },
      );
      const response = await sanitizeProtocolResponse(rawResponse);
      response.headers.set("x-trace-id", traceId);
      response.headers.set(
        "traceparent",
        `00-${traceId}-${requestSpan.spanContext().spanId}-${requestSpan.spanContext().traceFlags.toString(16).padStart(2, "0")}`,
      );
      requestSpan.setAttribute("http.status_code", response.status);
      return response;
    } catch {
      requestSpan.setAttribute("http.status_code", 500);
      return jsonError("internal_error", 500, traceId);
    } finally {
      requestSpan.end();
      await handler.close().catch(() => undefined);
    }
  });

  // Read only: a decision comes in through a company-login session or the Feishu callback,
  // never through a tool credential (approval-decision-channel).
  async function approval(c: AppContext) {
    const span = telemetry.startRequest("/api/v1/approvals/{id}", c.req.header("traceparent"));
    const traceId = span.spanContext().traceId;
    c.set("traceId", traceId);
    try {
      let auth: ReturnType<typeof authenticate>;
      try {
        auth = authenticate(c);
      } catch (error) {
        const status = error instanceof IdentityFailure ? error.status : 500;
        return jsonError(
          status === 403
            ? "access_denied"
            : status === 401
              ? "authentication_failed"
              : "internal_error",
          status,
          traceId,
        );
      }
      const id = c.req.param("id") ?? "";
      const view = await approvals.getApproval(auth.principal, id);
      return view ? apiJson(view, 200, traceId) : jsonError("not_found", 404, traceId);
    } catch {
      return jsonError("internal_error", 500, traceId);
    } finally {
      span.end();
    }
  }
  app.get("/api/v1/approvals/:id", (c) => approval(c));
  const feishuCallback = options.feishuCallback;
  if (feishuCallback)
    // No login session and no form token: the bridge, the list and the task signature decide.
    app.post(FEISHU_CALLBACK_PATH, async (c) => {
      const span = telemetry.startRequest(FEISHU_CALLBACK_PATH, c.req.header("traceparent"));
      const traceId = span.spanContext().traceId;
      c.set("traceId", traceId);
      const answer = await feishuCallback(c.get("body")?.bytes ?? new Uint8Array());
      c.set("callbackReason", answer.reason);
      span.setAttribute("http.status_code", answer.status);
      span.end();
      return Response.json(answer.body, { status: answer.status });
    });
  app.notFound((c) => {
    const span = telemetry.startRequest("unmatched", c.req.header("traceparent"));
    const traceId = span.spanContext().traceId;
    c.set("traceId", traceId);
    span.setAttribute("http.status_code", 404);
    span.end();
    return jsonError("not_found", 404, traceId);
  });

  return app;
}

/** Returns an unbound native Node server with mandatory raw-header gates. */
export function createHttpServer(options: HttpServiceOptions): HttpServer {
  const { config } = options;
  const telemetry = options.telemetry ?? createTelemetry();
  const app = createHttpApp({ ...options, telemetry });
  const features = webFeatures(options);
  const listener = getRequestListener(app.fetch, {
    errorHandler: () => errorBody("internal_error", 500, freshTraceId()),
  });
  const server = createServer({ maxHeaderSize: MAX_HEADERS }, (req, res) => {
    function reject(status: number, code?: string) {
      const label = route(req.url, config.oauth !== undefined, features);
      const span = telemetry.startRequest(label, req.headers.traceparent);
      const traceId = span.spanContext().traceId;
      if (config.web && webRoute(req.url ?? "", features)) {
        const target = {
          path: req.url,
          demoPost: features.interactive && req.method === "POST",
        };
        void webErrorResponse(status >= 500 ? 503 : status, traceId, target).then(
          async (response) => {
            const body = await response.text();
            res.writeHead(response.status, Object.fromEntries(response.headers));
            res.end(req.method === "HEAD" ? undefined : body);
          },
        );
      } else safeNodeResponse(res, status, traceId, code);
      logRequest({
        time: new Date().toISOString(),
        method: method(req.method),
        route: label,
        status,
        durationMs: 0,
        traceId,
      });
      span.setAttribute("http.status_code", status);
      span.end();
    }
    const rejected = rawBoundary(req, config);
    if (rejected !== undefined) {
      reject(rejected, rejected === 401 ? "authentication_failed" : "access_denied");
      req.resume();
      return;
    }
    if (req.method === "GET" || req.method === "HEAD") {
      void readGetHeadBody(req).then(
        (allowed) => {
          if (!allowed) {
            res.shouldKeepAlive = false;
            reject(413);
            req.resume();
            return;
          }
          void listener(req, res).catch(() => safeNodeResponse(res, 500, freshTraceId()));
        },
        () => safeNodeResponse(res, 500, freshTraceId()),
      );
      return;
    }
    void listener(req, res).catch(() => safeNodeResponse(res, 500, freshTraceId()));
  });
  server.on("clientError", (error, socket) => {
    if (!socket.writable) return;
    const status = "code" in error && error.code === "HPE_HEADER_OVERFLOW" ? 431 : 400;
    const span = telemetry.startRequest("unmatched");
    const traceId = span.spanContext().traceId;
    const body = JSON.stringify({
      code: status === 400 ? "invalid_request" : "request_rejected",
      message: ERROR_TEXT,
      traceId,
    });
    const securityHeaders = Object.entries(WEB_HEADERS)
      .map(([name, value]) => `${name}: ${value}\r\n`)
      .join("");
    socket.end(
      `HTTP/1.1 ${status} ${status === 431 ? "Request Header Fields Too Large" : "Bad Request"}\r\nConnection: close\r\n${securityHeaders}X-Trace-Id: ${traceId}\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`,
    );
    span.setAttribute("http.status_code", status);
    span.end();
    logRequest({
      time: new Date().toISOString(),
      method: "UNKNOWN",
      route: "unmatched",
      status,
      durationMs: 0,
      traceId,
    });
  });
  return server;
}
