// 来源：mcp-foundry · packages/core/src/audit-chain.test.ts · 5a53f06（篡改场景）
import { generateKeyPairSync, sign } from "node:crypto";
import { spawnSync } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Writable } from "node:stream";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import {
  appendAudit,
  auditHash,
  auditSequence,
  GENESIS,
  type AuditRecord,
} from "../../packages/core/src/audit-chain.js";
import {
  exportAudit,
  exportAuditInBatches,
  verifyAuditExport,
  type VerifyOptions,
} from "../../packages/core/src/audit-export.js";
import { createTestDatabase } from "../../packages/core/test/pglite.js";
import { createTestTsa } from "../../packages/core/test/tsa.js";

const keys = generateKeyPairSync("ed25519");
const other = generateKeyPairSync("ed25519");
const signer = { keyId: "k1", privateKey: keys.privateKey };
let db: Awaited<ReturnType<typeof createTestDatabase>>;
let tsa: ReturnType<typeof createTestTsa>;
let text: string;
let options: VerifyOptions;
let honest: AuditRecord[];
interface Anchor {
  type: "anchor";
  seq: number;
  head_hash: string;
  authority: string;
  response: string;
  gen_time: string;
}
interface Export {
  header: { format: string; tenantId: string; keyIds: string[] };
  records: AuditRecord[];
  anchors: Anchor[];
}
function parse(): Export {
  const lines = text
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  return {
    header: lines[0],
    records: lines.slice(1).filter((r) => r.type === "record"),
    anchors: lines.slice(1).filter((r) => r.type === "anchor"),
  };
}
const encode = (e: Export) =>
  [e.header, ...e.records, ...e.anchors].map((r) => JSON.stringify(r)).join("\n") + "\n";
function resign(e: Export, start: number, privateKey = keys.privateKey) {
  for (let i = start - 1; i < e.records.length; i++) {
    const r = e.records[i]!;
    r.prev_hash = i ? e.records[i - 1]!.hash : GENESIS;
    r.hash = auditHash(r.event, r.seq, r.prev_hash);
    r.sig = sign(null, Buffer.from(r.hash, "hex"), privateKey).toString("base64");
  }
}
async function exported(tenant = "A") {
  let value = "";
  const out = new Writable({
    write(chunk, _encoding, done) {
      value += chunk.toString();
      done();
    },
  });
  const count = await exportAudit(db.pool, tenant, out);
  return { value, count };
}
beforeAll(async () => {
  tsa = createTestTsa();
  options = {
    publicKeys: { k1: keys.publicKey },
    tsaCaFiles: [tsa.caFile],
    opensslBin: tsa.opensslBin,
  };
  db = await createTestDatabase();
  const client = await db.pool.connect();
  honest = [];
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.tenant_id', 'A', true)");
    for (let i = 1; i <= 8; i++)
      honest.push(await appendAudit(client, "A", signer, { tool: `tool_${i}` }));
    await client.query("SET ROLE mortise_worker");
    for (const seq of [3, 6]) {
      const hash = honest[seq - 1]!.hash;
      const receipt = tsa.stamp(hash);
      await client.query(
        "INSERT INTO mortise.audit_anchors (tenant_id, seq, head_hash, authority, response, gen_time, created_at) VALUES ($1,$2,$3,$4,$5,$6,$6)",
        ["A", seq, hash, "test-tsa", receipt.response, receipt.genTime],
      );
    }
    await client.query("SET ROLE mortise_app");
    await client.query("COMMIT");
  } finally {
    client.release();
  }
  const output = await exported();
  expect(output.count).toEqual({ records: 8, anchors: 2 });
  text = output.value;
  await writeFile(
    join(tsa.directory, "audit-public.pem"),
    keys.publicKey.export({ format: "pem", type: "spki" }),
  );
}, 20000);
afterAll(async () => {
  await db?.close();
  tsa?.close();
});

test("01 验收 14: 只认外部公钥，改删调换、换钥重签、删锚定都被指出第一处", async () => {
  expect(await verifyAuditExport(text, options)).toEqual({
    ok: true,
    records: 8,
    anchors: 2,
    unanchoredTail: 2,
    baselineChecked: false,
  });
  expect(
    await verifyAuditExport(text, { ...options, expect: { seq: 6, headHash: honest[5]!.hash } }),
  ).toMatchObject({ ok: true, baselineChecked: true });
  expect(
    await verifyAuditExport(text, { ...options, publicKeys: { k1: other.publicKey } }),
  ).toMatchObject({ ok: false, brokenAt: { seq: 1, reason: "signature invalid" } });
  expect(text).not.toContain("PUBLIC KEY");
  expect(parse().header.keyIds).toEqual(["k1"]);
  expect(parse().records.map((r) => r.event)).toEqual(
    Array.from({ length: 8 }, (_, i) => ({ tool: `tool_${i + 1}`, tenant_id: "A", v: 1 })),
  );
});

