# morning-brief · evidence

这里放这份 spec 依赖的第三方事实，和动手前先跑的探针。探针是动手前先做的小实验，每个都事先写好「结果是 X 就改什么」。调研的原始材料在旁边的 `research/`。

## 事实

### E1 · 上游插件的结构和许可证
结论：Claude for Manufacturing 在 `anthropics/claude-plugins-official` 的 `plugins/claude-for-manufacturing/`，2026-12-06 读的是提交 `0222014`（2026-12-04）；和 factory-demo-data 读的 `e0ab6e5` 相比这个目录没有任何改动。顶层是 `.claude-plugin/plugin.json`（name `claude-for-manufacturing`，version 1.0.0）、`.claude-plugin/icon.png`、`.mcp.json`（只声明 Fusion 一个 HTTP 型 MCP 服务，地址里用 `${FUSION_MCP_PORT:-27182}`）、`.gitignore`、`LICENSE`（Apache-2.0 全文）、`README.md`、`shared/`、`skills/`（17 个目录）。README 写明是参考实现、不维护、不收贡献，本地运行写 `claude --plugin-dir .`。插件里的文件没有版权文件头，也没有 NOTICE 文件；`grep -rl "Copyright\|SPDX"` 只命中 `LICENSE`。
一手来源：[plugins/claude-for-manufacturing @ 0222014](https://github.com/anthropics/claude-plugins-official/tree/0222014ee4c005916dd3662a736fa3d0409b89ab/plugins/claude-for-manufacturing)
核查：2026-12-06 起草的 agent 稀疏检出后逐个文件看过。
什么时候重核：实施第一步开工前，比对上游有没有新提交。

### E2 · 上游晨报是三段链，看板和日记录靠 Claude 的 Artifact 工具
结论：`skills/morning-plant-pulse/` 有 `SKILL.md`、`reference/`（`compute-engine.md`、`operations-dashboard.md`、`short-page.md`）、`scripts/`（`pulse_compute.py` 约 13 万字节、`render_short.py`）。`SKILL.md` 写它是「Chain 3」：`data-consolidate` → `daily-production-report` → 发布；没有审批关卡，因为不写任何业务系统；看板发布、日记录存取用 `Artifact`、`ArtifactData` 工具，工具不在就退回「页面放在对话里，并说明看板没更新」；第一步要跑 `shared/scripts/plant_setup.py find` 找工厂设置；不自己定时，由宿主触发；停机原因大多是「Other」时要单列成一条发现。
一手来源：同 E1，`skills/morning-plant-pulse/SKILL.md` 的「Inputs」「The three steps」「Approval gates」「Degradation」「Edge cases」各节。
核查：同 E1。
什么时候重核：同 E1。

### E3 · 上游计算脚本的输入输出
结论：`pulse_compute.py` 只用 Python 标准库（文档字符串写 3.9+），读一个放 CSV 或 XLSX 的文件夹，按表头认文件（`ROLES`、`ALIASES`），认不出的表头可以用 `--manifest` 指定。

写 `figures.csv`（每个数一行，算不出的写 `not computable`）、`pulse_model.json`（键有 `context`、`freshness`、`normalizations`、`today`、`periods`、`downtime`、`data_problems`、`exceptions` 等）、`day_records.json`；自检不过退出码 2。

`downtime` 下按窗口分（`day`、`week`、`month`、`window`），每个窗口里有 `ongoing`、`uncoded_events`；`data_problems` 里有 `numbered`、`count`、`waiting_on_decision.unit_conflicts`；`exceptions` 里有 `late_jobs`；每一天的完整性 `data_complete` 在 `day_records.json`，`pulse_model.json` 的 `freshness` 只管出晨报的那一天。上游输出里没有 `source_ref` 一类的回指，`source_refs` 是本仓库加的。`run_time` 不给时取当前时间，拖期认定跟着变。金额单位写死 `USD`。
一手来源：同 E1，`skills/morning-plant-pulse/scripts/pulse_compute.py` 文件头、`ALIASES`、`ROLES`；`skills/morning-plant-pulse/reference/compute-engine.md`。
核查：同 E1；探针 P1 实际跑过。
什么时候重核：同 E1。

### E4 · Claude Code 插件和市场的格式、装法、校验
结论：插件清单 `.claude-plugin/plugin.json` 可选，写了只有 `name` 必需；名字以 `claude-`、`anthropic-` 开头校验报错（仍能装）。技能放插件根的 `skills/<名>/SKILL.md`。市场清单放市场根的 `.claude-plugin/marketplace.json`，必需 `name`、`owner`（含 `owner.name`）、`plugins`；每条必需 `name`、`source`，相对路径的 `source` 以 `./` 开头、不能含 `..`。装法：`/plugin marketplace add ./路径` 或 `owner/repo`，再在 shell 里 `claude plugin install <插件>@<市场>`（会话里的 `/plugin install` 只打开详情面板）；开发时 `claude --plugin-dir <目录>`。校验命令 `claude plugin validate <路径>`，不查插件里的 SKILL.md。
一手来源：[manifest-reference](https://code.claude.com/docs/en/plugins/manifest-reference.md) 节 Fields、name；[marketplace-reference](https://code.claude.com/docs/en/plugins/marketplace-reference.md)；[install](https://code.claude.com/docs/en/plugins/install.md) 节 Add a marketplace；[cli-reference](https://code.claude.com/docs/en/plugins/cli-reference.md) 节 plugin validate；[skills](https://code.claude.com/docs/en/skills.md)
核查：核实，2026-12-06 由另一个子 agent 重开来源逐条核对（`research/verification.md` 第 1–3 条）。
什么时候重核：探针 P2 跑之前；Claude Code 出大版本时。

### E5 · Claude Code 插件的 `.mcp.json` 能声明 HTTP 服务并展开环境变量
结论：`url` 和 `headers` 支持 `${VAR}`、`${VAR:-默认}`，必须写 `"type": "http"`。`ANTHROPIC_*`、云凭据、`HTTPS_PROXY`、`NPM_TOKEN` 这类变量名在远程服务的 `url`、`headers` 里一律读成空串；变量没设又没默认值时不报错，保留字面 `${VAR}` 并给警告。技能正文里 `${CLAUDE_SKILL_DIR}`、`${CLAUDE_PLUGIN_ROOT}` 只有 Claude Code 会替换。
一手来源：[mcp](https://code.claude.com/docs/en/mcp.md) 节 Environment variable expansion、Credential variables that read as empty；[skills](https://code.claude.com/docs/en/skills.md) 节 Available string substitutions
核查：核实（`research/verification.md` 第 4、5 条）；插件里的 HTTP 服务文档没有完整示例，由探针 P2 实测。
什么时候重核：P2 跑完时。

### E6 · Agent Skills 标准和 claude.ai 上传的限制
结论：只有 `SKILL.md` 必需；`name` 1–64 个字符、小写字母数字和连字符、首尾不是连字符、等于目录名；`description` 1–1024 个字符；文件引用用相对技能根的路径。claude.ai 上传的技能 frontmatter 只认 `name`、`description`、`license`、`compatibility`、`metadata`、`allowed-tools`，`name` 里 `claude`、`anthropic` 是保留词；帮助中心另写 description 不超过 200 字符，和标准的 1024 冲突，未核实以哪个为准。上游 17 个技能只用 `name`、`description`、`compatibility`，description 550–995 个字符。
一手来源：[Agent Skills specification](https://agentskills.io/specification.md)；[skills](https://code.claude.com/docs/en/skills.md) 节 Using skill frontmatter outside Claude Code；[Agent Skills overview](https://platform.claude.com/docs/en/agents-and-tools/agent-skills/overview.md)
核查：核实，200 字符那条未核实（`research/verification.md` 第 6、8 条）。
什么时候重核：要支持 claude.ai 上传时。

### E7 · Codex 的技能目录和 MCP 配置
结论：Codex CLI 从仓库里每层的 `.agents/skills`、用户的 `$HOME/.agents/skills` 加载技能（源码还兼容已弃用的 `$CODEX_HOME/skills`）；`SKILL.md` 要有 `name`、`description`。MCP 在 `~/.codex/config.toml` 的 `[mcp_servers.<名>]`，HTTP 服务用 `url`，请求头用 `http_headers`（写死）或 `env_http_headers`（取环境变量），也可以用 `bearer_token_env_var`。Codex 替不替换 `${CLAUDE_SKILL_DIR}` 这类占位符：未核实。
一手来源：[build-skills](https://learn.chatgpt.com/docs/build-skills.md) 节 Where Codex loads local skills；[extend/mcp](https://learn.chatgpt.com/docs/extend/mcp.md)；[config-reference](https://learn.chatgpt.com/docs/config-file/config-reference.md)；源码 `openai/codex` 的 `codex-rs/ext/skills/src/host_roots.rs`
核查：核实（`research/verification.md` 第 7 条）。
什么时候重核：探针 P3 跑之前。

### E8 · WorkBuddy
结论：桌面版能「添加技能 > 上传技能」装本地技能包，包是 zip 还是文件夹没写；自定义 MCP 连接器的文档指向 IDE 的 MCP 文档，那份写请求头的值不做变量展开，而同厂 CLI 的文档写支持 `${VAR}`，两份矛盾。都算未核实，这份不依赖它。
一手来源：[Skills-Market](https://www.codebuddy.cn/docs/workbuddy/From-Beginner-to-Expert-Guide/Function-Description/Skills-Market)；[Connector](https://www.codebuddy.cn/docs/workbuddy/From-Beginner-to-Expert-Guide/Function-Description/Connector)；[IDE MCP](https://www.codebuddy.cn/docs/ide/User-guide/MCP)；[CLI MCP](https://www.codebuddy.cn/docs/cli/mcp)
核查：上传技能核实，请求头未核实（`research/verification.md` 第 9 条）。
什么时候重核：owner 有 WorkBuddy 环境、补测之前。

## 探针

### P1 · 上游计算脚本原样跑演示数据
做什么：不改一个字，带列映射跑 `demo-data/factory/`，看 7 个晨报埋点认出几个。
结果是 X 就改什么：全认出 → 只加列映射，不改脚本；认出一部分 → spec 里写明要改编的中文取值和规则。
实际结果：2026-12-06 跑过，干净认出 3/7（ANS-02、07、08）；ANS-11 认出但带 10 条误报；ANS-06、10 没认出，ANS-09 只数了空白。原因是中文的工单状态、原因代码「其他」、单位「万颗」、班次。spec「接口」第 4 节因此写了要认的中文取值。命令和逐条结果见 `research/engine-probe.md`。

### E9 · 客户端沙箱对取数脚本联网的影响
结论：Codex 用 `--sandbox workspace-write` 时，沙箱里的命令默认不能联网，取数脚本连本机地址也报 `Operation not permitted`；加 `-c 'sandbox_workspace_write.network_access=true'` 后通了（写进 `config.toml` 的 `[sandbox_workspace_write] network_access = true` 是同一个键，没单独测）。这个开关放开的是整个 workspace-write 沙箱的联网，不只取数脚本。Claude Code 开着沙箱（owner 本机就开着）时，连本机地址正常；连外部主机时，直连连域名都解析不了，只有走沙箱设在 `127.0.0.1` 上的代理（环境变量 `HTTPS_PROXY` 等，带一次性的用户名口令）才通。测的主机是 `github.com`，在 owner 沙箱的 `allowedDomains` 里；不在名单里的主机经代理会不会被拒，没测，按 Claude Code 沙箱的设计推断会被拒。探针时 spec 规定取数脚本一律不走代理，所以开着沙箱的 Claude Code 连远程 Mortise 会失败；owner 2026-12-06 定 D5=A，spec 改成可以走本机回环上的 https 隧道代理。
一手来源：2026-12-06 本机实测（Codex 0.169.1、Claude Code 2.1.337），命令和输出见 `research/client-probes.md`。
核查：本机实测，没查文档。
什么时候重核：写取数脚本的 README 装法时；任一客户端的沙箱出大版本时。

### P2 · Claude Code 装本地插件并经 `.mcp.json` 连本机 Mortise
做什么：在本机起 Mortise（演示开关打开，配一个平台凭证和一个调用者令牌），设好三个环境变量，`/plugin marketplace add ./`、`claude plugin install mortise-manufacturing@mortise`，跑 `claude plugin validate skill-packs/manufacturing`，看技能列表里有没有晨报、MCP 列表里 mortise 连没连上、能不能调一个查询工具（演示连接器的 `demo_read` 就行）。只用一个最小的包骨架（plugin.json、.mcp.json、一个只有 frontmatter 的 SKILL.md），不需要晨报实现。要 owner 在场：会用到本机的 Claude Code 账号。
结果是 X 就改什么：连得上 → 不改；`headers` 不展开 → spec 第 3 节改成用插件的 `userConfig`（`${user_config.KEY}`）或让用户在 Claude Code 自己的 MCP 设置里配，README 跟着改；校验报错 → 照报错改包结构。
实际结果：2026-12-06 跑过，通了。和计划的不同之处：本机的 Postgres 要口令、拿不到，所以起的是真的 Mortise HTTP 入口和真的平台凭证、调用者令牌验证，治理层换成一个不连数据库的桩（回显核验出的调用者）；工具名用的是 `feishu_site_profile_search`，没用 `demo_read`。`claude plugin validate` 对插件和市场都通过（只有缺作者等警告；插件目录的上架检查另要 README 和 LICENSE，实施时本来就有）。在仓库外的空目录里，从本地市场 `--scope local` 装上，`claude mcp list` 显示 mortise 已连上，服务端看到两个请求头都展开成了对的值；`claude -p "出一下昨天的晨报"` 触发了技能、调到了工具，返回的调用者角色是 supervisor。调用者令牌的环境变量没设时，Claude Code 把字面的 `${MORTISE_ACTOR_TOKEN}` 发出去，Mortise 回 401，连接失败。探针的集成没配服务账号，所以这只说明「不配服务账号时不会连上」；配了服务账号时会怎样没测（spec 本来就要求晨报的集成不配服务账号）。按「结果是 X 就改什么」：连得上，第 3 节不改。记录见 `research/client-probes.md`。

### P3 · Codex 装技能目录并连本机 Mortise
做什么：同 P2 的本机 Mortise，把那个最小技能目录链接到 `~/.agents/skills/`，`~/.codex/config.toml` 加 `[mcp_servers.mortise]`、用 `env_http_headers` 带两个请求头，看 Codex 认不认得技能、能不能调查询工具。要 owner 在场。
结果是 X 就改什么：都通 → 不改；技能不认 → 查是不是 frontmatter 或链接方式的问题，改 README 的装法；请求头带不上 → 改用 `bearer_token_env_var` 加平台凭证、调用者令牌另想办法，并把这条写进「代价和已知限制」。
实际结果：2026-12-06 跑过，通了，用的是 P2 那个服务端。为了不改 owner 的全局配置，技能是拷进测试目录的 `.agents/skills/`，MCP 用 `codex exec -c` 临时配；计划里的「链接到用户级 `~/.agents/skills/`」和写进 `~/.codex/config.toml` 都没测。Codex 认出了技能并调到工具，两个请求头都对。三处要写进 README：`url` 写字面地址（探针只试了字面地址；文档没写 `url` 支持环境变量，按 E7 推断不支持）；平台凭证用 `bearer_token_env_var`，调用者令牌用 `env_http_headers`（实测通了；`env_http_headers` 把整个环境变量值当请求头，凑 `Bearer <凭证>` 要用户自己在变量里写上 `Bearer `，这是按 E7 的文档推断，没试）；`codex exec` 的审批策略是 never，工具调用会被拒，要给这个服务设 `default_tools_approval_mode = "approve"`（交互式使用时 Codex 会问用户）。另外取数脚本在 Codex 沙箱里要开联网，见 E9。按「结果是 X 就改什么」：都通，只改 README 的装法（spec 第 1 节规则 9）。
