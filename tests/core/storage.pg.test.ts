import { afterAll, beforeAll, expect, test } from "vitest";
import { installForTest, Pool, type PoolClient } from "../../packages/core/test/postgres.js";

let installed: Awaited<ReturnType<typeof installForTest>>;
let clients: Record<"mortise_app" | "mortise_worker" | "mortise_owner", PoolClient>;
const id = "019a0000-0000-7000-8000-000000000001";
const when = "2026-01-01T00:00:00Z";
const inserts: Record<string, string> = {
  approvals: `INSERT INTO mortise.approvals (tenant_id,id,system,tool,args,args_hash,initiator_id,status,created_at,expires_at)
    VALUES ($1,'${id}','test','write','{}',repeat('a',64),'caller','pending','${when}','${when}')`,
  idempotency_records: `INSERT INTO mortise.idempotency_records (tenant_id,caller_id,key,tool,request_hash,created_at)
    VALUES ($1,'caller','key','write','hash','${when}')`,
  outbox: `INSERT INTO mortise.outbox (tenant_id,id,system,operation,payload,idempotency_key,status,next_at,created_at)
    VALUES ($1,'${id}','test','write','{}','key','pending','${when}','${when}')`,
  outbox_attempts: `INSERT INTO mortise.outbox_attempts (tenant_id,outbox_id,attempt,phase,request,request_hash,created_at)
    VALUES ($1,'${id}',1,'sent','{}','hash','${when}')`,
  audit_records:
    "INSERT INTO mortise.audit_records VALUES ($1,1,'genesis','hash','test-key','signature','{}')",
  audit_heads: "INSERT INTO mortise.audit_heads VALUES ($1,1,'hash')",
  audit_anchors: `INSERT INTO mortise.audit_anchors VALUES ($1,1,'hash','test-authority',decode('00','hex'),'${when}','${when}')`,
};
const qi = (s: string) => '"' + s.replaceAll('"', '""') + '"';
const tenant = (pool: PoolClient, value: string) =>
  pool.query("SELECT set_config('app.tenant_id', $1, false)", [value]);
const denied = (pool: PoolClient, sql: string, values?: unknown[]) =>
  expect(pool.query(sql, values)).rejects.toMatchObject({ code: "42501" });
const readCount = async (pool: PoolClient, table: string) =>
  (await pool.query(`SELECT * FROM mortise.${qi(table)}`)).rowCount;

beforeAll(async () => {
  installed = await installForTest();
  clients = {
    mortise_app: await installed.pools.mortise_app.connect(),
    mortise_worker: await installed.pools.mortise_worker.connect(),
    mortise_owner: await installed.pools.mortise_owner.connect(),
  };
  for (const t of ["A", "B"]) {
    await tenant(clients.mortise_owner, t);
    for (const sql of Object.values(inserts)) await clients.mortise_owner.query(sql, [t]);
  }
});
afterAll(async () => {
  for (const client of Object.values(clients ?? {})) client.release();
  await installed?.cleanup();
});

