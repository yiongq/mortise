import { existsSync, readFileSync, realpathSync } from "node:fs";
import { basename, join, sep } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

const repository = realpathSync(fileURLToPath(new URL("../../../", import.meta.url)));
const composeFile = join(repository, "compose.demo.yaml");

export function demoCompose(directory, args, ambient = process.env) {
  const root = realpathSync(tmpdir());
  const runDirectory = realpathSync(directory);
  if (
    !runDirectory.startsWith(`${root}${sep}`) ||
    !/^mortise-demo-[A-Za-z0-9]+$/.test(basename(runDirectory))
  )
    throw new Error("invalid demo run directory");
  const envFile = join(runDirectory, "compose.env");
  const lines = readFileSync(envFile, "utf8").trimEnd().split("\n");
  const project = /^COMPOSE_PROJECT_NAME=(mortisedemo[a-f0-9]{8})$/.exec(lines[0] ?? "")?.[1];
  if (!project || lines.length !== 2 || lines[1] !== `DEMO_RUN_DIR=${runDirectory}`)
    throw new Error("invalid demo compose identity");
  const interactive = existsSync(join(runDirectory, "interactive"));
  const override = interactive
    ? ["-f", join(repository, "packages/server/demo/compose.interactive.yaml")]
    : [];
  return {
    interactive,
    project,
    directory: runDirectory,
    args: [
      "compose",
      "--project-name",
      project,
      "--env-file",
      envFile,
      "-f",
      composeFile,
      ...override,
      ...args,
    ],
    env: {
      ...ambient,
      COMPOSE_PROJECT_NAME: project,
      DEMO_RUN_DIR: runDirectory,
      DEMO_BUILD_CONTEXT: repository,
    },
  };
}
