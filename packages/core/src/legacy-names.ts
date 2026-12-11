/**
 * 改名之前（drop-biz-prefix）的名字，只写在这一个文件里。迁移运行器认旧库、测试辅助清旧库、
 * 测「旧名被拒」的测试都从这里取；别处不直接写旧名，仓库守卫会拦。
 */
export const LEGACY_SCHEMA = "biz";
export const LEGACY_ROLES = ["biz_owner", "biz_app", "biz_worker", "biz_importer"] as const;
export const LEGACY_ACTOR_TYP = "biz-actor+jwt";
export const LEGACY_COOKIES = [
  "__Host-biz-session",
  "__Host-biz-login",
  "__Host-biz-oidc",
] as const;
export const LEGACY_AUDIT_FORMAT = "biz-audit/1";
