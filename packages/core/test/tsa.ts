import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export function findOpenSsl3(): string {
  for (const bin of [
    process.env.OPENSSL_BIN,
    "openssl",
    "/opt/homebrew/bin/openssl",
    "/usr/local/opt/openssl@3/bin/openssl",
  ]) {
    if (!bin) continue;
    try {
      const version = execFileSync(bin, ["version"], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      });
      const match = /^OpenSSL (\d+)\./.exec(version);
      if (match && Number(match[1]) >= 3) return bin;
    } catch {
      /* try next local installation */
    }
  }
  throw new Error("OpenSSL 3 required for TSA tests; set OPENSSL_BIN");
}

/** P5: EC P-256 root + critical timeStamping leaf, generated locally per test suite. */
export function createTestTsa(o: { validitySeconds?: number } = {}) {
  const opensslBin = findOpenSsl3();
  const directory = mkdtempSync(join(tmpdir(), "mortise-test-tsa-"));
  const run = (args: string[]) =>
    execFileSync(opensslBin, args, {
      cwd: directory,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  try {
    run([
      "req",
      "-x509",
      "-newkey",
      "ec",
      "-pkeyopt",
      "ec_paramgen_curve:P-256",
      "-nodes",
      "-keyout",
      "root.key",
      "-out",
      "root.pem",
      "-days",
      "30",
      "-subj",
      "/CN=mortise-test-root",
      "-addext",
      "basicConstraints=critical,CA:TRUE",
      "-addext",
      "keyUsage=critical,keyCertSign,cRLSign",
    ]);
    run([
      "req",
      "-newkey",
      "ec",
      "-pkeyopt",
      "ec_paramgen_curve:P-256",
      "-nodes",
      "-keyout",
      "tsa.key",
      "-out",
      "tsa.csr",
      "-subj",
      "/CN=mortise-test-tsa",
    ]);
    writeFileSync(
      join(directory, "ext.cnf"),
      "basicConstraints=CA:FALSE\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=critical,timeStamping\n",
    );
    let expiresAt: number | undefined;
    if (o.validitySeconds !== undefined) {
      const asnTime = (ms: number) =>
        new Date(ms).toISOString().replace(/[-:]/g, "").replace("T", "").slice(0, 14) + "Z";
      expiresAt = Math.floor(Date.now() / 1000) * 1000 + o.validitySeconds * 1000;
      writeFileSync(join(directory, "ca-index"), "");
      writeFileSync(join(directory, "ca-serial"), "01\n");
      writeFileSync(
        join(directory, "ca.cnf"),
        `[ca]\ndefault_ca=test\n[test]\ndatabase=${directory}/ca-index\nserial=${directory}/ca-serial\nnew_certs_dir=${directory}\ncertificate=${directory}/root.pem\nprivate_key=${directory}/root.key\ndefault_md=sha256\npolicy=test_policy\n[test_policy]\ncommonName=supplied\n`,
      );
      // ca -enddate 在 OpenSSL 3.0 也可用，避免测试隐含要求 3.4+ 的 x509 -not_after。
      run([
        "ca",
        "-batch",
        "-notext",
        "-config",
        "ca.cnf",
        "-in",
        "tsa.csr",
        "-out",
        "tsa.pem",
        "-startdate",
        asnTime(Date.now() - 1000),
        "-enddate",
        asnTime(expiresAt),
        "-extfile",
        "ext.cnf",
      ]);
    } else {
      run([
        "x509",
        "-req",
        "-in",
        "tsa.csr",
        "-CA",
        "root.pem",
        "-CAkey",
        "root.key",
        "-CAcreateserial",
        "-out",
        "tsa.pem",
        "-days",
        "30",
        "-extfile",
        "ext.cnf",
      ]);
    }
    writeFileSync(join(directory, "serial"), "01\n");
    writeFileSync(
      join(directory, "ts.cnf"),
      `[ tsa ]\ndefault_tsa = t1\n[ t1 ]\ndir = ${directory}\nserial = $dir/serial\nsigner_cert = $dir/tsa.pem\nsigner_key = $dir/tsa.key\nsigner_digest = sha256\ndefault_policy = 1.2.3.4.1\ndigests = sha256\naccuracy = secs:1\nordering = yes\ness_cert_id_alg = sha256\n`,
    );
    let n = 0;
    return {
      directory,
      expiresAt,
      opensslBin,
      caFile: join(directory, "root.pem"),
      reply(query: Uint8Array) {
        const q = `q${n}.tsq`,
          r = `r${n++}.tsr`;
        writeFileSync(join(directory, q), query);
        run(["ts", "-reply", "-queryfile", q, "-config", "ts.cnf", "-out", r]);
        const info = run(["ts", "-reply", "-in", r, "-text"]);
        const timestamp = /^Time stamp: (.+)$/m.exec(info)?.[1];
        if (!timestamp) throw new Error("TSA receipt has no timestamp");
        return {
          response: readFileSync(join(directory, r)),
          genTime: new Date(timestamp).toISOString(),
        };
      },
      stamp(headHash: string) {
        if (!/^[a-f0-9]{64}$/.test(headHash)) throw new Error("invalid SHA-256 digest");
        const q = `q${n}.tsq`,
          r = `r${n++}.tsr`;
        run(["ts", "-query", "-digest", headHash, "-sha256", "-cert", "-out", q]);
        run(["ts", "-reply", "-queryfile", q, "-config", "ts.cnf", "-out", r]);
        const info = run(["ts", "-reply", "-in", r, "-text"]);
        const timestamp = /^Time stamp: (.+)$/m.exec(info)?.[1];
        if (!timestamp) throw new Error("TSA receipt has no timestamp");
        return {
          response: readFileSync(join(directory, r)),
          genTime: new Date(timestamp).toISOString(),
        };
      },
      close() {
        rmSync(directory, { recursive: true, force: true });
      },
    };
  } catch (error) {
    rmSync(directory, { recursive: true, force: true });
    throw error;
  }
}
