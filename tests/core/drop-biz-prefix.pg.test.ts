import { readFileSync } from "node:fs";
import { afterAll, beforeAll, expect, test } from "vitest";
import { LEGACY_ROLES, LEGACY_SCHEMA } from "../../packages/core/src/legacy-names.js";
import { createAdminPool, installForTest } from "../../packages/core/test/postgres.js";
import { privilegeSnapshot, type PrivilegeSnapshot } from "../support/privilege-snapshot.js";

const NEW_ROLES = ["mortise_owner", "mortise_app", "mortise_worker", "mortise_importer"];
const fixture = (name: string) =>
  readFileSync(new URL(`../fixtures/drop-biz-prefix/${name}`, import.meta.url), "utf8");

/** spec「接口」第 1 节的对照表：只换模式名、角色名和表达式里的 `<模式>.` 前缀，别的字一个不动。 */
function renamed(value: unknown): unknown {
  if (typeof value === "string") {
    if (value === LEGACY_SCHEMA) return "mortise";
    const role = LEGACY_ROLES.indexOf(value as (typeof LEGACY_ROLES)[number]);
    if (role >= 0) return NEW_ROLES[role];
    return value.replaceAll(`${LEGACY_SCHEMA}.`, "mortise.");
  }
  if (Array.isArray(value)) return value.map(renamed);
  if (value && typeof value === "object")
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, renamed(v)]));
  return value;
}
const sorted = (snapshot: PrivilegeSnapshot) =>
  JSON.parse(
    JSON.stringify(snapshot, (_key, v: unknown) =>
      Array.isArray(v) && v.every((x) => x && typeof x === "object")
        ? v
            .map((x) => JSON.stringify(x))
            .sort()
            .map((x) => JSON.parse(x) as unknown)
        : v,
    ),
  ) as PrivilegeSnapshot;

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
  expect(sorted(after)).toEqual(sorted(renamed(before) as PrivilegeSnapshot));
});
