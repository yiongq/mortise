import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { gzipSync } from "node:zlib";
import { afterAll, afterEach, beforeAll, expect, test, vi } from "vitest";
import { createRfc3161Authority } from "../../packages/connectors/src/tsa.js";
import { createAnchorer } from "../../packages/core/src/anchor.js";
import { Pool } from "../../packages/core/test/postgres.js";
import { createTestTsa } from "../../packages/core/test/tsa.js";
import {
  createTsaServer,
  decodeDer,
  editInfo,
  editQuery,
  encodeDer,
  type DerNode,
} from "../support/tsa-server.js";

vi.mock("node:crypto", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:crypto")>();
  return { ...actual, randomBytes: vi.fn(actual.randomBytes) };
});

let tsa: ReturnType<typeof createTestTsa>;
const servers: Awaited<ReturnType<typeof createTsaServer>>[] = [];
const digest = Buffer.alloc(32, 0xa5);
beforeAll(() => {
  tsa = createTestTsa();
});
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => s.close()));
  vi.mocked(randomBytes).mockReset();
});
afterAll(() => tsa.close());
async function setup(options: Parameters<typeof createTsaServer>[1] = {}, timeoutMs = 1000) {
  const server = await createTsaServer(tsa, options);
  servers.push(server);
  return {
    server,
    authority: createRfc3161Authority({ name: "local", url: server.url, timeoutMs }),
  };
}