const attacks: Array<[string, (e: Export) => void, number, string]> = [
  [
    "改一个字段",
    (e) => {
      e.records[1]!.event.tool = "changed";
    },
    2,
    "hash mismatch",
  ],
  [
    "删一条",
    (e) => {
      e.records.splice(3, 1);
    },
    5,
    "seq discontinuity",
  ],
  [
    "调换两条",
    (e) => {
      [e.records[3], e.records[4]] = [e.records[4]!, e.records[3]!];
    },
    5,
    "seq discontinuity",
  ],
  [
    "回执换成另一链头",
    (e) => {
      e.anchors[1]!.response = e.anchors[0]!.response;
    },
    6,
    "OpenSSL TSA verification failed",
  ],
  [
    "另一把钥匙重签后几条",
    (e) => {
      resign(e, 7, other.privateKey);
    },
    7,
    "signature invalid",
  ],
  [
    "删锚定后整条用另一把钥匙重签",
    (e) => {
      e.anchors = [];
      resign(e, 1, other.privateKey);
    },
    1,
    "signature invalid",
  ],
  [
    "保留锚定用真钥匙重签锚定前的记录",
    (e) => {
      e.records[1]!.event.tool = "changed";
      resign(e, 2);
    },
    3,
    "anchor head != record hash",
  ],
  [
    "文件头换租户",
    (e) => {
      e.header.tenantId = "B";
    },
    1,
    "tenant_id != header",
  ],
  [
    "未知 key_id",
    (e) => {
      e.records[4]!.key_id = "unknown";
    },
    5,
    "unknown key_id",
  ],
  [
    "没有锚定",
    (e) => {
      e.anchors = [];
    },
    0,
    "no anchors",
  ],
  [
    "真钥匙重签并删除所有锚定",
    (e) => {
      e.anchors = [];
      resign(e, 1);
    },
    0,
    "no anchors",
  ],
  [
    "genesis 被替换",
    (e) => {
      e.records[0]!.prev_hash = "f".repeat(64);
    },
    1,
    "prev_hash mismatch",
  ],
  [
    "删记录并重编号",
    (e) => {
      e.records.splice(1, 1);
      e.records.forEach((r, i) => (r.seq = i + 1));
    },
    2,
    "prev_hash mismatch",
  ],
  [
    "不支持的事件版本",
    (e) => {
      e.records[1]!.event.v = 2;
    },
    2,
    "unsupported event v",
  ],
];
test.each(attacks)("01 验收 14: %s", async (_name, edit, seq, reason) => {
  const e = parse();
  edit(e);
  expect(await verifyAuditExport(encode(e), options)).toMatchObject({
    ok: false,
    brokenAt: { seq, reason },
  });
});

test("01 验收 14: allowUnanchored 只豁免缺锚定，不豁免坏签名", async () => {
  const e = parse();
  e.anchors = [];
  expect(await verifyAuditExport(encode(e), { ...options, allowUnanchored: true })).toMatchObject({
    ok: true,
    unanchoredTail: 8,
  });
  resign(e, 7, other.privateKey);
  expect(await verifyAuditExport(encode(e), { ...options, allowUnanchored: true })).toMatchObject({
    ok: false,
    brokenAt: { seq: 7 },
  });
});

test("01 验收 14: allowUnanchored 仍拒绝缺失或不符的库外基准", async () => {
  const e = parse();
  e.anchors = [];
  for (const baseline of [
    { seq: 8, headHash: GENESIS },
    { seq: 9, headHash: honest[7]!.hash },
  ])
    expect(
      await verifyAuditExport(encode(e), { ...options, allowUnanchored: true, expect: baseline }),
    ).toMatchObject({
      ok: false,
      baselineChecked: false,
      brokenAt: { seq: baseline.seq, reason: "expect baseline mismatch or missing record" },
    });
});

