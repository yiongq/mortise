// deploy-tunnel「备份和恢复」：每小时看一次，哪个库的最新备份超过 24 小时（或一份都没有）就备份哪个。
// 两个库各算各的，一个失败不影响另一个；文件留 14 天，备份失败的库先不删。在 compose.deploy.yaml 的 backup 容器里跑。
//   node backup.mjs         一直跑
//   node backup.mjs --now   两个库马上各备份一次就退出，升级前用；有一个失败退出码就是 1
// 日志只有结果、库名和文件名：连接串、密码和 pg_dump 的报错都不打印。
import { spawn } from "node:child_process";
import { closeSync, fsyncSync, openSync, readdirSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { pathToFileURL } from "node:url";

const DAY_MS = 24 * 3_600_000;
export const CHECK_INTERVAL_MS = 3_600_000;
const KEEP_MS = 14 * DAY_MS;
/** 一个库卡住时不让另一个库一直等。 */
const DUMP_TIMEOUT_MS = 30 * 60_000;

/** 文件名就是记录：<库名>-<UTC 时间>.dump；写到一半的叫 .<文件名>.partial，不算备份。 */
const NAME = /^(\.?)([a-z]+)-(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z\.dump(\.partial)?$/;
export function parseBackupName(file) {
  const match = NAME.exec(file);
  if (!match || Boolean(match[1]) !== Boolean(match[9])) return undefined;
  const [, , db, year, month, day, hour, minute, second, partial] = match;
  const at = Date.UTC(year, month - 1, day, hour, minute, second);
  return { db, at, partial: Boolean(partial) };
}
const backupName = (db, now) => `${db}-${now.toISOString().replace(/[-:]|\.\d{3}/g, "")}.dump`;

/** 连接信息走子进程的环境变量，不进命令行（ps 看得到）。 */
export function connectionEnv(url, database) {
  const { hostname, port, username, password, pathname } = new URL(url);
  return {
    PGHOST: hostname,
    PGPORT: port || "5432",
    PGUSER: decodeURIComponent(username),
    PGPASSWORD: decodeURIComponent(password),
    PGDATABASE: database ?? decodeURIComponent(pathname.slice(1)),
    PGCONNECT_TIMEOUT: "10",
  };
}

export function targetsFrom(env) {
  return ["mortise", "casdoor"].map((name) => {
    const url = env[`BACKUP_${name.toUpperCase()}_URL`];
    if (!url) throw new Error(`BACKUP_${name.toUpperCase()}_URL is required`);
    return { name, url };
  });
}

async function dump({ url }, file, env) {
  // 文件由这里建成 0600，pg_dump 只写标准输出。
  const output = openSync(file, "wx", 0o600);
  try {
    const child = spawn("pg_dump", ["--format=custom"], {
      env: { ...env, ...connectionEnv(url) },
      stdio: ["ignore", output, "ignore"],
      timeout: DUMP_TIMEOUT_MS,
    });
    const code = await new Promise((resolve, reject) => {
      child.once("error", reject);
      child.once("close", resolve);
    });
    if (code !== 0) throw new Error("pg_dump failed");
    fsyncSync(output);
  } finally {
    closeSync(output);
  }
}

/** 看一轮。返回失败的库数；自己不抛错，循环不会因为一次失败停下。 */
export async function runBackups({
  targets,
  directory,
  now,
  force = false,
  log,
  env = process.env,
}) {
  let failed = 0;
  for (const target of targets) {
    const name = backupName(target.name, now);
    const partial = join(directory, `.${name}.partial`);
    let own = [];
    try {
      own = readdirSync(directory, { withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map(({ name: file }) => ({ file, ...parseBackupName(file) }))
        .filter(({ db }) => db === target.name);
      // 时间在将来的（改过系统时钟）不算，否则要等到那一天才会再备份。
      const ages = own.filter(({ partial }) => !partial).map(({ at }) => now.getTime() - at);
      if (force || !ages.some((age) => age >= 0 && age <= DAY_MS)) {
        try {
          await dump(target, partial, env);
          renameSync(partial, join(directory, name));
        } catch (error) {
          rmSync(partial, { force: true });
          throw error;
        }
        log(`backup_ok db=${target.name} file=${name}`);
      }
    } catch {
      failed++;
      log(`backup_failed db=${target.name}`);
      // 失败时旧备份都留着，到期的也留，免得一直失败时最后一份好的也没了；下次成功再清。
      continue;
    }
    for (const { file, at, partial } of own)
      if (now.getTime() - at > (partial ? DAY_MS : KEEP_MS))
        rmSync(join(directory, file), { force: true });
  }
  return failed;
}

/** 常驻：起来先看一轮，之后每小时看一次。sleep 可以换掉，测试用。 */
export async function watchBackups({ sleep = wait, ...options }) {
  for (;;) {
    await runBackups({ ...options, now: new Date() });
    await sleep(CHECK_INTERVAL_MS);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const directory = process.env.BACKUP_DIR;
  const force = process.argv[2] === "--now";
  if (!directory || process.argv.length > (force ? 3 : 2))
    throw new Error("usage: BACKUP_DIR=<directory> node backup.mjs [--now]");
  const targets = targetsFrom(process.env);
  const log = (line) => process.stdout.write(`${line}\n`);
  if (force) {
    if ((await runBackups({ targets, directory, now: new Date(), force, log })) > 0)
      process.exitCode = 1;
  } else await watchBackups({ targets, directory, log });
}
