import type { RbacConfig } from "../../core/src/rbac.js";
import type { Principal } from "../../core/src/types.js";
import { actorUserId, identifier, TENANT_BYTES } from "./identity.js";

/** One person who may decide in Feishu, and who they are in Mortise. */
export interface FeishuApprover {
  tenant: string;
  feishuUserId: string;
  issuer: string;
  sub: string;
  roles: Record<string, string>;
  /** The same user id a web login computes for this issuer and sub. */
  principal: Principal;
}
export interface FeishuApprovalConfig {
  appId: string;
  approvalCode?: string;
  approvers: FeishuApprover[];
  pageOnly: { system: string; tool: string }[];
}

/** The tenant goes into `action_context`, whose whole length must stay within 200 characters. */
export const APPROVER_TENANT_BYTES = 48;
const MAX_APPROVERS = 200;
const MAX_PAGE_ONLY = 64;
export const FEISHU_APP_ID = /^cli_[a-z0-9]{8,32}$/;
const APPROVAL_CODE = /^[A-Za-z0-9_-]{1,64}$/;
const FEISHU_USER_ID = /^[A-Za-z0-9_-]{1,64}$/;
const TOOL_NAME = /^[a-z0-9_]{1,64}$/;

type Path = readonly (string | number)[];
const plainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const matches = (value: unknown, pattern: RegExp): value is string =>
  typeof value === "string" && pattern.test(value);

/**
 * Check the `feishuApproval` block against the systems it names. Problems are positions and
 * reason words only, never a value from the file; `problem` formats them like the rest of the file.
 */
export function checkFeishuApproval(
  value: unknown,
  systems: ReadonlyMap<string, RbacConfig>,
  problem: (path: Path, reason: string, detail?: string) => string,
): { problems: string[]; config?: FeishuApprovalConfig } {
  const problems: string[] = [];
  const at = (path: Path, reason: string, detail?: string) =>
    void problems.push(problem(["feishuApproval", ...path], reason, detail));
  if (!plainObject(value)) return { problems: [problem(["feishuApproval"], "invalid_shape")] };
  const unknownKeys = (item: Record<string, unknown>, known: string[], path: Path) => {
    for (const key of Object.keys(item)) if (!known.includes(key)) at(path, "unknown_key", key);
  };
  unknownKeys(value, ["appId", "approvalCode", "approvers", "pageOnly"], []);
  if (!matches(value.appId, FEISHU_APP_ID)) at(["appId"], "invalid_shape");
  if (Object.hasOwn(value, "approvalCode") && !matches(value.approvalCode, APPROVAL_CODE))
    at(["approvalCode"], "invalid_shape");

  const approvers: FeishuApprover[] = [];
  const list = value.approvers;
  if (!Array.isArray(list) || list.length === 0) at(["approvers"], "invalid_shape");
  else if (list.length > MAX_APPROVERS) at(["approvers"], "too_many_approvers");
  else {
    const feishuIds = new Set<string>();
    const identities = new Set<string>();
    list.forEach((entry: unknown, index) => {
      const path: Path = ["approvers", index];
      if (!plainObject(entry)) return at(path, "invalid_shape");
      unknownKeys(entry, ["tenant", "feishuUserId", "issuer", "sub", "roles"], path);
      let ok = true;
      const bad = (key: string, reason = "invalid_shape") => {
        ok = false;
        at([...path, key], reason);
      };
      const { tenant, feishuUserId, issuer, sub, roles } = entry;
      if (!identifier(tenant, TENANT_BYTES)) bad("tenant");
      else if (Buffer.byteLength(tenant, "utf8") > APPROVER_TENANT_BYTES) bad("tenant", "too_long");
      if (!matches(feishuUserId, FEISHU_USER_ID)) bad("feishuUserId");
      else if (feishuIds.has(feishuUserId)) bad("feishuUserId", "duplicate_feishu_user");
      else feishuIds.add(feishuUserId);
      if (!identifier(issuer)) bad("issuer");
      if (!identifier(sub)) bad("sub");
      if (ok) {
        const identity = JSON.stringify([tenant, issuer, sub]);
        if (identities.has(identity)) {
          ok = false;
          at(path, "duplicate_identity");
        } else identities.add(identity);
      }
      const checked: Record<string, string> = {};
      if (!plainObject(roles)) bad("roles");
      else
        for (const [system, role] of Object.entries(roles)) {
          const rbac = systems.get(system);
          if (!rbac) {
            ok = false;
            at([...path, "roles", system], "unknown_system");
          } else if (typeof role !== "string" || !Object.hasOwn(rbac.roles, role)) {
            ok = false;
            at([...path, "roles", system], "unknown_role");
          } else checked[system] = role;
        }
      if (!ok) return;
      let userId: string;
      try {
        userId = actorUserId(issuer as string, sub as string);
      } catch {
        return at(path, "invalid_shape");
      }
      approvers.push({
        tenant: tenant as string,
        feishuUserId: feishuUserId as string,
        issuer: issuer as string,
        sub: sub as string,
        roles: checked,
        principal: {
          tenantId: tenant as string,
          userId,
          role: "",
          rolesBySystem: { ...checked },
          via: "feishu",
        },
      });
    });
  }

  const pageOnly: { system: string; tool: string }[] = [];
  if (Object.hasOwn(value, "pageOnly")) {
    const items = value.pageOnly;
    if (!Array.isArray(items)) at(["pageOnly"], "invalid_shape");
    else if (items.length > MAX_PAGE_ONLY) at(["pageOnly"], "too_many_entries");
    else {
      const seen = new Set<string>();
      items.forEach((item: unknown, index) => {
        const path: Path = ["pageOnly", index];
        if (!plainObject(item)) return at(path, "invalid_shape");
        unknownKeys(item, ["system", "tool"], path);
        const { system, tool } = item;
        if (typeof system !== "string" || !systems.has(system))
          return at([...path, "system"], "unknown_system");
        if (!matches(tool, TOOL_NAME)) return at([...path, "tool"], "invalid_shape");
        const key = JSON.stringify([system, tool]);
        if (seen.has(key)) return at(path, "duplicate_entry");
        seen.add(key);
        pageOnly.push({ system, tool });
      });
    }
  }
  if (problems.length > 0) return { problems };
  return {
    problems,
    config: {
      appId: value.appId as string,
      ...(typeof value.approvalCode === "string" ? { approvalCode: value.approvalCode } : {}),
      approvers,
      pageOnly,
    },
  };
}

const SECRET_NAMES = [
  "FEISHU_APP_SECRET",
  "FEISHU_APPROVAL_CALLBACK_TOKEN",
  "FEISHU_APPROVAL_CALLBACK_KEY",
  "FEISHU_APPROVAL_CONTEXT_KEY",
] as const;
const MIN_KEY_CHARS = 32;

/**
 * What serve, the worker (all four names) and the setup command (the first three) need. Returns the
 * first thing wrong as a reason and a name, or undefined; never a value from the environment.
 */
export function feishuApprovalEnvProblem(
  env: NodeJS.ProcessEnv,
  names: 3 | 4,
): { reason: "missing_env" | "too_short"; name: string } | undefined {
  for (const name of SECRET_NAMES.slice(0, names)) {
    const value = env[name];
    if (!value) return { reason: "missing_env", name };
    if (name !== "FEISHU_APP_SECRET" && [...value].length < MIN_KEY_CHARS)
      return { reason: "too_short", name };
  }
  return undefined;
}
