// drop-biz-prefix 验收 2：读出权限和策略的快照。名字都从库里读，不写死，改名前后同一份代码都能用。
type Query = {
  query: (sql: string, values?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>;
};

const sortRows = <T>(rows: T[]) =>
  rows
    .map((row) => JSON.stringify(row))
    .sort()
    .map((row) => JSON.parse(row) as T);

/** 只读 `pg_catalog`，不读按当前角色过滤的 `information_schema`；调用方要以超级用户连库。 */
export async function privilegeSnapshot(client: Query, o: { schemas: string[]; roles: string[] }) {
  const grantee = (oid: string) =>
    `CASE WHEN ${oid} = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(${oid}) END`;
  const schemas = await client.query(
    `SELECT n.nspname AS schema, pg_get_userbyid(n.nspowner) AS owner,
            ${grantee("a.grantee")} AS grantee, a.privilege_type AS privilege, a.is_grantable AS grantable,
            pg_get_userbyid(a.grantor) AS grantor
       FROM pg_namespace n LEFT JOIN LATERAL aclexplode(n.nspacl) a ON true
      WHERE n.nspname = ANY($1)`,
    [o.schemas],
  );
  const tables = await client.query(
    `SELECT n.nspname AS schema, c.relname AS name, c.relkind AS kind, pg_get_userbyid(c.relowner) AS owner,
            c.relrowsecurity AS rls, c.relforcerowsecurity AS force_rls
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = ANY($1) AND c.relkind IN ('r', 'p', 'v', 'm', 'S', 'f')`,
    [o.schemas],
  );
  const tableGrants = await client.query(
    `SELECT n.nspname AS schema, c.relname AS name, ${grantee("a.grantee")} AS grantee,
            a.privilege_type AS privilege, a.is_grantable AS grantable, pg_get_userbyid(a.grantor) AS grantor
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace, LATERAL aclexplode(c.relacl) a
      WHERE n.nspname = ANY($1)`,
    [o.schemas],
  );
  const columnGrants = await client.query(
    `SELECT n.nspname AS schema, c.relname AS name, t.attname AS column, ${grantee("a.grantee")} AS grantee,
            a.privilege_type AS privilege, a.is_grantable AS grantable, pg_get_userbyid(a.grantor) AS grantor
       FROM pg_attribute t JOIN pg_class c ON c.oid = t.attrelid JOIN pg_namespace n ON n.oid = c.relnamespace,
            LATERAL aclexplode(t.attacl) a
      WHERE n.nspname = ANY($1) AND t.attnum > 0 AND NOT t.attisdropped`,
    [o.schemas],
  );
  const policies = await client.query(
    `SELECT schemaname AS schema, tablename AS name, policyname AS policy, permissive, cmd,
            ARRAY(SELECT unnest(roles) ORDER BY 1)::text[] AS roles, qual, with_check
       FROM pg_policies WHERE schemaname = ANY($1)`,
    [o.schemas],
  );
  const roles = await client.query(
    `SELECT rolname AS role, rolcanlogin AS login, rolsuper AS superuser, rolcreatedb AS createdb,
            rolcreaterole AS createrole, rolreplication AS replication, rolbypassrls AS bypassrls,
            rolinherit AS inherit
       FROM pg_roles WHERE rolname = ANY($1)`,
    [o.roles],
  );
  const memberships = await client.query(
    `SELECT pg_get_userbyid(roleid) AS role, pg_get_userbyid(member) AS member
       FROM pg_auth_members WHERE pg_get_userbyid(roleid) = ANY($1) OR pg_get_userbyid(member) = ANY($1)`,
    [o.roles],
  );
  const database = await client.query(
    "SELECT has_database_privilege('public', current_database(), 'TEMP') AS public_temp",
  );
  return {
    schemas: sortRows(schemas.rows),
    tables: sortRows(tables.rows),
    tableGrants: sortRows(tableGrants.rows),
    columnGrants: sortRows(columnGrants.rows),
    policies: sortRows(policies.rows),
    roles: sortRows(roles.rows),
    memberships: sortRows(memberships.rows),
    database: database.rows[0],
  };
}

export type PrivilegeSnapshot = Awaited<ReturnType<typeof privilegeSnapshot>>;
