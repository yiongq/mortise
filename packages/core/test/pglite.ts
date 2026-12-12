// PGlite 0.5.16 发布的类型声明用到全局的 Emscripten 类型，却只把 @types/emscripten 写在它自己的开发依赖里；
// TS 7 的 types 默认是空，不会自动收 @types，所以这里显式引用（core 的 package.json 装了它）。
/// <reference types="emscripten" />
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { createPgConfig } from "@electric-sql/pglite/node-postgres";
import { Pool } from "pg";
import { migrate } from "../src/migrate.js";

export const migrationsDirectory = fileURLToPath(new URL("../migrations/", import.meta.url));
export const bootstrapSql = () =>
  readFile(new URL("../sql/bootstrap-roles.sql", import.meta.url), "utf8");

export async function createTestDatabase(source: string | Blob = migrationsDirectory) {
  const db = typeof source === "string" ? new PGlite() : new PGlite({ loadDataDir: source });
  const pool = new Pool({ ...createPgConfig(db), max: 1, connectionTimeoutMillis: 5000 });
  try {
    if (typeof source === "string") {
      await pool.query(await bootstrapSql());
      await pool.query("SET ROLE mortise_owner");
      await migrate(pool, source);
    }
    await pool.query("SET ROLE mortise_app");
    return {
      pool,
      snapshot: () => db.dumpDataDir("none"),
      async close() {
        await pool.end();
        await db.close();
      },
    };
  } catch (error) {
    await pool.end();
    await db.close();
    throw error;
  }
}