test("01 验收 11: 运行角色跨租户读写被拒、提不了权，逐表检查行级安全和键", async () => {
  const { mortise_app: app, mortise_worker: worker, mortise_owner: owner } = clients;
  const tables = (
    await owner.query(`SELECT c.oid, c.relname, c.relrowsecurity, c.relforcerowsecurity,
    pg_get_userbyid(c.relowner) AS owner FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='mortise' AND c.relkind IN ('r','p') ORDER BY c.relname`)
  ).rows;
  expect(tables.length).toBeGreaterThanOrEqual(8);
  for (const table of tables) {
    expect(table.owner).toBe("mortise_owner");
    if (table.relname === "schema_migrations") {
      for (const pool of [app, worker]) {
        await denied(pool, "SELECT * FROM mortise.schema_migrations");
        for (const permission of [
          "SELECT",
          "INSERT",
          "UPDATE",
          "DELETE",
          "TRUNCATE",
          "REFERENCES",
          "TRIGGER",
          "MAINTAIN",
        ]) {
          expect(
            (
              await pool.query(
                "SELECT has_table_privilege(current_user, 'mortise.schema_migrations', $1) AS allowed",
                [permission],
              )
            ).rows[0].allowed,
          ).toBe(false);
        }
        // 对照 spec 评审 M61：列级授权不显示在 has_table_privilege 里，要另查
        for (const permission of ["SELECT", "INSERT", "UPDATE", "REFERENCES"])
          expect(
            (
              await pool.query(
                "SELECT has_any_column_privilege(current_user, 'mortise.schema_migrations', $1) AS allowed",
                [permission],
              )
            ).rows[0].allowed,
          ).toBe(false);
      }
      continue;
    }
    expect(table.relrowsecurity).toBe(true);
    expect(table.relforcerowsecurity).toBe(true);
    const columns = (
      await owner.query(
        "SELECT attname, attnum, attnotnull FROM pg_attribute WHERE attrelid=$1 AND attnum>0 AND NOT attisdropped",
        [table.oid],
      )
    ).rows;
    const tenantColumn = columns.find((column) => column.attname === "tenant_id");
    expect(tenantColumn?.attnotnull).toBe(true);
    const policies = await owner.query("SELECT * FROM pg_policy WHERE polrelid=$1", [table.oid]);
    expect(policies.rowCount).toBeGreaterThan(0);
    const keys = (
      await owner.query(
        "SELECT contype, conkey, confkey, confrelid FROM pg_constraint WHERE conrelid=$1 AND contype IN ('p','u','f')",
        [table.oid],
      )
    ).rows;
    expect(keys.some((key) => key.contype === "p")).toBe(true);
    for (const key of keys) {
      expect(key.conkey).toContain(tenantColumn.attnum);
      if (key.contype === "f") {
        const target = (
          await owner.query(
            "SELECT attnum FROM pg_attribute WHERE attrelid=$1 AND attname='tenant_id'",
            [key.confrelid],
          )
        ).rows[0];
        expect(key.confkey).toContain(target.attnum);
        expect(key.conkey.length).toBe(2);
        expect(key.confkey.length).toBe(2);
      }
    }
    const uniqueIndexes = (
      await owner.query(
        "SELECT indkey::smallint[] AS keys FROM pg_index WHERE indrelid=$1 AND indisunique",
        [table.oid],
      )
    ).rows;
    for (const index of uniqueIndexes) expect(index.keys).toContain(tenantColumn.attnum);
  }
  expect(
    (
      await owner.query(
        `SELECT nspowner::regrole::text AS owner FROM pg_namespace WHERE nspname='mortise'`,
      )
    ).rows,
  ).toEqual([{ owner: "mortise_owner" }]);
  expect(
    (
      await owner.query(`SELECT pg_get_userbyid(relowner) AS owner FROM pg_class
    WHERE relnamespace='mortise'::regnamespace AND relkind IN ('r','p','S')
    UNION ALL SELECT pg_get_userbyid(proowner) FROM pg_proc WHERE pronamespace='mortise'::regnamespace`)
    ).rows.every((row) => row.owner === "mortise_owner"),
  ).toBe(true);
  // 安全评审 S5：spec §接口 写明三个角色都不是超级用户、没有 BYPASSRLS，属主角色也一样
  expect(
    (
      await owner.query(
        "SELECT rolname, rolsuper, rolbypassrls, rolcreatedb, rolcreaterole, rolreplication FROM pg_roles WHERE rolname='mortise_owner'",
      )
    ).rows,
  ).toEqual([
    {
      rolname: "mortise_owner",
      rolsuper: false,
      rolbypassrls: false,
      rolcreatedb: false,
      rolcreaterole: false,
      rolreplication: false,
    },
  ]);
  const superuser = (
    await owner.query("SELECT rolname FROM pg_roles WHERE rolsuper ORDER BY rolname LIMIT 1")
  ).rows[0].rolname;
  for (const [role, pool, other] of [
    ["mortise_app", app, "mortise_worker"],
    ["mortise_worker", worker, "mortise_app"],
  ] as const) {
    const flags = (
      await pool.query(
        "SELECT rolcanlogin, rolsuper, rolbypassrls, rolcreatedb, rolcreaterole, rolreplication FROM pg_roles WHERE rolname=$1",
        [role],
      )
    ).rows[0];
    expect(flags).toEqual({
      rolcanlogin: true,
      rolsuper: false,
      rolbypassrls: false,
      rolcreatedb: false,
      rolcreaterole: false,
      rolreplication: false,
    });
    expect(
      (await pool.query("SELECT * FROM pg_auth_members WHERE member=$1::regrole", [role])).rowCount,
    ).toBe(0);
    expect(
      (
        await pool.query(
          "SELECT has_database_privilege(current_user,current_database(),'TEMP') AS temp, has_schema_privilege(current_user,'mortise','CREATE') AS create, has_schema_privilege(current_user,'mortise','USAGE') AS usage",
        )
      ).rows[0],
    ).toEqual({ temp: false, create: false, usage: true });
    for (const target of ["mortise_owner", other, superuser])
      await denied(pool, `SET ROLE ${qi(target)}`);
    await denied(pool, "CREATE TEMP TABLE shadow(id int)");
    await denied(pool, "CREATE TABLE mortise.forbidden(id int)");
  }
});

