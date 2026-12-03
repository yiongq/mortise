// 来源：mcp-foundry · packages/core/src/audit.ts · 5a53f06
/** 键递归排序、无空白；拒绝不能无损表示为 JSON 的值。 */
export function canonicalJson(value: unknown): string {
  const active = new Set<object>();
  function encode(v: unknown): string {
    if (v === null) return "null";
    if (typeof v === "string" || typeof v === "boolean") return JSON.stringify(v);
    if (typeof v === "number" && Number.isFinite(v)) return JSON.stringify(v);
    if (typeof v !== "object") throw new TypeError("canonicalJson requires JSON values");
    if (Object.hasOwn(v, "__proto__"))
      throw new TypeError("canonicalJson rejects own __proto__ keys");
    if (active.has(v)) throw new TypeError("canonicalJson rejects cycles");
    if (
      !Array.isArray(v) &&
      Object.getPrototypeOf(v) !== Object.prototype &&
      Object.getPrototypeOf(v) !== null
    )
      throw new TypeError("canonicalJson requires plain objects");
    if (Object.getOwnPropertySymbols(v).length)
      throw new TypeError("canonicalJson rejects symbol keys");
    active.add(v);
    try {
      if (Array.isArray(v)) {
        if (Object.keys(v).length !== v.length)
          throw new TypeError("canonicalJson rejects sparse or decorated arrays");
        return `[${Array.from({ length: v.length }, (_, i) => encode(ownValue(v, String(i)))).join(",")}]`;
      }
      return `{${Object.keys(v)
        .sort()
        .map((k) => `${JSON.stringify(k)}:${encode(ownValue(v, k))}`)
        .join(",")}}`;
    } finally {
      active.delete(v);
    }
  }
  return encode(value);
}

function ownValue(value: object, key: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  if (!descriptor || !("value" in descriptor))
    throw new TypeError("canonicalJson rejects accessors and holes");
  return descriptor.value;
}