test("01 验收 14: allowUnanchored 与正确库外基准一起使用时核验成功", async () => {
  const e = parse();
  e.anchors = [];
  expect(
    await verifyAuditExport(encode(e), {
      ...options,
      allowUnanchored: true,
      expect: { seq: 8, headHash: honest[7]!.hash },
    }),
  ).toEqual({ ok: true, records: 8, anchors: 0, unanchoredTail: 8, baselineChecked: true });
});

test("01 验收 14: 删尾和相应锚定无基准可通过，有基准拒绝缺失或不符", async () => {
  const e = parse();
  e.records = e.records.slice(0, 3);
  e.anchors = e.anchors.slice(0, 1);
  expect(await verifyAuditExport(encode(e), options)).toMatchObject({
    ok: true,
    baselineChecked: false,
    unanchoredTail: 0,
  });
  for (const baseline of [
    { seq: 6, headHash: honest[5]!.hash },
    { seq: 3, headHash: GENESIS },
  ])
    expect(await verifyAuditExport(encode(e), { ...options, expect: baseline })).toMatchObject({
      ok: false,
      baselineChecked: false,
      brokenAt: { seq: baseline.seq, reason: "expect baseline mismatch or missing record" },
    });
});

test("01 验收 14: 缺根证书、非信任根证书和缺失锚定记录都拒绝", async () => {
  expect(await verifyAuditExport(text, { ...options, tsaCaFiles: [] })).toMatchObject({
    ok: false,
    brokenAt: { seq: 3, reason: "no TSA root certificates (supply --tsa-ca)" },
  });
  expect(
    await verifyAuditExport(text, {
      ...options,
      tsaCaFiles: [join(tsa.directory, "audit-public.pem")],
    }),
  ).toMatchObject({ ok: false, brokenAt: { seq: 3 } });
  const e = parse();
  e.records = e.records.slice(0, 3);
  expect(await verifyAuditExport(encode(e), options)).toMatchObject({
    ok: false,
    brokenAt: { seq: 6, reason: "anchor head != record hash" },
  });
});

test("01 验收 14: 导出只含本租户、空链可验，输出失败释放连接并清租户", async () => {
  const empty = await exported("B");
  expect(empty.count).toEqual({ records: 0, anchors: 0 });
  expect(await verifyAuditExport(empty.value, options)).toMatchObject({ ok: true, records: 0 });
  const broken = new Writable({
    write(_c, _e, done) {
      done(new Error("sink failed"));
    },
  });
  await expect(exportAudit(db.pool, "A", broken)).rejects.toThrow("sink failed");
  expect(
    (
      await db.pool.query(
        "SELECT current_setting('app.tenant_id', true) AS tenant, current_user AS role",
      )
    ).rows[0],
  ).toEqual({ tenant: "", role: "mortise_app" });
  expect((await db.pool.query("SHOW transaction_read_only")).rows[0].transaction_read_only).toBe(
    "off",
  );
  expect(broken.listenerCount("error")).toBe(0);
  expect((await exported()).value).toBe(text);
});

test("01 验收 25: 追加拒绝冲突租户、版本、保留键和非 JSON 事件", async () => {
  const client = await db.pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.tenant_id', 'invalid', true)");
    for (const event of [
      { tenant_id: "B" },
      { v: 2 },
      { seq: 1 },
      { prev_hash: GENESIS },
      { x: undefined },
    ])
      await expect(appendAudit(client, "invalid", signer, event)).rejects.toThrow();
    await client.query("ROLLBACK");
  } finally {
    client.release();
  }
  expect(auditSequence("9007199254740991")).toBe(Number.MAX_SAFE_INTEGER);
  for (const seq of ["9007199254740992", -1, "1.5", " 1 ", NaN, null])
    expect(() => auditSequence(seq)).toThrow();
});