test("01 验收 11: 应用角色未设或设错租户的逐表读插改删结果符合权限", async () => {
  const app = clients.mortise_app;
  for (const setting of ["", "other"]) {
    await tenant(app, setting);
    for (const [table, sql] of Object.entries(inserts)) {
      expect(await readCount(app, table)).toBe(0);
      await denied(app, sql, ["C"]);
      // 对照 spec 评审 M53：策略里的 nullif 让空设置不等于任何租户，包括空串租户
      if (setting === "") await denied(app, sql, [""]);
      await denied(app, `DELETE FROM mortise.${qi(table)}`);
      if (["approvals", "idempotency_records", "outbox", "audit_heads"].includes(table)) {
        expect(
          (await app.query(`UPDATE mortise.${qi(table)} SET tenant_id=tenant_id`)).rowCount,
        ).toBe(0);
        // 安全复审：常量赋值不读旧列，只受 UPDATE 策略的 USING 管；别的租户的行不能被拉进来
        expect(
          (await app.query(`UPDATE mortise.${qi(table)} SET tenant_id='moved'`)).rowCount,
          table,
        ).toBe(0);
      } else await denied(app, `UPDATE mortise.${qi(table)} SET tenant_id=tenant_id`);
    }
  }
  await tenant(app, "A");
  for (const [table, sql] of Object.entries(inserts)) {
    expect(await readCount(app, table)).toBe(1);
    await denied(app, sql, ["C"]);
  }
  // 安全评审 S2：不读旧列值的 UPDATE 只经过 UPDATE 策略，不经过 SELECT 策略；设了租户 A 也不能把自己的行改到别的租户
  for (const table of ["approvals", "idempotency_records", "outbox", "audit_heads"])
    await denied(app, `UPDATE mortise.${qi(table)} SET tenant_id='B'`);
  await tenant(app, "B");
  for (const table of ["approvals", "idempotency_records", "outbox", "audit_heads"])
    expect(await readCount(app, table)).toBe(1);
});

