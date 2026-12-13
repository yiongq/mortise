import { spawnSync } from "node:child_process";
import { createPublicKey, randomBytes, randomUUID } from "node:crypto";
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, beforeAll, beforeEach, expect, test } from "vitest";
import { approvalGate } from "../../packages/core/src/approvals.js";
import { verifyAuditExport } from "../../packages/core/src/audit-export.js";
import { createGovernance } from "../../packages/core/src/governance.js";
import { withTenantTx } from "../../packages/core/src/tenant-tx.js";
import { createAdminPool, installForTest, Pool } from "../../packages/core/test/postgres.js";
import { startServe } from "../../packages/server/src/cli/serve.js";
import { loadAuditSigner } from "../../packages/server/src/runtime-config.js";
import { createRuntimeSystems } from "../../packages/server/src/systems.js";
import { postgres18Path } from "../support/pg-client.js";

const repository = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const deploy = (name: string) => join(repository, "packages/server/deploy", name);
const HOUR = 3_600_000;
const NOW = new Date("2026-03-20T12:00:00.000Z");
const CASDOOR = `casdoor_${randomBytes(4).toString("hex")}`;
const RESTORED = `restored_${randomBytes(4).toString("hex")}`;
const RESTORED_CASDOOR = `${RESTORED}_login`;
const SUB = "00000000-0000-4000-8000-00000000c0de";

interface Target {
  name: string;
  url: string;
}
interface Backup {
  CHECK_INTERVAL_MS: number;
  runBackups(options: {
    targets: Target[];
    directory: string;
    now: Date;
    force?: boolean;
    log: (line: string) => void;
    env?: NodeJS.ProcessEnv;
  }): Promise<void>;
}
interface Restore {
  restoreDatabase(options: {
    db: string;
    file: string;
    into: string;
    targets: Target[];
    directory: string;
    env?: NodeJS.ProcessEnv;
  }): Promise<void>;
}

let installed: Awaited<ReturnType<typeof installForTest>>;
let admin: Pool;
let backup: Backup;
let restore: Restore;
let targets: Target[];
let directory: string;
const client = postgres18Path();
const env = { ...process.env, PATH: client.path };
const scratch = mkdtempSync(join(realpathSync(tmpdir()), "mortise-backup-"));
const database = (name: string) => {
  const url = new URL(process.env.TEST_DATABASE_URL!);
  url.pathname = `/${name}`;
  return url.toString();
};

beforeAll(async () => {
  backup = (await import(pathToFileURL(deploy("backup.mjs")).href)) as Backup;
  restore = (await import(pathToFileURL(deploy("restore.mjs")).href)) as Restore;
  installed = await installForTest();
  admin = createAdminPool();
  await admin.query(`CREATE DATABASE ${CASDOOR}`);
  const casdoor = new Pool({ connectionString: database(CASDOOR), max: 1 });
  // Casdoor 的用户表：表名就叫 user，令牌里的 sub 是 id 这一列。
  await casdoor.query(
    `CREATE TABLE "user" (owner varchar(100), name varchar(255), id varchar(100), PRIMARY KEY (owner, name))`,
  );
  await casdoor.query(`INSERT INTO "user" VALUES ('company', 'emp-a', $1)`, [SUB]);
  await casdoor.end();
  targets = [
    { name: "mortise", url: process.env.TEST_DATABASE_URL! },
    { name: "casdoor", url: database(CASDOOR) },
  ];
});
afterAll(async () => {
  for (const name of [CASDOOR, RESTORED, RESTORED_CASDOOR])
    await admin?.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  await admin?.end();
  await installed?.cleanup();
  rmSync(scratch, { recursive: true, force: true });
  if (client.scratch) rmSync(client.scratch, { recursive: true, force: true });
});
beforeEach(() => {
  directory = mkdtempSync(join(scratch, "backups-"));
});

const stamp = (at: Date) => at.toISOString().replace(/[-:]|\.\d{3}/g, "");
const ago = (hours: number) => new Date(NOW.getTime() - hours * HOUR);
const place = (db: string, at: Date) => {
  const name = `${db}-${stamp(at)}.dump`;
  writeFileSync(join(directory, name), "old", { mode: 0o600 });
  return name;
};
async function run(options: { targets?: Target[]; now?: Date; force?: boolean } = {}) {
  const lines: string[] = [];
  await backup.runBackups({
    targets,
    directory,
    now: NOW,
    log: (line) => lines.push(line),
    env,
    ...options,
  });
  return lines;
}
const files = () => readdirSync(directory).sort();

