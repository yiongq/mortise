/** Verify the authenticated login role, not a caller supplied connection label. */
export async function assertDatabaseRole(
  pool: { query: (sql: string) => Promise<{ rows: Record<string, unknown>[] }> },
  expected: "mortise_app" | "mortise_worker",
): Promise<void> {
  const { rows } = await pool.query(
    `SELECT current_user AS active_role, session_user AS login_role,
            r.rolsuper AS superuser, r.rolbypassrls AS bypass_rls
       FROM pg_catalog.pg_roles r WHERE r.rolname = current_user`,
  );
  const role = rows[0];
  if (
    rows.length !== 1 ||
    role?.active_role !== expected ||
    role.login_role !== expected ||
    role.superuser !== false ||
    role.bypass_rls !== false
  ) {
    throw new Error("database role rejected");
  }
}

/** 启动检查查出的每一项都必须是 false。 */
/** Read-only startup check: the web server never installs or repairs its own schema. */
export async function assertWebSessionStorage(pool: {
  query: (sql: string) => Promise<{ rows: Record<string, unknown>[] }>;
}): Promise<void> {
  try {
    await assertDatabaseRole(pool, "mortise_app");
    const { rows } = await pool.query(`SELECT
      c.relrowsecurity AS rls, c.relforcerowsecurity AS force_rls,
      pg_get_userbyid(c.relowner) AS owner,
      has_table_privilege(current_user, c.oid, 'SELECT') AS can_select,
      has_table_privilege(current_user, c.oid, 'INSERT') AS can_insert,
      has_column_privilege(current_user, c.oid, 'revoked_at', 'UPDATE') AS can_revoke,
      has_table_privilege(current_user, c.oid, 'UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') AS excess,
      has_schema_privilege(current_user, 'mortise', 'CREATE') AS can_ddl,
      has_schema_privilege(current_user, 'mortise', 'USAGE') AS can_use_schema,
      has_table_privilege('mortise_worker', c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') AS worker_access,
      EXISTS (SELECT 1 FROM pg_catalog.pg_attribute a WHERE a.attrelid=c.oid
        AND a.attnum>0 AND NOT a.attisdropped AND a.attname <> 'revoked_at'
        AND has_column_privilege(current_user, c.oid, a.attname, 'UPDATE')) AS identity_update,
      EXISTS (SELECT 1 FROM pg_catalog.pg_attribute a WHERE a.attrelid=c.oid
        AND a.attnum>0 AND NOT a.attisdropped
        AND has_column_privilege('mortise_worker', c.oid, a.attname, 'SELECT,INSERT,UPDATE,REFERENCES')) AS worker_column_access
      FROM pg_catalog.pg_class c WHERE c.oid=to_regclass('mortise.web_sessions') AND c.relkind='r'`);
    const row = rows[0];
    if (
      rows.length !== 1 ||
      row.owner !== "mortise_owner" ||
      ["rls", "force_rls", "can_select", "can_insert", "can_revoke", "can_use_schema"].some(
        (key) => row[key] !== true,
      ) ||
      ["excess", "can_ddl", "worker_access", "identity_update", "worker_column_access"].some(
        (key) => row[key] !== false,
      )
    )
      throw new Error();
    const policies =
      await pool.query(`SELECT policyname, permissive, roles::text[] AS roles, cmd, qual, with_check
      FROM pg_catalog.pg_policies WHERE schemaname='mortise' AND tablename='web_sessions'`);
    const tenant = "tenant_id = nullif(current_setting('app.tenant_id', true), '')";
    const expected = [
      ["web_sessions_app_select", "mortise_app", "SELECT", tenant, null],
      [
        "web_sessions_app_insert",
        "mortise_app",
        "INSERT",
        null,
        `${tenant} AND revoked_at IS NULL`,
      ],
      [
        "web_sessions_app_revoke",
        "mortise_app",
        "UPDATE",
        `${tenant} AND revoked_at IS NULL`,
        `${tenant} AND revoked_at IS NOT NULL`,
      ],
      ["web_sessions_owner_select", "mortise_owner", "SELECT", tenant, null],
      [
        "web_sessions_owner_revoke",
        "mortise_owner",
        "UPDATE",
        `${tenant} AND revoked_at IS NULL`,
        `${tenant} AND revoked_at IS NOT NULL`,
      ],
      [
        "web_sessions_owner_cleanup",
        "mortise_owner",
        "DELETE",
        `${tenant} AND expires_at <= clock_timestamp()`,
        null,
      ],
    ];
    // pg_get_expr adds parentheses and text casts to the migration expressions.
    const normalized = (value: unknown) =>
      typeof value === "string"
        ? value
            .toLowerCase()
            .replaceAll("::text", "")
            .replace(/[\s()]/g, "")
        : value;
    if (
      policies.rows.length !== expected.length ||
      expected.some(([name, role, cmd, qual, check]) => {
        const p = policies.rows.find((policy) => policy.policyname === name);
        return (
          !p ||
          p.permissive !== "PERMISSIVE" ||
          JSON.stringify(p.roles) !== JSON.stringify([role]) ||
          p.cmd !== cmd ||
          normalized(p.qual) !== normalized(qual) ||
          normalized(p.with_check) !== normalized(check)
        );
      })
    )
      throw new Error();
  } catch {
    throw new Error("web session storage rejected");
  }
}
