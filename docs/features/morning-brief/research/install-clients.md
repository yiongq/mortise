# 技能包安装方式调研：原始材料（2026-12-06）

方法：只读官方文档/官方仓库源码。官方文档的 .md 孪生页（URL 后加 .md）用 curl 取原文，原文缓存在 scratchpad/raw/。
「已读原文」=我读了页面正文原文；「未核实」=没找到明确写法。短引用均 <15 词。

---------------------------------------------------------------
## 0. 被改编的源插件（claude-plugins-official/plugins/claude-for-manufacturing）实测
来源：https://github.com/anthropics/claude-plugins-official/tree/main/plugins/claude-for-manufacturing （GitHub API 目录树 + raw 文件）
- 文件：.claude-plugin/plugin.json、.mcp.json、LICENSE、README.md、shared/（*.md、contracts/、scripts/plant_setup.py）、skills/<17 个>/SKILL.md（多数带 reference/，morning-plant-pulse 带 scripts/）
- plugin.json 字段：name=claude-for-manufacturing、displayName、version、description、author{name,email}、keywords
- .mcp.json 只有一个 fusion：{"type":"http","url":"http://127.0.0.1:${FUSION_MCP_PORT:-27182}/mcp"}
- 17 个 SKILL.md 的 frontmatter 只有 name / description / compatibility 三个键（都在 Agent Skills 规范内）。
  description 长度 550–995 字符（全部 <1024，但全部 >200）；compatibility 243–491 字符（<500）。
- SKILL.md 正文用相对路径引用「skill 目录之外」的文件：`../../shared/replies.md`、`../daily-production-report/SKILL.md`
  （例：skills/morning-plant-pulse/SKILL.md）。含义（我的推断）：skill 单独拿出去（claude.ai zip、按 skill 复制到 .agents/skills）会断链。

---------------------------------------------------------------
## 1. Claude Code（官方文档 code.claude.com，当日抓取）
### 1.1 插件必需文件 / plugin.json
- 清单是可选的。来源 https://code.claude.com/docs/en/plugins/manifest-reference.md 节「Manifest file」：「The manifest is optional.」
  没有清单时按标准布局加载，插件名取自 marketplace 条目，或 --plugin-dir 时取目录名。
- 必需字段：只有 name。同页节「Fields」：「`name` is the only required key.」kebab-case；不能有空格、@、:、路径分隔符。
- 清单位置：.claude-plugin/plugin.json；其他目录（skills/ commands/ hooks/ ...）必须在插件根，不能放进 .claude-plugin/（同页「Manifest file」）。
- 其他字段（description、version、author{name 必填}、license、keywords、userConfig、mcpServers、skills ...）均可选。
- 命名限制：claude plugin validate 对以 claude-、anthropic- 开头的插件名报 Error（节「name」表格：「Starts with `claude-`, `anthropic-`...」→ Error），
  但同节写明「Claude Code still installs and loads a plugin whose name they refuse.」→ 我们的改编版不要叫 claude-for-manufacturing。
- 校验命令：`claude plugin validate ./my-plugin`（同页「Validate the manifest」）。
### 1.2 skills 目录约定
- 标准布局表（manifest-reference.md 节「Standard layout」）：Skills 默认位置 skills/，「One `<name>/SKILL.md` per skill.」
- plugin.json 的 skills 字段可再加目录，「Adds to the default」（节「How each key combines with its default location」）。
- 技能放置位置总表（https://code.claude.com/docs/en/skills.md 节「Choose where skills load」）：
  个人 ~/.claude/skills/<name>/SKILL.md；项目 .claude/skills/<name>/SKILL.md；插件 <plugin>/skills/<name>/SKILL.md → 命令名 /plugin-name:skill-name。
