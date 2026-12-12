import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, beforeEach, expect, test } from "vitest";

// 假的 pg_dump、createdb…：只验脚本自己的判断，真的库在 deploy-backup.pg.test.ts。
const repository = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const deploy = (name: string) => join(repository, "packages/server/deploy", name);
const HOUR = 3_600_000;
const NOW = new Date("2026-03-20T12:00:00.000Z");
const PASSWORD = "synthetic-p@ss";
const url = (user: string, host: string, name: string) =>
  `postgresql://${user}:${encodeURIComponent(PASSWORD)}@${host}:5432/${name}`;
const targets = [
  { name: "mortise", url: url("postgres", "db", "mortise") },
  { name: "casdoor", url: url("casdoor", "casdoor-db", "casdoor") },
];

let scratch: string;
let directory: string;
let env: NodeJS.ProcessEnv;
beforeEach(() => {
  scratch = mkdtempSync(join(realpathSync(tmpdir()), "mortise-backup-unit-"));
  directory = join(scratch, "backups");
  mkdirSync(directory);
  mkdirSync(join(scratch, "bin"));
  for (const tool of ["pg_dump", "createdb", "pg_restore", "psql", "dropdb", "docker"]) {
    const file = join(scratch, "bin", tool);
    // 记下命令行和连到哪；FAIL 里点名的（工具:主机）照真工具那样把连接信息打到标准错误再失败。
    writeFileSync(
      file,
      `#!/bin/sh
echo "${tool} $*|$PGUSER@$PGHOST/$PGDATABASE|$PGPASSWORD" >> "${scratch}/calls"
case " $FAIL " in *" ${tool}:$PGHOST "*) echo "failed for $PGUSER $PGPASSWORD ${url("postgres", "db", "mortise")}" >&2; exit 1;; esac
[ ${tool} = pg_dump ] && printf PGDMP
exit 0
`,
    );
    chmodSync(file, 0o755);
  }
  env = { ...process.env, PATH: `${join(scratch, "bin")}${delimiter}${process.env.PATH}` };
});
afterEach(() => rmSync(scratch, { recursive: true, force: true }));

const calls = () =>
  existsSync(join(scratch, "calls"))
    ? readFileSync(join(scratch, "calls"), "utf8").trim().split("\n")
    : [];
const stamp = (at: Date) => at.toISOString().replace(/[-:]|\.\d{3}/g, "");
const ago = (hours: number) => new Date(NOW.getTime() - hours * HOUR);
const name = (db: string, at: Date) => `${db}-${stamp(at)}.dump`;
const place = (file: string) => {
  writeFileSync(join(directory, file), "old");
  return file;
};
const files = () => readdirSync(directory).sort();
async function run(options: { now?: Date; force?: boolean; fail?: string } = {}) {
  const { runBackups } = await import(pathToFileURL(deploy("backup.mjs")).href);
  const lines: string[] = [];
  await runBackups({
    targets,
    directory,
    now: options.now ?? NOW,
    force: options.force,
    log: (line: string) => lines.push(line),
    env: { ...env, FAIL: options.fail },
  });
  return lines;
}

test("deploy-tunnel 验收 8: 每小时看一次，超过 24 小时才备份，两个库各算各的", async () => {
  const { CHECK_INTERVAL_MS } = await import(pathToFileURL(deploy("backup.mjs")).href);
  expect(CHECK_INTERVAL_MS).toBe(HOUR);
  expect(await run()).toEqual([
    `backup_ok db=mortise file=${name("mortise", NOW)}`,
    `backup_ok db=casdoor file=${name("casdoor", NOW)}`,
  ]);
  expect(files()).toEqual([name("casdoor", NOW), name("mortise", NOW)]);
  for (const file of files()) expect(statSync(join(directory, file)).mode & 0o777).toBe(0o600);
  // 密码只经环境变量给 pg_dump，命令行里没有（ps 看得到命令行）。
  expect(calls()).toEqual([
    `pg_dump --format=custom|postgres@db/mortise|${PASSWORD}`,
    `pg_dump --format=custom|casdoor@casdoor-db/casdoor|${PASSWORD}`,
  ]);
  expect(await run({ now: new Date(NOW.getTime() + 24 * HOUR) })).toEqual([]);
  expect(await run({ now: new Date(NOW.getTime() + 24 * HOUR + 1000) })).toHaveLength(2);
  rmSync(directory, { recursive: true });
  mkdirSync(directory);
  place(name("mortise", ago(23)));
  place(name("casdoor", ago(25)));
  expect(await run()).toEqual([`backup_ok db=casdoor file=${name("casdoor", NOW)}`]);
});

