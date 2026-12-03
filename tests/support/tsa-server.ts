import { createServer, type IncomingHttpHeaders, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import type { createTestTsa } from "../../packages/core/test/tsa.js";

export interface TsaRequest {
  query: Buffer;
  arrived: number;
  ended?: number;
  contentType?: string;
  method?: string;
  headers: IncomingHttpHeaders;
  response?: Buffer;
  genTime?: string;
}
export async function createTsaServer(
  tsa: ReturnType<typeof createTestTsa>,
  options: {
    delayMs?: number;
    httpStatus?: number;
    status?: number;
    otherQueryOnce?: Buffer;
    transformQuery?: (query: Buffer) => Buffer;
    transformResponse?: (response: Buffer) => Buffer;
    sendResponse?: (response: Buffer, res: ServerResponse) => void | Promise<void>;
  } = {},
) {
  const requests: TsaRequest[] = [];
  let inflight = 0;
  let maxInflight = 0;
  const server = createServer(async (req, res) => {
    const record: TsaRequest = {
      query: Buffer.alloc(0),
      arrived: performance.now(),
      contentType: req.headers["content-type"],
      method: req.method,
      headers: req.headers,
    };
    requests.push(record);
    inflight++;
    maxInflight = Math.max(maxInflight, inflight);
    try {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      record.query = Buffer.concat(chunks);
      if (options.delayMs) await delay(options.delayMs);
      if (options.httpStatus && options.httpStatus !== 200) {
        res.writeHead(options.httpStatus).end("private response must not leak");
        return;
      }
      if (options.status !== undefined) {
        record.response = Buffer.from([0x30, 5, 0x30, 3, 2, 1, options.status]);
      } else {
        const query =
          options.otherQueryOnce ?? options.transformQuery?.(record.query) ?? record.query;
        options.otherQueryOnce = undefined;
        const result = tsa.reply(query);
        record.response = options.transformResponse?.(result.response) ?? result.response;
        record.genTime = result.genTime;
      }
      if (options.sendResponse) await options.sendResponse(record.response!, res);
      else
        res.writeHead(200, { "Content-Type": "application/timestamp-reply" }).end(record.response);
    } catch {
      res.writeHead(500).end("test TSA failed");
    } finally {
      record.ended = performance.now();
      inflight--;
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    requests,
    options,
    get maxInflight() {
      return maxInflight;
    },
    async close() {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
        server.closeAllConnections();
      });
      // Timed-out requests may still be signing. Keep the temporary TSA alive until done.
      while (inflight) await delay(5);
    },
  };
}

// Test-only DER tree, used to inspect requests and build independently malformed receipts.
export interface DerNode {
  tag: number;
  body: Buffer;
  children: DerNode[];
  encoded?: Buffer;
}
export function decodeDer(bytes: Buffer): DerNode[] {
  const result: DerNode[] = [];
  for (let at = 0; at < bytes.length;) {
    const tag = bytes[at++]!;
    const first = bytes[at++]!;
    const count = first < 128 ? 0 : first & 127;
    const length = count ? bytes.readUIntBE(at, count) : first;
    at += count;
    const body = bytes.subarray(at, at + length);
    at += length;
    result.push({ tag, body, children: tag & 32 ? decodeDer(body) : [] });
  }
  return result;
}
export function encodeDer(node: DerNode): Buffer {
  if (node.encoded) return node.encoded;
  const body = node.tag & 32 ? Buffer.concat(node.children.map(encodeDer)) : node.body;
  const bytes: number[] = [];
  for (let n = body.length; n; n = Math.floor(n / 256)) bytes.unshift(n % 256);
  return Buffer.concat([
    Buffer.from([
      node.tag,
      ...(body.length < 128 ? [body.length] : [128 + bytes.length, ...bytes]),
    ]),
    body,
  ]);
}
export function editQuery(query: Buffer, edit: (fields: DerNode[]) => void): Buffer {
  const root = decodeDer(query)[0]!;
  edit(root.children);
  return encodeDer(root);
}
export function editInfo(response: Buffer, edit: (fields: DerNode[]) => void): Buffer {
  const root = decodeDer(response)[0]!;
  const octets = root.children[1]!.children[1]!.children[0]!.children[2]!.children[1]!.children[0]!;
  const info = decodeDer(octets.body)[0]!;
  edit(info.children);
  octets.body = encodeDer(info);
  return encodeDer(root);
}
