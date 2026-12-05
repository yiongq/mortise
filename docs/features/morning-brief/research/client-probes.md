# 探针 P2、P3 和沙箱联网的记录（2026-12-06）

环境：macOS，Claude Code 2.1.337，Codex 0.169.1，Python 3.12。所有文件放在会话的临时目录里，不在仓库里；凭据是现生成的一次性测试值，没打印、没进仓库。

## 服务端
本机的 Postgres 要口令、拿不到，所以没起完整的 Mortise，而是写了一个探针脚本：用 `packages/server/src/http.ts` 的 `createHttpServer`，平台凭证和调用者令牌按真的规则验证；集成只开一个工具 `feishu_site_profile_search`，不配服务账号；治理层是桩，回显核验出的调用者（`userId`、`role`）。服务端每收到一个请求，就记下两个请求头对不对（只记「对 / 不对 / 没有」，不记值）。
- 只带平台凭证：401。带调用者令牌：200，回显角色 `supervisor`。

## P2 · Claude Code
骨架：仓库根形状的 `.claude-plugin/marketplace.json`（name `mortise`），`skill-packs/manufacturing/` 里放 `plugin.json`（name `mortise-manufacturing`）、spec 第 3 节原样的 `.mcp.json`、一个只写了 frontmatter 和一句话的 `skills/morning-plant-pulse/SKILL.md`。
1. `claude plugin validate skill-packs/manufacturing`、`claude plugin validate .`：都通过，只有缺 author、市场描述的警告。插件目录的上架检查另报缺 README、LICENSE（实施时本来就有）。
2. 在仓库外的空目录：`claude plugin marketplace add <骨架目录> --scope local`，`claude plugin install mortise-manufacturing@mortise --scope local`：都成功，只写了这个目录的 `.claude/settings.local.json`。
3. 设好三个环境变量后 `claude mcp list`：`plugin:mortise-manufacturing:mortise ... ✔ Connected`；服务端记两个请求头都对。
4. `claude -p "出一下昨天的晨报" --allowedTools mcp__plugin_mortise-manufacturing_mortise__feishu_site_profile_search`：技能被触发，工具调到了，回复里原样带回 `role: supervisor`。
5. 去掉 `MORTISE_ACTOR_TOKEN` 再 `claude mcp list`：服务端收到的请求头是字面的 `${MORTISE_AC…`，回 401，Claude Code 显示 Failed to connect。

## P3 · Codex
技能目录拷进测试目录的 `.agents/skills/morning-plant-pulse/`，MCP 用命令行临时配：
```
codex exec -c 'mcp_servers.mortise.url="http://127.0.0.1:<端口>/mcp"' \
  -c 'mcp_servers.mortise.bearer_token_env_var="MORTISE_PLATFORM_TOKEN"' \
  -c 'mcp_servers.mortise.env_http_headers={"X-Actor-Token"="MORTISE_ACTOR_TOKEN"}' \
  -c 'mcp_servers.mortise.default_tools_approval_mode="approve"' "出一下昨天的晨报"
```
- 不加最后一个 `-c` 时：Codex 读了 SKILL.md、发起了工具调用，被拒，报 `MCP tool call requires approval, but approval policy is never`。
- 加上以后：工具调到了，回显 `role: supervisor`。
- `codex exec` 不把标准输入接到 `/dev/null` 时会一直等输入（显示 `Reading additional input from stdin...`）。

## 沙箱里跑取数脚本
用一个 10 行的 Python 脚本模仿取数：`urllib` 带两个请求头 POST 一次工具接口，把结果写成文件。
- Codex `--sandbox workspace-write`：`URLError: [Errno 1] Operation not permitted`。加 `-c 'sandbox_workspace_write.network_access=true'` 后：成功，写出文件。
- Claude Code（owner 的全局设置开着沙箱）连本机地址：成功。
- 在开着沙箱的 Claude Code 会话里连外部主机（测的是 `https://github.com`，它在 owner 沙箱的 `allowedDomains` 里；不在名单里的主机没测）：不经代理直连报 `[Errno 8] nodename nor servname provided`（域名解析都被拦）；经环境变量里的代理（`127.0.0.1` 上的端口，带一次性用户名口令）成功。`NO_PROXY` 含 `localhost`、`127.0.0.1`、`::1` 和私有网段。
