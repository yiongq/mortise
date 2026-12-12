import { execFileSync, spawnSync } from "node:child_process";
import { generateKeyPairSync, sign, X509Certificate } from "node:crypto";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, expect, test } from "vitest";
import { auditHash, GENESIS } from "../../packages/core/src/audit-chain.js";
import { verifyAuditExport } from "../../packages/core/src/audit-export.js";
import { createTestTsa } from "../../packages/core/test/tsa.js";

let trusted: ReturnType<typeof createTestTsa>;
let other: ReturnType<typeof createTestTsa>;
const rootsDirectory = fileURLToPath(new URL("../../packages/core/tsa-roots/", import.meta.url));
const rootFingerprints = {
  "freetsa-root.pem":
    "A6:37:9E:7C:EC:C0:5F:AA:3C:BF:07:60:13:D7:45:E3:27:BB:BA:A3:8C:0B:9A:F2:24:69:D4:70:1D:18:AA:BC",
  "digicert-trusted-root-g4.pem":
    "55:2F:7B:DC:F1:A7:AF:9E:6C:E6:72:01:7F:4F:12:AB:F7:72:40:C7:8E:76:1A:C2:03:D1:D9:D2:0A:C8:99:88",
};
beforeAll(() => {
  trusted = createTestTsa();
  other = createTestTsa();
});
afterAll(() => {
  trusted?.close();
  other?.close();
});
function signedExport() {
  const keys = generateKeyPairSync("ed25519");
  const event = { tenant_id: "root-test", v: 1, tool: "synthetic" };
  const hash = auditHash(event, 1, GENESIS);
  const receipt = trusted.stamp(hash);
  const text = [
    { format: "mortise-audit/1", tenantId: "root-test", keyIds: ["k"] },
    {
      type: "record",
      seq: 1,
      prev_hash: GENESIS,
      hash,
      event,
      key_id: "k",
      sig: sign(null, Buffer.from(hash, "hex"), keys.privateKey).toString("base64"),
    },
    {
      type: "anchor",
      seq: 1,
      head_hash: hash,
      authority: "test",
      response: receipt.response.toString("base64"),
      gen_time: receipt.genTime,
    },
  ]
    .map((r) => JSON.stringify(r))
    .join("\n");
  return { keys, text };
}

test("01 验收 14: 多个 tsaCaFiles 中正确根不在首位，前一个 PEM 末尾没有换行也能验过", async () => {
  const { keys, text } = signedExport();
  const noNewline = join(other.directory, "no-newline.pem");
  writeFileSync(noNewline, readFileSync(other.caFile, "utf8").trimEnd());
  expect(
    await verifyAuditExport(text, {
      publicKeys: { k: keys.publicKey },
      tsaCaFiles: [noNewline, trusted.caFile],
      opensslBin: trusted.opensslBin,
    }),
  ).toMatchObject({ ok: true, anchors: 1, unanchoredTail: 0 });
});

