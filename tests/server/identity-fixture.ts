import { generateKeyPairSync, sign } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadRequestConfig } from "../../packages/server/src/config.js";
import { generateCredential } from "../../packages/server/src/principal.js";
import { ROLE_CLAIM, TENANT_CLAIM, type ActorClaims } from "../../packages/server/src/token.js";

export const clock = 1_800_000_000;
export const ec = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
export const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 });
export function claims(overrides: Record<string, unknown> = {}): ActorClaims {
  return {
    iss: "issuer-a",
    aud: "mortise",
    sub: "user",
    iat: clock,
    exp: clock + 900,
    jti: "synthetic-jti",
    client_id: "integration-a",
    [TENANT_CLAIM]: "tenant-a",
    [ROLE_CLAIM]: "member",
    ...overrides,
  } as ActorClaims;
}
/** Independent signer, deliberately does not invoke production minting or claim validation. */
export function signed(
  payload: unknown = claims(),
  header: Record<string, unknown> = {},
  algorithm: "ES256" | "RS256" = "ES256",
): string {
  const h = Buffer.from(
    JSON.stringify({ alg: algorithm, typ: "mortise-actor+jwt", kid: algorithm, ...header }),
  ).toString("base64url");
  const p = (Buffer.isBuffer(payload) ? payload : Buffer.from(JSON.stringify(payload))).toString(
    "base64url",
  );
  const signature = sign(
    "sha256",
    Buffer.from(`${h}.${p}`),
    algorithm === "ES256" ? { key: ec.privateKey, dsaEncoding: "ieee-p1363" } : rsa.privateKey,
  );
  return `${h}.${p}.${signature.toString("base64url")}`;
}
export function identityFixture() {
  const dir = mkdtempSync(join(tmpdir(), "mortise-server-identity-"));
  const jwks = {
    keys: [
      { ...ec.publicKey.export({ format: "jwk" }), kid: "ES256", alg: "ES256" },
      { ...rsa.publicKey.export({ format: "jwk" }), kid: "RS256", alg: "RS256" },
    ],
  };
  writeFileSync(join(dir, "jwks.json"), JSON.stringify(jwks));
  const credential = generateCredential();
  const otherCredential = generateCredential();
  const raw = {
    integrations: [
      {
        id: "integration-a",
        credentialSha256: credential.credentialSha256,
        tenantIds: ["tenant-a"],
        tools: ["read"],
        issuers: ["issuer-a", "issuer-b"],
        serviceAccount: { tenantId: "tenant-a", userId: "user", role: "member" },
      },
      {
        id: "integration-b",
        credentialSha256: otherCredential.credentialSha256,
        tenantIds: ["tenant-b"],
        tools: ["read"],
        issuers: ["issuer-a"],
        serviceAccount: { tenantId: "tenant-b", userId: "user", role: "member" },
      },
    ],
    issuers: [
      { issuer: "issuer-a", audience: "mortise", jwksFile: "jwks.json" },
      { issuer: "issuer-b", audience: "mortise", jwksFile: "jwks.json" },
    ],
    allowedHosts: ["127.0.0.1:8000"],
    allowedOrigins: ["https://example.test"],
    approvalBaseUrl: "http://127.0.0.1:8000/approve",
  };
  const load = () =>
    loadRequestConfig(JSON.stringify(raw), {
      registeredTools: ["read"],
      systems: ["synthetic"],
      baseDirectory: dir,
    });
  return {
    dir,
    jwks,
    raw,
    load,
    credential: credential.credential,
    otherCredential: otherCredential.credential,
  };
}
