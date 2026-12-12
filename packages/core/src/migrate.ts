import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Pool } from "pg";
import { LEGACY_ROLES, LEGACY_SCHEMA } from "./legacy-names.js";
import { lexSql } from "./sql-lexer.js";

/** 迁移运行器自己判出的错误：报错带文件名和原因，不含连接信息，命令行可以原样打印。 */
export class MigrationError extends Error {}

// Stable session lock shared by every runner, independent of migration directory.
export const MIGRATION_LOCK = "72819462318001";
const transactionWords = new Set([
  "begin",
  "start",
  "commit",
  "end",
  "rollback",
  "abort",
  "savepoint",
  "release",
  "prepare",
]);

export async function migrate(
  pool: Pool,
  directory: string,
  options: { lockTimeoutMs?: number } = {},
): Promise<string[]> {
  const lockTimeoutMs = options.lockTimeoutMs ?? 5000;
  if (!Number.isSafeInteger(lockTimeoutMs) || lockTimeoutMs < 1)
    throw new MigrationError("lockTimeoutMs must be a positive safe integer");
  const client = await pool.connect();
  let locked = false;
  let destroy = false;
  try {
    await client.query("SELECT pg_advisory_lock($1::bigint)", [MIGRATION_LOCK]);
    locked = true;
    // 改名前的库和角色在查当前角色之前就拦下，什么都不建（drop-biz-prefix「接口」第 4 节）。
    const legacy = await client.query(
      `SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_namespace WHERE nspname = $1)
          OR EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = ANY($2)) AS found`,
      [LEGACY_SCHEMA, LEGACY_ROLES],
    );
    if (legacy.rows[0].found)
      throw new MigrationError(
        "Pre-rename database or roles found: drop the old schema and roles as the runbook says, then rebuild",
      );
    if ((await client.query("SELECT current_user AS role")).rows[0].role !== "mortise_owner")
      throw new MigrationError("Migrations require current_user mortise_owner");
    if (
      (await client.query("SHOW standard_conforming_strings")).rows[0]
        .standard_conforming_strings !== "on"
    )
      throw new MigrationError("Migrations require standard_conforming_strings=on");
    const names = (await readdir(directory, { withFileTypes: true }))
      .filter((entry) => entry.isFile() && /^\d{4}_.+\.sql$/.test(entry.name))
      .map((entry) => entry.name)
      .sort();
    const files = await Promise.all(
      names.map(async (name) => {
        const bytes = await readFile(join(directory, name));
        return {
          name,
          sql: bytes.toString("utf8"),
          sha256: createHash("sha256").update(bytes).digest("hex"),
        };
      }),
    );
    const exists = (
      await client.query("SELECT to_regclass('mortise.schema_migrations') AS table_name")
    ).rows[0].table_name;
    const applied: { name: string; sha256: string }[] = exists
      ? (await client.query("SELECT name, sha256 FROM mortise.schema_migrations ORDER BY name"))
          .rows
      : [];
    const byName = new Map(files.map((file) => [file.name, file]));
    for (const old of applied) {
      if (!byName.has(old.name))
        throw new MigrationError(`${old.name}: applied migration was deleted`);
      if (byName.get(old.name)!.sha256 !== old.sha256)
        throw new MigrationError(`${old.name}: applied migration checksum changed`);
    }
    const appliedNames = new Set(applied.map((file) => file.name));
    const pending = files.filter((file) => !appliedNames.has(file.name));
    const last = applied
      .map((file) => file.name)
      .sort()
      .at(-1);
    // Validate the whole batch before any DDL, including the bookkeeping table.
    for (const file of pending) {
      try {
        if (last && file.name < last) throw new Error("migration precedes the last applied file");
        for (const statement of lexSql(file.sql)) {
          if (transactionWords.has(statement.words[0]) || statement.words.includes("concurrently"))
            throw new Error("transaction control and CONCURRENTLY are forbidden");
        }
      } catch (error) {
        throw new MigrationError(`${file.name}: ${(error as Error).message}`, { cause: error });
      }
    }
    await client.query(`CREATE TABLE IF NOT EXISTS mortise.schema_migrations (
      name text PRIMARY KEY, sha256 text NOT NULL, executed_at timestamptz NOT NULL
    )`);
    for (const file of pending) {
      try {
        await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
        await client.query(`SET LOCAL lock_timeout = '${lockTimeoutMs}ms'`);
        // 词法器按 UTF-8、standard_conforming_strings=on 读；前一份迁移可能在会话级改掉这两项，所以每份文件都重设。
        // Postgres 先按当时的设置扫完整份文件再执行，文件里自己改这些设置管不到它本身。
        await client.query("SET LOCAL standard_conforming_strings = on");
        await client.query("SET LOCAL client_encoding = 'UTF8'");
        await client.query(file.sql);
        await client.query(
          "INSERT INTO mortise.schema_migrations (name, sha256, executed_at) VALUES ($1, $2, clock_timestamp())",
          [file.name, file.sha256],
        );
        await client.query("COMMIT");
      } catch (error) {
        try {
          await client.query("ROLLBACK");
        } catch {
          destroy = true;
        }
        throw new MigrationError(`${file.name}: migration failed`, { cause: error });
      }
    }
    return pending.map((file) => file.name);
  } finally {
    try {
      if (locked) await client.query("SELECT pg_advisory_unlock($1::bigint)", [MIGRATION_LOCK]);
    } catch {
      destroy = true;
    }
    try {
      await client.query("RESET ALL");
    } catch {
      destroy = true;
    }
    client.release(destroy);
  }
}
