import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readFileSync,
  readSync,
  realpathSync,
  statSync,
} from "node:fs";
import { createPrivateKey, createPublicKey, type KeyObject } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import {
  assertIdentifier,
  decodeJsonObject,
  identifier,
  object,
  roles,
  SCOPE_TOKEN,
  serviceUserId,
  strictKeys,
  SYSTEM_BYTES,
  TENANT_BYTES,
} from "./identity.js";
import { loadJwks, type IdentityJwks } from "./jwks.js";

export const APPROVAL_STATUS_TOOL_NAME = "mortise_approval_status";

export interface IntegrationConfig {
  id: string;
  credentialSha256: string;
  tenantIds: string[];
  tools: string[];
  issuers: string[];
  serviceAccount?: {
    tenantId: string;
    userId: string;
    role: string;
    rolesBySystem?: Record<string, string>;
  };
}
export interface IssuerConfig {
  issuer: string;
  audience: string;
  jwksFile: string;
}
export interface OAuthRoleMapping {
  casdoor: string;
  role: string;
  rolesBySystem?: Record<string, string>;
}
export interface OAuthOrganization {
  tenantId: string;
  /** Client ids of this organization's MCP applications; a token's `azp` must be one of them. */
  clients: string[];
  /** This organization's public client for the approval web login (spec 12 §对 03 的增补). */
  webClientId?: string;
  /** Kids of this organization's certificates in the OAuth key file; a token's `kid` must be one (D17). */
  kids: string[];
  /** Matched in order; the first entry whose `casdoor` name the token carries wins. */
  roles: OAuthRoleMapping[];
}
export interface AuthorizationServerConfig {
  signingKeyFile: string;
  grantKeyFile: string;
  accessTokenSeconds: number;
  refreshTokenDays: number;
  personalTokenDays: number;
  readTools: string[];
}
export interface OAuthResourceConfig {
  authorizationServer?: AuthorizationServerConfig;
  id: string;
  resource: string;
  issuer: string;
  jwksFile: string;
  requiredScope: string;
  maxTokenLifetimeSeconds?: number;
  /** Keyed by Casdoor organization name; looked up by own property only. */
  organizations: Record<string, OAuthOrganization>;
  tools: string[];
  /** providerHint names the Casdoor login method to jump to straight away (feishu-login §4). */
  web?: { authorizationEndpoint: string; tokenEndpoint: string; providerHint?: string };
}
export interface RequestConfig {
  integrations: IntegrationConfig[];
  issuers: IssuerConfig[];
  allowedHosts: string[];
  allowedOrigins: string[];
  approvalBaseUrl: string;
  web?: { origin: string; csrfKeyFile: string };
  oauth?: OAuthResourceConfig;
}
export interface TrustedIssuer extends IssuerConfig {
  jwks: IdentityJwks;
}
export interface LoadedOAuthResource extends OAuthResourceConfig {
  authorizationServer?: AuthorizationServerConfig & { signingKey: KeyObject; grantKey: Buffer };
  maxTokenLifetimeSeconds: number;
  jwks: IdentityJwks;
}
export interface IdentityConfig {
  readonly integrations: readonly IntegrationConfig[];
  readonly issuers: readonly TrustedIssuer[];
}
export interface LoadedRequestConfig extends IdentityConfig {
  readonly allowedHosts: readonly string[];
  readonly allowedOrigins: readonly string[];
  readonly approvalBaseUrl: string;
  readonly web?: { readonly origin: string; readonly csrfKey: Buffer };
  readonly oauth?: LoadedOAuthResource;
}

/** Casdoor's own organization, and keys that name Object.prototype members. */
const RESERVED_ORGANIZATIONS = ["built-in", "__proto__", "constructor", "prototype"];
const OAUTH_ID_BYTES = 128; // Principal.via; fits 03's session column (spec 12 §迁移和回退).

function loopback(hostname: string): boolean {
  return ["localhost", "127.0.0.1", "[::1]"].includes(hostname);
}
/**
 * Hosts the MCP SDK's buildOAuthProtectedResourceMetadata (checkIssuerUrl) accepts for a plain
 * http issuer. [::1] is loopback but not among them, so it is refused here, at parse time.
 */
const SDK_HTTP_ISSUER_HOSTS = ["localhost", "127.0.0.1"];
/** Absolute http(s) URL without userinfo or fragment; hosts are judged on this WHATWG parse. */
function endpoint(value: string): URL {
  if (value.includes("#")) throw new Error();
  const url = new URL(value);
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password)
    throw new Error();
  return url;
}

