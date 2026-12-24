/** PostgreSQL text 与现有组合索引共同允许的标识边界。 */
export const TENANT_BYTES = 128;
export const SYSTEM_BYTES = 128;
export const USER_BYTES = 512;
export const ACTOR_TOKEN_BYTES = 8192;
/** RFC 6749 §3.3 scope-token. */
export const SCOPE_TOKEN = /^[\u{21}\u{23}-\u{5b}\u{5d}-\u{7e}]+$/u;

export function object(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    Object.getPrototypeOf(value) === Object.prototype
  );
}

export function identifier(value: unknown, maxBytes = Infinity): value is string {
  if (typeof value !== "string" || value.length === 0 || value.includes("\0")) return false;
  // 按码点迭代会把合法代理对合成一个码点；残留的代理码点就是未配对代理。
  for (const point of value) {
    const code = point.codePointAt(0)!;
    if (code >= 0xd800 && code <= 0xdfff) return false;
  }
  return Buffer.byteLength(value, "utf8") <= maxBytes;
}

export function assertIdentifier(value: unknown, maxBytes = Infinity): asserts value is string {
  if (!identifier(value, maxBytes)) throw new Error("Invalid identity identifier.");
}

function subject(prefix: "actor:" | "service:", authority: string, name: string): string {
  assertIdentifier(authority);
  assertIdentifier(name);
  const id = prefix + Buffer.from(JSON.stringify([authority, name]), "utf8").toString("base64url");
  assertIdentifier(id, USER_BYTES);
  return id;
}

export const actorUserId = (issuer: string, sub: string): string => subject("actor:", issuer, sub);
export const serviceUserId = (integration: string, user: string): string =>
  subject("service:", integration, user);

/** The reverse of the two above; undefined for anything they could not have produced. */
export function readUserId(
  id: string,
): { kind: "actor" | "service"; authority: string; name: string } | undefined {
  const kind = id.startsWith("actor:") ? "actor" : id.startsWith("service:") ? "service" : null;
  if (!kind) return undefined;
  try {
    const bytes = decodeBase64url(id.slice(kind.length + 1));
    const parts: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    if (!Array.isArray(parts) || parts.length !== 2) return undefined;
    const [authority, name] = parts as [string, string];
    return subject(`${kind}:`, authority, name) === id ? { kind, authority, name } : undefined;
  } catch {
    return undefined;
  }
}

export function roles(value: unknown): value is Record<string, string> {
  return (
    object(value) &&
    Object.entries(value).every(
      ([key, role]) =>
        identifier(key, SYSTEM_BYTES) &&
        !["__proto__", "constructor", "prototype"].includes(key) &&
        identifier(role),
    )
  );
}

export function strictKeys(value: Record<string, unknown>, allowed: readonly string[]): void {
  if (Object.keys(value).some((key) => !allowed.includes(key)))
    throw new Error("Unknown configuration field.");
}

/** Reject Buffer's permissive decoding, including non-zero unused trailing bits. */
export function decodeBase64url(value: unknown): Buffer {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]+$/.test(value))
    throw new Error("Invalid base64url.");
  const bytes = Buffer.from(value, "base64url");
  if (bytes.toString("base64url") !== value) throw new Error("Invalid base64url.");
  return bytes;
}

export function decodeJsonObject(bytes: Uint8Array): Record<string, unknown> {
  const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  const value: unknown = JSON.parse(text);
  if (!object(value)) throw new Error("Expected JSON object.");
  return value;
}