test("deploy-tunnel 验收 8: 一份都没有时两个库各出一个 0600 的文件，24 小时内不再跑，每小时看一次", async () => {
  expect(backup.CHECK_INTERVAL_MS).toBe(HOUR);
  const names = [`casdoor-${stamp(NOW)}.dump`, `mortise-${stamp(NOW)}.dump`];
  expect((await run()).sort()).toEqual([
    `backup_ok db=casdoor file=${names[0]}`,
    `backup_ok db=mortise file=${names[1]}`,
  ]);
  expect(files()).toEqual(names);
  for (const name of names) {
    expect(statSync(join(directory, name)).mode & 0o777).toBe(0o600);
    expect(readFileSync(join(directory, name)).subarray(0, 5).toString()).toBe("PGDMP");
  }
  expect(await run({ now: new Date(NOW.getTime() + 24 * HOUR) })).toEqual([]);
  expect(await run({ now: new Date(NOW.getTime() + 24 * HOUR + 1000) })).toHaveLength(2);
});

test("deploy-tunnel 验收 8: 两个库各看各的最新备份，看文件名里的时间；写了一半的、时间在将来的不算", async () => {
  place("mortise", ago(23));
  place("casdoor", ago(25));
  expect(await run()).toEqual([`backup_ok db=casdoor file=casdoor-${stamp(NOW)}.dump`]);
  rmSync(join(directory, `mortise-${stamp(ago(23))}.dump`));
  writeFileSync(join(directory, `.mortise-${stamp(ago(1))}.dump.partial`), "half");
  place("mortise", ago(-48));
  expect(await run()).toEqual([`backup_ok db=mortise file=mortise-${stamp(NOW)}.dump`]);
  // 升级前手动备份：不管有没有新的都跑。
  expect(await run({ force: true, now: new Date(NOW.getTime() + 1000) })).toHaveLength(2);
});

test("deploy-tunnel 验收 8: 文件名时间早于 14 天前的备份删掉，别的文件不动", async () => {
  const old = place("mortise", ago(14 * 24 + 1));
  const kept = place("mortise", ago(14 * 24 - 1));
  place("casdoor", ago(14 * 24 + 1));
  writeFileSync(join(directory, "note.txt"), "mine");
  writeFileSync(join(directory, `.casdoor-${stamp(ago(30))}.dump.partial`), "half");
  expect(await run()).toHaveLength(2);
  expect(files()).not.toContain(old);
  expect(files()).toEqual(
    [`casdoor-${stamp(NOW)}.dump`, kept, `mortise-${stamp(NOW)}.dump`, "note.txt"].sort(),
  );
  // 不到备份的时候，到期的照样删。
  place("mortise", ago(20 * 24));
  expect(await run()).toEqual([]);
  expect(files()).toHaveLength(4);
});

test("deploy-tunnel 验收 8: 一个库备份失败只影响它自己，日志一行，没有密码和连接串，到期的旧备份也留着", async () => {
  const password = randomBytes(16).toString("hex");
  const wrong = new URL(process.env.TEST_DATABASE_URL!);
  // 测试库不验密码，换成不存在的角色来造连接失败；真的错密码在本机试跑里看过（log.md）。
  wrong.username = "no_such_role";
  wrong.password = password;
  const last = place("mortise", ago(15 * 24));
  const lines = await run({ targets: [{ name: "mortise", url: wrong.toString() }, targets[1]!] });
  expect(lines).toEqual([
    "backup_failed db=mortise",
    `backup_ok db=casdoor file=casdoor-${stamp(NOW)}.dump`,
  ]);
  // 失败的那次不留半个文件，也不删旧备份，哪怕已经到期。
  expect(files()).toEqual([`casdoor-${stamp(NOW)}.dump`, last]);
  // 真的进程里也一样：标准输出、标准错误都没有密码和连接串。
  const command = spawnSync(process.execPath, [deploy("backup.mjs"), "--now"], {
    encoding: "utf8",
    env: {
      ...env,
      BACKUP_DIR: directory,
      BACKUP_MORTISE_URL: wrong.toString(),
      BACKUP_CASDOOR_URL: targets[1]!.url,
    },
  });
  expect(command.status).toBe(1);
  expect(command.stdout).toMatch(
    /^backup_failed db=mortise\nbackup_ok db=casdoor file=casdoor-\d{8}T\d{6}Z\.dump\n$/,
  );
  expect(command.stderr).toBe("");
  // 备份目录没了（盘没挂上）也是一行，不是崩掉。
  directory = join(directory, "missing");
  expect(await run()).toEqual(["backup_failed db=mortise", "backup_failed db=casdoor"]);
});

