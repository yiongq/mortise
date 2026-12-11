import { createWriteStream } from "node:fs";
import { once } from "node:events";
import { chmod, unlink } from "node:fs/promises";
import { resolve } from "node:path";
import { finished } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { exportAudit } from "@mortise/core";
import type { Pool } from "pg";
import { assertDatabaseRole } from "../database-role.js";
import { createDatabasePool } from "../db-pool.js";
import { assertIdentifier, TENANT_BYTES } from "../identity.js";
import { logEvent } from "../safe-log.js";

function parseArgs(args: string[]): { tenant: string; output: string } {
  if (args[0] === "--") args = args.slice(1);
  const values: Record<string, string> = {};
  for (let i = 0; i < args.length; i += 2) {
    const key = args[i];
    const value = args[i + 1];
    if (
      !["--tenant", "--output"].includes(key) ||
      !value ||
      value.startsWith("--") ||
      Object.hasOwn(values, key)
    )
      throw new Error();
    values[key] = value;
  }
  assertIdentifier(values["--tenant"], TENANT_BYTES);
  if (!values["--output"]) throw new Error();
  return {
    tenant: values["--tenant"]!,
    output: resolve(process.env.INIT_CWD || process.cwd(), values["--output"]!),
  };
}

export async function runAuditExport(
  args: string[],
  env: NodeJS.ProcessEnv = process.env,
  // A lost connection fails the export, which prints its one fixed line below.
  createPool: (url: string) => Pool = (url) =>
    createDatabasePool({ connectionString: url, max: 1, connectionTimeoutMillis: 5000 }, () => {}),
  writeAudit: typeof exportAudit = exportAudit,
): Promise<void> {
  let pool: Pool | undefined;
  let output: string | undefined;
  let created = false;
  try {
    const opts = parseArgs(args);
    output = opts.output;
    if (!env.DATABASE_URL) throw new Error();
    pool = createPool(env.DATABASE_URL);
    await assertDatabaseRole(pool, "mortise_app");
    const stream = createWriteStream(output, { flags: "wx", mode: 0o600 });
    const done = finished(stream);
    void done.catch(() => {});
    try {
      await once(stream, "open");
      created = true;
      await chmod(output, 0o600);
      try {
        await writeAudit(pool, opts.tenant, stream);
        stream.end();
        await done;
      } catch (error) {
        stream.destroy(new Error("audit export stream stopped"));
        await done.catch(() => {});
        throw error;
      }
    } catch (error) {
      stream.destroy();
      await done.catch(() => {});
      throw error;
    }
    console.log("完成；审计导出已写入指定文件。");
  } catch {
    if (created && output) await unlink(output).catch(() => {});
    logEvent("export_failed");
    process.exitCode = 1;
  } finally {
    await pool?.end().catch(() => {});
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  await runAuditExport(process.argv.slice(2));
