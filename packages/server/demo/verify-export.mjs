import { spawnSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const directory = resolve(process.argv[2] ?? "");
const baseline = readFileSync(join(directory, "baseline"), "utf8").trim();
const keyId = readFileSync(join(directory, "audit-key-id"), "utf8").trim();
if (!/^[1-9][0-9]*:[a-f0-9]{64}$/.test(baseline) || !/^demo-audit-[a-f0-9]{8}$/.test(keyId))
  throw new Error("invalid synthetic verification files");
const coreDirectory = fileURLToPath(new URL("../../core/", import.meta.url));
const roots = readdirSync(join(directory, "tsa-public"))
  .filter((name) => /^(?:root|root-[a-f0-9]{16})\.pem$/.test(name))
  .map((name) => join(directory, "tsa-public", name));
if (roots.length === 0) throw new Error("synthetic TSA roots missing");
const result = spawnSync(
  process.execPath,
  [
    "--import",
    "tsx",
    "src/cli/audit-verify.ts",
    join(directory, "demo-audit.jsonl"),
    "--pubkey",
    `${keyId}=${join(directory, "audit-public.pem")}`,
    ...roots.flatMap((file) => ["--tsa-ca", file]),
    "--expect",
    baseline,
  ],
  { cwd: coreDirectory, encoding: "utf8" },
);
if (result.status !== 0) throw new Error("synthetic audit verification failed");
process.stdout.write(result.stdout);
