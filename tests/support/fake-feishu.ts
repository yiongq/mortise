/** A stand-in for Feishu, passed to createFeishuConnector as `fetch`. It records every request. */
import { createCipheriv, createHash, randomBytes } from "node:crypto";

export const TOKEN_URL = "https://accounts.feishu.cn/oauth/v3/token";
export const SECRET = "SENTINEL-secret-9f3a";
export const TOKEN = "t-SENTINEL-token-7c2e";

export interface FakeRequest {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string;
  redirect: unknown;
  signal: AbortSignal | undefined;
}
type Handler = (request: FakeRequest, index: number) => Response | Promise<Response>;

/** A JSON answer. `logId` goes in the `x-tt-logid` header. */
export function json(body: unknown, options: { status?: number; logId?: string } = {}): Response {
  return new Response(JSON.stringify(body), {
    status: options.status ?? 200,
    headers: {
      "content-type": "application/json",
      ...(options.logId === undefined ? {} : { "x-tt-logid": options.logId }),
    },
  });
}

/** A failed answer in the shape Feishu really sends, with two marker texts that must not leak. */
export function failure(code: number, options: { status?: number; logId?: string } = {}): Response {
  return json(
    {
      code,
      msg: "SENTINEL-msg-4d1b",
      error: { message: "SENTINEL-detail-8e2c", log_id: "SENTINEL-body-logid" },
    },
    options,
  );
}

export function tokenOk(token = TOKEN, expiresIn = 7200): Response {
  return json({ code: 0, access_token: token, expires_in: expiresIn, token_type: "Bearer" });
}

export function searchOk(
  items: { record_id: string; fields: Record<string, unknown> }[],
  hasMore = false,
): Response {
  return json({ code: 0, data: { items, has_more: hasMore, total: items.length } });
}

export function createOk(recordId: string, logId?: string): Response {
  return json(
    { code: 0, data: { record: { record_id: recordId, fields: {} } } },
    logId === undefined ? {} : { logId },
  );
}

/** Never answers. Fails the way fetch does when the request is aborted. */
export function hang(request: FakeRequest): Promise<Response> {
  return new Promise((_resolve, reject) => {
    const abort = (): void => reject(new DOMException("This operation was aborted", "AbortError"));
    if (request.signal?.aborted) return abort();
    request.signal?.addEventListener("abort", abort, { once: true });
  });
}

/** An answer the test lets go when it wants; aborting the request fails it like fetch does. */
export function gate(request: FakeRequest): {
  promise: Promise<Response>;
  open(r: Response): void;
} {
  let open!: (response: Response) => void;
  const promise = new Promise<Response>((resolve, reject) => {
    open = resolve;
    request.signal?.addEventListener(
      "abort",
      () => reject(new DOMException("This operation was aborted", "AbortError")),
      { once: true },
    );
  });
  return { promise, open };
}

export function createFakeFeishu() {
  const requests: FakeRequest[] = [];
  let token: Handler = () => tokenOk();
  let api: Handler = () => searchOk([]);
  const fake = async (input: unknown, init?: RequestInit): Promise<Response> => {
    const request: FakeRequest = {
      url: String(input),
      method: init?.method ?? "GET",
      headers: Object.fromEntries(new Headers(init?.headers).entries()),
      body: typeof init?.body === "string" ? init.body : "",
      redirect: init?.redirect,
      signal: init?.signal ?? undefined,
    };
    requests.push(request);
    const isToken = request.url === TOKEN_URL;
    const index = requests.filter((item) => (item.url === TOKEN_URL) === isToken).length - 1;
    return (isToken ? token : api)(request, index);
  };
  return {
    fetch: fake as unknown as typeof fetch,
    requests,
    /** Requests for a token, in the order they came. */
    tokens: () => requests.filter((request) => request.url === TOKEN_URL),
    /** Every other request, in the order they came. */
    calls: () => requests.filter((request) => request.url !== TOKEN_URL),
    onToken(handler: Handler): void {
      token = handler;
    },
    /** `index` counts from 0 over the requests that are not for a token. */
    onApi(handler: Handler): void {
      api = handler;
    },
  };
}

/** A success from the approval center; `data` as Feishu would put it. */
export function approvalOk(data: Record<string, unknown> = {}, logId?: string): Response {
  return json({ code: 0, msg: "success", data }, logId === undefined ? {} : { logId });
}

/**
 * A quick-approval callback body as Feishu sends it: the JSON text of the fields, encrypted with
 * AES-256-CBC under SHA-256 of `key`, the IV in front, as `{"encrypt": ...}`. `rawJson` is the
 * plain text as is, so a test can put in a number JSON.parse cannot hold exactly.
 */
export function sealedCallback(key: string, fields: Record<string, unknown> | string): Uint8Array {
  const plain = typeof fields === "string" ? fields : JSON.stringify(fields);
  const iv = randomBytes(16);
  const cipher = createCipheriv("aes-256-cbc", createHash("sha256").update(key).digest(), iv);
  const sealed = Buffer.concat([iv, cipher.update(plain, "utf8"), cipher.final()]);
  return new TextEncoder().encode(JSON.stringify({ encrypt: sealed.toString("base64") }));
}