test("01 验收 12: mortise_worker 只在三张表上跨租户，审计表改删和 TRUNCATE 被拒", async () => {
  const { mortise_app: app, mortise_worker: worker, mortise_owner: owner } = clients;
  await tenant(worker, "");
  for (const table of ["approvals", "idempotency_records"]) {
    for (const sql of [
      `SELECT * FROM mortise.${table}`,
      `UPDATE mortise.${table} SET tenant_id=tenant_id`,
      `DELETE FROM mortise.${table}`,
    ])
      await denied(worker, sql);
    await denied(worker, inserts[table], ["C"]);
  }
  for (const table of ["outbox_attempts", "audit_records"]) {
    expect(await readCount(worker, table)).toBe(0);
    await denied(worker, inserts[table], ["C"]);
    await tenant(worker, "A");
    expect(await readCount(worker, table)).toBe(1);
    await denied(worker, inserts[table], ["C"]);
    await tenant(worker, "");
  }
  for (const table of ["outbox", "audit_heads", "audit_anchors"])
    expect(await readCount(worker, table)).toBe(2);
  expect(
    (
      await worker.query(
        "UPDATE mortise.outbox SET status='delivered', attempts=attempts+1, next_at=$1, lease_token=uuidv7(), lease_until=$1",
        [when],
      )
    ).rowCount,
  ).toBe(2);
  await denied(worker, "UPDATE mortise.outbox SET tenant_id='C'");
  await denied(worker, inserts.outbox, ["C"]);
  await denied(worker, "DELETE FROM mortise.outbox");
  for (const column of ["id", "system", "operation", "payload", "idempotency_key", "created_at"])
    await denied(worker, `UPDATE mortise.outbox SET ${column}=${column}`);
  await denied(worker, inserts.audit_heads, ["C"]);
  expect((await worker.query("UPDATE mortise.audit_heads SET seq=2,hash='new'")).rowCount).toBe(0);
  await tenant(worker, "C");
  expect((await worker.query(inserts.audit_heads, ["C"])).rowCount).toBe(1);
  await tenant(worker, "A");
  expect(
    (await worker.query("UPDATE mortise.audit_heads SET seq=2,hash='new' WHERE tenant_id='A'"))
      .rowCount,
  ).toBe(1);
  expect(
    (await worker.query("UPDATE mortise.audit_heads SET seq=2,hash='new' WHERE tenant_id='B'"))
      .rowCount,
  ).toBe(0);
  await denied(worker, "UPDATE mortise.audit_heads SET tenant_id='C'");
  await denied(worker, "DELETE FROM mortise.audit_heads");
  await denied(worker, inserts.audit_heads, ["D"]);
  await worker.query("BEGIN");
  expect(
    (await worker.query("SELECT seq,hash FROM mortise.audit_heads WHERE tenant_id='A' FOR UPDATE"))
      .rowCount,
  ).toBe(1);
  await worker.query("ROLLBACK");

  // Worker inserts on the two append-only tenant tables, with both attempt phases.
  await worker.query(
    `INSERT INTO mortise.outbox_attempts (tenant_id,outbox_id,attempt,phase,outcome,created_at)
    VALUES ('A',$1,1,'result','delivered',$2)`,
    [id, when],
  );
  await worker.query(
    "INSERT INTO mortise.audit_records VALUES ('A',2,'hash','hash2','key','sig','{}')",
  );
  await tenant(worker, "");
  await worker.query(
    `INSERT INTO mortise.audit_anchors VALUES ('A',2,'hash2','test-authority',decode('00','hex'),$1,$1)`,
    [when],
  );
  for (const table of ["audit_records", "outbox_attempts", "audit_anchors"])
    for (const pool of [app, worker]) {
      await denied(pool, `UPDATE mortise.${table} SET tenant_id=tenant_id`);
      await denied(pool, `DELETE FROM mortise.${table}`);
    }
  const tables = (await owner.query("SELECT tablename FROM pg_tables WHERE schemaname='mortise'"))
    .rows;
  for (const { tablename } of tables)
    for (const pool of [app, worker]) await denied(pool, `TRUNCATE mortise.${qi(tablename)}`);
});