- 技能目录结构（同页节「Add supporting files」）：SKILL.md 必需；reference.md、examples.md、scripts/helper.py 任意；SKILL.md 里写链接让 Claude 按需读。
### 1.3 SKILL.md frontmatter（skills.md 节「Frontmatter reference」）
- 「All fields are optional.」只推荐 description；name 缺省取目录名；未知字段被忽略不报错。
- description：与 when_to_use 合计在技能列表里截断于 1,536 字符（「truncated at 1,536 characters in the skill listing」）。
- name：Claude Code 页没有长度/小写规则；只拒绝零宽/控制字符、私有区字符、方向控制字符、< >（节「Characters a skill name can't hold」）。
- compatibility：字符串，最多 500 字符。license、metadata 也接受。
- 其他可选键：when_to_use、argument-hint、arguments、disable-model-invocation、user-invocable、allowed-tools、disallowed-tools、model、effort、context、agent、background、hooks、paths、shell。
- 重要：节「Using skill frontmatter outside Claude Code」表：claude.ai 上传 / Skills API / package_skill.py 只允许 name、description、license、compatibility、metadata、allowed-tools；
  多出任何键是硬错误（页面给出报错示例 "Unexpected key(s) in SKILL.md frontmatter: argument-hint"）。
### 1.4 本地装法
- 单次会话：`claude --plugin-dir ./my-first-plugin`；可重复；也可传 .zip。来源 https://code.claude.com/docs/en/plugins/create.md 节「Load a plugin from a directory or .zip」。
  传「一个装了多个插件的文件夹」需 v2.1.265+（节「Load a folder of plugins」）。指到 marketplace 根目录不会读 marketplace.json、不报错也不加载（同页 Troubleshooting 小节「--plugin-dir at a marketplace root...」）。
  环境变量 CLAUDE_CODE_PLUGIN_DIRS（v2.1.280+）等价。会话内改文件后 /reload-plugins。
- 市场方式：https://code.claude.com/docs/en/plugins/install.md 节「Add a marketplace」表：
  GitHub `owner/repo`（可加 #ref）；任意 git 克隆 URL（可加 #ref）；本地目录或文件：「A relative or absolute path to a directory that holds `.claude-plugin/marketplace.json`」，相对路径必须以 ./ 或 ../ 开头；https 托管的 marketplace.json。
  会话内 `/plugin marketplace add ./my-marketplace`；终端 `claude plugin marketplace add ./my-marketplace`；
  安装 `claude plugin install <entry-name>@<marketplace-name>`；本地目录型市场里改文件，下次会话或 /reload-plugins 生效，不用改 version（https://code.claude.com/docs/en/plugins/create-marketplace.md 节「Test an edit to a plugin」）。
- marketplace.json（https://code.claude.com/docs/en/plugins/create-marketplace.md 节「Create a marketplace」、marketplace-reference.md 节「Top-level fields」「Plugin entries」）：
  位置 `<marketplace根>/.claude-plugin/marketplace.json`；必需 name、owner{name}、plugins[]；每个条目必需 name、source；
  相对路径 source 从「含 .claude-plugin/ 的那个目录」算起，写 "./plugins/xxx"，含 .. 校验失败；插件在市场根时可写 "source": "./"（marketplace-reference.md 节「Git submodules...」提到 `"source": "./"`）。
  条目名与插件 plugin.json 的 name 要一致。
  市场名保留词：claude-plugins-official、anthropic-* 等（marketplace-reference.md 节「Reserved names」）。
### 1.5 .mcp.json：HTTP + 请求头 + 环境变量
- 插件在根目录 .mcp.json 或 plugin.json 内联 mcpServers 声明服务器；启用插件即自动启动。来源 https://code.claude.com/docs/en/mcp.md 节「Plugin-provided MCP servers」。
- http 条目必须写 type：「A JSON entry that has a `url` but no `type` is a configuration error」（mcp.md 节「Option 1: Add a remote HTTP server」附近）。
- 环境变量展开（mcp.md 节「Environment variable expansion in `.mcp.json`」）：command、args、env、url、headers 里可写 ${VAR} 与 ${VAR:-default}。官方示例：
  {"mcpServers":{"api-server":{"type":"http","url":"${API_BASE_URL:-https://api.example.com}/mcp","headers":{"Authorization":"Bearer ${API_KEY}"}}}}
  变量未设且无默认：保留原文 ${VAR}，只告警。
