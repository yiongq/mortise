import { createPublicKey } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join, resolve } from "node:path";
import { assertOpenSsl3, verifyAuditExport, type VerifyOptions } from "../audit-export.js";

class CliError extends Error {}
const callerDirectory = process.env.INIT_CWD ?? process.cwd();
async function readInput(parameter: string, file: string): Promise<string> {
  const path = resolve(callerDirectory, file);
  try {
    return await readFile(path, "utf8");
  } catch {
    throw new CliError(`cannot read ${parameter} file: ${JSON.stringify(path)}`);
  }
}
async function main() {
  const args = process.argv.slice(2);
  if (args[0] === "--") args.shift();
  const file = args.shift();
  if (!file || file.startsWith("--"))
    throw new CliError(
      "usage: audit:verify <export> --pubkey <keyId>=<PEM>… [--expect <seq>:<hash>] [--tsa-ca <PEM>…] [--allow-unanchored]",
    );
  const o: VerifyOptions = {
    publicKeys: Object.create(null),
    tsaCaFiles: [],
    opensslBin: process.env.OPENSSL_BIN ?? "openssl",
  };
  try {
    await assertOpenSsl3(o.opensslBin);
  } catch {
    throw new CliError(
      `OpenSSL 3 or newer is required (OPENSSL_BIN=${JSON.stringify(o.opensslBin)})`,
    );
  }
  while (args.length) {
    const arg = args.shift();
    if (arg === "--allow-unanchored") {
      o.allowUnanchored = true;
      continue;
    }
    if (arg !== "--pubkey" && arg !== "--expect" && arg !== "--tsa-ca")
      throw new CliError("unknown argument");
    const value = args.shift();
    if (!value || value.startsWith("--")) throw new CliError(`missing value for ${arg}`);
    if (arg === "--pubkey") {
      const split = value.indexOf("=");
      if (split <= 0 || split === value.length - 1)
        throw new CliError("--pubkey requires keyId=PEM-file");
      const id = value.slice(0, split);
      if (Object.hasOwn(o.publicKeys, id)) throw new CliError("duplicate keyId");
      const pemFile = value.slice(split + 1);
      const pem = await readInput("--pubkey", pemFile);
      try {
        o.publicKeys[id] = createPublicKey(pem);
      } catch {
        throw new CliError(
          `invalid --pubkey file: ${JSON.stringify(resolve(callerDirectory, pemFile))}`,
        );
      }
    } else if (arg === "--tsa-ca") {
      await readInput("--tsa-ca", value);
      o.tsaCaFiles.push(resolve(callerDirectory, value));
    } else {
      if (o.expect) throw new CliError("duplicate --expect");
      const match = /^([1-9]\d*):([a-f0-9]{64})$/.exec(value);
      if (!match || !Number.isSafeInteger(Number(match[1])))
        throw new CliError("--expect requires safe seq:SHA-256-hex");
      o.expect = { seq: Number(match[1]), headHash: match[2]! };
    }
  }
  if (!o.tsaCaFiles.length) {
    const directory = fileURLToPath(new URL("../../tsa-roots/", import.meta.url));
    try {
      o.tsaCaFiles = (await readdir(directory))
        .filter((f) => f.endsWith(".pem"))
        .sort()
        .map((f) => join(directory, f));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  const result = await verifyAuditExport(await readInput("<export>", file), o);
  console.log(
    result.ok
      ? `通过：${result.records} 条记录，${result.anchors} 个锚定`
      : `失败：seq ${result.brokenAt?.seq} · ${result.brokenAt?.reason}`,
  );
  console.log(`没锚定的记录条数：${result.unanchoredTail}`);
  if (!o.expect) console.log("没有库外基准，删掉最近的记录查不出来");
  if (!result.ok) process.exitCode = 1;
}
main().catch((error: unknown) => {
  // 不输出子进程异常的整段 stdout/stderr 或审计内容。
  console.error(
    error instanceof CliError
      ? `audit:verify 失败：${error.message}`
      : "audit:verify 失败：检查参数、文件和 OpenSSL 3（OPENSSL_BIN）；锚定需要 --tsa-ca 根证书。",
  );
  process.exitCode = 1;
});
