// 来源：mcp-foundry · packages/core/src/audit-chain.ts · 5a53f06（摘要与签名校验）
import { verify, type KeyObject } from "node:crypto";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { Pool } from "pg";
import { z } from "zod";
import { auditHash, auditSequence, GENESIS } from "./audit-chain.js";

const run = promisify(execFile);
export async function assertOpenSsl3(bin: string): Promise<void> {
  const { stdout } = await run(bin, ["version"]);
  const match = /^OpenSSL (\d+)\./.exec(stdout);
  if (!match || Number(match[1]) < 3)
    throw new Error("OpenSSL 3 or newer is required (set OPENSSL_BIN)");
}

/** JSONL: header, type=record 行（seq 升序）, type=anchor 行（seq、authority 升序）。不包含公钥。 */
export async function exportAudit(
  pool: Pool,
  tenantId: string,
  out: NodeJS.WritableStream,
): Promise<{ records: number; anchors: number }> {
  return exportAuditInBatches(pool, tenantId, out, 1000);
}

/** @internal 只给测试缩小批大小用；公开入口 exportAudit 固定每批 1000 条。 */
export async function exportAuditInBatches(
  pool: Pool,
  tenantId: string,
  out: NodeJS.WritableStream,
  batchSize: number,
): Promise<{ records: number; anchors: number }> {
  if (!Number.isSafeInteger(batchSize) || batchSize < 1)
    throw new TypeError("invalid audit batch size");
  const client = await pool.connect();
  let destroy = false;
  // 接住流在写回调之外发出的 error，直到本次导出结束。
  let streamError: Error | undefined;
  const onError = (error: Error) => {
    streamError = error;
  };
  out.on("error", onError);
  const line = async (value: unknown) => {
    if (streamError) throw streamError;
    await new Promise<void>((resolve, reject) =>
      out.write(`${JSON.stringify(value)}\n`, (error) => (error ? reject(error) : resolve())),
    );
    if (streamError) throw streamError;
  };
  try {
    await client.query("BEGIN ISOLATION LEVEL READ COMMITTED READ ONLY");
    await client.query(
      "SELECT set_config('app.tenant_id', $1, true), set_config('lock_timeout', '5s', true)",
      [tenantId],
    );
    // READ COMMITTED 下先固定链头上界。记录只增不改，上界内的前缀不会再变化。
    const {
      rows: [head],
    } = await client.query("SELECT seq FROM mortise.audit_heads WHERE tenant_id = $1", [tenantId]);
    const upper = auditSequence(head?.seq ?? 0);
    const { rows: keys } = await client.query(
      "SELECT DISTINCT key_id FROM mortise.audit_records WHERE tenant_id = $1 AND seq <= $2",
      [tenantId, upper],
    );
    await line({
      format: "mortise-audit/1",
      tenantId,
      keyIds: keys.map((r) => r.key_id as string).sort(),
    });
    let records = 0;
    let anchors = 0;
    let after = 0;
    while (after < upper) {
      const { rows } = await client.query(
        "SELECT seq::text, prev_hash, hash, key_id, sig, event FROM mortise.audit_records WHERE tenant_id = $1 AND seq > $2 AND seq <= $3 ORDER BY seq::bigint LIMIT $4",
        [tenantId, after, upper, batchSize],
      );
      if (!rows.length) break;
      for (const r of rows) {
        after = auditSequence(r.seq);
        await line({ ...r, type: "record", seq: after });
        records++;
      }
    }
    let anchorSeq = 0;
    let authority = "";
    for (;;) {
      const { rows } = await client.query(
        "SELECT seq::text, head_hash, authority, gen_time, encode(response, 'base64') AS response FROM mortise.audit_anchors WHERE tenant_id = $1 AND seq <= $2 AND (seq, authority) > ($3::bigint, $4::text) ORDER BY seq::bigint, authority LIMIT $5",
        [tenantId, upper, anchorSeq, authority, batchSize],
      );
      if (!rows.length) break;
      for (const a of rows) {
        anchorSeq = auditSequence(a.seq);
        authority = a.authority;
        await line({
          ...a,
          type: "anchor",
          seq: anchorSeq,
          gen_time: new Date(a.gen_time as string).toISOString(),
          response: (a.response as string).replace(/\s/g, ""),
        });
        anchors++;
      }
    }
    await client.query("COMMIT");
    return { records, anchors };
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch {
      destroy = true;
    }
    throw error;
  } finally {
    try {
      await client.query("RESET ALL");
    } catch {
      destroy = true;
    }
    client.release(destroy);
    out.removeListener("error", onError);
  }
}