async function cli(value: string, args: string[] = []) {
  const file = join(tsa.directory, "export.jsonl");
  await writeFile(file, value);
  return spawnSync(
    "pnpm",
    [
      "--filter",
      "@mortise/core",
      "run",
      "audit:verify",
      "--",
      file,
      "--pubkey",
      `k1=${join(tsa.directory, "audit-public.pem")}`,
      "--tsa-ca",
      tsa.caFile,
      ...args,
    ],
    { encoding: "utf8", env: { ...process.env, OPENSSL_BIN: tsa.opensslBin }, timeout: 15000 },
  );
}
test("01 验收 14: audit:verify 真命令通过、失败、库外基准和未锚定提示", async () => {
  const e = parse();
  e.records = e.records.slice(0, 3);
  e.anchors = e.anchors.slice(0, 1);
  const pass = await cli(encode(e));
  expect(pass.status, pass.stderr).toBe(0);
  expect(pass.stdout).toContain("通过：3 条记录");
  expect(pass.stdout).toContain("没有库外基准，删掉最近的记录查不出来");
  expect(pass.stdout).toContain("没锚定的记录条数：0");
  const fail = await cli(encode(e), ["--expect", `6:${honest[5]!.hash}`]);
  expect(fail.status).not.toBe(0);
  expect(fail.stdout).toContain("seq 6");
  expect(fail.stdout).not.toContain("没有库外基准");
  e.anchors = [];
  expect((await cli(encode(e))).status).not.toBe(0);
  const allowed = await cli(encode(e), ["--allow-unanchored"]);
  expect(allowed.status, allowed.stderr).toBe(0);
  expect(allowed.stdout).toContain("没锚定的记录条数：3");
}, 20000);

test("01 验收 14: 锚定时间必须等于回执内签名覆盖的时间", async () => {
  const e = parse();
  e.anchors[0]!.gen_time = new Date(Date.parse(e.anchors[0]!.gen_time) + 86400000).toISOString();
  expect(await verifyAuditExport(encode(e), options)).toMatchObject({
    ok: false,
    brokenAt: { seq: 3, reason: "anchor time != receipt time" },
  });
});

test("01 验收 14: 后续行格式损坏不掩盖前面的篡改", async () => {
  const e = parse();
  e.records[1]!.event.tool = "changed";
  expect(await verifyAuditExport(encode(e) + '{"broken":', options)).toMatchObject({
    ok: false,
    brokenAt: { seq: 2, reason: "hash mismatch" },
  });
});

// RFC 3161 的 statusString 位于 CMS 签名之外；测试保留完整 token，仅替换响应状态说明。
function withStatusText(receipt: Buffer, description: string): Buffer {
  const tlv = (tag: number, body: Buffer) => {
    const bytes: number[] = [];
    for (let n = body.length; n > 0; n >>= 8) bytes.unshift(n & 255);
    const length = body.length < 128 ? [body.length] : [128 + bytes.length, ...bytes];
    return Buffer.concat([Buffer.from([tag, ...length]), body]);
  };
  const content = (at: number) => {
    const first = receipt[at + 1]!;
    const count = first & 127;
    const length = first < 128 ? first : receipt.readUIntBE(at + 2, count);
    const start = at + 2 + (first < 128 ? 0 : count);
    return { start, end: start + length };
  };
  const outer = content(0);
  const oldStatus = content(outer.start);
  const status = tlv(
    0x30,
    Buffer.concat([Buffer.from([2, 1, 0]), tlv(0x30, tlv(0x0c, Buffer.from(description)))]),
  );
  return tlv(0x30, Buffer.concat([status, receipt.subarray(oldStatus.end, outer.end)]));
}

test("01 验收 14: 未签名状态说明不能冒充回执的盖戳时间", async () => {
  const e = parse();
  const anchor = e.anchors[0]!;
  const later = new Date(Date.parse(anchor.gen_time) + 86400000);
  anchor.response = withStatusText(
    Buffer.from(anchor.response, "base64"),
    `test status\nTime stamp: ${later.toUTCString()}\nend status`,
  ).toString("base64");
  anchor.gen_time = later.toISOString();
  expect(await verifyAuditExport(encode(e), options)).toMatchObject({
    ok: false,
    brokenAt: { seq: 3, reason: "anchor time != receipt time" },
  });
});

test("01 验收 14: 锚定行格式损坏报告该锚定的 seq", async () => {
  const e = parse();
  e.anchors[0]!.response = "!";
  expect(await verifyAuditExport(encode(e), options)).toMatchObject({
    ok: false,
    brokenAt: { seq: 3, reason: "invalid record/anchor or line order" },
  });
});

test("security probe: unsigned __proto__ field must be rejected", async () => {
  const e = parse();
  Object.defineProperty(e.records[0]!.event, "__proto__", {
    value: { source: "tampered" },
    enumerable: true,
  });
  expect(await verifyAuditExport(encode(e), options)).toMatchObject({
    ok: false,
    brokenAt: { seq: 1 },
  });
});