test("deploy-tunnel 验收 9: Mortise 库恢复到新库，服务起得来，审批单还在，审计离线校验通过", async () => {
  const dir = join(scratch, "deploy");
  const setup = spawnSync(
    process.execPath,
    [
      "--import",
      "tsx",
      deploy("setup.mjs"),
      "--service-host",
      "app.example.com",
      "--login-host",
      "login.example.com",
    ],
    {
      cwd: repository,
      encoding: "utf8",
      env: {
        ...process.env,
        DEPLOY_DIR: dir,
        FEISHU_LOGIN_APP_ID: "cli_synthetic0login",
        FEISHU_LOGIN_APP_SECRET: "syntheticFeishuLoginSecret000001",
      },
    },
  );
  expect(setup.status, setup.stderr).toBe(0);
  const keyId = /^AUDIT_SIGNING_KEY_ID=(.+)$/m.exec(
    readFileSync(join(dir, "env/serve.env"), "utf8"),
  )![1]!;
  const serveEnv = {
    SERVER_CONFIG_FILE: join(dir, "serve/serve-config.json"),
    SYSTEMS_CONFIG_FILE: join(dir, "serve/systems.json"),
    SERVER_PORT: "0",
    AUDIT_SIGNING_KEY_FILE: join(dir, "serve/audit-private.pem"),
    AUDIT_SIGNING_KEY_ID: keyId,
  };
  const signer = await loadAuditSigner(serveEnv);

  // 两个租户各一张批过的审批单，批的那一步进审计链。行级隔离下备份漏了租户，这里就对不上。
  const tenants = ["company", "other"];
  const app = installed.pools.mortise_app;
  const governance = createGovernance({
    pool: app,
    systems: createRuntimeSystems({ demoEnabled: true }),
    signer,
    approvalBaseUrl: "https://app.example.com/approvals",
  });
  for (const tenantId of tenants) {
    const { approval } = await withTenantTx(app, tenantId, (c) =>
      approvalGate(c, {
        tenantId,
        system: "demo",
        tool: "demo_write",
        args: { id: randomUUID(), value: "synthetic" },
        initiatorId: "actor:synthetic",
        ttlMs: 60_000,
        now: new Date(),
      }),
    );
    const reviewer = { tenantId, userId: "actor:reviewer", role: "reviewer", via: "synthetic" };
    expect(await governance.decide(reviewer, approval.id, "approved")).not.toMatchObject({
      kind: "refusal",
    });
  }
  const rows = (pool: Pool) =>
    pool.query("SELECT tenant_id, id::text, status FROM mortise.approvals ORDER BY tenant_id");
  const heads = (pool: Pool) =>
    pool.query("SELECT tenant_id, seq::int AS seq, hash FROM mortise.audit_heads ORDER BY 1");
  const before = { rows: (await rows(admin)).rows, heads: (await heads(admin)).rows };
  expect(before.rows).toHaveLength(2);
  expect(before.heads).toHaveLength(2);

  expect(await run({ targets: [targets[0]!] })).toHaveLength(1);
  const file = files()[0]!;
  const options = { db: "mortise", file, into: RESTORED, targets, directory, env };
  await restore.restoreDatabase(options);
  // 新库名已存在就拒绝，已有的库不动。
  await expect(restore.restoreDatabase(options)).rejects.toThrow();
  await expect(restore.restoreDatabase({ ...options, into: "postgres" })).rejects.toThrow();

  const superuser = new Pool({ connectionString: database(RESTORED), max: 1 });
  const restoredUrl = new URL(installed.configs.mortise_app.connectionString);
  restoredUrl.pathname = `/${RESTORED}`;
  try {
    expect({ rows: (await rows(superuser)).rows, heads: (await heads(superuser)).rows }).toEqual(
      before,
    );
    // 装机时收掉的库级权限不在 pg_dump 里，恢复要补上。
    const temp = await superuser.query(
      "SELECT has_database_privilege('public', current_database(), 'TEMP') AS temp",
    );
    expect(temp.rows).toEqual([{ temp: false }]);
  } finally {
    await superuser.end();
  }
  const service = await startServe({ ...serveEnv, DATABASE_URL: restoredUrl.toString() });
  try {
    expect(await service.ready()).toBe(true);
  } finally {
    await service.stop();
  }
  const tenant = before.heads[0]!.tenant_id as string;
  const output = join(scratch, "audit.jsonl");
  const command = spawnSync(
    process.execPath,
    ["--import", "tsx", "src/cli/audit-export.ts", "--tenant", tenant, "--output", output],
    {
      cwd: join(repository, "packages/server"),
      encoding: "utf8",
      env: { ...process.env, DATABASE_URL: restoredUrl.toString() },
    },
  );
  expect(command.status, command.stderr).toBe(0);
  expect(
    await verifyAuditExport(readFileSync(output, "utf8"), {
      publicKeys: { [keyId]: createPublicKey(readFileSync(join(dir, "audit-public.pem"))) },
      tsaCaFiles: [],
      opensslBin: "openssl",
      allowUnanchored: true,
      expect: { seq: before.heads[0]!.seq, headHash: before.heads[0]!.hash },
    }),
  ).toMatchObject({ ok: true, baselineChecked: true });
});

