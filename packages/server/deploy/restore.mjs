// deploy-tunnel「备份和恢复」：把一份备份恢复到一个新库，不碰正在用的库。怎么切过去见 docs/ops/runbook.md。
//   pnpm deploy:restore --db mortise|casdoor --file <备份文件> --into <新库名>
// 数据库不对本机发布端口，所以在本机跑时转到 compose 的 backup 容器里跑同一个脚本。
import { spawnSync } from "node:child_process";
import { closeSync, openSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { connectionEnv, parseBackupName, targetsFrom } from "./backup.mjs";
import { deployDirectory } from "./directory.mjs";

class RestoreError extends Error {}

function checked({ db, file, into }) {
  if (!["mortise", "casdoor"].includes(db)) throw new RestoreError("--db is mortise or casdoor");
  const backup = file === basename(file ?? "") ? parseBackupName(file) : undefined;
  if (!backup || backup.partial || backup.db !== db)
    throw new RestoreError(`--file must be a finished ${db} backup in the backups directory`);
  if (!/^[a-z][a-z0-9_]{0,62}$/.test(into ?? ""))
    throw new RestoreError("--into is a new database name: lowercase letters, digits, underscores");
}

export async function restoreDatabase({ db, file, into, targets, directory, env = process.env }) {
  checked({ db, file, into });
  const { url } = targets.find(({ name }) => name === db);
  const run = (tool, args, { database, input = "ignore" } = {}) =>
    spawnSync(tool, args, {
      env: { ...env, ...connectionEnv(url, database) },
      stdio: [input, "ignore", "inherit"],
    }).status === 0;
  const input = openSync(join(directory, file), "r");
  try {
    // 建库这一步自己会拒绝已有的名字，不先查再建。
    if (!run("createdb", ["--template=template0", into]))
      throw new RestoreError(`database ${into} was not created; does it already exist?`);
    const restored =
      run("pg_restore", ["--exit-on-error", `--dbname=${into}`], { database: into, input }) &&
      // 库本身的权限不在备份里：和装机时一样收掉 PUBLIC 的 TEMP（core 的 bootstrap-roles.sql）。
      (db !== "mortise" ||
        run("psql", ["--quiet", "-c", `REVOKE TEMP ON DATABASE ${into} FROM PUBLIC`], {
          database: into,
        }));
    if (!restored) {
      run("dropdb", [into]);
      throw new RestoreError("restore failed; the new database was removed");
    }
  } finally {
    closeSync(input);
  }
}

function parseArgs(args) {
  const values = args[0] === "--" ? args.slice(1) : args;
  const options = {};
  for (let i = 0; i < values.length; i += 2) {
    const name = { "--db": "db", "--file": "file", "--into": "into" }[values[i]];
    if (!name || options[name] !== undefined)
      throw new RestoreError("usage: --db mortise|casdoor --file <backup> --into <new database>");
    options[name] = values[i + 1] ?? "";
  }
  return options;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const options = parseArgs(process.argv.slice(2));
    if (process.env.BACKUP_DIR) {
      await restoreDatabase({
        ...options,
        targets: targetsFrom(process.env),
        directory: process.env.BACKUP_DIR,
      });
      process.stdout.write(`restored ${options.file} into ${options.into}\n`);
    } else {
      const dir = deployDirectory();
      // 本机给的可以是完整路径，但只能是备份目录里的文件，容器里看不到别的。
      const file = resolve(process.env.INIT_CWD || process.cwd(), options.file ?? "");
      if (options.file !== basename(options.file ?? "") && dirname(file) !== join(dir, "backups"))
        throw new RestoreError(`--file must be in ${join(dir, "backups")}`);
      const args = { ...options, file: basename(options.file ?? "") };
      checked(args);
      const compose = fileURLToPath(new URL("../../../compose.deploy.yaml", import.meta.url));
      const command = ["compose", "--env-file", join(dir, "compose.env"), "-f", compose];
      command.push("run", "--rm", "-T", "backup", "node", "restore.mjs");
      command.push("--db", args.db, "--file", args.file, "--into", args.into);
      const result = spawnSync("docker", command, { stdio: ["ignore", "inherit", "inherit"] });
      process.exitCode = result.status ?? 1;
    }
  } catch (error) {
    const reason = error instanceof RestoreError ? error.message : `unexpected ${error?.name}`;
    process.stderr.write(`deploy:restore failed: ${reason}\n`);
    process.exitCode = 1;
  }
}
