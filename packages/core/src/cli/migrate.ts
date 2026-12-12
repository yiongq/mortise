import { fileURLToPath } from "node:url";
import { Pool } from "pg";
import { MigrationError, migrate } from "../migrate.js";

const connectionString = process.env.MIGRATION_DATABASE_URL;
if (!connectionString) {
  console.error(
    "Set MIGRATION_DATABASE_URL to a mortise_owner connection before running db:migrate.",
  );
  process.exitCode = 1;
} else {
  const pool = new Pool({ connectionString });
  // Same as packages/server/src/db-pool.ts (core cannot import the server): a connection lost
  // mid-migration fails that statement, printed below, instead of ending the process with the
  // driver's message and stack.
  pool.on("error", () => {});
  pool.on("connect", (client) => client.on("error", () => {}));
  try {
    const applied = await migrate(
      pool,
      fileURLToPath(new URL("../../migrations/", import.meta.url)),
    );
    console.log(applied.length ? applied.join("\n") : "No pending migrations.");
  } catch (error) {
    // 运行器自己的报错带文件名和原因，执行出错再带上 SQLSTATE 和 Postgres 的报错文本，都不含连接信息；
    // 连库、拿锁这类驱动报错可能带主机名和用户名，只打印固定的一句。
    if (error instanceof MigrationError) {
      const cause = error.cause as { code?: unknown; message?: unknown } | undefined;
      console.error(
        typeof cause?.code === "string"
          ? `${error.message} (SQLSTATE ${cause.code}: ${String(cause.message)})`
          : error.message,
      );
    } else
      console.error(
        "Migration failed before running any file. Check MIGRATION_DATABASE_URL points at the database as mortise_owner.",
      );
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}
