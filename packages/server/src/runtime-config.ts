import { createPrivateKey } from "node:crypto";
import { readFile, realpath, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import type { AuditSigner } from "@mortise/core";
import { readRegularFile } from "./config.js";
import { assertIdentifier, decodeJsonObject, identifier, object, strictKeys } from "./identity.js";

export interface WorkerRuntimeConfig {
  authorities: { name: string; url: string }[];
  deliveryIntervalMs: number;
  anchorIntervalMs: number;
  demoEnabled: boolean;
}

export interface ServeRuntimeConfig {
  configFile: string;
  host: "127.0.0.1" | "0.0.0.0";
  port: number;
  demoEnabled: boolean;
  otlpEndpoint?: string;
}

export function parseServeRuntimeConfig(env: NodeJS.ProcessEnv): ServeRuntimeConfig {
  if (!env.SERVER_CONFIG_FILE || !env.DATABASE_URL || env.WORKER_DATABASE_URL)
    throw new Error("invalid serve configuration");
  const host = env.SERVER_HOST ?? "127.0.0.1";
  if (host !== "127.0.0.1" && host !== "0.0.0.0") throw new Error("invalid serve host");
  const portText = env.SERVER_PORT ?? "8000";
  if (!/^(?:0|[1-9][0-9]*)$/.test(portText)) throw new Error("invalid serve port");
  const port = Number(portText);
  if (!Number.isSafeInteger(port) || port > 65535) throw new Error("invalid serve port");
  if (env.SERVER_DEMO_ENABLED !== undefined && !["true", "false"].includes(env.SERVER_DEMO_ENABLED))
    throw new Error("invalid demo setting");
  let otlpEndpoint: string | undefined;
  if (env.OTLP_ENDPOINT !== undefined) {
    const url = new URL(env.OTLP_ENDPOINT);
    if (
      !["http:", "https:"].includes(url.protocol) ||
      !url.hostname ||
      url.username ||
      url.password ||
      url.hash
    )
      throw new Error("invalid telemetry endpoint");
    otlpEndpoint = env.OTLP_ENDPOINT;
  }
  return {
    configFile: resolve(env.INIT_CWD || process.cwd(), env.SERVER_CONFIG_FILE),
    host,
    port,
    demoEnabled: env.SERVER_DEMO_ENABLED === "true",
    ...(otlpEndpoint === undefined ? {} : { otlpEndpoint }),
  };
}

export function parseWorkerRuntimeConfig(raw: Uint8Array | string): WorkerRuntimeConfig {
  const value = decodeJsonObject(typeof raw === "string" ? Buffer.from(raw) : raw);
  strictKeys(value, ["authorities", "deliveryIntervalMs", "anchorIntervalMs", "demoEnabled"]);
  if (!Array.isArray(value.authorities) || value.authorities.length === 0) throw new Error();
  const authorities = value.authorities.map((entry): { name: string; url: string } => {
    if (!object(entry)) throw new Error();
    strictKeys(entry, ["name", "url"]);
    assertIdentifier(entry.name, 128);
    if (typeof entry.url !== "string") throw new Error();
    const url = new URL(entry.url);
    if (
      !["http:", "https:"].includes(url.protocol) ||
      !url.hostname ||
      url.username ||
      url.password ||
      url.hash ||
      url.toString() !== entry.url
    )
      throw new Error();
    return { name: entry.name, url: entry.url };
  });
  if (new Set(authorities.map((a) => a.name)).size !== authorities.length) throw new Error();
  const interval = (input: unknown): number => {
    if (input === undefined) return 1000;
    if (!Number.isSafeInteger(input) || (input as number) < 1) throw new Error();
    return input as number;
  };
  if (value.demoEnabled !== undefined && typeof value.demoEnabled !== "boolean") throw new Error();
  return {
    authorities,
    deliveryIntervalMs: interval(value.deliveryIntervalMs),
    anchorIntervalMs: interval(value.anchorIntervalMs),
    demoEnabled: value.demoEnabled === true,
  };
}

export async function loadWorkerRuntimeConfig(file: string): Promise<WorkerRuntimeConfig> {
  if (!file) throw new Error();
  return parseWorkerRuntimeConfig(await readFile(file));
}

export async function loadAuditSigner(env: NodeJS.ProcessEnv): Promise<AuditSigner> {
  const file = env.AUDIT_SIGNING_KEY_FILE;
  const keyId = env.AUDIT_SIGNING_KEY_ID;
  if (!file || !identifier(keyId)) throw new Error("audit signer configuration rejected");
  const privateKey = createPrivateKey(await readFile(file));
  if (privateKey.type !== "private" || privateKey.asymmetricKeyType !== "ed25519")
    throw new Error("audit signer configuration rejected");
  return { keyId, privateKey };
}

/**
 * The content of the systems file SYSTEMS_CONFIG_FILE names, or undefined when it is not set. A
 * relative path is resolved like SERVER_CONFIG_FILE. Throws "too_large" for a file past the cap
 * and "unreadable" for everything else (set but empty, missing, not a regular file); the file
 * system's own error text is dropped.
 */
export function readSystemsConfigFile(env: NodeJS.ProcessEnv): Uint8Array | undefined {
  const file = env.SYSTEMS_CONFIG_FILE;
  if (file === undefined) return undefined;
  let tooLarge = false;
  try {
    if (file !== "") return readRegularFile(resolve(env.INIT_CWD || process.cwd(), file));
  } catch (error) {
    tooLarge = error instanceof Error && error.message === "File too large.";
  }
  throw new Error(tooLarge ? "too_large" : "unreadable");
}

/** Health files must be outside a repository and may not be routed through a symlink. */
export async function resolveHealthFile(file: string): Promise<string> {
  if (!file || !isAbsolute(file)) throw new Error("invalid health path");
  const parent = await realpath(dirname(file));
  let current = parent;
  for (;;) {
    try {
      await stat(join(current, ".git"));
      throw new Error("health path in repository");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    const next = dirname(current);
    if (next === current) break;
    current = next;
  }
  return join(parent, basename(file));
}
