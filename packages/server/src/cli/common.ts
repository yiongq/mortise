import { generateKeyPairSync, randomUUID } from "node:crypto";
import { lstat, open, readFile, realpath, unlink } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { loadMintConfig } from "../config.js";
import { assertIdentifier, decodeJsonObject } from "../identity.js";
import { generateCredential } from "../principal.js";
import { mintIdentityTokenEs256 } from "../token.js";

const invocationDirectory = () => process.env.INIT_CWD || process.cwd();
function options(args: string[], allowed: readonly string[]): Record<string, string> {
  if (args[0] === "--") args = args.slice(1);
  const result: Record<string, string> = {};
  for (let index = 0; index < args.length; index += 2) {
    const key = args[index];
    const value = args[index + 1];
    if (!allowed.includes(key) || Object.hasOwn(result, key) || !value || value.startsWith("--"))
      throw new Error();
    result[key] = value;
  }
  return result;
}
function required(opts: Record<string, string>, key: string): string {
  if (!opts[key]) throw new Error();
  return opts[key];
}
function inputPath(opts: Record<string, string>, key: string): string {
  return resolve(invocationDirectory(), required(opts, key));
}
async function outputPath(opts: Record<string, string>, key: string, outsideRepository: boolean) {
  const requested = inputPath(opts, key);
  // Resolve all ancestor symlinks before checking repository ancestry. Do not create directories.
  const parent = await realpath(dirname(requested));
  if (outsideRepository) {
    let current = parent;
    for (;;) {
      try {
        await lstat(join(current, ".git"));
        throw new Error("repository");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
      const next = dirname(current);
      if (next === current) break;
      current = next;
    }
  }
  return join(parent, basename(requested));
}
async function writeExclusive(file: string, content: string) {
  const handle = await open(file, "wx", 0o600);
  try {
    await handle.chmod(0o600);
    await handle.writeFile(content);
    await handle.sync();
  } catch (error) {
    await handle.close().catch(() => {});
    await unlink(file).catch(() => {});
    throw error;
  }
  await handle.close();
}

export async function runCommand(
  command: "keygen" | "mint-token" | "generate-credential",
  args: string[],
) {
  try {
    if (command === "generate-credential") {
      const opts = options(args, ["--output"]);
      const file = await outputPath(opts, "--output", true);
      await writeExclusive(file, JSON.stringify(generateCredential()) + "\n");
    } else if (command === "keygen") {
      const opts = options(args, ["--private-key", "--jwks", "--kid"]);
      const kid = required(opts, "--kid");
      assertIdentifier(kid);
      const privateFile = await outputPath(opts, "--private-key", true);
      const publicFile = await outputPath(opts, "--jwks", false);
      if (privateFile === publicFile) throw new Error();
      const keys = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
      const jwk = { ...keys.publicKey.export({ format: "jwk" }), kid, alg: "ES256", use: "sig" };
      await writeExclusive(privateFile, keys.privateKey.export({ type: "pkcs8", format: "pem" }));
      try {
        await writeExclusive(publicFile, JSON.stringify({ keys: [jwk] }) + "\n");
      } catch (error) {
        await unlink(privateFile).catch(() => {});
        throw error;
      }
    } else {
      const opts = options(args, [
        "--config",
        "--private-key",
        "--kid",
        "--claims",
        "--output",
        "--ttl",
      ]);
      const ttl = opts["--ttl"] === undefined ? 900 : Number(opts["--ttl"]);
      if (
        !Number.isSafeInteger(ttl) ||
        ttl <= 0 ||
        ttl > 3600 ||
        (opts["--ttl"] !== undefined && !/^[0-9]+$/.test(opts["--ttl"]))
      )
        throw new Error();
      const claims = decodeJsonObject(await readFile(inputPath(opts, "--claims")));
      const now = Math.floor(Date.now() / 1000);
      if (!Object.hasOwn(claims, "iat")) claims.iat = now;
      if (!Object.hasOwn(claims, "exp")) claims.exp = (claims.iat as number) + ttl;
      if (!Object.hasOwn(claims, "jti")) claims.jti = randomUUID();
      const config = loadMintConfig(inputPath(opts, "--config"));
      const privateKey = await readFile(inputPath(opts, "--private-key"), "utf8");
      const token = mintIdentityTokenEs256(
        config,
        privateKey,
        required(opts, "--kid"),
        claims,
        now,
      );
      await writeExclusive(await outputPath(opts, "--output", true), token + "\n");
    }
    console.log("完成；输出已写入指定文件。");
  } catch {
    // No argv, paths, JSON, key material, token, or underlying exception at this exit.
    console.error(`${command} failed. Check arguments, configuration and output permissions.`);
    process.exitCode = 1;
  }
}