- 坑（同节「Credential variables that read as empty」）：远程服务 url/headers 里，ANTHROPIC_API_KEY、ANTHROPIC_AUTH_TOKEN、AWS_BEARER_TOKEN_BEDROCK、HTTPS_PROXY、NPM_TOKEN 等被强制读成空；自己起个别的名字（如 MORTISE_TOKEN）。
- 插件路径变量在 http/sse/ws 的 url、headers、headersHelper 里也替换（mcp.md「Plugin MCP features」→「Path placeholders」）。
- 插件 userConfig（sensitive:true 入系统密钥库）可用 ${user_config.KEY} 写进 MCP headers（manifest-reference.md 节「User configuration」「Reference a saved value」）；
  但 headersHelper 里不能用 ${user_config.*}（节「Fields that run through a shell」）。--plugin-dir 加载时 userConfig 对话框不弹，需 /plugin configure <plugin>（create.md Troubleshooting）。
### 1.6 skill 内引用自身目录
- skills.md 节「Available string substitutions」：
  ${CLAUDE_SKILL_DIR} = 「The directory containing the skill's `SKILL.md` file.」（插件内指该 skill 子目录，不是插件根）；
  ${CLAUDE_PLUGIN_ROOT} = 插件安装目录，仅插件 skill 里替换，「including resources shared between the plugin's skills」（即 shared/ 的官方引用法）；
  ${CLAUDE_PLUGIN_DATA}、${CLAUDE_PROJECT_DIR} 同理。替换发生在 SKILL.md 正文和 allowed-tools 的 Bash 规则里；
  manifest-reference.md 节「Where each variable resolves」明写：这些变量「aren't present in the environment of commands Claude runs through the Bash tool」→ 必须把完整路径写在 Markdown 正文里让它内联替换。
- 相对路径（../../shared/）：Claude Code 文档没有给出解析规则 —— 未核实。

---------------------------------------------------------------
## 2. Agent Skills 开放标准（https://agentskills.io/specification.md ，已读全文；源仓库 github.com/agentskills/agentskills）
- 目录：skill-name/SKILL.md（必需）+ 可选 scripts/、references/、assets/，「Any additional files or directories」。注意是 references（复数）；源插件用的 reference（单数）只是约定不同，规范说这些是 recommendations。
- frontmatter 表：
  name 必需：1–64 字符；「unicode lowercase alphanumeric」(a-z、0-9) 与连字符；不得首尾连字符；不得连续 --；「Must match the parent directory name」。
  description 必需：1–1024 字符、非空，写清做什么和何时用。
  license 可选；compatibility 可选 1–500 字符；metadata 可选（字符串→字符串映射）；allowed-tools 可选、空格分隔、实验性。
- 正文无格式限制；建议 <500 行、<5000 token；文件引用「use relative paths from the skill root」，「Keep file references one level deep」。
- 校验工具：skills-ref validate ./my-skill。
- 注：规范里 name 写的是 unicode 小写字母数字，同时括号写 a-z 0-9；中文字符既不是「小写」也不在括号里 → 保险做法 name 用 ASCII kebab-case（未核实 spec 是否在校验器里放行中文）。
- 客户端清单页 https://agentskills.io/clients（数据 github.com/agentskills/agentskills/docs/snippets/clients.jsx）：有「ChatGPT & Codex」（instructionsUrl 指向 developers.openai.com/codex/skills/）、Claude Code、Claude.ai、Cursor、Gemini CLI、VS Code、Goose 等 46 项；没有 CodeBuddy / WorkBuddy 条目（搜 codebuddy/workbuddy/tencent 零命中）。