test("deploy-tunnel 验收 8: 常驻时起来先看一轮，之后每隔一小时再看，失败了也接着看", async () => {
  const { watchBackups } = await import(pathToFileURL(deploy("backup.mjs")).href);
  const waits: number[] = [];
  const lines: string[] = [];
  const stop = new Error("stop");
  await expect(
    watchBackups({
      targets,
      directory,
      log: (line: string) => lines.push(line),
      env: { ...env, FAIL: "pg_dump:db" },
      sleep: async (ms: number) => {
        if (waits.push(ms) === 3) throw stop;
      },
    }),
  ).rejects.toBe(stop);
  expect(waits).toEqual([HOUR, HOUR, HOUR]);
  expect(lines.filter((line) => line === "backup_failed db=mortise")).toHaveLength(3);
  expect(lines.filter((line) => line.startsWith("backup_ok db=casdoor"))).toHaveLength(1);
});

test("deploy-tunnel 验收 8: 容器里的默认命令备份完不退出，等下一轮", async () => {
  const child = spawn(process.execPath, [deploy("backup.mjs")], {
    env: {
      ...env,
      BACKUP_DIR: directory,
      BACKUP_MORTISE_URL: targets[0]!.url,
      BACKUP_CASDOOR_URL: targets[1]!.url,
    },
    stdio: ["ignore", "pipe", "ignore"],
  });
  try {
    let output = "";
    for await (const chunk of child.stdout) {
      output += String(chunk);
      if (output.includes("backup_ok db=casdoor")) break;
    }
    expect(output).toMatch(/^backup_ok db=mortise .+\nbackup_ok db=casdoor .+\n$/);
    const ended = once(child, "exit").then(() => "exited");
    expect(await Promise.race([ended, sleep(300, "running")])).toBe("running");
  } finally {
    child.kill();
  }
});

test("deploy-tunnel 验收 8: 写了一半的、时间在将来的不算备份，--now 不管有没有新的都跑", async () => {
  place(`.${name("mortise", ago(1))}.partial`);
  place(name("mortise", ago(-48)));
  place(name("casdoor", ago(1)));
  expect(await run()).toEqual([`backup_ok db=mortise file=${name("mortise", NOW)}`]);
  expect(await run({ force: true, now: new Date(NOW.getTime() + 1000) })).toHaveLength(2);
});

test("deploy-tunnel 验收 8: 只删这两个库里早于 14 天的备份，别的文件和目录不动", async () => {
  // 碰巧叫这个名字的目录不是备份，别让它把一轮弄崩。
  const folder = name("mortise", ago(40 * 24));
  mkdirSync(join(directory, folder));
  const kept = [
    place(name("mortise", ago(14 * 24 - 1))),
    place(name("other", ago(30 * 24))),
    place("note.txt"),
    folder,
  ];
  place(name("mortise", ago(14 * 24 + 1)));
  place(name("casdoor", ago(15 * 24)));
  place(`.${name("casdoor", ago(30))}.partial`);
  await run();
  expect(files()).toEqual([...kept, name("mortise", NOW), name("casdoor", NOW)].sort());
});

test("deploy-tunnel 验收 8: 备份失败的库旧备份都留着，成功一次后再按 14 天清，两个库各算各的", async () => {
  const old = [place(name("mortise", ago(20 * 24))), place(name("mortise", ago(15 * 24)))];
  place(name("casdoor", ago(15 * 24)));
  expect(await run({ fail: "pg_dump:db" })).toEqual([
    "backup_failed db=mortise",
    `backup_ok db=casdoor file=${name("casdoor", NOW)}`,
  ]);
  expect(files()).toEqual([...old, name("casdoor", NOW)].sort());
  // 一直失败就一直留着。
  await run({ fail: "pg_dump:db", now: new Date(NOW.getTime() + HOUR) });
  expect(files()).toEqual([...old, name("casdoor", NOW)].sort());
  const later = new Date(NOW.getTime() + 2 * HOUR);
  expect(await run({ now: later })).toEqual([
    `backup_ok db=mortise file=${name("mortise", later)}`,
  ]);
  expect(files()).toEqual([name("casdoor", NOW), name("mortise", later)]);
});