test("01 验收 14: 默认根目录恰有两张指定 PEM 且 OpenSSL SHA-256 指纹与 P4 一致", () => {
  const files = readdirSync(rootsDirectory)
    .filter((file) => file.endsWith(".pem"))
    .sort();
  expect(files).toEqual(Object.keys(rootFingerprints).sort());
  for (const [file, fingerprint] of Object.entries(rootFingerprints)) {
    const output = execFileSync(
      trusted.opensslBin,
      ["x509", "-in", join(rootsDirectory, file), "-noout", "-fingerprint", "-sha256"],
      { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    );
    expect(output.trim().split("=")[1]).toBe(fingerprint);
  }
});

test("01 验收 14: audit:verify 未给 --tsa-ca 时读取全部默认根证书并拒绝测试 TSA", async () => {
  const { keys, text } = signedExport();
  // First establish that the fixture passes with its own CA, so another broken field
  // cannot masquerade as rejection of an untrusted certificate.
  expect(
    await verifyAuditExport(text, {
      publicKeys: { k: keys.publicKey },
      tsaCaFiles: [trusted.caFile],
      opensslBin: trusted.opensslBin,
    }),
  ).toMatchObject({ ok: true, anchors: 1 });
  const file = join(trusted.directory, "default-roots.jsonl");
  const pubkey = join(trusted.directory, "audit-public.pem");
  const observedBundle = join(trusted.directory, "observed-roots.pem");
  const observer = join(trusted.directory, "openssl-observer.cjs");
  writeFileSync(file, text);
  writeFileSync(pubkey, keys.publicKey.export({ type: "spki", format: "pem" }));
  // Observe the actual -CAfile supplied by the CLI, then delegate every invocation
  // to real OpenSSL. Neither the repository roots nor the verification result is mocked.
  writeFileSync(
    observer,
    `#!/usr/bin/env node
const { copyFileSync } = require("node:fs");
const { spawnSync } = require("node:child_process");
const args = process.argv.slice(2);
const caIndex = args.indexOf("-CAfile");
if (args[0] === "ts" && args.includes("-verify") && caIndex >= 0)
  copyFileSync(args[caIndex + 1], ${JSON.stringify(observedBundle)});
const result = spawnSync(${JSON.stringify(trusted.opensslBin)}, args, { stdio: "inherit" });
process.exit(result.status ?? 1);
`,
    { mode: 0o700 },
  );
  const result = spawnSync(
    "pnpm",
    ["--filter", "@mortise/core", "run", "audit:verify", "--", file, "--pubkey", `k=${pubkey}`],
    { encoding: "utf8", env: { ...process.env, OPENSSL_BIN: observer }, timeout: 15000 },
  );
  expect(result.status, result.stdout + result.stderr).toBe(1);
  expect(result.stdout).toContain("失败：seq 1 · OpenSSL TSA verification failed");
  expect(result.stdout + result.stderr).not.toContain("no TSA root certificates");
  const certificates =
    readFileSync(observedBundle, "utf8").match(
      /-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g,
    ) ?? [];
  expect(certificates.map((pem) => new X509Certificate(pem).fingerprint256).sort()).toEqual(
    Object.values(rootFingerprints).sort(),
  );
}, 20000);

test("01 验收 14: 显式 --tsa-ca 只信指定根而不追加默认根", () => {
  const { keys, text } = signedExport();
  const file = join(trusted.directory, "explicit.jsonl");
  const pub = join(trusted.directory, "explicit-public.pem");
  const bundle = join(trusted.directory, "explicit-bundle.pem");
  const observer = join(trusted.directory, "explicit-openssl.cjs");
  writeFileSync(file, text);
  writeFileSync(pub, keys.publicKey.export({ type: "spki", format: "pem" }));
  writeFileSync(
    observer,
    `#!/usr/bin/env node
const { copyFileSync } = require("node:fs");
const { spawnSync } = require("node:child_process");
const args = process.argv.slice(2);
const at = args.indexOf("-CAfile");
if (args[0] === "ts" && args.includes("-verify") && at >= 0) copyFileSync(args[at + 1], ${JSON.stringify(bundle)});
process.exit(spawnSync(${JSON.stringify(trusted.opensslBin)}, args, { stdio: "inherit" }).status ?? 1);
`,
    { mode: 0o700 },
  );
  const result = spawnSync(
    "pnpm",
    [
      "--filter",
      "@mortise/core",
      "run",
      "audit:verify",
      "--",
      file,
      "--pubkey",
      `k=${pub}`,
      "--tsa-ca",
      trusted.caFile,
    ],
    { encoding: "utf8", env: { ...process.env, OPENSSL_BIN: observer }, timeout: 15000 },
  );
  expect(result.status, result.stdout + result.stderr).toBe(0);
  expect(result.stdout).toContain("通过：1 条记录，1 个锚定");
  const certificates =
    readFileSync(bundle, "utf8").match(
      /-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g,
    ) ?? [];
  expect(certificates.map((pem) => new X509Certificate(pem).fingerprint256)).toEqual([
    new X509Certificate(readFileSync(trusted.caFile)).fingerprint256,
  ]);
}, 20000);
