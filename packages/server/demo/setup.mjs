import { createHash, generateKeyPairSync, randomBytes } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { fileURLToPath } from "node:url";

const repository = realpathSync(fileURLToPath(new URL("../../../", import.meta.url)));
// 主启动进程直接调用，避免中断子进程时拿不到刚建的目录。
export function setupDemo() {
  const temporaryRoot = realpathSync(tmpdir());
  if (temporaryRoot === repository || temporaryRoot.startsWith(`${repository}${sep}`))
    throw new Error("demo files must be outside the repository");
  const directory = mkdtempSync(join(temporaryRoot, "mortise-demo-"));
  try {
    chmodSync(directory, 0o700);
    populate(directory);
    return directory;
  } catch (error) {
    rmSync(directory, { recursive: true, force: true });
    throw error;
  }
}

function populate(directory) {
  const project = `mortisedemo${randomBytes(4).toString("hex")}`;
  const secret = () => randomBytes(32).toString("hex");
  const dbSuperPassword = secret();
  const ownerPassword = secret();
  const appPassword = secret();
  const workerPassword = secret();
  const credential = secret();
  const actorKeys = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const auditKeys = generateKeyPairSync("ed25519");
  const kid = `demo-${randomBytes(4).toString("hex")}`;
  const auditKeyId = `demo-audit-${randomBytes(4).toString("hex")}`;

  function write(name, content) {
    const file = join(directory, name);
    writeFileSync(file, content, { flag: "wx", mode: 0o600 });
    chmodSync(file, 0o600);
    return file;
  }
  function databaseUrl(user, password) {
    const url = new URL("postgresql://db:5432/mortise_demo");
    url.username = user;
    url.password = password;
    return url.toString();
  }
  function env(name, entries) {
    write(
      name,
      Object.entries(entries)
        .map(([key, value]) => `${key}=${value}`)
        .join("\n") + "\n",
    );
  }

  write("postgres-password", dbSuperPassword + "\n");
  write("actor-private.pem", actorKeys.privateKey.export({ type: "pkcs8", format: "pem" }));
  write(
    "actor-jwks.json",
    JSON.stringify({
      keys: [{ ...actorKeys.publicKey.export({ format: "jwk" }), kid, alg: "ES256" }],
    }),
  );
  write("audit-private.pem", auditKeys.privateKey.export({ type: "pkcs8", format: "pem" }));
  write("audit-public.pem", auditKeys.publicKey.export({ type: "spki", format: "pem" }));
  write("platform-credential", credential + "\n");
  write("actor-kid", kid + "\n");
  write("audit-key-id", auditKeyId + "\n");
  write(
    "serve-config.json",
    JSON.stringify({
      integrations: [
        {
          id: "demo-integration",
          credentialSha256: createHash("sha256").update(credential).digest("hex"),
          tenantIds: ["demo-tenant"],
          tools: ["demo_read", "demo_write"],
          issuers: ["demo-issuer"],
        },
      ],
      issuers: [{ issuer: "demo-issuer", audience: "mortise-demo", jwksFile: "actor-jwks.json" }],
      allowedHosts: ["127.0.0.1:18080", "127.0.0.1:8000"],
      allowedOrigins: ["http://127.0.0.1:18080"],
      approvalBaseUrl: "http://127.0.0.1:18080/approve",
    }),
  );
  write(
    "worker-config.json",
    JSON.stringify({
      authorities: [{ name: "synthetic-local-tsa", url: "http://tsa:8080/timestamp" }],
      deliveryIntervalMs: 1000,
      anchorIntervalMs: 1000,
      demoEnabled: true,
    }),
  );
  for (const [name, sub, role] of [
    ["requester", "synthetic-requester", "requester"],
    ["reviewer", "synthetic-reviewer", "reviewer"],
  ]) {
    write(
      `${name}-claims.json`,
      JSON.stringify({
        iss: "demo-issuer",
        aud: "mortise-demo",
        sub,
        client_id: "demo-integration",
        "urn:mortise:tenant": "demo-tenant",
        "urn:mortise:role": role,
      }),
    );
  }
  mkdirSync(join(directory, "tsa-public"), { mode: 0o700 });
  env("compose.env", { COMPOSE_PROJECT_NAME: project, DEMO_RUN_DIR: directory });
  env("bootstrap.env", {
    ADMIN_DATABASE_URL: databaseUrl("postgres", dbSuperPassword),
    OWNER_DATABASE_URL: databaseUrl("mortise_owner", ownerPassword),
    OWNER_DB_PASSWORD: ownerPassword,
    APP_DB_PASSWORD: appPassword,
    WORKER_DB_PASSWORD: workerPassword,
  });
  env("serve.env", {
    SERVER_CONFIG_FILE: "/run/demo/serve-config.json",
    SERVER_HOST: "0.0.0.0",
    SERVER_PORT: "8000",
    SERVER_DEMO_ENABLED: "true",
    DATABASE_URL: databaseUrl("mortise_app", appPassword),
    AUDIT_SIGNING_KEY_FILE: "/run/demo/audit-private.pem",
    AUDIT_SIGNING_KEY_ID: auditKeyId,
  });
  env("worker.env", {
    WORKER_CONFIG_FILE: "/run/demo/worker-config.json",
    WORKER_DATABASE_URL: databaseUrl("mortise_worker", workerPassword),
    WORKER_HEALTH_FILE: "/run/health/worker.json",
    AUDIT_SIGNING_KEY_FILE: "/run/demo/audit-private.pem",
    AUDIT_SIGNING_KEY_ID: auditKeyId,
  });
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url))
  process.stdout.write(`Demo files: ${setupDemo()}\n`);