export interface VerifyResult {
  ok: boolean;
  records: number;
  anchors: number;
  unanchoredTail: number;
  baselineChecked: boolean;
  brokenAt?: { seq: number; reason: string };
}
export interface VerifyOptions {
  publicKeys: Record<string, KeyObject>;
  tsaCaFiles: string[];
  opensslBin: string;
  expect?: { seq: number; headHash: string };
  allowUnanchored?: boolean;
}
const sequence = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const base64 = z
  .string()
  .regex(/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/)
  .min(1);
const headerSchema = z
  .object({
    format: z.literal("mortise-audit/1"),
    tenantId: z.string().min(1),
    keyIds: z.array(z.string().min(1)),
  })
  .strict();
const recordSchema = z
  .object({
    type: z.literal("record"),
    seq: sequence,
    prev_hash: digest,
    hash: digest,
    key_id: z.string().min(1),
    sig: base64,
    event: z.record(z.string(), z.unknown()),
  })
  .strict();
const anchorSchema = z
  .object({
    type: z.literal("anchor"),
    seq: sequence,
    head_hash: digest,
    authority: z.string().min(1),
    gen_time: z.iso.datetime(),
    response: base64,
  })
  .strict();

export async function verifyAuditExport(text: string, o: VerifyOptions): Promise<VerifyResult> {
  const records: z.infer<typeof recordSchema>[] = [];
  const anchors: z.infer<typeof anchorSchema>[] = [];
  let verifiedAnchor = 0;
  let baselineChecked = false;
  const result = (brokenAt?: VerifyResult["brokenAt"]): VerifyResult => ({
    ok: !brokenAt,
    records: records.length,
    anchors: anchors.length,
    unanchoredTail: records.length - verifiedAnchor,
    baselineChecked,
    ...(brokenAt ? { brokenAt } : {}),
  });
  const fail = (seq: number, reason: string) => result({ seq, reason });
  const lines = text.trimEnd().split("\n");
  let header: z.infer<typeof headerSchema>;
  try {
    header = headerSchema.parse(JSON.parse(lines.shift() ?? ""));
  } catch {
    return fail(0, "invalid header");
  }
  let parseError: VerifyResult["brokenAt"];
  let inAnchors = false;
  for (const line of lines) {
    let raw: unknown;
    try {
      raw = JSON.parse(line);
    } catch {
      parseError = { seq: records.length + 1, reason: "invalid JSONL" };
      break;
    }
    const record = recordSchema.safeParse(raw);
    if (record.success && !inAnchors) {
      // schema 仅校验形状；哈希必须覆盖 JSON.parse 的原始事件，不能用解析器重建的对象。
      records.push(raw as z.infer<typeof recordSchema>);
      continue;
    }
    const anchor = anchorSchema.safeParse(raw);
    if (anchor.success) {
      inAnchors = true;
      anchors.push(anchor.data);
      continue;
    }
    const rawSeq = raw && typeof raw === "object" && "seq" in raw ? raw.seq : undefined;
    const parsedSeq = sequence.safeParse(rawSeq);
    parseError = {
      seq: parsedSeq.success ? parsedSeq.data : records.length + 1,
      reason: "invalid record/anchor or line order",
    };
    break;
  }
  let prev = GENESIS;
  for (const [i, r] of records.entries()) {
    if (r.seq !== i + 1) return fail(r.seq, "seq discontinuity");
    if (r.prev_hash !== prev) return fail(r.seq, "prev_hash mismatch");
    if (r.event.tenant_id !== header.tenantId) return fail(r.seq, "tenant_id != header");
    if (r.event.v !== 1) return fail(r.seq, "unsupported event v");
    try {
      if (auditHash(r.event, r.seq, r.prev_hash) !== r.hash) return fail(r.seq, "hash mismatch");
    } catch {
      return fail(r.seq, "invalid event");
    }
    const key = Object.hasOwn(o.publicKeys, r.key_id) ? o.publicKeys[r.key_id] : undefined;
    if (!key) return fail(r.seq, "unknown key_id");
    let valid = false;
    try {
      valid =
        key.type === "public" &&
        key.asymmetricKeyType === "ed25519" &&
        verify(null, Buffer.from(r.hash, "hex"), key, Buffer.from(r.sig, "base64"));
    } catch {
      /* invalid key/signature */
    }
    if (!valid) return fail(r.seq, "signature invalid");
    prev = r.hash;
  }
  for (const a of anchors) {
    if (records[a.seq - 1]?.hash !== a.head_hash) return fail(a.seq, "anchor head != record hash");
    if (!o.tsaCaFiles.length) return fail(a.seq, "no TSA root certificates (supply --tsa-ca)");
    const dir = await mkdtemp(join(tmpdir(), "mortise-audit-verify-"));
    try {
      await assertOpenSsl3(o.opensslBin);
      await writeFile(join(dir, "receipt.der"), Buffer.from(a.response, "base64"));
      await writeFile(
        join(dir, "roots.pem"),
        (await Promise.all(o.tsaCaFiles.map((f) => readFile(f, "utf8")))).join("\n"),
      );
      // gen_time 是可改写的元数据；-attime 必须绑定 DER 回执内签名覆盖的时间。
      // 先剥离 TS_RESP 未签名的 statusString，避免其中的换行伪造 Time stamp 行。
      await run(o.opensslBin, [
        "ts",
        "-reply",
        "-in",
        join(dir, "receipt.der"),
        "-token_out",
        "-out",
        join(dir, "token.der"),
      ]);
      const { stdout: receiptText } = await run(o.opensslBin, [
        "ts",
        "-reply",
        "-token_in",
        "-in",
        join(dir, "token.der"),
        "-text",
      ]);
      const signedTime = /^Time stamp: (.+)$/m.exec(receiptText)?.[1];
      const epoch = signedTime ? Math.floor(Date.parse(signedTime) / 1000) : NaN;
      if (!Number.isFinite(epoch)) return fail(a.seq, "invalid receipt time");
      await run(o.opensslBin, [
        "ts",
        "-verify",
        "-digest",
        a.head_hash,
        "-in",
        join(dir, "receipt.der"),
        "-attime",
        String(epoch),
        "-CAfile",
        join(dir, "roots.pem"),
      ]);
      if (epoch !== Math.floor(Date.parse(a.gen_time) / 1000))
        return fail(a.seq, "anchor time != receipt time");
    } catch {
      return fail(a.seq, "OpenSSL TSA verification failed");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
    verifiedAnchor = Math.max(verifiedAnchor, a.seq);
  }
  if (parseError) return result(parseError);
  if (o.expect) {
    if (
      !sequence.safeParse(o.expect.seq).success ||
      !digest.safeParse(o.expect.headHash).success ||
      records[o.expect.seq - 1]?.hash !== o.expect.headHash
    )
      return fail(o.expect.seq, "expect baseline mismatch or missing record");
    baselineChecked = true;
  }
  if (records.length && !anchors.length && !o.allowUnanchored) return fail(0, "no anchors");
  return result();
}
