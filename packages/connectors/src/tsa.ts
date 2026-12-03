import { randomBytes } from "node:crypto";

import type { TimestampAuthority } from "@mortise/core";

const SHA256 = "608648016503040201";
const SIGNED_DATA = "2a864886f70d010702";
const TST_INFO = "2a864886f70d0109100104";
const MAX_RESPONSE_BYTES = 64 * 1024;
const invalid = () => new Error("invalid RFC 3161 response");

async function readResponse(result: Response): Promise<Buffer> {
  const encoding = result.headers.get("content-encoding");
  if (encoding !== null && encoding.trim().toLowerCase() !== "identity") throw invalid();
  const declaredSize = result.headers.get("content-length");
  if (declaredSize !== null && Number(declaredSize) > MAX_RESPONSE_BYTES) throw invalid();
  if (!result.body) throw invalid();
  const reader = result.body.getReader();
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_RESPONSE_BYTES) throw invalid();
      chunks.push(Buffer.from(value));
    }
    return Buffer.concat(chunks, size);
  } finally {
    reader.releaseLock();
  }
}

function der(tag: number, body: Uint8Array): Buffer {
  const bytes: number[] = [];
  for (let n = body.length; n; n = Math.floor(n / 256)) bytes.unshift(n % 256);
  return Buffer.concat([
    Buffer.from([tag, ...(body.length < 128 ? [body.length] : [128 + bytes.length, ...bytes])]),
    body,
  ]);
}
const sequence = (...parts: Uint8Array[]) => der(0x30, Buffer.concat(parts));

interface Element {
  tag: number;
  body: Buffer;
  children: Element[];
}

// Only definite, minimally encoded DER is accepted. Bound recursion before inspecting CMS.
function elements(bytes: Buffer, depth = 0): Element[] {
  if (depth > 32) throw invalid();
  const result: Element[] = [];
  let offset = 0;
  while (offset < bytes.length) {
    const tag = bytes[offset++]!;
    if (tag === 0 || (tag & 31) === 31 || offset >= bytes.length) throw invalid();
    let size = bytes[offset++]!;
    if (size >= 128) {
      const count = size & 127;
      if (!count || count > 4 || offset + count > bytes.length || bytes[offset] === 0)
        throw invalid();
      size = bytes.readUIntBE(offset, count);
      offset += count;
      if (size < 128) throw invalid();
    }
    if (offset + size > bytes.length) throw invalid();
    const body = bytes.subarray(offset, offset + size);
    offset += size;
    if (
      tag === 2 &&
      (!size ||
        (size > 1 && ((body[0] === 0 && body[1]! < 128) || (body[0] === 255 && body[1]! >= 128))))
    )
      throw invalid();
    if (tag === 1 && (size !== 1 || (body[0] !== 0 && body[0] !== 255))) throw invalid();
    if (tag === 5 && size !== 0) throw invalid();
    if (
      tag === 3 &&
      (!size ||
        body[0]! > 7 ||
        (size === 1 && body[0] !== 0) ||
        (body[size - 1]! & ((1 << body[0]!) - 1)) !== 0)
    )
      throw invalid();
    if (tag === 6) {
      if (!size || body[size - 1]! >= 128) throw invalid();
      for (let j = 0; j < size; j++)
        if ((j === 0 || body[j - 1]! < 128) && body[j] === 128) throw invalid();
    }
    if (
      tag === 0x10 ||
      tag === 0x11 ||
      ((tag & 0xc0) === 0 && (tag & 0x20) !== 0 && tag !== 0x30 && tag !== 0x31)
    )
      throw invalid();
    result.push({ tag, body, children: tag & 0x20 ? elements(body, depth + 1) : [] });
  }
  return result;
}
function tagged(node: Element | undefined, tag: number): Element {
  if (!node || node.tag !== tag) throw invalid();
  return node;
}
function only(nodes: Element[], tag: number): Element {
  if (nodes.length !== 1) throw invalid();
  return tagged(nodes[0], tag);
}
function oid(node: Element | undefined, hex: string) {
  if (tagged(node, 6).body.toString("hex") !== hex) throw invalid();
}
function positive(node: Element | undefined): bigint {
  const bytes = tagged(node, 2).body;
  if (bytes[0]! >= 128) throw invalid();
  return BigInt(`0x${bytes.toString("hex")}`);
}
function generalizedTime(node: Element | undefined): string {
  const text = tagged(node, 0x18).body.toString("latin1");
  const match = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(?:\.(\d*[1-9]))?Z$/.exec(text);
  if (!match) throw invalid();
  const base = `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6]}`;
  const date = new Date(`${base}.000Z`);
  if (!Number.isFinite(date.getTime()) || date.toISOString() !== `${base}.000Z`) throw invalid();
  return `${base}.${match[7] ?? "000"}Z`;
}
function receiptTime(response: Buffer, digest: Buffer, nonce: bigint): string {
  const outer = only(elements(response), 0x30).children;
  if (outer.length !== 2) throw invalid();
  const status = tagged(outer[0], 0x30).children;
  if (positive(status[0]) !== 0n || status.length > 3) throw invalid();
  let s = 1;
  if (status[s]?.tag === 0x30) {
    for (const value of status[s++]!.children) tagged(value, 0x0c);
  }
  if (s < status.length) tagged(status[s++], 3);
  if (s !== status.length) throw invalid();
  const content = tagged(outer[1], 0x30).children;
  if (content.length !== 2) throw invalid();
  oid(content[0], SIGNED_DATA);
  const signed = only(tagged(content[1], 0xa0).children, 0x30).children;
  if (positive(signed[0]) !== 3n) throw invalid();
  tagged(signed[1], 0x31);
  const encapsulated = tagged(signed[2], 0x30).children;
  if (encapsulated.length !== 2) throw invalid();
  oid(encapsulated[0], TST_INFO);
  let c = 3;
  if (signed[c]?.tag === 0xa0) c++;
  if (signed[c]?.tag === 0xa1) c++;
  tagged(signed[c++], 0x31);
  if (c !== signed.length) throw invalid();
  const infoBytes = only(tagged(encapsulated[1], 0xa0).children, 4).body;
  const info = only(elements(infoBytes), 0x30).children;
  if (positive(info[0]) !== 1n) throw invalid();
  tagged(info[1], 6); // TSA policy is returned by the service, never supplied in the request.
  const imprint = tagged(info[2], 0x30).children;
  if (imprint.length !== 2) throw invalid();
  const algorithm = tagged(imprint[0], 0x30).children;
  oid(algorithm[0], SHA256);
  if (algorithm.length === 2) tagged(algorithm[1], 5);
  else if (algorithm.length !== 1) throw invalid();
  if (!tagged(imprint[1], 4).body.equals(digest)) throw invalid();
  positive(info[3]);
  const time = generalizedTime(info[4]);
  let i = 5;
  if (info[i]?.tag === 0x30) i++; // optional Accuracy
  if (info[i]?.tag === 1) i++; // optional ordering
  if (positive(info[i++]) !== nonce) throw invalid();
  if (info[i]?.tag === 0xa0) i++; // optional tsa GeneralName
  if (info[i]?.tag === 0xa1) i++; // optional extensions
  if (i !== info.length) throw invalid();
  return time;
}

