# Mortise 制造技能包

`mortise-manufacturing`：给工厂用的 AI 技能，读写企业数据都经 Mortise。Mortise 按调用者本人的权限判定、抹掉看不到的字段、写操作先审批、每一步记进签名审计链。

技能改编自 Anthropic 的 [Claude for Manufacturing](https://github.com/anthropics/claude-plugins-official/tree/0222014ee4c005916dd3662a736fa3d0409b89ab/plugins/claude-for-manufacturing)（Apache-2.0，提交 `0222014`），许可证全文见 [LICENSE](LICENSE)，逐个文件的出处见仓库根的 `NOTICE`。技能目录名沿用上游的英文名。

## 技能

### `morning-plant-pulse` 晨报

说「出一下昨天的晨报」：按你本人的权限读 8 张表，算出产量对计划、停机两种排名、拖期和数据问题，由技能自带的脚本出一页能在浏览器里直接打开的 `brief-output/晨报-<厂>-<生产日>.html`，回复是 200 字以内的摘要和这个文件的路径。只读。上游同名技能还发布看板、存日记录、做趋势，这里都不做（这些靠 Claude 自己的 Artifact 工具，别的客户端没有）。

要在 Mortise 集成里开的工具（只开这 8 个查询工具，不开写工具）：

- `feishu_site_profile_search`
- `feishu_assets_search`
- `feishu_parts_search`
- `feishu_production_work_orders_search`
- `feishu_plan_search`
- `feishu_production_output_search`
- `feishu_downtime_events_search`
- `feishu_maintenance_work_orders_search`

工具名是 `<前缀><表名>_search`，前缀默认 `feishu_`，可用环境变量 `MORTISE_TOOL_PREFIX` 改。

### `breakdown-diagnosis` 故障诊断并起草保养工单

说「3 号焊线机又断线了，帮我看看」：按你本人的权限读 5 张表，先报安全隐患，再按可能性排出原因，每条引用旧工单号；然后起草一张「计划保养」工单，你看过整张草稿说「提交」后，经 Mortise 审批写进维修保养工单表。完整的诊断记录存成 `breakdown-output/诊断记录-<设备编号>-<防重值前 8 位>.json`，回复里只给路径，不贴原始 JSON。写操作的约定（防重值、待批、冲突怎么处理）见 [shared/write-protocol.md](shared/write-protocol.md)，包里写数据的技能都照它。

要在 Mortise 集成里开的工具（5 个查询加 1 个写工具；`mortise_approval_status` 是 Mortise 内置的，不用开）：

- `feishu_site_profile_search`
- `feishu_assets_search`
- `feishu_downtime_events_search`
- `feishu_maintenance_work_orders_search`
- `feishu_pm_plans_search`
- `feishu_maintenance_work_orders_create`

写工具要在角色配置里配审批（演示配置的 `technician` 角色就是这样），审批人在飞书审批里批（系统配置要有 `feishuApproval`，演示配置里有样例）；用调用者令牌登录的 Mortise 审批页只能看。

## 用浏览器授权接入

服务端启用 `oauth.authorizationServer` 后，支持动态注册的客户端只需填写 Mortise 的 `/mcp` 地址。首次连接时，在浏览器里登录并确认授权。

选一组命令，把示例地址换成你的服务地址。新连接取名 `mortise-oauth`，和插件内置的 `mortise` 区分开，不要给新连接加旧的两个请求头。

```bash
# Claude Code
claude mcp add --transport http mortise-oauth https://mortise.example.com/mcp
claude mcp login mortise-oauth

# Codex
codex mcp add mortise-oauth --url https://mortise.example.com/mcp
```

Codex 添加时会发起授权。如果终端显示登录链接，请在浏览器里打开它。已添加连接但尚未登录时，可运行 `codex mcp login mortise-oauth`。在浏览器里登录后，核对客户端名称、跳回地址和工具权限再点「允许」。客户端可以自行填写名称。跳回本机时，只批准自己刚发起的连接。拒绝后如果 Codex 再次请求授权，可以继续拒绝或退出命令。已允许的连接可在服务的 `/oauth/grants` 页面撤销。

晨报和保养工单的 Python 脚本单独取数。在服务的 `/oauth/personal-token` 页面生成个人取数令牌，在启动客户端前设置 `MORTISE_URL`（不带 `/mcp`）和 `MORTISE_PERSONAL_TOKEN`。个人令牌只能查询允许读取的表，不能发起写入或查询审批状态。它非空时脚本只发送这一项凭据，失效后也不会切换到旧凭据。不要把令牌发给 AI 或写进仓库。

## 先准备

以下是保留给演示和旧集成的双凭证接法。

- Python 3.9 以上（脚本只用标准库）。
- 一个 Mortise 服务，集成里开了上面的工具，**不配服务账号**：只带平台凭证、不带调用者令牌的请求一律拒绝，否则拿到平台凭证的人不带令牌就能用服务账号的权限。演示配置见 [examples/](examples/)。
- 三个环境变量，在启动客户端之前设好：

| 变量                     | 是什么                                                                                                                   |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------ |
| `MORTISE_URL`            | Mortise 地址，只写到主机和端口（不带路径），`https://` 开头；只有本机（`localhost`、`127.0.0.1`、`[::1]`）允许 `http://` |
| `MORTISE_PLATFORM_TOKEN` | 集成的平台凭证                                                                                                           |
| `MORTISE_ACTOR_TOKEN`    | 你本人的调用者令牌，最长 1 小时有效，过期要重签、重启客户端                                                              |
| `MORTISE_TOOL_PREFIX`    | 可选，工具名前缀，默认 `feishu_`                                                                                         |

凭据只放环境变量，不写进任何文件。

## 装法

### Claude Code

```bash
claude plugin marketplace add yiongq/mortise
```

```bash
claude plugin install mortise-manufacturing@mortise
```

本地克隆时，第一条换成仓库目录的路径（以 `./` 或 `/` 开头）。开发时也可以直接 `claude --plugin-dir skill-packs/manufacturing`。

包里的 `.mcp.json` 会带上 Mortise 的 MCP 服务，地址和两个请求头取上面三个环境变量。变量没设时 Claude Code 不报错，只是连不上（`claude mcp list` 里显示连接失败）。

开着 Claude Code 沙箱、Mortise 又不在本机时，要把 Mortise 的主机加进沙箱设置的 `allowedDomains`：沙箱里的命令只能经它自己在本机的代理出网，取数脚本只在 https 地址遇到本机回环代理时才走代理。

### Codex

把技能目录拷或链接到 `~/.agents/skills/`：

```bash
ln -s "$PWD/skill-packs/manufacturing/skills/morning-plant-pulse" ~/.agents/skills/morning-plant-pulse
```

在 `~/.codex/config.toml` 加 Mortise 的 MCP 服务（`url` 这里不展开环境变量，写字面地址）：

```toml
[mcp_servers.mortise]
url = "https://mortise.example.com/mcp"
bearer_token_env_var = "MORTISE_PLATFORM_TOKEN"
env_http_headers = { "X-Actor-Token" = "MORTISE_ACTOR_TOKEN" }
# 用 codex exec 时要放行这个服务的工具；交互式使用时 Codex 会问你
default_tools_approval_mode = "approve"

# 取数脚本要联网。注意：这会放开整个 workspace-write 沙箱的联网，不只取数脚本
[sandbox_workspace_write]
network_access = true
```

### 别的客户端

WorkBuddy 等还没测过，不承诺。

## 产出放哪

技能只往你的工作目录里这几个目录写：晨报是取数目录 `mortise-export/` 和 `brief-output/`，故障诊断是取数目录 `breakdown-data/` 和 `breakdown-output/`（诊断记录）。把它们加进你工作目录的 `.gitignore`：

```gitignore
mortise-export/
brief-output/
breakdown-data/
breakdown-output/
```

## 目录

- `skills/<技能目录名>/`：每个技能自带要用的一切，单拷一个目录也能用。
- `shared/`：几个技能共用的文件的源头，客户端不直接读；拷进各技能目录（`shared/scripts/x` → 技能里的 `scripts/x`，`shared/x.md` → 技能里的 `reference/x.md`），测试保证逐字节相同。
- `examples/`：演示用的系统配置和集成配置。
  - `systems.json`：用 `SYSTEMS_CONFIG_FILE` 指给 Mortise，接飞书多维表格的表（别名等于表名），要环境变量 `FEISHU_APP_SECRET`；`appId`、`appToken`、`tableId` 是占位符，换成你的。`feishuApproval` 一段让主管在飞书里批，配了它还要 `FEISHU_APPROVAL_CALLBACK_TOKEN`、`FEISHU_APPROVAL_CALLBACK_KEY`、`FEISHU_APPROVAL_CONTEXT_KEY` 三个环境变量（每个至少 32 个字符），`approvalCode`、`feishuUserId`、`sub` 也是占位符；怎么建审批定义、拿到 `approvalCode`，见 docs/ops/runbook.md「接飞书审批」。
  - `request-config.json`：用 `SERVER_CONFIG_FILE` 指给 Mortise。同目录要有 `keygen` 生成的 `jwks.json`，`credentialSha256` 换成 `generate-credential` 的输出。集成 `morning-plant-pulse` 只开晨报的 8 个查询工具、不配服务账号；角色 `supervisor`（主管，8 张表都能看，能审批）和 `shift_lead`（班组长，看不到维修工单，`std_cost` 被抹掉）。调用者令牌用 `mint-token` 签发。

## 新写的文件

这些文件是本仓库新写的，不是改编自上游，没有出处行：

- `README.md`
- `shared/scripts/mortise_fetch.py`
- `skills/morning-plant-pulse/scripts/mortise_fetch.py`
- `skills/morning-plant-pulse/scripts/render_page.py`
- `skills/breakdown-diagnosis/scripts/facts.py`
- `skills/breakdown-diagnosis/scripts/draft.py`
- `skills/breakdown-diagnosis/scripts/mortise_fetch.py`
