import { createPublicKey, generateKeyPairSync } from "node:crypto";
import { readFileSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Writable } from "node:stream";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { appendAudit } from "../../packages/core/src/audit-chain.js";
import { exportAudit, verifyAuditExport } from "../../packages/core/src/audit-export.js";
import {
  LEGACY_ACTOR_TYP,
  LEGACY_AUDIT_FORMAT,
  LEGACY_COOKIES,
} from "../../packages/core/src/legacy-names.js";
import { createTestDatabase } from "../../packages/core/test/pglite.js";
import { findOpenSsl3 } from "../../packages/core/test/tsa.js";
import { IdentityFailure, verifyIdentityTokenJwks } from "../../packages/server/src/token.js";
import { claims, clock, identityFixture, signed } from "./identity-fixture.js";
import { companyWebFixture, formFields } from "./web-route-fixture.js";

const fixtureDir = new URL("../fixtures/drop-biz-prefix/", import.meta.url);
const fixture = (name: string) => readFileSync(new URL(name, fixtureDir), "utf8");
/** spec 规矩：名值之后逐字是这一串，和改名前一样。 */
const ATTRIBUTES =
  /^__Host-mortise-(session|login|oidc)=[^;]*; Max-Age=\d+; Path=\/; Secure; HttpOnly; SameSite=Lax$/;

describe("drop-biz-prefix 验收 4: 只认 mortise-actor+jwt 令牌头", () => {
  const identity = identityFixture();
  afterAll(() => rmSync(identity.dir, { recursive: true, force: true }));
  const config = identity.load();
  const integration = config.integrations[0];
  function outcome(header: Record<string, unknown>) {
    try {
      verifyIdentityTokenJwks(config, integration, signed(claims(), header), clock);
      return "ok";
    } catch (error) {
      return error instanceof IdentityFailure ? `${error.status}:${error.message}` : String(error);
    }
  }
  test("新头通过，旧头、大写、乱写、缺 typ 都按同一种错拒", () => {
    expect(outcome({ typ: "mortise-actor+jwt" })).toBe("ok");
    const refused = [LEGACY_ACTOR_TYP, "MORTISE-ACTOR+JWT", "x", undefined].map((typ) =>
      outcome({ typ }),
    );
    expect(refused[0]).not.toBe("ok");
    expect(new Set(refused).size).toBe(1);
  });
});

describe("drop-biz-prefix 验收 5: Cookie 用新名且属性不变，旧名按没登录", () => {
  let db: Awaited<ReturnType<typeof createTestDatabase>>;
  let c: Awaited<ReturnType<typeof companyWebFixture>>;
  beforeAll(async () => {
    db = await createTestDatabase();
    c = await companyWebFixture(db.pool);
  }, 30_000);
  afterAll(async () => {
    await c?.close();
    await db?.close();
  });
  test("登录页、登录、公司账号登录开始、登出设的 Cookie", async () => {
    const seen: string[] = [];
    const page = await c.request("/login?returnTo=%2Fapprovals");
    seen.push(...page.headers.getSetCookie());
    const { cookie, result } = await c.login();
    seen.push(...result.headers.getSetCookie());
    const started = await c.request(
      `/login/oidc/start?${new URLSearchParams({ org: "demo-org", returnTo: "/approvals" })}`,
    );
    seen.push(...started.headers.getSetCookie());
    const list = await c.request("/approvals", { headers: { cookie } });
    const logout = await c.post("/logout", formFields(await list.text(), "/logout"), cookie);
    seen.push(...logout.headers.getSetCookie());
    const names = new Set(seen.map((s) => s.split("=", 1)[0]));
    expect(names).toEqual(
      new Set(["__Host-mortise-session", "__Host-mortise-login", "__Host-mortise-oidc"]),
    );
    for (const header of seen) expect(header).toMatch(ATTRIBUTES);
  });
  test("只带三个旧名的 Cookie（值合法）按没登录处理", async () => {
    const { cookie } = await c.login();
    const value = cookie.slice(cookie.indexOf("=") + 1);
    const legacy = LEGACY_COOKIES.map((name) => `${name}=${value}`).join("; ");
    const response = await c.request("/approvals", { headers: { cookie: legacy } });
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("/login?returnTo=%2Fapprovals");
    const control = await c.request("/approvals", { headers: { cookie } });
    expect(control.status).toBe(200);
  });
});

describe("drop-biz-prefix 验收 6 和 7: 审计导出格式名", () => {
  const keys = generateKeyPairSync("ed25519");
  const signer = { keyId: "k1", privateKey: keys.privateKey };
  let db: Awaited<ReturnType<typeof createTestDatabase>>;
  let text = "";
  const verify = (body: string) =>
    verifyAuditExport(body, {
      publicKeys: { k1: keys.publicKey },
      tsaCaFiles: [],
      opensslBin: findOpenSsl3(),
      allowUnanchored: true,
    });
  const withHeader = (body: string, edit: (header: Record<string, unknown>) => void) => {
    const [first, ...rest] = body.split("\n");
    const header = JSON.parse(first!) as Record<string, unknown>;
    edit(header);
    return [JSON.stringify(header), ...rest].join("\n");
  };
  beforeAll(async () => {
    db = await createTestDatabase();
    const client = await db.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT set_config('app.tenant_id', 'A', true)");
      await appendAudit(client, "A", signer, { tool: "synthetic" });
      await client.query("COMMIT");
    } finally {
      client.release();
    }
    await exportAudit(
      db.pool,
      "A",
      new Writable({
        write(chunk, _encoding, done) {
          text += chunk.toString();
          done();
        },
      }),
    );
  }, 30_000);
  afterAll(async () => {
    await db?.close();
  });
  test("drop-biz-prefix 验收 6: 导出头是 mortise-audit/1，旧头校验失败", async () => {
    expect(JSON.parse(text.split("\n", 1)[0]!).format).toBe("mortise-audit/1");
    expect(await verify(text)).toMatchObject({ ok: true, records: 1 });
    const otherFormatError = await verify(withHeader(text, (h) => delete h.tenantId));
    expect(otherFormatError.ok).toBe(false);
    for (const edit of [
      (h: Record<string, unknown>) => (h.format = LEGACY_AUDIT_FORMAT),
      (h: Record<string, unknown>) => (h.format = "mortise-audit/2"),
      (h: Record<string, unknown>) => delete h.format,
    ])
      expect(await verify(withHeader(text, edit))).toEqual(otherFormatError);
  });
  test("drop-biz-prefix 验收 7: 改名前导出的文件换头后照样校验通过", async () => {
    const original = fixture("audit-export.jsonl");
    const options = {
      publicKeys: { "pre-rename": createPublicKey(fixture("audit-public.pem")) },
      tsaCaFiles: [fileURLToPath(new URL("tsa-root.pem", fixtureDir))],
      opensslBin: findOpenSsl3(),
    };
    const renamed = withHeader(original, (h) => (h.format = "mortise-audit/1"));
    expect(await verifyAuditExport(renamed, options)).toMatchObject({
      ok: true,
      records: 3,
      anchors: 1,
      unanchoredTail: 0,
    });
    expect((await verifyAuditExport(original, options)).ok).toBe(false);
  });
});
