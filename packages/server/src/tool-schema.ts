import { z, type ZodType } from "zod";

const CONFIG_ERROR = "工具参数模式不受支持";
const INPUT_ERROR = "参数错误";

export class SafeToolInputError extends Error {
  constructor() {
    super(INPUT_ERROR);
    this.name = "SafeToolInputError";
  }
}

type Definition = Record<string, unknown>;

function unsupported(): never {
  throw new Error(CONFIG_ERROR);
}

function definition(schema: ZodType): Definition {
  const def = schema._zod.def as unknown as Definition;
  if (!def || typeof def !== "object") unsupported();
  return def;
}

function onlyKeys(value: Definition, allowed: readonly string[]): void {
  if (Reflect.ownKeys(value).some((key) => typeof key !== "string" || !allowed.includes(key))) {
    unsupported();
  }
}

function safeBound(value: unknown, integer: boolean): void {
  if (typeof value !== "number" || !Number.isFinite(value)) unsupported();
  if (integer && (!Number.isSafeInteger(value) || value < 0)) unsupported();
}

function checkConstraints(def: Definition, type: "string" | "number" | "array"): void {
  const checks = def.checks;
  if (checks === undefined) return;
  if (!Array.isArray(checks)) unsupported();
  for (const check of checks) {
    if (!check || typeof check !== "object" || !("_zod" in check)) unsupported();
    const rule = check._zod?.def as Definition | undefined;
    if (!rule || typeof rule !== "object") unsupported();
    if (type === "number" && rule.check === "number_format" && rule.format === "safeint") {
      onlyKeys(rule, ["type", "check", "abort", "format"]);
      if (rule.type !== "number" || rule.abort !== false) unsupported();
      continue;
    }
    if (type !== "number" && (rule.check === "min_length" || rule.check === "max_length")) {
      onlyKeys(rule, ["check", rule.check === "min_length" ? "minimum" : "maximum", "when"]);
      safeBound(rule.check === "min_length" ? rule.minimum : rule.maximum, true);
      // Zod's built-in length check uses this shared predicate. A custom predicate
      // could change the accepted values without changing the exported schema.
      if (rule.when !== BUILTIN_LENGTH_WHEN) unsupported();
      continue;
    }
    if (type === "number" && (rule.check === "greater_than" || rule.check === "less_than")) {
      onlyKeys(rule, ["check", "value", "inclusive"]);
      safeBound(rule.value, false);
      if (rule.inclusive !== true) unsupported();
      continue;
    }
    unsupported();
  }
}

const BUILTIN_LENGTH_WHEN = z.string().min(0)._zod.def.checks?.[0]?._zod.def.when;

function inspect(schema: ZodType, stack: Set<ZodType>): void {
  if (stack.has(schema)) unsupported();
  stack.add(schema);
  try {
    const meta = z.globalRegistry.get(schema);
    if (meta) {
      onlyKeys(meta, ["description"]);
      if (meta.description !== undefined && typeof meta.description !== "string") unsupported();
    }
    const def = definition(schema);
    switch (def.type) {
      case "optional":
        onlyKeys(def, ["type", "innerType"]);
        if (!(def.innerType instanceof z.ZodType)) unsupported();
        inspect(def.innerType, stack);
        return;
      case "object": {
        onlyKeys(def, ["type", "shape", "catchall"]);
        if (!(def.catchall instanceof z.ZodNever)) unsupported();
        if (!def.shape || typeof def.shape !== "object" || Array.isArray(def.shape)) unsupported();
        if (
          Object.getPrototypeOf(def.shape) !== Object.prototype &&
          Object.getPrototypeOf(def.shape) !== null
        )
          unsupported();
        for (const key of Reflect.ownKeys(def.shape)) {
          if (typeof key !== "string") unsupported();
          const property = Object.getOwnPropertyDescriptor(def.shape, key);
          if (
            !property ||
            !property.enumerable ||
            !("value" in property) ||
            !(property.value instanceof z.ZodType)
          )
            unsupported();
          inspect(property.value, stack);
        }
        return;
      }
      case "string":
        onlyKeys(def, ["type", "checks"]);
        checkConstraints(def, "string");
        return;
      case "boolean":
        onlyKeys(def, ["type"]);
        return;
      case "number":
        onlyKeys(def, ["type", "checks", "check", "abort", "format"]);
        if (
          def.check !== undefined &&
          (def.check !== "number_format" || def.format !== "safeint" || def.abort !== false)
        )
          unsupported();
        if (def.check === undefined && (def.format !== undefined || def.abort !== undefined))
          unsupported();
        checkConstraints(def, "number");
        return;
      case "array":
        onlyKeys(def, ["type", "element", "checks"]);
        if (!(def.element instanceof z.ZodType)) unsupported();
        checkConstraints(def, "array");
        inspect(def.element, stack);
        return;
      case "enum": {
        onlyKeys(def, ["type", "entries"]);
        if (!def.entries || typeof def.entries !== "object" || Array.isArray(def.entries))
          unsupported();
        const values = Object.values(def.entries);
        if (values.length === 0 || values.some((value) => typeof value !== "string")) unsupported();
        return;
      }
      case "literal": {
        onlyKeys(def, ["type", "values"]);
        if (!Array.isArray(def.values) || def.values.length === 0) unsupported();
        const valueType = typeof def.values[0];
        if (!["string", "number", "boolean"].includes(valueType)) unsupported();
        if (
          def.values.some(
            (value) =>
              typeof value !== valueType || (typeof value === "number" && !Number.isFinite(value)),
          )
        )
          unsupported();
        return;
      }
      default:
        unsupported();
    }
  } finally {
    stack.delete(schema);
  }
}

export function compileToolInput(schema: ZodType): {
  jsonSchema: Record<string, unknown>;
  parse(value: unknown): Record<string, unknown>;
} {
  try {
    if (definition(schema).type !== "object") unsupported();
    inspect(schema, new Set());
    const jsonSchema = z.toJSONSchema(schema, { io: "input", cycles: "throw", reused: "inline" });
    if (jsonSchema.type !== "object" || jsonSchema.additionalProperties !== false) unsupported();
    return {
      jsonSchema,
      parse(value: unknown) {
        if (value === null || typeof value !== "object" || Array.isArray(value))
          throw new SafeToolInputError();
        try {
          const parsed = schema.safeParse(value);
          if (
            parsed.success &&
            parsed.data !== null &&
            typeof parsed.data === "object" &&
            !Array.isArray(parsed.data)
          ) {
            return parsed.data as Record<string, unknown>;
          }
        } catch {
          // Never expose a parser exception or a custom validation message.
        }
        throw new SafeToolInputError();
      },
    };
  } catch {
    unsupported();
  }
}
