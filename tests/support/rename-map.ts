// drop-biz-prefix 验收 2：改名前快照照对照表换名，真库和 pglite 两边的测试共用。
import { readFileSync } from "node:fs";
import { LEGACY_ROLES, LEGACY_SCHEMA } from "../../packages/core/src/legacy-names.js";
import type { PrivilegeSnapshot } from "./privilege-snapshot.js";

export const NEW_ROLES = ["mortise_owner", "mortise_app", "mortise_worker", "mortise_importer"];
export const fixture = (name: string) =>
  readFileSync(new URL(`../fixtures/drop-biz-prefix/${name}`, import.meta.url), "utf8");

/** spec「接口」第 1 节的对照表：只换模式名、角色名和表达式里的 `<模式>.` 前缀，别的字一个不动。 */
export function renamed(value: unknown): unknown {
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
/** OAuth tables were added after the rename. Their permissions are tested by mcp-consent 验收 2. */
export function withoutOAuthRegistry(snapshot: PrivilegeSnapshot): PrivilegeSnapshot {
  const keep = (row: Record<string, unknown>) =>
    row.schema !== "mortise" ||
    ![
      "oauth_clients",
      "oauth_authorization_codes",
      "oauth_grants",
      "oauth_personal_tokens",
      "oauth_refresh_tokens",
    ].includes(String(row.name));
  return {
    ...snapshot,
    tables: snapshot.tables.filter(keep),
    tableGrants: snapshot.tableGrants.filter(keep),
    columnGrants: snapshot.columnGrants.filter(keep),
    policies: snapshot.policies.filter(keep),
  };
}

export const sorted = (snapshot: PrivilegeSnapshot) =>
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
