import { createHash, randomBytes } from "node:crypto";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { createAdminPool, installForTest, type Pool } from "../../packages/core/test/postgres.js";
import { actorUserId } from "../../packages/server/src/identity.js";
import { createWebAuth, webTrustDigest } from "../../packages/server/src/web-auth.js";
import { WEB_TEXT } from "../../packages/server/src/web-views.js";
import { companyWebFixture, origin } from "./web-route-fixture.js";

// approval-decision-channel 验收 7：升级前就在会话表里的令牌登录会话，升级后也只看不批。
// 会话行按令牌登录写入的格式直接插进真库，不经登录代码。
let installed: Awaited<ReturnType<typeof installForTest>>;
let admin: Pool;
let c: Awaited<ReturnType<typeof companyWebFixture>>;
beforeAll(async () => {
  installed = await installForTest();
  admin = createAdminPool();
  c = await companyWebFixture(installed.pools.mortise_app);
});
afterAll(async () => {
  await c?.close();
  await admin?.end();
  await installed?.cleanup();
});

/** A token-login session row as the token login writes it, put straight into the table. */
async function existingTokenSession(sub: string): Promise<string> {
  const integration = c.config.integrations.find((entry) => entry.id === "integration-a")!;
  const principal = {
    tenantId: "tenant-a",
    userId: actorUserId("issuer-a", sub),
    role: "reviewer",
    via: integration.id,
  };
  const sid = randomBytes(32);
  const created = c.web.now();
  const expires = new Date(created.getTime() + 10 * 60_000);
  await admin.query(
    `INSERT INTO mortise.web_sessions
     (tenant_id, sid_hash, principal, trust_digest, created_at, actor_expires_at, expires_at)
     VALUES ($1, $2, $3::jsonb, $4, $5, $6, $6)`,
    [
      principal.tenantId,
      createHash("sha256").update(sid).digest("hex"),
      JSON.stringify(principal),
      webTrustDigest(c.config, integration),
      created,
      expires,
    ],
  );
  return `__Host-mortise-session=v1.${Buffer.from(principal.tenantId).toString("base64url")}.${sid.toString("base64url")}`;
}

async function decisionEvents(id: string): Promise<number> {
  return (
    await admin.query(
      "SELECT count(*)::int AS n FROM mortise.audit_records WHERE event->>'kind'='approval_decision' AND event->>'approval_id'=$1",
      [id],
    )
  ).rows[0].n;
}

test("approval-decision-channel 验收 7: 升级前的令牌会话也只读", async () => {
  const approval = await c.seed("worker", "tenant-a");
  const cookie = await existingTokenSession("boss");
  const path = `/approvals/${approval.id}`;

  const list = await c.request("/approvals", { headers: { cookie } });
  expect(list.status).toBe(200);
  expect(await list.text()).toContain(path);
  const detail = await c.request(path, { headers: { cookie } });
  expect(detail.status).toBe(200);
  const html = await detail.text();
  expect(html).toContain(approval.tool);
  expect(html).not.toContain(`action="${path}/decision"`);
  expect(html).not.toContain('name="decision"');
  expect(html).toContain(WEB_TEXT.tokenSessionReadOnly);

  const auth = createWebAuth({ config: c.config, sessions: c.web.sessions, now: c.web.now });
  const session = await auth.authenticate(new Request(origin, { headers: { cookie } }));
  expect(session?.principal.via).toBe("integration-a");
  const decide = vi.spyOn(c.governance, "decide");
  try {
    for (const decision of ["approved", "denied"] as const) {
      const response = await c.post(
        `${path}/decision`,
        { csrf: auth.issueFormCsrf(session!, `${path}/decision`, decision), decision },
        cookie,
      );
      expect(response.status).toBe(403);
    }
    expect(decide).toHaveBeenCalledTimes(0);
  } finally {
    decide.mockRestore();
  }
  const row = (
    await admin.query("SELECT status, approver_id, decided_at FROM mortise.approvals WHERE id=$1", [
      approval.id,
    ])
  ).rows[0];
  expect(row).toEqual({ status: "pending", approver_id: null, decided_at: null });
  expect(await decisionEvents(approval.id)).toBe(0);
});
