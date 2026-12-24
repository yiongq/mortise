import type { Connector, ToolSpec } from "../../core/src/types.js";
import { compileToolInput } from "./tool-schema.js";
import { hasHidden } from "./visible-text.js";

/** What a page calls one tool. Only pages read it: never tool descriptions, audit or an API. */
export interface ToolLabel {
  tool: string;
  name: string;
  fields: ReadonlyMap<string, string>;
  /** Arguments the pending list sums a request up with; left out, the first ones with a value. */
  summary?: readonly string[];
}
/** By system, then as the file lists them. */
export type SystemLabels = ReadonlyMap<string, readonly ToolLabel[]>;

type Path = readonly (string | number)[];
type Problem = (path: Path, reason: string, detail?: string) => string;

const MAX_LABELS = 200;
const MAX_SUMMARY = 4;

function plainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validName(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value !== "" &&
    value.trim() === value &&
    Array.from(value).length <= 20 &&
    !value.includes("\n") &&
    !hasHidden(value)
  );
}

/** Step 5 of the systems file: shape only, every problem at once. */
export function readLabels(
  value: unknown,
  path: Path,
  problem: Problem,
): { labels: ToolLabel[]; problems: string[] } {
  const problems: string[] = [];
  const labels: ToolLabel[] = [];
  const bad = (at: Path) => void problems.push(problem([...path, ...at], "invalid_shape"));
  if (!Array.isArray(value) || value.length > MAX_LABELS) {
    bad([]);
    return { labels, problems };
  }
  value.forEach((item: unknown, index) => {
    if (!plainObject(item)) return bad([index]);
    for (const key of Object.keys(item))
      if (!["tool", "name", "fields", "summary"].includes(key))
        problems.push(problem([...path, index], "unknown_key", key));
    const { tool, name, fields = {}, summary } = item;
    if (typeof tool !== "string" || tool === "") bad([index, "tool"]);
    if (!validName(name)) bad([index, "name"]);
    if (!plainObject(fields)) bad([index, "fields"]);
    else
      for (const [key, text] of Object.entries(fields))
        if (!validName(text)) bad([index, "fields", key]);
    if (
      Object.hasOwn(item, "summary") &&
      !(
        Array.isArray(summary) &&
        summary.length >= 1 &&
        summary.length <= MAX_SUMMARY &&
        summary.every((key) => typeof key === "string") &&
        new Set(summary).size === summary.length
      )
    )
      bad([index, "summary"]);
    labels.push({
      tool: tool as string,
      name: name as string,
      fields: new Map(plainObject(fields) ? (Object.entries(fields) as [string, string][]) : []),
      ...(summary === undefined ? {} : { summary: summary as string[] }),
    });
  });
  return { labels, problems };
}

/** The arguments a tool declares, in its own order. */
export function argumentNames(spec: ToolSpec): string[] {
  const { properties } = compileToolInput(spec.input).jsonSchema;
  return plainObject(properties) ? Object.keys(properties) : [];
}

/** Step 6: every name must point at something real, and no two things may read the same. */
export function checkLabels(
  labels: readonly ToolLabel[],
  specs: readonly ToolSpec[],
  path: Path,
  problem: Problem,
): string[] {
  const problems: string[] = [];
  const report = (at: Path, reason: string) => problems.push(problem([...path, ...at], reason));
  const byName = new Map(specs.map((spec) => [spec.name, spec]));
  const tools = new Set<string>();
  const names = new Set<string>();
  labels.forEach((label, index) => {
    if (tools.has(label.tool)) report([index, "tool"], "duplicate_label");
    tools.add(label.tool);
    if (names.has(label.name) || (label.name !== label.tool && byName.has(label.name)))
      report([index, "name"], "duplicate_label");
    names.add(label.name);
    const spec = byName.get(label.tool);
    if (!spec) return void report([index, "tool"], "unknown_tool");
    const known = new Set(argumentNames(spec));
    const texts = new Set<string>();
    for (const [key, text] of label.fields) {
      if (!known.has(key)) report([index, "fields", key], "unknown_field");
      if (texts.has(text) || (text !== key && known.has(text)))
        report([index, "fields", key], "duplicate_label");
      texts.add(text);
    }
    label.summary?.forEach((key, at) => {
      if (!known.has(key)) report([index, "summary", at], "unknown_field");
    });
  });
  return problems;
}

export interface ToolArgument {
  key: string;
  name?: string;
  value: unknown;
}
/** What the pages call things. Anything without a label keeps its own name. */
export interface ToolTexts {
  name(system: string, tool: string): string | undefined;
  /** Every argument of a request: declared ones in the tool's order, then the rest by name. */
  args(system: string, tool: string, args: Record<string, unknown>): ToolArgument[];
  /** The few that tell one request from the next. */
  summary(system: string, tool: string, args: Record<string, unknown>): ToolArgument[];
}

export function createToolTexts(
  labels: SystemLabels = new Map(),
  registry: ReadonlyMap<
    string,
    { connector: Pick<Connector, "system">; spec: ToolSpec }
  > = new Map(),
): ToolTexts {
  const find = (system: string, tool: string) =>
    labels.get(system)?.find((label) => label.tool === tool);
  const args: ToolTexts["args"] = (system, tool, values) => {
    const registered = registry.get(tool);
    const declared = registered?.connector.system === system ? argumentNames(registered.spec) : [];
    const fields = find(system, tool)?.fields;
    const rest = Object.keys(values).filter((key) => !declared.includes(key));
    return [...declared.filter((key) => Object.hasOwn(values, key)), ...rest.sort()].map((key) => ({
      key,
      ...(fields?.has(key) ? { name: fields.get(key) } : {}),
      value: values[key],
    }));
  };
  return {
    name: (system, tool) => find(system, tool)?.name,
    args,
    summary(system, tool, values) {
      const filled = args(system, tool, values).filter(
        ({ value }) => value !== undefined && value !== null && value !== "",
      );
      const chosen = find(system, tool)?.summary;
      return chosen
        ? chosen.flatMap((key) => filled.filter((item) => item.key === key))
        : filled.slice(0, 3);
    },
  };
}