---------------------------------------------------------------
## 3. OpenAI Codex CLI（官方文档已迁到 learn.chatgpt.com/docs；developers.openai.com/codex/skills 指向同一内容；源码 github.com/openai/codex）
### 3.1 支持 skills，位置
- https://learn.chatgpt.com/docs/build-skills.md（原 developers.openai.com/codex/skills）：「Skills build on the open agent skills standard」；Codex CLI 与 IDE 扩展都支持。
- 加载位置表（节「Where Codex loads local skills」）：
  REPO：$CWD/.agents/skills；$CWD/../.agents/skills；$REPO_ROOT/.agents/skills（从当前目录一路向上扫到仓库根）
  USER：$HOME/.agents/skills
  ADMIN：/etc/codex/skills
  SYSTEM：随 Codex 打包（skill-creator、skill-installer）。支持符号链接；同名不合并。
- 源码佐证：codex-rs/ext/skills/src/host_roots.rs —— 用户层读 `$HOME/.agents/skills`，并注释「Deprecated user skills location (`$CODEX_HOME/skills`), kept for backward compatibility」；项目层读各 config 文件夹下 skills。
- 启用/禁用：~/.codex/config.toml 的 [[skills.config]] path=…/SKILL.md enabled=false。
- 调用：Codex CLI 里 /skills 或输入 $；也会按 description 隐式触发。
### 3.2 SKILL.md 要求
- 文档：「The `SKILL.md` file must include `name` and `description`.」；可选目录 scripts/ references/ assets/ 与 agents/openai.yaml（UI 元数据、allow_implicit_invocation、MCP 依赖声明）。
- 源码 codex-rs/skills/src/parser.rs：frontmatter 必须以 --- 包裹；name 缺失时回退默认名；name 上限 MAX_NAME_LEN=64；description 缺失或空 → 报 MissingField("description")；未见 description 长度上限；值会被压成单行（空白折叠）。
- 技能列表预算：默认占上下文 2%（未知时 8000 字符），超出时先缩短 description（build-skills.md）。
- skill 自身目录变量：文档没有定义类似 ${CLAUDE_SKILL_DIR} 的占位符 —— 未核实。文档只说初始列表里包含每个 skill 的文件路径（所以相对路径靠模型解析）。
### 3.3 MCP（config.toml）
- https://learn.chatgpt.com/docs/extend/mcp.md 节「Configure with config.toml」/「Streamable HTTP servers」+ https://learn.chatgpt.com/docs/config-file/config-reference.md：
  位置 ~/.codex/config.toml，或项目 .codex/config.toml（仅受信任项目）；CLI/IDE/桌面 App 共用。
  每个服务器一张表 [mcp_servers.<name>]。
  STDIO：command（必需）、args、env、env_vars、cwd。
  Streamable HTTP：url（必需）；bearer_token_env_var =「Environment variable name for a bearer token」发到 Authorization；
  http_headers（静态头）；env_http_headers（头名 → 环境变量名）；http_headers_helper（命令输出 JSON 头）；auth = oauth | chatgpt。
  其他：startup_timeout_sec（默认 10）、tool_timeout_sec（默认 60）、enabled、required、enabled_tools、disabled_tools、default_tools_approval_mode（auto|prompt|writes|approve）、tools.<tool>.approval_mode。
  CLI：`codex mcp add <name> -- <stdio 命令>`、`codex mcp list`、`codex mcp login <name>`。（文档示例只给 stdio 的 add 命令；HTTP 需写 config.toml 或在桌面/IDE 设置界面加。）
  示例（按上述字段组装，非官方原样示例）：
    [mcp_servers.mortise]
    url = "https://gateway.example.com/mcp"
    bearer_token_env_var = "MORTISE_TOKEN"
### 3.4 Codex 的插件格式（附带）
- https://developers.openai.com/plugins/build/plugins.md ：可移植包用根目录 plugin.json（$schema https://agent-plugins.org/schemas/1.0.0/plugin.schema.json）+ skills/ + mcp.json（注意：不是 .mcp.json，MCP 条目须带 transport type）；
  Codex 兼容布局 .codex-plugin/plugin.json + .mcp.json；仓库级市场 $REPO_ROOT/.agents/plugins/marketplace.json（条目 source{source:"local",path:"./plugins/x"}）；
  `codex plugin marketplace add <owner/repo | git URL | ./本地根目录>`。