export function createRfc3161Authority(o: {
  name: string;
  url: string;
  timeoutMs?: number;
}): TimestampAuthority {
  const timeoutMs = o.timeoutMs ?? 10_000;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1) throw new TypeError("invalid TSA timeout");
  return {
    name: o.name,
    async stamp(digest) {
      if (digest.length !== 32) throw new TypeError("TSA digest must be 32 bytes");
      const hash = Buffer.from(digest);
      let nonce: bigint;
      do {
        nonce = randomBytes(8).readBigUInt64BE();
      } while (nonce === 0n);
      let hex = nonce.toString(16);
      if (hex.length % 2) hex = `0${hex}`;
      if (parseInt(hex.slice(0, 2), 16) >= 128) hex = `00${hex}`;
      const query = sequence(
        der(2, Buffer.from([1])),
        sequence(
          sequence(der(6, Buffer.from(SHA256, "hex")), der(5, Buffer.alloc(0))),
          der(4, hash),
        ),
        der(2, Buffer.from(hex, "hex")),
        der(1, Buffer.from([255])),
      );
      const controller = new AbortController();
      try {
        const result = await fetch(o.url, {
          method: "POST",
          headers: { "Content-Type": "application/timestamp-query", "Accept-Encoding": "identity" },
          body: new Uint8Array(query),
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(timeoutMs)]),
          redirect: "error",
        });
        if (result.status !== 200) throw invalid();
        const response = await readResponse(result);
        return { response, genTime: receiptTime(response, hash, nonce) };
      } catch {
        controller.abort(); // Also cancel the unread body on status, encoding, or size rejection.
        // Do not leak response bodies, URLs, or transport errors into the caller's logs.
        throw new Error("RFC 3161 timestamp request failed");
      }
    },
  };
}