test("01 验收 14: 分批导出跨批次保持顺序和事件内容", async () => {
  const client = await db.pool.connect();
  client.release();
  const query = vi.spyOn(client, "query");
  let value = "";
  const out = new Writable({
    write(chunk, _encoding, done) {
      value += chunk.toString();
      done();
    },
  });
  try {
    expect(await exportAuditInBatches(db.pool, "A", out, 3)).toEqual({ records: 8, anchors: 2 });
    expect(value).toBe(text);
    const reads = query.mock.calls.filter(
      ([sql]) =>
        typeof sql === "string" &&
        sql.includes("FROM mortise.audit_records") &&
        sql.includes("LIMIT"),
    );
    expect(reads.length).toBeGreaterThanOrEqual(3);
    const events = value
      .trim()
      .split("\n")
      .slice(1, 9)
      .map((line) => JSON.parse(line).event);
    expect(events).toEqual(
      Array.from({ length: 8 }, (_, i) => ({ tool: `tool_${i + 1}`, tenant_id: "A", v: 1 })),
    );
  } finally {
    query.mockRestore();
  }
});

test("01 验收 25: 追加仅收非空租户、keyId、对象事件和 Ed25519 私钥", async () => {
  const client = await db.pool.connect();
  const query = vi.spyOn(client, "query");
  const invalid: Array<[string, typeof signer, Record<string, unknown>]> = [
    ["", signer, {}],
    ["A", { ...signer, keyId: "" }, {}],
    ...[null, [], "text", 1, true].map(
      (event) =>
        ["A", signer, event as unknown as Record<string, unknown>] as [
          string,
          typeof signer,
          Record<string, unknown>,
        ],
    ),
    ["A", { ...signer, privateKey: keys.publicKey }, {}],
    [
      "A",
      { ...signer, privateKey: generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey },
      {},
    ],
    [
      "A",
      { ...signer, privateKey: generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey },
      {},
    ],
    ["A", signer, JSON.parse('{"__proto__":{}}')],
  ];
  try {
    for (const [tenant, key, event] of invalid) {
      await expect(appendAudit(client, tenant, key, event)).rejects.toBeInstanceOf(TypeError);
      expect(query).not.toHaveBeenCalled();
    }
  } finally {
    query.mockRestore();
    client.release();
  }
});

test("01 验收 14: 校验格式严格，非法事件和私钥不被接受", async () => {
  for (const edit of [
    (e: Export) => {
      e.header.format = "other";
    },
    (e: Export) => {
      Object.assign(e.header, { publicKey: "untrusted" });
    },
    (e: Export) => {
      Object.assign(e.records[0]!, { extra: "untrusted" });
    },
    (e: Export) => {
      Object.assign(e.anchors[0]!, { extra: "untrusted" });
    },
    (e: Export) => {
      e.records[0]!.event.seq = 1;
    },
    (e: Export) => {
      e.records[0]!.event.nested = JSON.parse('{"__proto__":{}}');
    },
  ]) {
    const e = parse();
    edit(e);
    expect((await verifyAuditExport(encode(e), options)).ok).toBe(false);
  }
  expect(
    await verifyAuditExport(text, { ...options, publicKeys: { k1: keys.privateKey } }),
  ).toMatchObject({ ok: false, brokenAt: { seq: 1, reason: "signature invalid" } });
  const e = parse();
  const lines = [e.header, e.records[0], e.anchors[0], ...e.records.slice(1)];
  expect(
    (await verifyAuditExport(lines.map((r) => JSON.stringify(r)).join("\n"), options)).ok,
  ).toBe(false);
});

