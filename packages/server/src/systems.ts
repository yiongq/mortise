import { z } from "zod";
import { createDemoConnector } from "../../connectors/src/demo.js";
import { checkFeishuSettings, createFeishuConnector } from "../../connectors/src/feishu.js";
import type { SystemBinding } from "../../core/src/guard.js";
import { loadRbacConfig, type RbacConfig } from "../../core/src/rbac.js";
import type { Connector } from "../../core/src/types.js";
import {
  checkFeishuApproval,
  type FeishuApprovalConfig,
  feishuApprovalEnvProblem,
} from "./feishu-approval-config.js";
import { checkLabels, readLabels, type SystemLabels, type ToolLabel } from "./tool-labels.js";

/**
 * Bindings in the file's order. `feishuApproval` is there only when the file has that block, and
 * `labels` only when an entry has some.
 */
export type LoadedSystems = SystemBinding[] & {
  feishuApproval?: FeishuApprovalConfig;
  labels?: SystemLabels;
};

/** One thing a kind of connector found wrong in its settings. It has no room for free text. */
export interface SettingsProblem {
  /** Keys and indexes below `settings`; empty when `settings` itself is the problem. */
  path: readonly (string | number)[];
  reason: "unknown_key" | "invalid_shape";
  /** Only with unknown_key: the key that is not known. */
  key?: string;
}
/** A kind of connector a systems file may name. Only kinds compiled into the program exist. */
export interface ConnectorType {
  name: string;
  /**
   * Leaving this out means the kind takes no settings. Gets undefined when the entry has no
   * `settings`. Returns an empty array when there is nothing wrong.
   */
  checkSettings?(settings: unknown): SettingsProblem[];
  /** Names that must be set and not empty in the environment when serve or the worker starts. */
  requiredEnv?: readonly string[];
  /** Must not throw because of something missing in `env`: the check command passes `{}`. */
  create(options: { settings: unknown; env: NodeJS.ProcessEnv }): Connector;
}

export const builtinConnectorTypes: readonly ConnectorType[] = [
  { name: "demo", create: createDemoConnector },
  {
    name: "feishu",
    checkSettings: checkFeishuSettings,
    requiredEnv: ["FEISHU_APP_SECRET"],
    create: createFeishuConnector,
  },
];

/** Most bytes of a systems file, the same cap as MAX_IDENTITY_FILE_BYTES. */
const MAX_SYSTEMS_CONFIG_BYTES = 1024 * 1024;
const MAX_SYSTEMS = 32;

type Path = readonly (string | number)[];

/**
 * One problem as text: where (keys and indexes from the top) and a reason word. Values written in
 * the file never go in, so the text is safe to print; key names, role names included, do go in.
 */
function problem(path: Path, reason: string, detail?: string): string {
  const where = path.length === 0 ? "" : `${path.join(".")}: `;
  return `${where}${reason}${detail === undefined ? "" : ` ${detail}`}`;
}

function fail(problems: string[]): never {
  // The prefix must not hold a word that is also part of a position, such as "systems".
  throw new Error(`configuration rejected: ${problems.join("; ")}`);
}

function plainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** zod's record type skips a key named __proto__ without checking what is under it. */
function reservedKeys(value: unknown, path: Path, found: string[]): void {
  if (Array.isArray(value)) {
    value.forEach((item, index) => reservedKeys(item, [...path, index], found));
  } else if (plainObject(value)) {
    if (Object.hasOwn(value, "__proto__")) found.push(problem(path, "reserved_key"));
    for (const [key, item] of Object.entries(value)) reservedKeys(item, [...path, key], found);
  }
}

function parse(raw: Uint8Array | string): Record<string, unknown> {
  const bytes = typeof raw === "string" ? Buffer.byteLength(raw, "utf8") : raw.byteLength;
  if (bytes > MAX_SYSTEMS_CONFIG_BYTES) fail(["too_large"]);
  let value: unknown;
  try {
    const text =
      typeof raw === "string"
        ? raw
        : new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(raw);
    value = JSON.parse(text);
  } catch {
    // JSON.parse quotes a piece of its input in the error text, so that text is dropped.
    fail(["invalid_json"]);
  }
  if (!plainObject(value)) fail(["invalid_json"]);
  return value;
}

interface Entry {
  connector: string;
  rbac: RbacConfig;
  hasSettings: boolean;
  settings: unknown;
  labels: ToolLabel[];
}

