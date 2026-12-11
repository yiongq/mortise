import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { Pool } from "pg";
import { migrate } from "../../core/src/migrate.ts";

const hex = (value) => typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
if (
  !process.env.ADMIN_DATABASE_URL ||
  !process.env.OWNER_DATABASE_URL ||
  !hex(process.env.OWNER_DB_PASSWORD) ||
  !hex(process.env.APP_DB_PASSWORD) ||
  !hex(process.env.WORKER_DB_PASSWORD)
)
  throw new Error("demo bootstrap configuration rejected");

const admin = new Pool({ connectionString: process.env.ADMIN_DATABASE_URL, max: 1 });
const owner = new Pool({ connectionString: process.env.OWNER_DATABASE_URL, max: 1 });
try {
  const db = new URL(process.env.ADMIN_DATABASE_URL);
  if (db.hostname !== "db" || db.pathname !== "/mortise_demo")
    throw new Error("demo database required");
  const existing = await admin.query("SELECT 1 FROM pg_roles WHERE rolname = 'mortise_owner'");
  if (existing.rowCount) throw new Error("demo roles already installed");
  await admin.query(
    await readFile(new URL("../../core/sql/bootstrap-roles.sql", import.meta.url), "utf8"),
  );
  for (const [role, password] of [
    ["mortise_owner", process.env.OWNER_DB_PASSWORD],
    ["mortise_app", process.env.APP_DB_PASSWORD],
    ["mortise_worker", process.env.WORKER_DB_PASSWORD],
  ])
    await admin.query(`ALTER ROLE ${role} PASSWORD '${password}'`);
  await migrate(owner, fileURLToPath(new URL("../../core/migrations/", import.meta.url)));
  await admin.query(await readFile(new URL("install.sql", import.meta.url), "utf8"));
  process.stdout.write("Synthetic demo database installed.\n");
} catch {
  process.stderr.write("Synthetic demo database install failed.\n");
  process.exitCode = 1;
} finally {
  await Promise.allSettled([admin.end(), owner.end()]);
}
