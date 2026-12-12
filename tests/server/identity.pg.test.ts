import { generateKeyPairSync, sign } from "node:crypto";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, expect, test } from "vitest";
import { createGovernance } from "../../packages/core/src/governance.js";
import type { Principal, ToolResult } from "../../packages/core/src/types.js";
import { createAdminPool, installForTest, type Pool } from "../../packages/core/test/postgres.js";
import { loadRequestConfig } from "../../packages/server/src/config.js";
import { authenticateRequest } from "../../packages/server/src/principal.js";
import { ROLE_CLAIM, TENANT_CLAIM } from "../../packages/server/src/token.js";
import { signer } from "../core/approvals-fixture.js";
import { approvalFixture, businessDdl } from "../core/governance-fixture.js";
import { claims, clock, ec, identityFixture } from "./identity-fixture.js";

// Identity-module → real core/Postgres integration. This is not an HTTP transport test.
const fixture = identityFixture();
const secondIssuer = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const rotated = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
writeFileSync(
  join(fixture.dir, "jwks-b.json"),
  JSON.stringify({
    keys: [{ ...secondIssuer.publicKey.export({ format: "jwk" }), kid: "second" }],
  }),
);
fixture.raw.issuers[1].jwksFile = "jwks-b.json";
fixture.jwks.keys.push({
  ...rotated.publicKey.export({ format: "jwk" }),
  kid: "rotated",
  alg: "ES256",
});
writeFileSync(join(fixture.dir, "jwks.json"), JSON.stringify(fixture.jwks));
fixture.raw.integrations[0].serviceAccount.role = "requester";
const config = fixture.load();
let installed: Awaited<ReturnType<typeof installForTest>>;
let admin: Pool;
beforeAll(async () => {
  installed = await installForTest();
  admin = createAdminPool();
  await admin.query(businessDdl);
});
afterAll(async () => {
  if (admin) {
    await admin.query(
      "DROP TABLE IF EXISTS public.gov_test_business, public.gov_test_targets CASCADE",
    );
    await admin.end();
  }
  await installed?.cleanup();
  rmSync(fixture.dir, { recursive: true, force: true });
});
function token(overrides: Record<string, unknown> = {}, key = ec.privateKey, kid = "ES256") {
  const header = Buffer.from(
    JSON.stringify({ alg: "ES256", typ: "mortise-actor+jwt", kid }),
  ).toString("base64url");
  const payload = Buffer.from(
    JSON.stringify(claims({ [ROLE_CLAIM]: "requester", ...overrides })),
  ).toString("base64url");
  const signature = sign("sha256", Buffer.from(`${header}.${payload}`), {
    key,
    dsaEncoding: "ieee-p1363",
  });
  return `${header}.${payload}.${signature.toString("base64url")}`;
}
function authenticate(
  actorToken?: string,
  credential = fixture.credential,
  trust = config,
): Principal {
  return authenticateRequest(trust, { authorization: `Bearer ${credential}`, actorToken }, clock)
    .principal;
}
function setup() {
  const f = approvalFixture();
  const core = createGovernance({
    pool: installed.pools.mortise_app,
    systems: [f.binding],
    signer,
    approvalBaseUrl: "/approve",
    now: () => new Date(clock * 1000),
  });
  return { ...f, core };
}
function pending(value: ToolResult) {
  expect(value.kind).toBe("pending");
  if (value.kind !== "pending") throw new Error("Expected pending.");
  return value;
}

