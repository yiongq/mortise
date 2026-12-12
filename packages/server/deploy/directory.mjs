import { homedir } from "node:os";
import { join, resolve } from "node:path";

/** 本机配置目录：真实域名和全部密钥都在这里，在仓库外。 */
export function deployDirectory(env = process.env) {
  return resolve(env.DEPLOY_DIR || join(homedir(), ".mortise", "deploy"));
}