test("01 验收 14: 导出固定租户和链头上界，按 seq 与服务名排序并列出轮换钥匙", async () => {
  const client = await db.pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.tenant_id', 'rotation', true)");
    const records = [];
    for (let i = 1; i <= 12; i++)
      records.push(
        await appendAudit(
          client,
          "rotation",
          {
            keyId: i % 2 ? "z-key" : "a-key",
            privateKey: i % 2 ? keys.privateKey : other.privateKey,
          },
          { ordinal: i },
        ),
      );
    await client.query("SET ROLE mortise_worker");
    for (const [seq, authority] of [
      [12, "z"],
      [2, "z"],
      [2, "a"],
      [10, "a"],
    ] as const) {
      const receipt = tsa.stamp(records[seq - 1]!.hash);
      await client.query(
        "INSERT INTO mortise.audit_anchors (tenant_id, seq, head_hash, authority, response, gen_time, created_at) VALUES ($1,$2,$3,$4,$5,$6,$6)",
        ["rotation", seq, records[seq - 1]!.hash, authority, receipt.response, receipt.genTime],
      );
    }
    await client.query("SET ROLE mortise_app");
    await client.query("COMMIT");
  } finally {
    client.release();
  }
  let output = "";
  const out = new Writable({
    write(chunk, _enc, done) {
      output += chunk.toString();
      done();
    },
  });
  // 不让主键索引碰巧替缺失的 ORDER BY 排好序；物理插入顺序故意不同。
  await db.pool.query("SET enable_indexscan = off");
  await db.pool.query("SET enable_bitmapscan = off");
  expect(await exportAuditInBatches(db.pool, "rotation", out, 2)).toEqual({
    records: 12,
    anchors: 4,
  });
  const lines = output
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  expect(lines[0].keyIds).toEqual(["a-key", "z-key"]);
  expect(lines.slice(1, 13).map((r) => r.seq)).toEqual(Array.from({ length: 12 }, (_, i) => i + 1));
  expect(lines.slice(1, 13).map((r) => r.event)).toEqual(
    Array.from({ length: 12 }, (_, i) => ({ ordinal: i + 1, tenant_id: "rotation", v: 1 })),
  );
  expect(lines.slice(13).map((a) => [a.seq, a.authority])).toEqual([
    [2, "a"],
    [2, "z"],
    [10, "a"],
    [12, "z"],
  ]);
  expect(
    await verifyAuditExport(output, {
      ...options,
      publicKeys: { "z-key": keys.publicKey, "a-key": other.publicKey },
    }),
  ).toMatchObject({ ok: true });
  expect(out.listenerCount("error")).toBe(0);
});

test("01 验收 14: 导出期间只读、READ COMMITTED、lock_timeout 为 5 秒", async () => {
  const client = await db.pool.connect();
  client.release();
  let inspected = false;
  const out = new Writable({
    write(_chunk, _enc, done) {
      if (inspected) {
        done();
        return;
      }
      inspected = true;
      client
        .query(
          "SELECT current_setting('transaction_read_only') AS ro, current_setting('transaction_isolation') AS isolation, current_setting('lock_timeout') AS timeout",
        )
        .then(({ rows }) => {
          expect(rows[0]).toEqual({ ro: "on", isolation: "read committed", timeout: "5s" });
          done();
        })
        .catch(done);
    },
  });
  await exportAudit(db.pool, "A", out);
  expect(inspected).toBe(true);
});

test("01 验收 14: 公钥必须自有，锚定顺序不影响未锚定条数", async () => {
  expect(
    await verifyAuditExport(text, { ...options, publicKeys: Object.create(options.publicKeys) }),
  ).toMatchObject({ ok: false, brokenAt: { seq: 1, reason: "unknown key_id" } });
  const e = parse();
  e.anchors.reverse();
  expect(await verifyAuditExport(encode(e), options)).toMatchObject({
    ok: true,
    unanchoredTail: 2,
  });
});

test("01 验收 14: 导出清理会话设置，异步流错误后不再写入", async () => {
  const client = await db.pool.connect();
  await client.query("SET statement_timeout = '2s'");
  client.release();
  let writes = 0;
  const stream = new Writable({
    write(_chunk, _enc, done) {
      writes++;
      done();
    },
  });
  const original = client.query;
  const query = vi.spyOn(client, "query");
  // 在两个写入之间由数据库返回驱动流错误，回调外的错误也必须终止后续写入。
  query.mockImplementation(function (
    this: typeof client,
    ...args: Parameters<typeof client.query>
  ) {
    if (
      typeof args[0] === "string" &&
      args[0].includes("FROM mortise.audit_records") &&
      args[0].includes("LIMIT")
    )
      stream.emit("error", new Error("async sink failure"));
    return original.apply(this, args);
  } as typeof client.query);
  try {
    await expect(exportAudit(db.pool, "A", stream)).rejects.toThrow("async sink failure");
    expect(writes).toBe(1);
    expect(stream.listenerCount("error")).toBe(0);
  } finally {
    query.mockRestore();
  }
  expect((await db.pool.query("SHOW statement_timeout")).rows[0].statement_timeout).toBe("0");
  expect((await db.pool.query("SHOW transaction_read_only")).rows[0].transaction_read_only).toBe(
    "off",
  );
});