test("01 验收 11: 运行权限逐列严格匹配存储表，跨租户外键被拒", async () => {
  const { mortise_app: app, mortise_worker: worker, mortise_owner: owner } = clients;
  const appGrants: Record<string, string[]> = {
    approvals: ["SELECT", "INSERT", "UPDATE"],
    idempotency_records: ["SELECT", "INSERT", "UPDATE"],
    outbox: ["SELECT", "INSERT", "UPDATE"],
    outbox_attempts: ["SELECT", "INSERT"],
    audit_records: ["SELECT", "INSERT"],
    audit_heads: ["SELECT", "INSERT", "UPDATE"],
    audit_anchors: ["SELECT"],
  };
  const workerGrants: Record<string, string[]> = {
    approvals: [],
    idempotency_records: [],
    outbox: ["SELECT"],
    outbox_attempts: ["SELECT", "INSERT"],
    audit_records: ["SELECT", "INSERT"],
    audit_heads: ["SELECT", "INSERT"],
    audit_anchors: ["SELECT", "INSERT"],
  };
  for (const [pool, grants, isWorker] of [
    [app, appGrants, false],
    [worker, workerGrants, true],
  ] as const) {
    for (const [table, permissions] of Object.entries(grants)) {
      for (const permission of [
        "SELECT",
        "INSERT",
        "UPDATE",
        "DELETE",
        "TRUNCATE",
        "REFERENCES",
        "TRIGGER",
        "MAINTAIN",
      ])
        expect(
          (
            await pool.query("SELECT has_table_privilege(current_user,$1,$2) AS allowed", [
              `mortise.${table}`,
              permission,
            ])
          ).rows[0].allowed,
          `${isWorker ? "worker" : "app"} ${table} ${permission}`,
        ).toBe(permissions.includes(permission));
      const columns = (
        await owner.query(
          "SELECT column_name FROM information_schema.columns WHERE table_schema='mortise' AND table_name=$1",
          [table],
        )
      ).rows;
      for (const { column_name } of columns) {
        const columnUpdate =
          isWorker &&
          ((table === "outbox" &&
            ["status", "attempts", "next_at", "lease_token", "lease_until"].includes(
              column_name,
            )) ||
            (table === "audit_heads" && ["seq", "hash"].includes(column_name)));
        // feishu-approval 0003: the worker reads four columns of an approval, nothing else.
        const columnSelect =
          isWorker &&
          table === "approvals" &&
          ["tenant_id", "id", "status", "expires_at"].includes(column_name);
        for (const privilege of ["SELECT", "INSERT", "UPDATE", "REFERENCES"])
          expect(
            (
              await pool.query("SELECT has_column_privilege(current_user,$1,$2,$3) AS allowed", [
                `mortise.${table}`,
                column_name,
                privilege,
              ])
            ).rows[0].allowed,
          ).toBe(
            permissions.includes(privilege) ||
              (privilege === "UPDATE" && columnUpdate) ||
              (privilege === "SELECT" && columnSelect),
          );
      }
    }
  }
  await tenant(app, "C");
  // The same id exists in A/B; a single-column FK would incorrectly accept it.
  await expect(app.query(inserts.outbox_attempts, ["C"])).rejects.toMatchObject({ code: "23503" });
  await expect(
    worker.query(
      `INSERT INTO mortise.audit_anchors VALUES ('D',1,'h','test',decode('00','hex'),$1,$1)`,
      [when],
    ),
  ).rejects.toMatchObject({ code: "23503" });
});

test("01 验收 11: 从没设过租户的新连接读不到、写不进", async () => {
  // 突变评审 M2：策略里的 current_setting 要带 missing_ok；新会话里这个设置还不存在
  const fresh = new Pool(installed.configs.mortise_app);
  try {
    for (const [table, sql] of Object.entries(inserts)) {
      expect((await fresh.query(`SELECT * FROM mortise.${qi(table)}`)).rowCount, table).toBe(0);
      await expect(fresh.query(sql, ["A"])).rejects.toMatchObject({ code: "42501" });
    }
  } finally {
    await fresh.end();
  }
});
