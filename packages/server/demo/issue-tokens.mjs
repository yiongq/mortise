import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const directory = resolve(process.argv[2] ?? "");
const serverDirectory = dirname(dirname(fileURLToPath(import.meta.url)));
const kid = readFileSync(join(directory, "actor-kid"), "utf8").trim();
if (!/^demo-[0-9a-f]{8}$/.test(kid)) throw new Error("invalid synthetic key id");
for (const role of ["requester", "reviewer"]) {
  const command = spawnSync(
    process.execPath,
    [
      "--import",
      "tsx",
      "src/cli/mint-token.ts",
      "--config",
      join(directory, "serve-config.json"),
      "--private-key",
      join(directory, "actor-private.pem"),
      "--kid",
      kid,
      "--claims",
      join(directory, `${role}-claims.json`),
      "--output",
      join(directory, `${role}-token`),
    ],
    { cwd: serverDirectory, stdio: "ignore" },
  );
  if (command.status !== 0) throw new Error("synthetic token signing failed");
}
process.stdout.write("Synthetic actor tokens written.\n");
