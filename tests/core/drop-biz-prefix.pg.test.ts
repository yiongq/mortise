import { readFileSync } from "node:fs";
import { afterAll, beforeAll, expect, test } from "vitest";
import { LEGACY_SCHEMA } from "../../packages/core/src/legacy-names.js";
import { createAdminPool, installForTest } from "../../packages/core/test/postgres.js";
import { privilegeSnapshot, type PrivilegeSnapshot } from "../support/privilege-snapshot.js";
import {
  fixture,
  NEW_ROLES,
  renamed,
  sorted,
  withoutOAuthRegistry,
} from "../support/rename-map.js";

let installed: Awaited<ReturnType<typeof installForTest>>;
let admin: ReturnType<typeof createAdminPool>;
beforeAll(async () => {
  installed = await installForTest();
  admin = createAdminPool();
  await admin.query(
    readFileSync(new URL("../../packages/server/demo/install.sql", import.meta.url), "utf8"),
  );
});
afterAll(async () => {
  await admin?.query("DROP SCHEMA IF EXISTS demo CASCADE");
  await admin?.end();
  await installed?.cleanup();
});

test("drop-biz-prefix 验收 1: 全新库只有 mortise 模式和角色", async () => {
  const tables = await admin.query(
    "SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'mortise' AND c.relkind = 'r' ORDER BY 1",
  );
  expect(tables.rows.map((r) => r.relname)).toEqual([
    "approvals",
    "audit_anchors",
    "audit_heads",
    "audit_records",
    "idempotency_records",
    "oauth_authorization_codes",
    "oauth_clients",
    "oauth_grants",
    "oauth_personal_tokens",
    "oauth_refresh_tokens",
    "outbox",
    "outbox_attempts",
    "schema_migrations",
    "web_sessions",
  ]);
  const roles = await admin.query(
    "SELECT rolname FROM pg_roles WHERE rolname = ANY($1) ORDER BY 1",
    [NEW_ROLES],
  );
  expect(roles.rows.map((r) => r.rolname)).toEqual([...NEW_ROLES].sort());
  expect(
    (await admin.query("SELECT 1 FROM pg_namespace WHERE nspname = $1", [LEGACY_SCHEMA])).rowCount,
  ).toBe(0);
  expect(
    (
      await admin.query(String.raw`SELECT rolname FROM pg_roles WHERE rolname LIKE $1`, [
        `${LEGACY_SCHEMA}\\_%`,
      ])
    ).rows,
  ).toEqual([]);
});

test("drop-biz-prefix 验收 2: 授权和行级策略等于改名前快照", async () => {
  const before = JSON.parse(fixture("privileges.json")) as PrivilegeSnapshot;
  const after = await privilegeSnapshot(admin, { schemas: ["mortise", "demo"], roles: NEW_ROLES });
  expect(sorted(withoutOAuthRegistry(after))).toEqual(sorted(renamed(before) as PrivilegeSnapshot));
});