function shape(file: Record<string, unknown>): {
  entries: Entry[];
  feishuApproval?: FeishuApprovalConfig;
} {
  const problems: string[] = [];
  const unknownKeys = (value: Record<string, unknown>, known: string[], path: Path): void => {
    for (const key of Object.keys(value))
      if (!known.includes(key)) problems.push(problem(path, "unknown_key", key));
  };
  unknownKeys(file, ["systems", "feishuApproval"], []);
  const entries: Entry[] = [];
  if (!Array.isArray(file.systems)) problems.push(problem(["systems"], "invalid_shape"));
  else
    file.systems.forEach((entry: unknown, index) => {
      const path: Path = ["systems", index];
      if (!plainObject(entry)) return void problems.push(problem(path, "invalid_shape"));
      unknownKeys(entry, ["connector", "rbac", "settings", "labels"], path);
      const hasSettings = Object.hasOwn(entry, "settings");
      if (hasSettings && !plainObject(entry.settings))
        problems.push(problem([...path, "settings"], "invalid_shape"));
      const read = Object.hasOwn(entry, "labels")
        ? readLabels(entry.labels, [...path, "labels"], problem)
        : { labels: [], problems: [] };
      problems.push(...read.problems);
      const connector = entry.connector;
      if (typeof connector !== "string" || connector === "")
        problems.push(problem([...path, "connector"], "invalid_shape"));
      if (!Object.hasOwn(entry, "rbac"))
        return void problems.push(problem([...path, "rbac"], "invalid_shape"));
      try {
        const rbac = loadRbacConfig(entry.rbac);
        if (typeof connector === "string")
          entries.push({
            connector,
            rbac,
            hasSettings,
            settings: entry.settings,
            labels: read.labels,
          });
      } catch (error) {
        if (!(error instanceof z.ZodError))
          return void problems.push(problem([...path, "rbac"], "invalid_shape"));
        // Only the path, the code and unrecognised key names are taken from an issue.
        for (const issue of error.issues) {
          const at = [
            ...path,
            "rbac",
            ...issue.path.map((part) => (typeof part === "symbol" ? "?" : part)),
          ];
          if (issue.code === "unrecognized_keys")
            for (const key of issue.keys) problems.push(problem(at, "unknown_key", key));
          else problems.push(problem(at, "invalid_shape"));
        }
      }
    });
  let feishuApproval: FeishuApprovalConfig | undefined;
  if (Object.hasOwn(file, "feishuApproval")) {
    const rbacs = new Map(entries.map((entry) => [entry.connector, entry.rbac]));
    const checked = checkFeishuApproval(file.feishuApproval, rbacs, problem);
    problems.push(...checked.problems);
    feishuApproval = checked.config;
  }
  if (problems.length > 0) fail(problems);
  return { entries, ...(feishuApproval ? { feishuApproval } : {}) };
}

interface Loaded {
  systems: LoadedSystems;
  /** The kind of each entry, in the file's order. */
  used: ConnectorType[];
}

function meaning(
  entries: Entry[],
  types: readonly ConnectorType[],
  env: NodeJS.ProcessEnv,
): Loaded {
  const problems: string[] = [];
  const seen = new Set<string>();
  const systems: LoadedSystems = [];
  const labels = new Map<string, readonly ToolLabel[]>();
  const used: ConnectorType[] = [];
  entries.forEach((entry, index) => {
    const path: Path = ["systems", index];
    if (seen.has(entry.connector)) problems.push(problem(path, "duplicate_connector"));
    seen.add(entry.connector);
    const type = types.find((candidate) => candidate.name === entry.connector);
    if (!type) return void problems.push(problem([...path, "connector"], "unknown_connector"));
    const settingsPath: Path = [...path, "settings"];
    if (!type.checkSettings) {
      if (entry.hasSettings)
        return void problems.push(problem(settingsPath, "unexpected_settings"));
    } else {
      // Only the path, one of two reason words and a key name are taken from what the kind says.
      // What it throws may quote a value from the file, so that text is dropped.
      let found: string[];
      try {
        found = type
          .checkSettings(entry.settings)
          .map((item) =>
            item.reason === "unknown_key"
              ? problem([...settingsPath, ...item.path], "unknown_key", item.key)
              : problem([...settingsPath, ...item.path], "invalid_shape"),
          );
      } catch {
        return void problems.push(problem(settingsPath, "connector_failed"));
      }
      problems.push(...found);
      if (found.length > 0) return;
    }
    let connector: Connector;
    let tools: Set<string>;
    let labelProblems: string[];
    try {
      connector = type.create({ settings: entry.settings, env });
      const specs = connector.tools();
      tools = new Set(specs.map((tool) => tool.name));
      labelProblems = checkLabels(entry.labels, specs, [...path, "labels"], problem);
    } catch {
      return void problems.push(problem(path, "connector_failed"));
    }
    for (const [roleName, role] of Object.entries(entry.rbac.roles)) {
      const rolePath: Path = [...path, "rbac", "roles", roleName];
      if (Array.isArray(role.tools))
        role.tools.forEach((tool, at) => {
          if (!tools.has(tool)) problems.push(problem([...rolePath, "tools", at], "unknown_tool"));
        });
      (role.approval ?? []).forEach((approval, at) => {
        if (!tools.has(typeof approval === "string" ? approval : approval.tool))
          problems.push(problem([...rolePath, "approval", at], "unknown_tool"));
      });
    }
    problems.push(...labelProblems);
    if (entry.labels.length > 0) labels.set(connector.system, entry.labels);
    systems.push({ connector, rbac: entry.rbac });
    used.push(type);
  });
  if (problems.length > 0) fail(problems);
  if (labels.size > 0) systems.labels = labels;
  return { systems, used };
}

