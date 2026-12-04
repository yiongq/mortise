import { z } from "zod";
import { createDemoConnector } from "../../connectors/src/demo.js";
import type { SystemBinding } from "../../core/src/guard.js";
import { loadRbacConfig, type RbacConfig } from "../../core/src/rbac.js";
import type { Connector } from "../../core/src/types.js";

/** A kind of connector a systems file may name. Only kinds compiled into the program exist. */
export interface ConnectorType {
  name: string;
  create(): Connector;
}

export const builtinConnectorTypes: readonly ConnectorType[] = [
  { name: "demo", create: createDemoConnector },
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
}

function shape(file: Record<string, unknown>): Entry[] {
  const problems: string[] = [];
  const unknownKeys = (value: Record<string, unknown>, known: string[], path: Path): void => {
    for (const key of Object.keys(value))
      if (!known.includes(key)) problems.push(problem(path, "unknown_key", key));
  };
  unknownKeys(file, ["systems"], []);
  const entries: Entry[] = [];
  if (!Array.isArray(file.systems)) problems.push(problem(["systems"], "invalid_shape"));
  else
    file.systems.forEach((entry: unknown, index) => {
      const path: Path = ["systems", index];
      if (!plainObject(entry)) return void problems.push(problem(path, "invalid_shape"));
      unknownKeys(entry, ["connector", "rbac"], path);
      const connector = entry.connector;
      if (typeof connector !== "string" || connector === "")
        problems.push(problem([...path, "connector"], "invalid_shape"));
      if (!Object.hasOwn(entry, "rbac"))
        return void problems.push(problem([...path, "rbac"], "invalid_shape"));
      try {
        const rbac = loadRbacConfig(entry.rbac);
        if (typeof connector === "string") entries.push({ connector, rbac });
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
  if (problems.length > 0) fail(problems);
  return entries;
}

function meaning(entries: Entry[], types: readonly ConnectorType[]): SystemBinding[] {
  const problems: string[] = [];
  const seen = new Set<string>();
  const systems: SystemBinding[] = [];
  entries.forEach((entry, index) => {
    const path: Path = ["systems", index];
    if (seen.has(entry.connector)) problems.push(problem(path, "duplicate_connector"));
    seen.add(entry.connector);
    const type = types.find((candidate) => candidate.name === entry.connector);
    if (!type) return void problems.push(problem([...path, "connector"], "unknown_connector"));
    const connector = type.create();
    const tools = new Set(connector.tools().map((tool) => tool.name));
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
    systems.push({ connector, rbac: entry.rbac });
  });
  if (problems.length > 0) fail(problems);
  return systems;
}

/**
 * Turn the content of a systems file into bindings, in the file's order. Checks run in a fixed
 * order and stop at the first step that finds something: size, JSON, number of entries, reserved
 * keys, shape (every problem at once), then meaning (every problem at once).
 */
export function loadSystemsConfig(
  raw: Uint8Array | string,
  types: readonly ConnectorType[] = builtinConnectorTypes,
): SystemBinding[] {
  const file = parse(raw);
  // Counted before anything inside an entry is looked at.
  if (Array.isArray(file.systems) && file.systems.length > MAX_SYSTEMS) fail(["too_many_systems"]);
  const reserved: string[] = [];
  reservedKeys(file, [], reserved);
  if (reserved.length > 0) fail(reserved);
  return meaning(shape(file), types);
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

export function createRuntimeSystems(options: {
  demoEnabled: boolean;
  systemsConfig?: Uint8Array | string;
}): SystemBinding[] {
  const fromFile =
    options.systemsConfig === undefined ? [] : loadSystemsConfig(options.systemsConfig);
  if (options.demoEnabled && fromFile.some((binding) => binding.connector.system === "demo"))
    fail(["demo_conflict"]);
  return [...(options.demoEnabled ? [demoBinding()] : []), ...fromFile];
}
