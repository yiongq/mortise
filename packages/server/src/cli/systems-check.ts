import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { readSystemsConfigFile } from "../runtime-config.js";
import { loadSystemsConfig } from "../systems.js";

/**
 * Check one systems file offline: no database, no demo switch, no other configuration file. What
 * it prints carries positions and reason words, never a value written in the file.
 */
export async function runSystemsCheck(
  args: string[],
  io: { out(text: string): void; err(text: string): void },
  env: NodeJS.ProcessEnv = process.env,
): Promise<0 | 1> {
  const values = args[0] === "--" ? args.slice(1) : args;
  const file = values[0];
  if (values.length !== 1 || !file) {
    io.err("usage: systems-check <file>\n");
    return 1;
  }
  let raw: Uint8Array | undefined;
  try {
    raw = readSystemsConfigFile({ SYSTEMS_CONFIG_FILE: file, INIT_CWD: env.INIT_CWD });
  } catch (error) {
    io.err(
      error instanceof Error && error.message === "too_large" ? "too_large\n" : "unreadable\n",
    );
    return 1;
  }
  try {
    loadSystemsConfig(raw!);
  } catch (error) {
    io.err(`${(error as Error).message}\n`);
    return 1;
  }
  io.out("ok\n");
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  process.exitCode = await runSystemsCheck(process.argv.slice(2), {
    out: (text) => void process.stdout.write(text),
    err: (text) => void process.stderr.write(text),
  });