function load(
  raw: Uint8Array | string,
  types: readonly ConnectorType[],
  env: NodeJS.ProcessEnv,
): Loaded {
  const file = parse(raw);
  // Counted before anything inside an entry is looked at.
  if (Array.isArray(file.systems) && file.systems.length > MAX_SYSTEMS) fail(["too_many_systems"]);
  const reserved: string[] = [];
  reservedKeys(file, [], reserved);
  if (reserved.length > 0) fail(reserved);
  const shaped = shape(file);
  const loaded = meaning(shaped.entries, types, env);
  if (shaped.feishuApproval) loaded.systems.feishuApproval = shaped.feishuApproval;
  return loaded;
}

/**
 * Turn the content of a systems file into bindings, in the file's order. Checks run in a fixed
 * order and stop at the first step that finds something: size, JSON, number of entries, reserved
 * keys, shape (every problem at once), then meaning (every problem at once).
 */
export function loadSystemsConfig(
  raw: Uint8Array | string,
  types: readonly ConnectorType[] = builtinConnectorTypes,
  env: NodeJS.ProcessEnv = {},
): LoadedSystems {
  return load(raw, types, env).systems;
}

function demoBinding(): SystemBinding {
  return {
    connector: createDemoConnector(),
    rbac: loadRbacConfig({
      roles: {
        requester: {
          tools: ["demo_read", "demo_write"],
          rows: [{ field: "owner", equals: "$self.userId" }],
          mask: ["secret"],
          approval: ["demo_write"],
        },
        reviewer: { tools: [], approver: true },
        readOnly: {
          tools: ["demo_read"],
          rows: [{ field: "owner", equals: "$self.userId" }],
          mask: ["secret"],
        },
      },
    }),
  };
}

/**
 * `env` given: every kind the file names must find its required variables set and not empty, and
 * each kind is created with it. Not given: nothing is checked and kinds are created with `{}`.
 */
export function createRuntimeSystems(options: {
  demoEnabled: boolean;
  systemsConfig?: Uint8Array | string;
  env?: NodeJS.ProcessEnv;
  types?: readonly ConnectorType[];
}): LoadedSystems {
  const env = options.env;
  const loaded: Loaded =
    options.systemsConfig === undefined
      ? { systems: [], used: [] }
      : load(options.systemsConfig, options.types ?? builtinConnectorTypes, env ?? {});
  if (env) {
    // Names only: a value from the environment never goes into the text.
    const missing = new Set<string>();
    for (const type of loaded.used)
      for (const name of type.requiredEnv ?? []) if (!env[name]) missing.add(name);
    if (missing.size > 0) fail([...missing].map((name) => problem([], "missing_env", name)));
    const approval = loaded.systems.feishuApproval;
    if (approval) {
      const wrong = feishuApprovalEnvProblem(env, 4);
      if (wrong) fail([problem([], wrong.reason, wrong.name)]);
      if (approval.approvalCode === undefined)
        fail([problem(["feishuApproval", "approvalCode"], "missing")]);
    }
  }
  const fromFile = loaded.systems;
  if (options.demoEnabled && fromFile.some((binding) => binding.connector.system === "demo"))
    fail(["demo_conflict"]);
  const systems: LoadedSystems = [...(options.demoEnabled ? [demoBinding()] : []), ...fromFile];
  if (fromFile.feishuApproval) systems.feishuApproval = fromFile.feishuApproval;
  if (fromFile.labels) systems.labels = fromFile.labels;
  return systems;
}
