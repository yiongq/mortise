// 来源：mcp-foundry · packages/server/src/jwks.ts · 5a53f06
// Copyright (c) 2026 yiongq. MIT License; full notice in NOTICE.
// 改动：只在启动期加载本地公钥，严格编码/字段/曲线/模数校验，不保留热重载或URL访问；OAuth 公钥可带 x5c、不使用（spec 12 D1）。
import { createPublicKey, ECDH, type KeyObject } from "node:crypto";
import {
  assertIdentifier,
  decodeBase64url,
  decodeJsonObject,
  object,
  strictKeys,
} from "./identity.js";

export interface IdentityKey {
  readonly kid: string;
  readonly algorithm: "ES256" | "RS256";
  readonly key: KeyObject;
}
export interface IdentityJwks {
  readonly keys: readonly IdentityKey[];
}

/**
 * `x5c: true` is only for the OAuth resource's key file (spec 12 D1): each key may carry the
 * certificate chain Casdoor publishes. It must be a non-empty array of standard base64 strings
 * (RFC 7517 §4.7) and is otherwise ignored: never decoded, matched to the key, or chain-checked.
 */
export function loadJwks(json: string | Uint8Array, options: { x5c?: boolean } = {}): IdentityJwks {
  try {
    const root = decodeJsonObject(typeof json === "string" ? Buffer.from(json) : json);
    strictKeys(root, ["keys"]);
    if (!Array.isArray(root.keys) || root.keys.length === 0) throw new Error();
    const seen = new Set<string>();
    const keys = root.keys.map((jwk): IdentityKey => {
      if (!object(jwk)) throw new Error();
      assertIdentifier(jwk.kid);
      if (seen.has(jwk.kid)) throw new Error();
      seen.add(jwk.kid);
      const common = ["kty", "kid", "alg", "use", "key_ops", ...(options.x5c ? ["x5c"] : [])];
      if (
        jwk.x5c !== undefined &&
        (!Array.isArray(jwk.x5c) ||
          jwk.x5c.length === 0 ||
          !jwk.x5c.every(
            (cert) =>
              typeof cert === "string" &&
              cert.length % 4 === 0 &&
              /^[A-Za-z0-9+/]+={0,2}$/.test(cert),
          ))
      )
        throw new Error();
      if (jwk.use !== undefined && jwk.use !== "sig") throw new Error();
      if (
        jwk.key_ops !== undefined &&
        (!Array.isArray(jwk.key_ops) || jwk.key_ops.length !== 1 || jwk.key_ops[0] !== "verify")
      )
        throw new Error();
      const algorithm = jwk.kty === "EC" ? "ES256" : "RS256";
      if (jwk.alg !== undefined && jwk.alg !== algorithm) throw new Error();
      if (jwk.kty === "EC") {
        strictKeys(jwk, [...common, "crv", "x", "y"]);
        if (jwk.crv !== "P-256") throw new Error();
        const x = decodeBase64url(jwk.x);
        const y = decodeBase64url(jwk.y);
        if (x.length !== 32 || y.length !== 32) throw new Error();
        ECDH.convertKey(Buffer.concat([Buffer.from([4]), x, y]), "prime256v1");
      } else if (jwk.kty === "RSA") {
        strictKeys(jwk, [...common, "n", "e"]);
        const n = decodeBase64url(jwk.n);
        const e = decodeBase64url(jwk.e);
        if (n[0] === 0 || e[0] === 0) throw new Error();
        const exponent = BigInt(`0x${e.toString("hex")}`);
        if (exponent < 3n || exponent % 2n === 0n) throw new Error();
      } else throw new Error();
      // The certificate chain never reaches the key import.
      const material = { ...jwk };
      delete material.x5c;
      const key = createPublicKey({ key: material, format: "jwk" });
      if (jwk.kty === "RSA" && (key.asymmetricKeyDetails?.modulusLength ?? 0) < 2048)
        throw new Error();
      return Object.freeze({ kid: jwk.kid, algorithm, key });
    });
    return Object.freeze({ keys: Object.freeze(keys) });
  } catch {
    // JSON, import, and OpenSSL exceptions may include untrusted material.
    throw new Error("Invalid identity public key set.");
  }
}