test("deploy-tunnel 验收 8: 一个库失败不影响另一个，进程的输出里没有密码、连接串和 pg_dump 的报错", () => {
  const command = spawnSync(process.execPath, [deploy("backup.mjs"), "--now"], {
    encoding: "utf8",
    env: {
      ...env,
      FAIL: "pg_dump:db",
      BACKUP_DIR: directory,
      BACKUP_MORTISE_URL: targets[0]!.url,
      BACKUP_CASDOOR_URL: targets[1]!.url,
    },
  });
  expect(command.stdout).toMatch(
    /^backup_failed db=mortise\nbackup_ok db=casdoor file=casdoor-\d{8}T\d{6}Z\.dump\n$/,
  );
  expect(command.stderr).toBe("");
  expect(command.status).toBe(1);
  expect(files()).toHaveLength(1);
});

async function restore(options: { db?: string; file?: string; into?: string }, fail?: string) {
  const { restoreDatabase } = await import(pathToFileURL(deploy("restore.mjs")).href);
  rmSync(join(scratch, "calls"), { force: true });
  await restoreDatabase({
    db: "mortise",
    file: name("mortise", NOW),
    into: "fresh",
    ...options,
    targets,
    directory,
    env: { ...env, FAIL: fail },
  });
}
const tools = () => calls().map((line) => line.split("|").slice(0, 2).join("|"));

test("deploy-tunnel 验收 9: 恢复先建新库再装，库名已存在时什么都不动，装到一半失败只删自己建的", async () => {
  await run();
  await restore({});
  expect(tools()).toEqual([
    "createdb --template=template0 fresh|postgres@db/mortise",
    "pg_restore --exit-on-error --dbname=fresh|postgres@db/fresh",
    "psql --quiet -c REVOKE TEMP ON DATABASE fresh FROM PUBLIC|postgres@db/fresh",
  ]);
  await restore({ db: "casdoor", file: name("casdoor", NOW) });
  expect(tools()).toEqual([
    "createdb --template=template0 fresh|casdoor@casdoor-db/casdoor",
    "pg_restore --exit-on-error --dbname=fresh|casdoor@casdoor-db/fresh",
  ]);
  await expect(restore({}, "createdb:db")).rejects.toThrow(/already exist/);
  expect(tools()).toHaveLength(1);
  for (const step of ["pg_restore", "psql"]) {
    await expect(restore({}, `${step}:db`)).rejects.toThrow();
    expect(tools().at(-1)).toBe("dropdb fresh|postgres@db/mortise");
  }
});

test("deploy-tunnel 验收 9: 参数不对的恢复一条数据库命令都不跑", async () => {
  await run();
  place(`.${name("mortise", ago(1))}.partial`);
  writeFileSync(join(scratch, name("mortise", NOW)), "outside");
  for (const wrong of [
    { db: "postgres" },
    { file: name("casdoor", NOW) },
    { file: `../${name("mortise", NOW)}` },
    { file: join(scratch, name("mortise", NOW)) },
    { file: `.${name("mortise", ago(1))}.partial` },
    { file: name("mortise", ago(5)) },
    { into: "" },
    { into: "--help" },
    { into: "a; DROP DATABASE mortise" },
    { into: "Fresh" },
  ]) {
    await expect(restore(wrong), JSON.stringify(wrong)).rejects.toThrow();
    expect(calls(), JSON.stringify(wrong)).toEqual([]);
  }
});

test("deploy-tunnel 验收 9: 在本机跑的恢复命令转到 backup 容器里，只收备份目录里的文件", () => {
  const file = place(name("mortise", NOW));
  const command = (backup: string) =>
    spawnSync(
      process.execPath,
      [deploy("restore.mjs"), "--db", "mortise", "--file", backup, "--into", "fresh"],
      { encoding: "utf8", env: { ...env, DEPLOY_DIR: scratch, BACKUP_DIR: undefined } },
    );
  const expected = `docker compose --env-file ${scratch}/compose.env -f ${repository}/compose.deploy.yaml run --rm -T backup node restore.mjs --db mortise --file ${file} --into fresh`;
  for (const given of [file, join(directory, file)]) {
    rmSync(join(scratch, "calls"), { force: true });
    const result = command(given);
    expect(result.status, result.stderr).toBe(0);
    expect(calls().map((line) => line.split("|")[0])).toEqual([expected]);
  }
  rmSync(join(scratch, "calls"));
  writeFileSync(join(scratch, file), "outside");
  expect(command(join(scratch, file)).status).not.toBe(0);
  expect(calls()).toEqual([]);
});