- Codex 是否直接读取 Claude 的 .claude-plugin/ 目录/市场：未找到相关写法 —— 未核实。

---------------------------------------------------------------
## 4. 腾讯 WorkBuddy（官方文档找到了；以下都是官方域名页面，已读原文）
产品关系：WorkBuddy（桌面 Agent，办公）与 CodeBuddy（开发）「共享同一底座」——来源 https://www.workbuddy.cn/llms.txt（官网自带说明）；
官网把 CLI/IDE 现称「WorkBuddy Code」，文档在 www.codebuddy.cn/docs/cli、/docs/ide、/docs/workbuddy。
### 4.1 桌面 WorkBuddy：skills
- https://www.codebuddy.cn/docs/workbuddy/From-Beginner-to-Expert-Guide/Function-Description/Skills-Market （节「获取技能」「上传技能」「管理技能」）：
  支持技能。三种进入方式：技能市场一键安装；对话里让它找并安装（仅限市场内技能）；「添加技能 > 上传技能」选择本地技能包（「自行上传的技能包需通过「上传技能」导入」）。
  技能包的具体格式（zip 还是文件夹）：文档只写「选中本地技能包」—— 未核实。
  同页「管理技能」提到「从 .agents 等目录复制安装的技能始终保持原始内容」—— 暗示 .agents 目录，但没写明扫描规则 —— 未核实。
- 设置页（https://www.codebuddy.cn/docs/workbuddy/From-Beginner-to-Expert-Guide/Function-Description/Setting 节「代码开发的用户级配置兼容说明」）：
  代码开发场景自动识别并加载用户级 .codebuddy 配置，含规则、技能、命令、MCP。
- 市场上架规范（面向开放平台，https://open.workbuddy.cn/docs/skill 节「技能基础结构」）：zip 提交；{skill-name}/SKILL.md 必需；references/ scripts/ templates/ 可选；
  frontmatter 必填 name、display_name、display_name_en、description、description_zh、description_en、version、author；可选 allowed-tools、examples_zh/en。
  SKILL.md 内用 @references/xxx.md 引用。这是「上架市场」的要求，本地上传是否同样要求 —— 未核实。
### 4.2 桌面 WorkBuddy：MCP
- 连接器页（https://www.codebuddy.cn/docs/workbuddy/From-Beginner-to-Expert-Guide/Function-Description/Connector 节「自定义连接器」）：「点击连接器管理页面右上角的自定义连接器按钮，安装自定义的 MCP 服务」，并指向 IDE 的 MCP 文档。
- 被指向的 IDE MCP 文档（https://www.codebuddy.cn/docs/ide/User-guide/MCP ，适用 WorkBuddy Code IDE 5.0+，页首声明「不将独立 CLI 的配置规则视为 IDE 的规则」）：
  用户级 ~/.codebuddy/mcp.json，结构 {"mcpServers":{name:{type, url, headers}}}；type 推荐 stdio / streamableHttp / sse；headers 可放 Authorization。
  明确写「env 和 headers 的值本身不会自动做变量展开，不要直接套用其他客户端的环境变量占位写法」→ IDE 里 headers 不能写 ${TOKEN}。
  桌面 App 是否沿用 IDE 的这条规则 —— 未核实（桌面文档只是链接过去）。
- CLI 文档（https://www.codebuddy.cn/docs/cli/mcp 节「环境变量扩展」「配置文件位置」）：用户级 ~/.codebuddy/.mcp.json（推荐），项目级 <项目根>/.mcp.json；
  支持 type: http/sse/stdio；url、headers 的值支持 ${VAR} 与 ${VAR:-默认}，变量名只能 [A-Z_][A-Z0-9_]*，headers 的键不展开；缺失变量原样保留并告警；省略 type 时有 url 推断为 http。
