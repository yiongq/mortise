import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { demoCompose } from "./compose-command.mjs";

const script = (name) => fileURLToPath(new URL(name, import.meta.url));
const timeout = 300_000;
const showProgress = process.argv.includes("--progress");
const reportRequested = process.argv.includes("--report");
function progress(message) {
  if (showProgress) process.stdout.write(`${message}\n`);
}

let stage = "setup";
let directory;
let project;
let failed = false;
let report;

function command(bin, args, options = {}) {
  const result = spawnSync(bin, args, {
    encoding: "utf8",
    maxBuffer: 1024 * 1024,
    timeout,
    stdio: ["ignore", "pipe", "pipe"],
    ...options,
  });
  if (result.status !== 0 || result.error) throw new Error("demo stage failed");
  return result.stdout;
}

function compose(...args) {
  const instruction = demoCompose(directory, args);
  return command("docker", instruction.args, { env: instruction.env });
}

function tool(name, ...args) {
  const result = spawnSync(process.execPath, [script(name), directory, ...args], {
    encoding: "utf8",
    maxBuffer: 1024 * 1024,
    timeout,
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (result.status !== 0 || result.error) {
    if (name === "check-stop.mjs") {
      const phase =
        /^Synthetic shutdown check failed at (lock acquisition|request lock wait|in-flight stop|serve restart|worker idle stop|worker restart|serve idle stop|serve final restart)\.$/m.exec(
          result.stderr ?? "",
        )?.[1];
      if (phase) stage = `shutdown: ${phase}`;
    }
    throw new Error("demo stage failed");
  }
  return result.stdout;
}

function sql(query) {
  return compose(
    "exec",
    "-T",
    "db",
    "psql",
    "-U",
    "postgres",
    "-d",
    "mortise_demo",
    "-Atc",
    query,
  ).trim();
}

function openssl3() {
  for (const candidate of [
    process.env.OPENSSL_BIN,
    "openssl",
    "/opt/homebrew/bin/openssl",
    "/usr/local/opt/openssl@3/bin/openssl",
  ]) {
    if (!candidate) continue;
    const result = spawnSync(candidate, ["version"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    const match = /^OpenSSL (\d+)\./.exec(result.stdout ?? "");
    if (result.status === 0 && match && Number(match[1]) >= 3) return candidate;
  }
  throw new Error("OpenSSL 3 required");
}

async function health() {
  const originalStage = stage;
  const deadline = Date.now() + 30_000;
  let failedAt = "live";
  while (Date.now() < deadline) {
    try {
      let healthy = true;
      for (const route of ["live", "ready"]) {
        failedAt = route;
        const response = await fetch(`http://127.0.0.1:18080/health/${route}`, {
          signal: AbortSignal.timeout(5000),
        });
        if (response.status !== 200) {
          healthy = false;
          break;
        }
      }
      if (healthy) {
        failedAt = "worker";
        healthy =
          compose(
            "exec",
            "-T",
            "worker",
            "node",
            "--import",
            "tsx",
            "src/cli/worker.ts",
            "health",
          ).trim() === "ok";
      }
      if (healthy) return;
    } catch {
      // A newly restarted process may not be reachable yet.
    }
    await new Promise((done) => setTimeout(done, 500));
  }
  stage = `${originalStage}: ${failedAt}`;
  throw new Error("demo health failed");
}

async function anchor() {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (Number(sql("SELECT count(*) FROM mortise.audit_anchors WHERE tenant_id='demo-tenant'")) > 0)
      return;
    await new Promise((done) => setTimeout(done, 500));
  }
  throw new Error("synthetic audit anchor missing");
}

function save(directoryName, filename, content) {
  const path = join(directoryName, filename);
  writeFileSync(path, content, { flag: "wx", mode: 0o600 });
  chmodSync(path, 0o600);
}

function cleanup() {
  let cleaned = true;
  if (project) {
    try {
      const instruction = demoCompose(directory, ["down", "-v", "--remove-orphans"]);
      const down = spawnSync("docker", instruction.args, {
        stdio: "ignore",
        timeout,
        env: instruction.env,
      });
      if (down.status !== 0 || down.error) cleaned = false;
    } catch {
      cleaned = false;
    }
    const containers = spawnSync(
      "docker",
      [
        "ps",
        "-a",
        "--format",
        "{{.Names}}",
        "--filter",
        `label=com.docker.compose.project=${project}`,
      ],
      { encoding: "utf8" },
    );
    const volumes = spawnSync("docker", ["volume", "ls", "--format", "{{.Name}}"], {
      encoding: "utf8",
    });
    if (
      containers.status !== 0 ||
      containers.stdout.trim() ||
      volumes.status !== 0 ||
      volumes.stdout.split("\n").some((name) => name.startsWith(`${project}_`))
    )
      cleaned = false;
  }
  if (directory) {
    try {
      const root = realpathSync(tmpdir());
      if (
        directory.startsWith(`${root}${sep}`) &&
        /^mortise-demo-[A-Za-z0-9]+$/.test(basename(directory))
      )
        rmSync(directory, { recursive: true, force: true });
      else cleaned = false;
    } catch {
      cleaned = false;
    }
  }
  return cleaned;
}

try {
  progress("Preparing an isolated run with synthetic data and a local timestamp service.");
  openssl3();
  const output = command(process.execPath, [script("setup.mjs")]);
  const match = /^Demo files: (.+)\n$/.exec(output);
  if (!match) throw new Error("demo setup failed");
  directory = realpathSync(resolve(match[1]));
  project = demoCompose(directory, []).project;

  stage = "build";
  progress("[1/5] Building the demo image. The first build may take a few minutes.");
  compose("config", "--quiet");
  compose("build", "serve");
  stage = "install";
  progress("[2/5] Starting PostgreSQL, the timestamp service, Mortise and its worker.");
  tool("stage-volumes.mjs");
  compose("up", "-d", "--wait", "--wait-timeout", "90", "db");
  compose("run", "--rm", "bootstrap");
  compose("up", "-d", "--wait", "--wait-timeout", "90", "tsa", "serve", "worker");
  await health();

  stage = "MCP closed loop";
  progress("[3/5] Requesting a write over MCP. A local demo operator approves it automatically.");
  tool("issue-tokens.mjs");
  if (reportRequested) {
    const { id, first, retry, rows } = JSON.parse(tool("smoke.mjs", "--report"));
    report = { id, first, retry, rows };
  } else {
    tool("smoke.mjs");
  }
  progress("      Write: pending -> approved -> ok. Retry: replayed. Read: secret field omitted.");

  stage = "audit export";
  progress("[4/5] Exporting the audit trail and verifying signatures and timestamps offline.");
  await anchor();
  const baseline = sql(
    "SELECT seq::text || ':' || hash FROM mortise.audit_heads WHERE tenant_id='demo-tenant'",
  );
  if (!/^[1-9][0-9]*:[a-f0-9]{64}$/.test(baseline)) throw new Error("synthetic baseline missing");
  save(directory, "baseline", `${baseline}\n`);
  compose(
    "exec",
    "-T",
    "serve",
    "node",
    "--import",
    "tsx",
    "src/cli/audit-export.ts",
    "--tenant",
    "demo-tenant",
    "--output",
    "/tmp/demo-audit.jsonl",
  );
  command("docker", [
    "cp",
    `${project}-serve-1:/tmp/demo-audit.jsonl`,
    join(directory, "demo-audit.jsonl"),
  ]);
  chmodSync(join(directory, "demo-audit.jsonl"), 0o600);
  command("docker", ["cp", `${project}-tsa-1:/run/tsa-public/.`, join(directory, "tsa-public")]);
  const roots = readdirSync(join(directory, "tsa-public")).filter((name) =>
    /^root-[a-f0-9]{16}\.pem$/.test(name),
  );
  if (roots.length === 0) throw new Error("synthetic TSA root missing");
  for (const name of roots) chmodSync(join(directory, "tsa-public", name), 0o600);
  command(process.execPath, [script("verify-export.mjs"), directory], {
    env: { ...process.env, OPENSSL_BIN: openssl3() },
  });

  const verifiedThrough = baseline.split(":")[0];
  if (reportRequested) report.verifiedThrough = verifiedThrough;
  progress(`      Verified the audit chain through record ${verifiedThrough}.`);

  stage = "failure logs";
  progress("[5/5] Testing failure logs, graceful shutdown and restart. This takes a moment.");
  tool("check-logs.mjs");
  stage = "shutdown";
  tool("check-stop.mjs");
  stage = "post-stop health";
  compose("up", "-d", "--wait", "--wait-timeout", "30", "worker", "serve");
  await health();
  process.stdout.write("Synthetic image, MCP, audit and shutdown checks passed.\n");
} catch {
  failed = true;
  process.stderr.write(`Synthetic demo verification failed at ${stage}.\n`);
  if (showProgress) {
    const hint = {
      setup: "Check OpenSSL 3 (OPENSSL_BIN) and use a writable temp directory outside the repo.",
      build:
        "Check docker info, docker compose version and access to image and package registries.",
      install: "Check that tar is available and 127.0.0.1:18080 is free.",
    }[stage];
    if (hint) process.stderr.write(`${hint}\n`);
  }
} finally {
  let clean = false;
  try {
    clean = cleanup();
  } catch {
    clean = false;
  }
  if (!clean) {
    process.stderr.write("Synthetic demo cleanup failed.\n");
    failed = true;
  } else {
    process.stdout.write("Synthetic demo containers, volumes and local files removed.\n");
  }
  if (failed) process.exitCode = 1;
}

if (reportRequested && !failed) {
  try {
    const { renderReport } = await import("./report.mjs");
    const html = renderReport(report);
    const reports = script("../../../reports");
    mkdirSync(reports, { recursive: true, mode: 0o700 });
    if (realpathSync(reports) !== reports) throw new Error("unexpected report directory");
    const filename = `${report.id}.html`;
    save(reports, filename, html);
    process.stdout.write(`Report: ${join(reports, filename)}\n`);
  } catch {
    process.stderr.write("Synthetic demo report failed.\n");
    process.exitCode = 1;
  }
}