function strings(value: unknown, maxBytes = Infinity): string[] {
  if (!Array.isArray(value) || !value.every((v) => identifier(v, maxBytes))) throw new Error();
  if (new Set(value).size !== value.length) throw new Error();
  return value;
}

export function normalizeHost(host: string): string {
  if (!/^(?:\[[0-9a-fA-F:]+\]|[A-Za-z0-9.-]+)(?::[0-9]+)?$/.test(host)) throw new Error();
  const url = new URL(`http://${host}`);
  // HTTP Host carries no scheme: explicit 80 is the default for this authority.
  return url.host;
}
export function normalizeOrigin(origin: string): string {
  if (!/^https?:\/\/[^\s/?#]+$/.test(origin)) throw new Error();
  const url = new URL(origin);
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  )
    throw new Error();
  return url.origin;
}

function roleMapping(value: unknown): OAuthRoleMapping {
  if (!object(value)) throw new Error();
  strictKeys(value, ["casdoor", "role", "rolesBySystem"]);
  assertIdentifier(value.casdoor);
  assertIdentifier(value.role);
  if (value.rolesBySystem !== undefined && !roles(value.rolesBySystem)) throw new Error();
  return {
    casdoor: value.casdoor,
    role: value.role,
    ...(value.rolesBySystem === undefined ? {} : { rolesBySystem: value.rolesBySystem }),
  };
}

/** spec 12 §OAuth 资源配置: every check that does not need the tool registry or a file. */
function parseOAuth(
  value: unknown,
  integrations: readonly IntegrationConfig[],
  issuers: readonly IssuerConfig[],
  allowedHosts: readonly string[],
): OAuthResourceConfig {
  if (!object(value)) throw new Error();
  strictKeys(value, [
    "id",
    "resource",
    "issuer",
    "jwksFile",
    "requiredScope",
    "authorizationServer",
    "maxTokenLifetimeSeconds",
    "organizations",
    "tools",
    "web",
  ]);
  const { id, resource, issuer, jwksFile, requiredScope, maxTokenLifetimeSeconds } = value;
  if (!identifier(id, OAUTH_ID_BYTES) || integrations.some((i) => i.id === id)) throw new Error();
  // Canonical form means the WHATWG serialization reproduces it exactly: lowercase scheme and
  // host, no default port, no trailing slash. An empty "?" or "#" survives that, so refuse them.
  assertIdentifier(resource);
  assertIdentifier(issuer);
  const resourceUrl = endpoint(resource);
  if (
    resourceUrl.href !== resource ||
    /[?#]/.test(resource) ||
    resourceUrl.pathname !== "/mcp" ||
    (resourceUrl.protocol === "http:" && !loopback(resourceUrl.hostname)) ||
    !allowedHosts.includes(normalizeHost(resourceUrl.host))
  )
    throw new Error();
  const issuerUrl = endpoint(issuer);
  // Canonical too (it goes into PRM's authorization_servers), but WHATWG adds the trailing slash
  // that Casdoor's iss leaves off a bare origin.
  if (issuerUrl.href !== issuer && issuerUrl.href !== `${issuer}/`) throw new Error();
  // A caller-token issuer with the same iss would share the actor:(iss, sub) namespace.
  if (
    /[?#]/.test(issuer) ||
    (issuerUrl.protocol === "http:" && !SDK_HTTP_ISSUER_HOSTS.includes(issuerUrl.hostname)) ||
    issuers.some((i) => i.issuer === issuer)
  )
    throw new Error();
  assertIdentifier(jwksFile);
  if (typeof requiredScope !== "string" || !SCOPE_TOKEN.test(requiredScope)) throw new Error();
  if (
    maxTokenLifetimeSeconds !== undefined &&
    (typeof maxTokenLifetimeSeconds !== "number" ||
      !Number.isSafeInteger(maxTokenLifetimeSeconds) ||
      maxTokenLifetimeSeconds < 60 ||
      maxTokenLifetimeSeconds > 3600)
  )
    throw new Error();
  if (!object(value.organizations)) throw new Error();
  const tenants = new Set<string>();
  // A client id, web clients included, belongs to exactly one organization and one use: a web
  // client's access token must never pass on /mcp (Casdoor's loose redirect matching, E28).
  const clientIds = new Set<string>();
  const kidOwners = new Set<string>(); // A kid signs for one organization only (D17).
  const organizations = Object.fromEntries(
    Object.entries(value.organizations).map(([name, org]): [string, OAuthOrganization] => {
      if (!identifier(name) || RESERVED_ORGANIZATIONS.includes(name) || !object(org))
        throw new Error();
      strictKeys(org, ["tenantId", "clients", "webClientId", "kids", "roles"]);
      assertIdentifier(org.tenantId, TENANT_BYTES);
      const tenantId = org.tenantId;
      // One organization per tenant (an admin can rewrite `sub`), and a Casdoor tenant is never
      // also reachable through a caller-token issuer (D15).
      if (
        tenants.has(tenantId) ||
        integrations.some((i) => i.issuers.length > 0 && i.tenantIds.includes(tenantId))
      )
        throw new Error();
      tenants.add(tenantId);
      const clients = strings(org.clients);
      if (clients.length === 0 && value.authorizationServer === undefined) throw new Error();
      if (org.webClientId !== undefined) assertIdentifier(org.webClientId);
      const own = org.webClientId === undefined ? clients : [...clients, org.webClientId];
      if (own.some((client) => clientIds.has(client)) || new Set(own).size !== own.length)
        throw new Error();
      own.forEach((client) => clientIds.add(client));
      const kids = strings(org.kids);
      if (kids.length === 0 || kids.some((kid) => kidOwners.has(kid))) throw new Error();
      // The certificate of Casdoor's own organization (built-in) is never an organization's.
      if (kids.includes("cert-built-in")) throw new Error();
      kids.forEach((kid) => kidOwners.add(kid));
      if (!Array.isArray(org.roles)) throw new Error();
      const mappings = org.roles.map(roleMapping);
      if (new Set(mappings.map((m) => m.casdoor)).size !== mappings.length) throw new Error();
      return [
        name,
        {
          tenantId,
          clients,
          ...(org.webClientId === undefined ? {} : { webClientId: org.webClientId }),
          kids,
          roles: mappings,
        },
      ];
    }),
  );
  const tools = strings(value.tools);
  if (tools.some((tool) => !/^[a-z0-9_]{1,64}$/.test(tool))) throw new Error();
  let web: OAuthResourceConfig["web"];
  if (value.web !== undefined) {
    if (!object(value.web)) throw new Error();
    strictKeys(value.web, ["authorizationEndpoint", "tokenEndpoint", "providerHint"]);
    const { authorizationEndpoint, tokenEndpoint, providerHint } = value.web;
    if (
      providerHint !== undefined &&
      (typeof providerHint !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(providerHint))
    )
      throw new Error();
    assertIdentifier(authorizationEndpoint);
    assertIdentifier(tokenEndpoint);
    const authorization = endpoint(authorizationEndpoint);
    const token = endpoint(tokenEndpoint);
    // Canonical spelling, as for resource: the stored string is exactly what WHATWG parsing gives,
    // so no other parser can read another host into it (`\@`, `http:host`, surrounding spaces).
    if (authorization.href !== authorizationEndpoint || token.href !== tokenEndpoint)
      throw new Error();
    // No query, not even an empty "?": login appends its own parameters, never duplicates.
    if (authorizationEndpoint.includes("?") || tokenEndpoint.includes("?")) throw new Error();
    if (authorization.origin !== issuerUrl.origin) throw new Error();
    // May differ from the issuer's origin (compose-internal address). Plain http only to a
    // loopback host or a dotless compose service name, judged on the parsed hostname.
    if (
      token.protocol === "http:" &&
      !loopback(token.hostname) &&
      !/^[a-z0-9_-]+$/.test(token.hostname)
    )
      throw new Error();
    web = { authorizationEndpoint, tokenEndpoint };
    if (providerHint !== undefined) web.providerHint = providerHint;
  }
  let authorizationServer: AuthorizationServerConfig | undefined;
  if (value.authorizationServer !== undefined) {
    const server = value.authorizationServer;
    if (!object(server) || !web || !Object.values(organizations).some((o) => o.webClientId))
      throw new Error();
    strictKeys(server, [
      "signingKeyFile",
      "grantKeyFile",
      "readTools",
      "accessTokenSeconds",
      "refreshTokenDays",
      "personalTokenDays",
    ]);
    assertIdentifier(server.signingKeyFile);
    assertIdentifier(server.grantKeyFile);
    const readTools = strings(server.readTools);
    if (readTools.some((t) => !tools.includes(t) || t === APPROVAL_STATUS_TOOL_NAME))
      throw new Error();
    const lifetime = (n: unknown, limit: number) => {
      if (n === undefined) return limit;
      if (typeof n !== "number" || !Number.isSafeInteger(n) || n <= 0 || n > limit)
        throw new Error();
      return n;
    };
    authorizationServer = {
      signingKeyFile: server.signingKeyFile,
      grantKeyFile: server.grantKeyFile,
      readTools,
      accessTokenSeconds: lifetime(server.accessTokenSeconds, 900),
      refreshTokenDays: lifetime(server.refreshTokenDays, 30),
      personalTokenDays: lifetime(server.personalTokenDays, 30),
    };
  }
  return {
    ...(authorizationServer && { authorizationServer }),
    id,
    resource,
    issuer,
    jwksFile,
    requiredScope,
    ...(maxTokenLifetimeSeconds === undefined ? {} : { maxTokenLifetimeSeconds }),
    organizations,
    tools,
    ...(web === undefined ? {} : { web }),
  };
}

/** Strict shape and identity references; tool registration is checked separately at serve startup. */
export function parseRequestConfig(json: string | Uint8Array): RequestConfig {
  try {
    const root = decodeJsonObject(typeof json === "string" ? Buffer.from(json) : json);
    strictKeys(root, [
      "integrations",
      "issuers",
      "allowedHosts",
      "allowedOrigins",
      "approvalBaseUrl",
      "web",
      "oauth",
    ]);
    if (!Array.isArray(root.issuers) || !Array.isArray(root.integrations)) throw new Error();
    const issuers = root.issuers.map((v): IssuerConfig => {
      if (!object(v)) throw new Error();
      strictKeys(v, ["issuer", "audience", "jwksFile"]);
      assertIdentifier(v.issuer);
      assertIdentifier(v.audience);
      assertIdentifier(v.jwksFile);
      return { issuer: v.issuer, audience: v.audience, jwksFile: v.jwksFile };
    });
    if (new Set(issuers.map((v) => v.issuer)).size !== issuers.length) throw new Error();
    const integrations = root.integrations.map((v): IntegrationConfig => {
      if (!object(v)) throw new Error();
      strictKeys(v, ["id", "credentialSha256", "tenantIds", "tools", "issuers", "serviceAccount"]);
      assertIdentifier(v.id);
      if (typeof v.credentialSha256 !== "string" || !/^[a-f0-9]{64}$/.test(v.credentialSha256))
        throw new Error();
      const tenantIds = strings(v.tenantIds, TENANT_BYTES);
      if (tenantIds.length === 0) throw new Error();
      const tools = strings(v.tools);
      if (tools.some((tool) => !/^[a-z0-9_]{1,64}$/.test(tool))) throw new Error();
      const trusted = strings(v.issuers);
      if (trusted.some((issuer) => !issuers.some((i) => i.issuer === issuer))) throw new Error();
      let serviceAccount: IntegrationConfig["serviceAccount"];
      if (v.serviceAccount !== undefined) {
        const s = v.serviceAccount;
        if (!object(s)) throw new Error();
        strictKeys(s, ["tenantId", "userId", "role", "rolesBySystem"]);
        assertIdentifier(s.tenantId, TENANT_BYTES);
        assertIdentifier(s.userId);
        assertIdentifier(s.role);
        if (!tenantIds.includes(s.tenantId)) throw new Error();
        serviceUserId(v.id, s.userId);
        if (s.rolesBySystem !== undefined && !roles(s.rolesBySystem)) throw new Error();
        serviceAccount = {
          tenantId: s.tenantId,
          userId: s.userId,
          role: s.role,
          ...(s.rolesBySystem === undefined ? {} : { rolesBySystem: s.rolesBySystem }),
        };
      }
      return {
        id: v.id,
        credentialSha256: v.credentialSha256,
        tenantIds,
        tools,
        issuers: trusted,
        ...(serviceAccount === undefined ? {} : { serviceAccount }),
      };
    });
    for (const field of ["id", "credentialSha256"] as const)
      if (new Set(integrations.map((i) => i[field])).size !== integrations.length)
        throw new Error();
    const allowedHosts = strings(root.allowedHosts).map(normalizeHost);
    const allowedOrigins = strings(root.allowedOrigins).map(normalizeOrigin);
    if (allowedHosts.length === 0 || new Set(allowedHosts).size !== allowedHosts.length)
      throw new Error();
    assertIdentifier(root.approvalBaseUrl);
    const approval = new URL(root.approvalBaseUrl);
    if (
      !["http:", "https:"].includes(approval.protocol) ||
      approval.username ||
      approval.password ||
      approval.search ||
      approval.hash
    )
      throw new Error();
    let web: RequestConfig["web"];
    if (root.web !== undefined) {
      if (!object(root.web)) throw new Error();
      strictKeys(root.web, ["origin", "csrfKeyFile"]);
      if (typeof root.web.origin !== "string" || typeof root.web.csrfKeyFile !== "string")
        throw new Error();
      const origin = normalizeOrigin(root.web.origin);
      if (origin !== root.web.origin || !identifier(root.web.csrfKeyFile)) throw new Error();
      const url = new URL(origin);
      const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
      if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) throw new Error();
      if (!allowedHosts.includes(normalizeHost(url.host)) || !allowedOrigins.includes(origin))
        throw new Error();
      if (root.approvalBaseUrl !== `${origin}/approvals`) throw new Error();
      web = { origin, csrfKeyFile: root.web.csrfKeyFile };
    }
    const oauth =
      root.oauth === undefined
        ? undefined
        : parseOAuth(root.oauth, integrations, issuers, allowedHosts);
    if (
      oauth?.authorizationServer &&
      (new URL(oauth.resource).origin !== web?.origin ||
        web.origin === oauth.issuer ||
        issuers.some((i) => i.issuer === web.origin))
    )
      throw new Error();
    return {
      integrations,
      issuers,
      allowedHosts,
      allowedOrigins,
      approvalBaseUrl: root.approvalBaseUrl,
      ...(web === undefined ? {} : { web }),
      ...(oauth === undefined ? {} : { oauth }),
    };
  } catch {
    throw new Error("Invalid request configuration.");
  }
}

function freezeDeep<T>(value: T): T {
  // Native KeyObject instances maintain private lazy export caches; only freeze JSON containers.
  if (object(value) || Array.isArray(value)) {
    Object.values(value).forEach(freezeDeep);
    Object.freeze(value);
  }
  return value;
}
/**
 * Most bytes of an identity configuration or a JWKS file, the same cap as the factory trust
 * configuration (MAX_FACTORY_TRUST_CONFIG_BYTES). Real files are a few KiB: a JWKS of 2048-bit RSA
 * keys is about 0.5 KiB a key, an integration entry well under 1 KiB.
 */
export const MAX_IDENTITY_FILE_BYTES = 1024 * 1024;

/**
 * Read a whole regular file of at most MAX_IDENTITY_FILE_BYTES. Opened with O_NONBLOCK so a named
 * pipe does not block the open until a writer appears; fstat then refuses anything that is not a
 * regular file. The read itself is bounded too (one byte past the cap, so a file that grows after
 * fstat is refused): a device such as /dev/zero must never be read without end.
 */
export function readRegularFile(file: string): Buffer {
  const fd = openSync(file, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    if (!fstatSync(fd).isFile()) throw new Error("Not a regular file.");
    const buffer = Buffer.alloc(MAX_IDENTITY_FILE_BYTES + 1);
    let length = 0;
    for (let read; (read = readSync(fd, buffer, length, buffer.length - length, null)) > 0;)
      length += read;
    if (length > MAX_IDENTITY_FILE_BYTES) throw new Error("File too large.");
    return buffer.subarray(0, length);
  } finally {
    closeSync(fd);
  }
}

function trust(config: RequestConfig, baseDirectory: string) {
  return config.issuers.map((issuer) => ({
    ...issuer,
    jwks: loadJwks(readRegularFile(resolve(baseDirectory, issuer.jwksFile))),
  }));
}

function privatePath(keyPath: string) {
  // Resolve aliases first; both .git directories and worktree .git files mark repositories.
  let directory = dirname(keyPath);
  for (;;) {
    try {
      lstatSync(join(directory, ".git"));
      throw new Error("CSRF key must be outside a repository.");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    const parent = dirname(directory);
    if (parent === directory) break;
    directory = parent;
  }
  const stat = statSync(keyPath);
  if (!stat.isFile() || (stat.mode & 0o077) !== 0) throw new Error();
  return keyPath;
}

/** Must receive the actual startup registry; a configured tool list is not a registry. */
export function loadRequestConfig(
  json: string | Uint8Array,
  registry: {
    registeredTools: readonly string[];
    systems: readonly string[];
    baseDirectory: string;
  },
): LoadedRequestConfig {
  try {
    const config = parseRequestConfig(json);
    if (new Set(registry.registeredTools).size !== registry.registeredTools.length)
      throw new Error();
    if (registry.registeredTools.some((name) => !/^[a-z0-9_]{1,64}$/.test(name))) throw new Error();
    if (registry.systems.some((system) => !identifier(system, SYSTEM_BYTES))) throw new Error();
    if (
      config.integrations.some((i) =>
        i.tools.some((tool) => !registry.registeredTools.includes(tool)),
      )
    )
      throw new Error();
    const oauth = config.oauth;
    if (oauth?.tools.some((tool) => !registry.registeredTools.includes(tool))) throw new Error();
    const web = config.web;
    const keyPath = web && realpathSync(resolve(registry.baseDirectory, web.csrfKeyFile));
    if (keyPath) privatePath(keyPath);
    const csrfKey = keyPath ? readFileSync(keyPath) : undefined;
    if (csrfKey && csrfKey.length !== 32) throw new Error();
    const issuers = trust(config, registry.baseDirectory);
    let oauthKeys: IdentityJwks | undefined;
    let authorizationServer: LoadedOAuthResource["authorizationServer"];
    if (oauth) {
      // No trust material shared with caller tokens (issuer checked at parse): a caller-token
      // signer must never be able to mint an OAuth access token. The same file would also fail
      // the key comparison; the path check states the rule directly.
      const path = realpathSync(resolve(registry.baseDirectory, oauth.jwksFile));
      if (
        config.issuers.some(
          (i) => realpathSync(resolve(registry.baseDirectory, i.jwksFile)) === path,
        )
      )
        throw new Error();
      // Casdoor publishes x5c; it is accepted and never used (D1).
      oauthKeys = loadJwks(readRegularFile(path), { x5c: true });
      const spki = (key: KeyObject) => key.export({ type: "spki", format: "der" });
      const callerKeys = issuers.flatMap((i) => i.jwks.keys.map((k) => spki(k.key)));
      if (oauthKeys.keys.some((k) => callerKeys.some((c) => c.equals(spki(k.key)))))
        throw new Error();
      // One public key, one kid: the same key under a second kid, listed by another organization,
      // would let one organization's private key sign for the other (D17).
      const oauthSpki = new Set(oauthKeys.keys.map((k) => spki(k.key).toString("hex")));
      if (oauthSpki.size !== oauthKeys.keys.length) throw new Error();
      const server = oauth.authorizationServer;
      if (server) {
        const secret = (file: string) =>
          readRegularFile(privatePath(realpathSync(resolve(registry.baseDirectory, file))));
        const signingKey = createPrivateKey({ key: secret(server.signingKeyFile), format: "pem" });
        if (signingKey.asymmetricKeyType !== "ed25519") throw new Error();
        const pub = spki(createPublicKey(signingKey));
        if (callerKeys.some((k) => k.equals(pub)) || oauthSpki.has(pub.toString("hex")))
          throw new Error();
        const encoded = secret(server.grantKeyFile).toString("utf8").trim();
        const grantKey = Buffer.from(encoded, "base64url");
        if (
          grantKey.length !== 32 ||
          grantKey.toString("base64url") !== encoded ||
          csrfKey?.equals(grantKey)
        )
          throw new Error();
        authorizationServer = { ...server, signingKey, grantKey };
      }
      const kids = new Set(oauthKeys.keys.map((k) => k.kid));
      if (Object.values(oauth.organizations).some((o) => o.kids.some((kid) => !kids.has(kid))))
        throw new Error();
    }
    return freezeDeep({
      integrations: config.integrations,
      issuers,
      allowedHosts: config.allowedHosts,
      allowedOrigins: config.allowedOrigins,
      approvalBaseUrl: config.approvalBaseUrl,
      ...(web === undefined || csrfKey === undefined
        ? {}
        : { web: { origin: web.origin, csrfKey } }),
      ...(oauth === undefined || oauthKeys === undefined
        ? {}
        : {
            oauth: {
              ...oauth,
              authorizationServer,
              maxTokenLifetimeSeconds: oauth.maxTokenLifetimeSeconds ?? 3600,
              jwks: oauthKeys,
            },
          }),
    });
  } catch {
    throw new Error("Invalid request configuration.");
  }
}

/** Mint checks identity trust and bindings, not whether serve has registered the configured tools. */
export function loadMintConfig(file: string): IdentityConfig {
  try {
    const config = parseRequestConfig(readRegularFile(file));
    return freezeDeep({ integrations: config.integrations, issuers: trust(config, dirname(file)) });
  } catch {
    throw new Error("Invalid signing configuration.");
  }
}