test("02 验收 3: 两把钥匙同名跨issuer与静态账号不能互看、消费审批或获得重放", async () => {
  const s = setup();
  const actor = authenticate(token());
  const otherIssuer = authenticate(token({ iss: "issuer-b" }, secondIssuer.privateKey, "second"));
  const service = authenticate();
  const reviewer = authenticate(token({ sub: "reviewer", [ROLE_CLAIM]: "reviewer" }));
  expect(new Set([actor.userId, otherIssuer.userId, service.userId]).size).toBe(3);
  const call = {
    tool: "write",
    args: { value: "identity-isolation" },
    traceId: "synthetic-identity-trace",
  };
  const first = pending(await s.core.invoke(s.connector, actor, call));
  expect((await s.core.getApproval(actor, first.approvalId))?.args).toEqual(call.args);
  for (const outsider of [otherIssuer, service]) {
    expect(await s.core.getApproval(outsider, first.approvalId)).toBeNull();
    expect(await s.core.decide(outsider, first.approvalId, "approved")).toEqual({
      kind: "refusal",
      reason: "not_found",
    });
  }
  expect((await s.core.decide(reviewer, first.approvalId, "approved")).kind).toBe("decided");
  const replacement = authenticate(
    token({ jti: "replacement", exp: clock + 1000 }, rotated.privateKey, "rotated"),
  );
  expect(replacement.userId).toBe(actor.userId);
  // Outsiders retrying identical arguments cannot consume the first actor's approved ticket.
  for (const outsider of [otherIssuer, service])
    expect(pending(await s.core.invoke(s.connector, outsider, call)).approvalId).not.toBe(
      first.approvalId,
    );
  expect(s.connector.execute).not.toHaveBeenCalled();
  expect((await s.core.invoke(s.connector, replacement, call)).kind).toBe("ok");
  expect((await s.core.invoke(s.connector, actor, call)).kind).toBe("replayed");
  for (const outsider of [otherIssuer, service])
    expect((await s.core.invoke(s.connector, outsider, call)).kind).toBe("pending");
  const crossTenant = authenticate(
    token({ client_id: "integration-b", [TENANT_CLAIM]: "tenant-b" }),
    fixture.otherCredential,
  );
  expect(await s.core.getApproval(crossTenant, first.approvalId)).toBeNull();
  expect(s.connector.execute).toHaveBeenCalledTimes(1);
  expect(
    (
      await admin.query(
        "SELECT count(*)::int AS count FROM mortise.idempotency_records WHERE tenant_id=$1",
        [actor.tenantId],
      )
    ).rows[0].count,
  ).toBe(1);
  expect(
    (
      await admin.query(
        "SELECT count(*)::int AS count FROM public.gov_test_business WHERE tenant_id=$1",
        [actor.tenantId],
      )
    ).rows[0].count,
  ).toBe(1);
});

test("02 验收 2、3: 512字节主体与128字节租户在真库完成审批和幂等写入", async () => {
  const s = setup();
  const raw = structuredClone(fixture.raw);
  const issuer = "发".repeat(50);
  const tenant = "租".repeat(42) + "ab";
  raw.issuers[0].issuer = issuer;
  raw.integrations[0].issuers = [issuer];
  raw.integrations[1].issuers = [issuer];
  raw.integrations[0].tenantIds = [tenant];
  raw.integrations[0].serviceAccount.tenantId = tenant;
  const trust = loadRequestConfig(JSON.stringify(raw), {
    registeredTools: ["read"],
    systems: [s.connector.system],
    baseDirectory: fixture.dir,
  });
  const actor = authenticate(
    token({ iss: issuer, sub: "x".repeat(222), [TENANT_CLAIM]: tenant }),
    fixture.credential,
    trust,
  );
  const reviewer = authenticate(
    token({ iss: issuer, sub: "reviewer", [TENANT_CLAIM]: tenant, [ROLE_CLAIM]: "reviewer" }),
    fixture.credential,
    trust,
  );
  expect(Buffer.byteLength(actor.userId)).toBe(512);
  expect(Buffer.byteLength(actor.tenantId)).toBe(128);
  const call = {
    tool: "write",
    args: { value: "maximum-identity" },
    traceId: "synthetic-boundary-trace",
  };
  const first = pending(await s.core.invoke(s.connector, actor, call));
  expect((await s.core.decide(reviewer, first.approvalId, "approved")).kind).toBe("decided");
  expect((await s.core.invoke(s.connector, actor, call)).kind).toBe("ok");
  expect((await s.core.invoke(s.connector, actor, call)).kind).toBe("replayed");
  const row = (
    await admin.query(
      "SELECT octet_length(tenant_id) AS tenant_bytes, octet_length(initiator_id) AS user_bytes, consumed_at IS NOT NULL AS consumed FROM mortise.approvals WHERE id=$1",
      [first.approvalId],
    )
  ).rows[0];
  expect(row).toEqual({ tenant_bytes: 128, user_bytes: 512, consumed: true });
  expect(
    (
      await admin.query(
        "SELECT count(*)::int AS count FROM mortise.idempotency_records WHERE tenant_id=$1",
        [tenant],
      )
    ).rows[0].count,
  ).toBe(1);
});
