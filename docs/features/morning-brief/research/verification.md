# 对抗核查：客户端安装方式（2026-12-06）

核查人：没参与调研的子 agent（Sonnet），重开 `install-clients.md` 每条来源，并找反证。没用任何凭证，没改仓库文件。结论：没有一条被推翻，第 8、9 条要改写或降级。

1. 确认。plugin.json 可选，只有 `name` 必需；`claude-`、`anthropic-` 开头校验报错，另拦 `anthropics-`、`cc-plugin-` 开头和 `claude`、`claude-code` 整名；仍能安装加载。来源 manifest-reference 节 Fields、name。
2. 确认，补三处：`--plugin-dir` 收目录或 .zip（cli-reference）；`marketplace add` 的本地路径必须 `./` 或 `../` 开头，否则当 GitHub 仓库；shell 里 `claude plugin install 名@市场` 直接装，会话里 `/plugin install` 只打开面板。marketplace.json 必需 `name`、`owner`（含 `owner.name`）、`plugins`，条目必需 `name`、`source`；`source` 相对市场根、`./` 开头、含 `..` 校验失败。
3. 确认。`claude plugin validate <path> [--strict] [--json]`，会话里 `/plugin validate <path>`；不查插件里的 SKILL.md。技能本身另有 `skills-ref validate`（Agent Skills 规范节 Validation）。
4. 确认，四条限制：带 `url` 必须写 `"type":"http"`；`ANTHROPIC_*`、云凭据、`HTTPS_PROXY`、`NPM_TOKEN` 读成空串；变量没设又无默认值时保留字面并警告；插件文档的 MCP 示例只有 stdio，http 的依据是 mcp.md 的凭据规则点名了插件。
5. 确认。`${CLAUDE_SKILL_DIR}`、`${CLAUDE_PLUGIN_ROOT}` 在技能正文里替换，是 Claude Code 专有写法。
6. 确认。Agent Skills：只有 SKILL.md 必需；name 1–64、小写字母数字连字符、首尾不是连字符、不连续 `--`、等于父目录名；description 1–1024；引用相对技能根。Claude Code 自己不要求 name 等于目录名。
7. 确认。Codex 从每层 `.agents/skills`、`$HOME/.agents/skills`（另有 `/etc/codex/skills`、已弃用的 `$CODEX_HOME/skills`）加载；MCP 在 `~/.codex/config.toml` 的 `[mcp_servers.<名>]`，`url`、`bearer_token_env_var`、`http_headers`、`env_http_headers` 四个键都在。
8. 部分确认，来源要换：zip 顶层是同名技能文件夹；六个 frontmatter 键出自 skills.md 节 Using skill frontmatter outside Claude Code（帮助中心反而列了 `dependencies`）；`claude`、`anthropic` 是保留词（平台文档）。description 上限 200 还是 1024：未核实。
9. 上传技能确认；请求头不展开对 IDE 文档属实，对 WorkBuddy 本身未核实——同厂 CLI 文档写支持 `${VAR}`，互相矛盾。
