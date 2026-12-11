import { generateKeyPairSync, sign } from "node:crypto";
import { setTimeout } from "node:timers/promises";
import { beforeAll, afterAll, expect, test } from "vitest";
import { auditHash, GENESIS } from "../../packages/core/src/audit-chain.js";
import { verifyAuditExport, type VerifyOptions } from "../../packages/core/src/audit-export.js";
import { createTestTsa } from "../../packages/core/test/tsa.js";

let tsa: ReturnType<typeof createTestTsa>;
let options: VerifyOptions;
let beforeExpiry: string;
const keys = generateKeyPairSync("ed25519");
const event = { tenant_id: "A", v: 1, tool: "time-test" };
const hash = auditHash(event, 1, GENESIS);
function stamped() {
  const { response, genTime } = tsa.stamp(hash);
  return [
    { format: "mortise-audit/1", tenantId: "A", keyIds: ["k1"] },
    {
      type: "record",
      seq: 1,
      prev_hash: GENESIS,
      hash,
      key_id: "k1",
      sig: sign(null, Buffer.from(hash, "hex"), keys.privateKey).toString("base64"),
      event,
    },
    {
      type: "anchor",
      seq: 1,
      head_hash: hash,
      authority: "short-lived",
      gen_time: genTime,
      response: response.toString("base64"),
    },
  ]
    .map((v) => JSON.stringify(v))
    .join("\n");
}
beforeAll(async () => {
  tsa = createTestTsa({ validitySeconds: 3 });
  options = {
    publicKeys: { k1: keys.publicKey },
    tsaCaFiles: [tsa.caFile],
    opensslBin: tsa.opensslBin,
  };
  beforeExpiry = stamped();
  expect(Date.parse(JSON.parse(beforeExpiry.split("\n")[2]!).gen_time)).toBeLessThan(
    tsa.expiresAt!,
  );
  await setTimeout(Math.max(0, tsa.expiresAt! + 1100 - Date.now()));
}, 10000);
afterAll(() => tsa?.close());
test("01 验收 14: 盖戳时有效而校验时已过期的证书仍通过", async () => {
  expect(Date.now()).toBeGreaterThan(tsa.expiresAt!);
  expect(await verifyAuditExport(beforeExpiry, options)).toMatchObject({ ok: true });
});
test("01 验收 14: 证书过期之后才签出的回执拒绝", async () => {
  expect(await verifyAuditExport(stamped(), options)).toMatchObject({
    ok: false,
    brokenAt: { seq: 1, reason: "OpenSSL TSA verification failed" },
  });
});