test("01 验收 15: 请求只有版本 1、SHA-256 摘要、随机 64 位 nonce 和 certReq，原样返回回执和盖戳时间", async () => {
  const { server, authority } = await setup();
  const nonces = new Set<string>();
  for (let i = 0; i < 3; i++) {
    const result = await authority.stamp(digest);
    const request = server.requests[i]!;
    expect(request.method).toBe("POST");
    expect(request.contentType).toBe("application/timestamp-query");
    const root = decodeDer(request.query);
    expect(root).toHaveLength(1);
    expect(root[0]!.tag).toBe(0x30);
    const fields = root[0]!.children;
    expect(fields.map((n) => n.tag)).toEqual([2, 0x30, 2, 1]);
    expect(fields[0]!.body).toEqual(Buffer.from([1]));
    expect(fields[1]!.children[0]!.children[0]!.body.toString("hex")).toBe("608648016503040201");
    expect(fields[1]!.children[1]!.body).toEqual(digest);
    const nonce = fields[2]!.body;
    expect(nonce[0]!).toBeLessThan(128);
    expect(BigInt(`0x${nonce.toString("hex")}`)).toBeGreaterThan(0n);
    expect(BigInt(`0x${nonce.toString("hex")}`)).toBeLessThan(1n << 64n);
    nonces.add(nonce.toString("hex"));
    expect(fields[3]!.body).toEqual(Buffer.from([255]));
    // OpenSSL independently parses the request and verifies the response against it.
    writeFileSync(join(tsa.directory, "observed.tsq"), request.query);
    writeFileSync(join(tsa.directory, "observed.tsr"), result.response);
    const parsed = execFileSync(
      tsa.opensslBin,
      ["ts", "-query", "-in", join(tsa.directory, "observed.tsq"), "-text"],
      { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    );
    expect(parsed).toContain("Certificate required: yes");
    expect(parsed).toContain("Policy OID: unspecified");
    expect(
      execFileSync(
        tsa.opensslBin,
        [
          "ts",
          "-verify",
          "-queryfile",
          join(tsa.directory, "observed.tsq"),
          "-in",
          join(tsa.directory, "observed.tsr"),
          "-CAfile",
          tsa.caFile,
        ],
        { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
      ),
    ).toContain("Verification: OK");
    expect(result.response).toEqual(request.response);
    expect(result.genTime).toBe(request.genTime);
  }
  expect(nonces.size).toBe(3);
});

test.each([1, 2])(
  "01 验收 15: PKIStatus %s 非 granted 被拒绝（含有令牌的状态 1）",
  async (status) => {
    const { authority } = await setup({
      transformResponse: (response) => {
        const root = decodeDer(response)[0]!;
        root.children[0]!.children[0]!.body = Buffer.from([status]);
        return encodeDer(root);
      },
    });
    await expect(authority.stamp(digest)).rejects.toThrow("RFC 3161 timestamp request failed");
  },
);
test("01 验收 15: 摘要不符被拒绝", async () => {
  const { authority } = await setup({
    transformQuery: (q) =>
      editQuery(q, (f) => {
        f[1]!.children[1]!.body = Buffer.alloc(32, 1);
      }),
  });
  await expect(authority.stamp(digest)).rejects.toThrow();
});
test("01 验收 15: nonce 不符的另一请求回执被拒绝且之后恢复", async () => {
  const { server, authority } = await setup();
  await authority.stamp(digest);
  server.options.otherQueryOnce = server.requests[0]!.query;
  await expect(authority.stamp(digest)).rejects.toThrow();
  await expect(authority.stamp(digest)).resolves.toHaveProperty("genTime");
});
test("01 验收 15: 缺失 nonce 被拒绝", async () => {
  const { authority } = await setup({
    transformQuery: (q) =>
      editQuery(q, (f) => {
        f.splice(2, 1);
      }),
  });
  await expect(authority.stamp(digest)).rejects.toThrow();
});
test("01 验收 15: 没令牌的 granted 被拒绝", async () => {
  const { authority } = await setup({ status: 0 });
  await expect(authority.stamp(digest)).rejects.toThrow();
});
test("01 验收 15: HTTP 500 不泄露响应内容", async () => {
  const { authority } = await setup({ httpStatus: 500 });
  await expect(authority.stamp(digest)).rejects.toThrow(/^RFC 3161 timestamp request failed$/);
});
test.each([
  ["半截 DER", (r: Buffer) => r.subarray(0, -1)],
  ["BER 不定长", (r: Buffer) => Buffer.concat([Buffer.from([0x30, 0x80]), r, Buffer.from([0, 0])])],
  ["尾部垃圾", (r: Buffer) => Buffer.concat([r, Buffer.from([0])])],
  [
    "摘要算法不符",
    (r: Buffer) =>
      editInfo(r, (f) => {
        f[2]!.children[0]!.children[0]!.body = Buffer.from("608648016503040202", "hex");
      }),
  ],
  [
    "非法时间",
    (r: Buffer) =>
      editInfo(r, (f) => {
        f[4]!.body = Buffer.from("20260231010203Z");
      }),
  ],
] as const)("01 验收 15: %s 被拒绝", async (_name, transformResponse) => {
  const { authority } = await setup({ transformResponse });
  await expect(authority.stamp(digest)).rejects.toThrow();
});
test("01 验收 15: 盖戳时间保留小数秒", async () => {
  const { authority } = await setup({
    transformResponse: (r) =>
      editInfo(r, (f) => {
        f[4]!.body = Buffer.from("20261112010203.123456Z");
      }),
  });
  expect((await authority.stamp(digest)).genTime).toBe("2026-11-12T01:02:03.123456Z");
});
test("01 验收 15: 超时终止请求", async () => {
  const { authority } = await setup({ delayMs: 150 }, 30);
  await expect(authority.stamp(digest)).rejects.toThrow();
});
test.each([0, 31, 33])("01 验收 15: digest 长度 %s 不发请求", async (size) => {
  const { server, authority } = await setup();
  await expect(authority.stamp(Buffer.alloc(size))).rejects.toThrow("32 bytes");
  expect(server.requests).toHaveLength(0);
});

test("01 验收 15: 空 BIT STRING 不是合法 DER", async () => {
  const { authority } = await setup({
    transformResponse: (r) => {
      const root = decodeDer(r)[0]!;
      root.children[0]!.children.push({ tag: 3, body: Buffer.alloc(0), children: [] });
      return encodeDer(root);
    },
  });
  await expect(authority.stamp(digest)).rejects.toThrow();
});

test("01 验收 15: 时间中的非 ASCII 高位字节不是合法 DER", async () => {
  const { authority } = await setup({
    transformResponse: (r) =>
      editInfo(r, (f) => {
        f[4]!.body[0]! |= 0x80;
      }),
  });
  await expect(authority.stamp(digest)).rejects.toThrow();
});

test("01 验收 15: nonce 原样使用随机源的全部 64 位", async () => {
  const { server, authority } = await setup();
  for (const hex of ["fedcba9876543210", "0123456789abcdef"]) {
    vi.mocked(randomBytes).mockImplementationOnce(((size: number) => {
      expect(size).toBe(8);
      return Buffer.from(hex, "hex");
    }) as typeof randomBytes);
    await authority.stamp(digest);
    const nonce = decodeDer(server.requests.at(-1)!.query)[0]!.children[2]!.body;
    expect(BigInt(`0x${nonce.toString("hex")}`)).toBe(BigInt(`0x${hex}`));
  }
});

test("01 验收 15: HTTP 500 即使带本次请求的合法回执也拒绝", async () => {
  const { authority } = await setup({
    sendResponse: (response, res) => {
      res.writeHead(500).end(response);
    },
  });
  await expect(authority.stamp(digest)).rejects.toThrow("RFC 3161 timestamp request failed");
});

test("01 验收 15: HTTP 302 被拒绝且不跟随重定向", async () => {
  const { authority, server } = await setup();
  server.options.sendResponse = (_response, res) => {
    res.writeHead(302, { Location: server.url }).end();
  };
  await expect(authority.stamp(digest)).rejects.toThrow("RFC 3161 timestamp request failed");
  expect(server.requests).toHaveLength(1);
});

test.each([0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])(
  "01 验收 15: timeoutMs 非法值 %s 在构造时拒绝",
  (timeoutMs) => {
    expect(() =>
      createRfc3161Authority({ name: "invalid", url: "http://127.0.0.1", timeoutMs }),
    ).toThrow(TypeError);
  },
);

const node = (tag: number, body: number[] = [], children: DerNode[] = []): DerNode => ({
  tag,
  body: Buffer.from(body),
  children,
});
function editReceipt(response: Buffer, edit: (root: DerNode) => void): Buffer {
  const root = decodeDer(response)[0]!;
  edit(root);
  return encodeDer(root);
}
const signedData = (root: DerNode) => root.children[1]!.children[1]!.children[0]!.children;
const certificateEncoding = (bytes: number[]) => (response: Buffer) =>
  editReceipt(response, (root) => {
    // Only the appended certificate encoding is changed. Signature validation belongs to D9's offline verifier.
    signedData(root)[3]!.children.push({ ...node(0x80), encoded: Buffer.from(bytes) });
  });
const malformedReceipts: Array<[string, (response: Buffer) => Buffer]> = [
  [
    "长度带前导零",
    (r) => Buffer.concat([r.subarray(0, 1), Buffer.from([r[1]! + 1, 0]), r.subarray(2)]),
  ],
  [
    "短长度使用长编码",
    (r) =>
      editReceipt(r, (root) => {
        root.children[0]!.children[0]!.encoded = Buffer.from([2, 0x81, 1, 0]);
      }),
  ],
  ["顶层有两个完整元素", (r) => Buffer.concat([r, Buffer.from([5, 0])])],
  ["缺少长度字节", certificateEncoding([0x80])],
  ["EOC 标签", certificateEncoding([0, 0])],
  ["不支持的高标签编码", certificateEncoding([0x9f, 0])],
  ["空 INTEGER", certificateEncoding([2, 0])],
  ["正整数非最短编码", certificateEncoding([2, 2, 0, 1])],
  ["负整数非最短编码", certificateEncoding([2, 2, 255, 128])],
  ["BOOLEAN 长度不为一", certificateEncoding([1, 2, 255, 255])],
  ["BOOLEAN 非规范真值", certificateEncoding([1, 1, 1])],
  ["NULL 非空", certificateEncoding([5, 1, 0])],
  ["BIT STRING unused bits 超过七", certificateEncoding([3, 2, 8, 0])],
  ["BIT STRING 尾部未用位非零", certificateEncoding([3, 2, 1, 1])],
  ["OID 为空", certificateEncoding([6, 0])],
  ["OID 未终止", certificateEncoding([6, 1, 0x81])],
  ["OID 非最短分量", certificateEncoding([6, 2, 0x80, 1])],
  ["SEQUENCE 使用原始编码", certificateEncoding([0x10, 0])],
  ["SET 使用原始编码", certificateEncoding([0x11, 0])],
  ["OCTET STRING 使用构造编码", certificateEncoding([0x24, 0])],
  [
    "构造嵌套超过深度上限",
    (r) =>
      editReceipt(r, (root) => {
        let nested = node(5);
        for (let i = 0; i < 33; i++) nested = node(0xa0, [], [nested]);
        signedData(root)[3]!.children.push(nested);
      }),
  ],
  [
    "外层字段多于两个",
    (r) =>
      editReceipt(r, (root) => {
        root.children.push(node(5));
      }),
  ],
  [
    "状态文本标签错误",
    (r) =>
      editReceipt(r, (root) => {
        root.children[0]!.children.push(node(0x30, [], [node(4)]));
      }),
  ],
  [
    "状态尾部有多余字段",
    (r) =>
      editReceipt(r, (root) => {
        root.children[0]!.children.push(node(3, [0]), node(5));
      }),
  ],
  [
    "ContentInfo 有多余字段",
    (r) =>
      editReceipt(r, (root) => {
        root.children[1]!.children.push(node(5));
      }),
  ],
  [
    "SignedData 版本不是三",
    (r) =>
      editReceipt(r, (root) => {
        signedData(root)[0]!.body = Buffer.from([2]);
      }),
  ],
  [
    "digestAlgorithms 标签错误",
    (r) =>
      editReceipt(r, (root) => {
        signedData(root)[1]!.tag = 0x30;
      }),
  ],
  [
    "encapContentInfo 有多余字段",
    (r) =>
      editReceipt(r, (root) => {
        signedData(root)[2]!.children.push(node(5));
      }),
  ],
  [
    "SignedData 尾部有多余字段",
    (r) =>
      editReceipt(r, (root) => {
        signedData(root).push(node(5));
      }),
  ],
  [
    "TSTInfo 版本不是一",
    (r) =>
      editInfo(r, (f) => {
        f[0]!.body = Buffer.from([2]);
      }),
  ],
  [
    "messageImprint 有多余字段",
    (r) =>
      editInfo(r, (f) => {
        f[2]!.children.push(node(5));
      }),
  ],
  [
    "算法参数不是 NULL",
    (r) =>
      editInfo(r, (f) => {
        f[2]!.children[0]!.children[1]!.tag = 4;
      }),
  ],
  [
    "算法标识有多余字段",
    (r) =>
      editInfo(r, (f) => {
        f[2]!.children[0]!.children.push(node(5));
      }),
  ],
  [
    "序列号是负整数",
    (r) =>
      editInfo(r, (f) => {
        f[3]!.body = Buffer.from([128]);
      }),
  ],
  [
    "TSTInfo 尾部有多余字段",
    (r) =>
      editInfo(r, (f) => {
        f.push(node(5));
      }),
  ],
];
test.each(malformedReceipts)("01 验收 15: DER 或令牌拒绝 %s", async (_name, transformResponse) => {
  const { authority } = await setup({ transformResponse });
  await expect(authority.stamp(digest)).rejects.toThrow("RFC 3161 timestamp request failed");
});

// Constructor-only contracts stay in the unit project; no database connection is opened.
test.each([
  ["minIntervalMs", { minIntervalMs: -1 }],
  ["minIntervalMs 非整数", { minIntervalMs: 1.5 }],
  ["maxRecords", { maxRecords: 0 }],
  ["maxRecords 非整数", { maxRecords: 1.5 }],
])("01 验收 15: 锚定构造参数 %s 非法时抛 TypeError", async (_name, options) => {
  const pool = new Pool({ host: "127.0.0.1" });
  try {
    expect(() => createAnchorer({ pool, authorities: [], ...options })).toThrow(TypeError);
  } finally {
    await pool.end();
  }
});
test.each([[""], ["duplicate", "duplicate"]])(
  "01 验收 15: 服务名为空或重复时构造抛 TypeError (%j)",
  async (...names) => {
    const pool = new Pool({ host: "127.0.0.1" });
    try {
      const authorities = names.map((name) => ({
        name,
        stamp: async () => {
          throw new Error("must not call");
        },
      }));
      expect(() => createAnchorer({ pool, authorities })).toThrow(TypeError);
    } finally {
      await pool.end();
    }
  },
);

function padReceipt(response: Buffer, size: number): Buffer {
  const root = decodeDer(response)[0]!;
  const text = node(0x0c);
  root.children[0]!.children.push(node(0x30, [], [text]));
  let encoded = encodeDer(root);
  while (encoded.length !== size) {
    text.body = Buffer.alloc(text.body.length + size - encoded.length, 0x78);
    encoded = encodeDer(root);
  }
  return encoded;
}

test("01 验收 15: Content-Length 超过 64 KiB 时不读取响应体", async () => {
  let bodySent = false;
  const { authority } = await setup({
    sendResponse: async (response, res) => {
      res.writeHead(200, { "Content-Length": String(65537) });
      res.flushHeaders();
      await delay(150);
      if (!res.destroyed) {
        bodySent = true;
        res.end(padReceipt(response, 65537));
      }
    },
  });
  await expect(authority.stamp(digest)).rejects.toThrow("RFC 3161 timestamp request failed");
  expect(bodySent).toBe(false);
});

test("01 验收 15: 无 Content-Length 的分块体超限后中止且不读完", async () => {
  let sentBytes = 0;
  let finish!: () => void;
  const finished = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const { authority } = await setup({
    sendResponse: async (response, res) => {
      try {
        const padded = padReceipt(response, 96 * 1024);
        res.writeHead(200, { "Transfer-Encoding": "chunked" });
        res.write(padded.subarray(0, 65537));
        sentBytes = 65537;
        await delay(150);
        if (!res.destroyed) {
          sentBytes = padded.length;
          res.end(padded.subarray(65537));
        }
      } finally {
        finish();
      }
    },
  });
  await expect(authority.stamp(digest)).rejects.toThrow("RFC 3161 timestamp request failed");
  await finished;
  expect(sentBytes).toBe(65537);
});

test("01 验收 15: Content-Encoding gzip 被拒绝", async () => {
  const { authority } = await setup({
    sendResponse: (response, res) => {
      res.writeHead(200, { "Content-Encoding": "gzip" }).end(gzipSync(response));
    },
  });
  await expect(authority.stamp(digest)).rejects.toThrow("RFC 3161 timestamp request failed");
});

test("01 验收 15: 正好 64 KiB 的合法回执照常通过", async () => {
  const { server, authority } = await setup({ transformResponse: (r) => padReceipt(r, 65536) });
  const result = await authority.stamp(digest);
  expect(result.response).toEqual(server.requests[0]!.response);
  expect(result.response.length).toBe(65536);
  expect(result.genTime).toBe(server.requests[0]!.genTime);
});

test.each(["成功返回", "响应体超限被拒", "流读取途中出错"] as const)(
  "01 验收 15: %s后释放响应体读取锁",
  async (path) => {
    const { authority } = await setup({
      sendResponse: async (response, res) => {
        if (path === "响应体超限被拒") {
          // No Content-Length: rejection must happen after acquiring the reader.
          res.writeHead(200, { "Transfer-Encoding": "chunked" });
          res.end(padReceipt(response, 65537));
        } else if (path === "流读取途中出错") {
          res.writeHead(200, { "Content-Length": String(response.length) });
          res.write(response.subarray(0, Math.floor(response.length / 2)));
          await delay(50);
          res.destroy();
        } else {
          res.end(response);
        }
      },
    });
    const originalFetch = globalThis.fetch;
    let observed: Response | undefined;
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (...args) => {
      observed = await originalFetch(...args);
      return observed;
    });
    try {
      if (path === "成功返回") {
        await expect(authority.stamp(digest)).resolves.toHaveProperty("genTime");
      } else {
        await expect(authority.stamp(digest)).rejects.toThrow("RFC 3161 timestamp request failed");
      }
      expect(observed).toBeDefined();
      expect(observed!.bodyUsed).toBe(true);
      expect(observed!.body).not.toBeNull();
      expect(observed!.body!.locked).toBe(false);
    } finally {
      fetchSpy.mockRestore();
    }
  },
);

test("01 验收 15: 请求只含协议头及运行时自动头", async () => {
  const { authority, server } = await setup();
  await authority.stamp(digest);
  const headers = server.requests[0]!.headers;
  expect(headers["content-type"]).toBe("application/timestamp-query");
  expect(headers["accept-encoding"]).toBe("identity");
  const allowed = new Set([
    "content-type",
    "accept-encoding",
    "host",
    "content-length",
    "connection",
    "accept",
    "accept-language",
    "sec-fetch-mode",
    "user-agent",
  ]);
  expect(Object.keys(headers).filter((key) => !allowed.has(key))).toEqual([]);
});