- 开放平台「Connector 包」（https://open.workbuddy.cn/docs/connector 节「通用规范」）是另一条路：connector-meta.json + mcp.json + skills/{name}/SKILL.md，提交审核上架；MCP 方案支持 HTTP / SSE / stdio，认证推荐云端 OAuth 或 token 表单。属于上架路径，不是本地装法。
### 4.3 WorkBuddy Code CLI（同源，对 Claude Code 目录最友好）
- Skills（https://www.codebuddy.cn/docs/cli/skills 节「目录结构」「变量占位符」）：项目级 .codebuddy/skills/，用户级 ~/.codebuddy/skills/；
  frontmatter name、description 均可选（name 缺省用目录名）；占位符 ${CODEBUDDY_SKILL_DIR}、${CODEBUDDY_PLUGIN_ROOT}，并写明「${CLAUDE_PLUGIN_ROOT}、${CLAUDE_SKILL_DIR}、${CLAUDE_SESSION_ID} 也被识别为等价的别名」。
- 插件（https://www.codebuddy.cn/docs/cli/plugins-reference 节「插件清单架构」「与 Claude Code 的兼容性」）：
  清单 .codebuddy-plugin/plugin.json（优先），「.workbuddy-plugin/plugin.json 、.claude-plugin/plugin.json」兼容；「保持原有命名也完全兼容」；可 `codebuddy --plugin-dir ./my-plugin`（https://www.codebuddy.cn/docs/cli/plugins）。
  市场：`/plugin marketplace add <owner/repo | git URL | ./本地目录 | marketplace.json 路径 | https URL>`（https://www.codebuddy.cn/docs/cli/plugin-marketplaces），文档写的 marketplace 文件位置是 .codebuddy-plugin/marketplace.json；.claude-plugin/marketplace.json 是否同样兼容 —— 未核实。
- 以上是「CLI」文档；它是否等于桌面 App 的行为，只有桌面 Setting 页那一句「自动识别并加载用户级 .codebuddy 配置」能间接佐证。
### 4.4 查过但没读到内容的地址
- https://workbuddy.tencent.com → 跳转 https://www.workbuddy.cn/（SPA，抓到的 HTML 只有标题）
- https://cloud.tencent.com/document/product/1759/129563 、/1831/134516（JS 壳页，正文抓不到；也不能确认属于 WorkBuddy）
- 第三方文章（CSDN、思否、火山引擎、awesome-workbuddy 等）未采信。

---------------------------------------------------------------
## 5. Claude Desktop / claude.ai 技能上传
- https://support.claude.com/en/articles/12512180-use-skills-in-claude （更新于「over 3 weeks ago」）：Customize > Skills 里「Upload a skill」，上传装有 skill 文件夹的 ZIP；
  需要开启 Code execution and file creation（个人版 Settings > Capabilities；Team/Enterprise 在 Organization settings > Plugins & skills）。Free/Pro/Max/Ultra/Team/Enterprise 都可用。
- https://support.claude.com/en/articles/12512198-how-to-create-custom-skills 节「Package your skill」：文件夹名要与 skill 名一致；「The ZIP should contain the skill folder as its root」，即 zip 内是 my-skill/SKILL.md，不是文件直接在 zip 根。
  同文写 name 最多 64 字符、description「200 characters maximum」—— 与平台文档不一致：
- https://platform.claude.com/docs/en/agents-and-tools/agent-skills/overview.md 节「Skill structure」：name ≤64、仅小写字母数字连字符、不含 XML 标签、不得含保留词 anthropic、claude；description 非空、≤1,024、不含 XML 标签。
  同页：自定义 skill 以 zip 上传 claude.ai，各界面（claude.ai / API / Claude Code）之间不同步。
- 1.3 已述：上传时 frontmatter 只允许 name、description、license、compatibility、metadata、allowed-tools。
- Claude Desktop 与 claude.ai 是否有单独的上传入口：文档只讲「Claude」账号 Customize > Skills，没有单独写桌面端 —— Desktop 单独行为未核实。
