import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createFeishuApprovalBridge } from "../../../connectors/src/feishu-approval.js";
import { parseRequestConfig } from "../config.js";
import { feishuApprovalEnvProblem } from "../feishu-approval-config.js";
import { callbackUrl } from "../feishu-approval.js";
import { readSystemsConfigFile } from "../runtime-config.js";
import { loadSystemsConfig } from "../systems.js";

/**
 * Create or update the Feishu approval definition, then print its code and a newline, nothing
 * else. Reads the same configuration files as serve; needs the first three Feishu secrets.
 */
export async function runFeishuApprovalSetup(
  env: NodeJS.ProcessEnv,
  io: { out(text: string): void; err(text: string): void },
  fetchImpl?: typeof fetch,
): Promise<0 | 1> {
  let approvalBaseUrl: string;
  let systems: ReturnType<typeof loadSystemsConfig>;
  try {
    if (!env.SERVER_CONFIG_FILE)
      throw new Error("configuration rejected: missing_env SERVER_CONFIG_FILE");
    const raw = readFileSync(resolve(env.INIT_CWD || process.cwd(), env.SERVER_CONFIG_FILE));
    approvalBaseUrl = parseRequestConfig(raw).approvalBaseUrl;
    const systemsConfig = readSystemsConfigFile(env);
    systems = loadSystemsConfig(systemsConfig ?? JSON.stringify({ systems: [] }));
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    io.err(
      `${message.startsWith("configuration rejected:") ? message : "configuration rejected"}\n`,
    );
    return 1;
  }
  const config = systems.feishuApproval;
  if (!config) {
    io.err("configuration rejected: feishuApproval: missing\n");
    return 1;
  }
  const wrong = feishuApprovalEnvProblem(env, 3);
  if (wrong) {
    io.err(`configuration rejected: ${wrong.reason} ${wrong.name}\n`);
    return 1;
  }
  const bridge = createFeishuApprovalBridge({
    appId: config.appId,
    env,
    ...(fetchImpl ? { fetch: fetchImpl } : {}),
  });
  try {
    const { approvalCode } = await bridge.setup(callbackUrl(approvalBaseUrl));
    io.out(`${approvalCode}\n`);
    return 0;
  } catch (error) {
    // The bridge's errors are a reason word and at most a Feishu code; anything else is dropped.
    const message =
      error instanceof Error && /^feishu_[a-z_]+( \d+)?$/.test(error.message)
        ? error.message
        : "feishu_failed";
    io.err(`${message}\n`);
    return 1;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  process.exitCode = await runFeishuApprovalSetup(process.env, {
    out: (text) => void process.stdout.write(text),
    err: (text) => void process.stderr.write(text),
  });
