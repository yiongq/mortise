import { z } from "zod";
import type { IntegrationConfig } from "./config.js";
import type { RegisteredTool } from "./http.js";
import { TOOL_RESULT_SCHEMA } from "./tool-results.js";

export type OpenApiDialect = "3.1" | "3.0";
type Schema = Record<string, unknown>;

const KINDS = ["ok", "refusal", "pending", "replayed", "error"] as const;
const STATUS_CODES: Record<string, string> = {
  "400": "invalid_request",
  "401": "authentication_failed",
  "403": "access_denied",
  "404": "not_found",
  "409": "idempotency_conflict",
  "413": "payload_too_large",
  "415": "unsupported_media_type",
};

// Walk schema positions only: a business property named "const" is not a keyword.
// Keep this list aligned with the proven compileToolInput subset and result schema.
function cloneSchema(value: unknown, dialect: OpenApiDialect): Schema {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new Error("Unsupported OpenAPI schema.");
  const source = value as Schema;
  const output: Schema = {};
  for (const [key, entry] of Object.entries(source)) {
    if (key === "$schema") {
      if (entry !== "https://json-schema.org/draft/2020-12/schema")
        throw new Error("Unsupported OpenAPI schema.");
    } else if (key === "const") {
      if (!["string", "number", "boolean"].includes(typeof entry))
        throw new Error("Unsupported OpenAPI schema.");
      output[dialect === "3.0" ? "enum" : "const"] = dialect === "3.0" ? [entry] : entry;
    } else if (key === "properties") {
      if (!entry || typeof entry !== "object" || Array.isArray(entry))
        throw new Error("Unsupported OpenAPI schema.");
      output.properties = Object.fromEntries(
        Object.entries(entry).map(([name, property]) => [name, cloneSchema(property, dialect)]),
      );
    } else if (key === "additionalProperties" && typeof entry === "boolean") {
      output[key] = entry;
    } else if (["items", "not", "additionalProperties"].includes(key)) {
      output[key] = cloneSchema(entry, dialect);
    } else if (["oneOf", "anyOf", "allOf"].includes(key) && Array.isArray(entry)) {
      output[key] = entry.map((part) => cloneSchema(part, dialect));
    } else if (
      [
        "type",
        "description",
        "required",
        "enum",
        "minimum",
        "maximum",
        "minLength",
        "maxLength",
        "minItems",
        "maxItems",
      ].includes(key)
    ) {
      output[key] = entry;
    } else {
      throw new Error("Unsupported OpenAPI schema.");
    }
  }
  return output;
}

function ref(name: string): Schema {
  return { $ref: `#/components/schemas/${name}` };
}

function resultSchemas(dialect: OpenApiDialect): Record<string, Schema> {
  const result = TOOL_RESULT_SCHEMA.oneOf;
  if (!Array.isArray(result) || result.length !== KINDS.length)
    throw new Error("Unsupported result schema.");
  const schemas: Record<string, Schema> = {};
  const mapping: Record<string, string> = {};
  for (const [index, kind] of KINDS.entries()) {
    const branch = result[index] as Schema;
    if (
      (branch.properties as Schema)?.kind === undefined ||
      ((branch.properties as Schema).kind as Schema).const !== kind
    )
      throw new Error("Unsupported result schema.");
    const name = `ToolResult${kind[0].toUpperCase()}${kind.slice(1)}`;
    schemas[name] = cloneSchema(branch, dialect) as Schema;
    mapping[kind] = `#/components/schemas/${name}`;
  }
  schemas.ToolResult = {
    type: "object",
    oneOf: KINDS.map((kind) => ref(`ToolResult${kind[0].toUpperCase()}${kind.slice(1)}`)),
    discriminator: { propertyName: "kind", mapping },
  };
  schemas.ToolResultSuccess = {
    type: "object",
    oneOf: KINDS.slice(0, 4).map((kind) =>
      ref(`ToolResult${kind[0].toUpperCase()}${kind.slice(1)}`),
    ),
  };
  return schemas;
}

function httpError(code: string): Schema {
  return {
    type: "object",
    properties: {
      code: { type: "string", enum: [code] },
      message: { type: "string", enum: ["Request failed"] },
      traceId: { type: "string", pattern: "^[a-f0-9]{32}$" },
    },
    required: ["code", "message", "traceId"],
    additionalProperties: false,
  };
}

function response(schema: Schema, description: string): Schema {
  return { description, content: { "application/json": { schema } } };
}

function operation(
  item: RegisteredTool,
  integration: IntegrationConfig,
  dialect: OpenApiDialect,
): Schema {
  const input =
    dialect === "3.1"
      ? item.compiled.jsonSchema
      : z.toJSONSchema(item.spec.input, {
          io: "input",
          target: "openapi-3.0",
          cycles: "throw",
          reused: "inline",
        });
  if (input.type !== "object" || input.additionalProperties !== false)
    throw new Error("Unsupported tool input schema.");
  const parameters: Schema[] = [
    {
      name: "X-Actor-Token",
      in: "header",
      required: !integration.serviceAccount,
      description:
        "Nonempty invalid tokens are rejected. Missing or empty values use the configured service account only when available.",
      schema: { type: "string" },
    },
    {
      name: "traceparent",
      in: "header",
      required: false,
      description: "Optional W3C trace context; invalid values are ignored.",
      schema: { type: "string" },
    },
  ];
  if (item.spec.effect === "write")
    parameters.push({
      name: "Idempotency-Key",
      in: "header",
      required: false,
      description:
        "HTTP whitespace is trimmed. Missing, empty or whitespace-only values derive a core key. A nonempty key is 1–128 visible ASCII characters without commas or controls. Reusing a key with changed arguments returns 409.",
      schema: { type: "string", pattern: "^[\\t ]*(?:[\\x21-\\x2b\\x2d-\\x7e]{1,128})?[\\t ]*$" },
    });
  const responses: Schema = { "200": response(ref("ToolResultSuccess"), "Safe tool result") };
  for (const [status, code] of Object.entries(STATUS_CODES))
    responses[status] = response(httpError(code), code);
  responses["500"] = response(
    { type: "object", oneOf: [ref("ToolResultError"), httpError("internal_error")] },
    "Safe tool failure or entry error",
  );
  return {
    operationId: item.spec.name,
    summary: item.spec.description,
    description: `${item.spec.description}. This integration's document is an upper bound; every call also checks the actor's core permissions.`,
    security: [{ PlatformBearer: [] }],
    parameters,
    requestBody: {
      required: true,
      content: { "application/json": { schema: cloneSchema(input, dialect) } },
    },
    responses,
  };
}

export function buildOpenApi(
  dialect: OpenApiDialect,
  registry: ReadonlyMap<string, RegisteredTool>,
  integration: IntegrationConfig,
  approvalBaseUrl: string,
): Schema {
  const origin = new URL(approvalBaseUrl).origin;
  const paths: Record<string, Schema> = {};
  for (const name of integration.tools) {
    const item = registry.get(name);
    if (!item) throw new Error("Invalid tool registry.");
    paths[`/api/v1/tools/${name}`] = { post: operation(item, integration, dialect) };
  }
  return {
    openapi: dialect === "3.1" ? "3.1.0" : "3.0.3",
    info: {
      title: "mortise tools",
      version: "1.0.0",
      description: "Integration tool upper bound. Actual access is checked for each caller.",
    },
    servers: [{ url: origin }],
    paths,
    components: {
      securitySchemes: { PlatformBearer: { type: "http", scheme: "bearer" } },
      schemas: resultSchemas(dialect),
    },
  };
}