test("deploy-tunnel 验收 9: Casdoor 库恢复到新库，账号的 sub 不变", async () => {
  expect(await run({ targets: [targets[1]!] })).toHaveLength(1);
  const options = {
    db: "casdoor",
    file: files()[0]!,
    into: RESTORED_CASDOOR,
    targets,
    directory,
    env,
  };
  await restore.restoreDatabase(options);
  const pool = new Pool({ connectionString: database(RESTORED_CASDOOR), max: 1 });
  try {
    expect((await pool.query(`SELECT owner, name, id FROM "user"`)).rows).toEqual([
      { owner: "company", name: "emp-a", id: SUB },
    ]);
  } finally {
    await pool.end();
  }
});

test("deploy-tunnel 验收 9: 参数不对的恢复被拒，恢复到一半失败不留下新库", async () => {
  await run();
  const [casdoor, mortise] = files() as [string, string];
  const into = `${RESTORED}_bad`;
  const options = { db: "mortise", file: mortise, into, targets, directory, env };
  writeFileSync(join(scratch, mortise), "outside");
  const broken = place("mortise", ago(1));
  for (const wrong of [
    { file: casdoor }, // 拿错了库的备份
    { file: `../${mortise}` },
    { file: join(scratch, mortise) },
    { db: "postgres" },
    { into: "" },
    { into: 'x"; DROP DATABASE postgres; --' },
    { into: "--help" },
    { file: broken },
  ])
    await expect(
      restore.restoreDatabase({ ...options, ...wrong }),
      JSON.stringify(wrong),
    ).rejects.toThrow();
  const left = await admin.query("SELECT 1 FROM pg_database WHERE datname = $1", [into]);
  expect(left.rowCount).toBe(0);
});

test("deploy-tunnel 验收 9: 装机的迁移重跑一次不出错，业务角色用 setup 给的密码，不是超级用户", async () => {
  // 自己的一份空集群状态：先拆掉别的用例用的角色，跑完再装回去。
  await admin.query(`DROP DATABASE IF EXISTS ${RESTORED} WITH (FORCE)`);
  await installed.cleanup();
  const passwords = ["OWNER", "APP", "WORKER"].map((name) => [
    `${name}_DB_PASSWORD`,
    randomBytes(32).toString("hex"),
  ]);
  const owner = new URL(process.env.TEST_DATABASE_URL!);
  owner.username = "mortise_owner";
  owner.password = passwords[0]![1]!;
  const migrate = (extra: NodeJS.ProcessEnv = {}) =>
    spawnSync(process.execPath, ["--import", "tsx", deploy("migrate.mjs")], {
      cwd: join(repository, "packages/server"),
      encoding: "utf8",
      env: {
        ...process.env,
        ADMIN_DATABASE_URL: process.env.TEST_DATABASE_URL,
        OWNER_DATABASE_URL: owner.toString(),
        ...Object.fromEntries(passwords),
        ...extra,
      },
    });
  try {
    expect(migrate({ APP_DB_PASSWORD: "x'; DROP TABLE x; --" }).status).not.toBe(0);
    for (let time = 0; time < 2; time++) {
      const result = migrate();
      expect(result.status, result.stderr).toBe(0);
      for (const [, password] of passwords)
        expect(result.stdout + result.stderr).not.toContain(password);
    }
    const roles = await admin.query(
      "SELECT rolname, rolsuper, rolbypassrls FROM pg_roles WHERE rolname IN ('mortise_app','mortise_worker') ORDER BY 1",
    );
    expect(roles.rows).toEqual([
      { rolname: "mortise_app", rolsuper: false, rolbypassrls: false },
      { rolname: "mortise_worker", rolsuper: false, rolbypassrls: false },
    ]);
    const passwordsSet = await admin.query(
      "SELECT count(*)::int AS n FROM pg_authid WHERE rolname IN ('mortise_owner','mortise_app','mortise_worker') AND rolpassword LIKE 'SCRAM-SHA-256$%'",
    );
    expect(passwordsSet.rows).toEqual([{ n: 3 }]);
    expect((await admin.query("SELECT count(*)::int AS n FROM mortise.approvals")).rows).toEqual([
      { n: 0 },
    ]);
  } finally {
    installed = await installForTest();
  }
});
