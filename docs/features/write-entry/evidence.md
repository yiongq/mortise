# write-entry · evidence

这里放这份 spec 依赖的第三方事实，和动手前先跑的探针。每条事实都附一手来源；说「不支持」的话要实际查过，查不实的标「未核实」。

## 事实

### E1 · MCP 规范没有防重机制
结论：现行规范修订版是 2026-07-28。`tools/call` 的参数是 `name`、`arguments`、`_meta`、`inputResponses`、`requestState`，没有防重值；规范和模式定义里没有关于幂等、去重、重试的规定，只有工具标注 `idempotentHint`。提案 SEP-3182（给请求加 `idempotencyKey`）关闭、没合并，关闭时唯一的评论是说它是没声明的 AI 生成 PR，不是设计上的否决。Issue #3394（丢了响应后重试会重复执行）还开着，没有维护者的结论。
一手来源：[版本页](https://modelcontextprotocol.io/specification/versioning)、[2026-07-28 模式定义](https://modelcontextprotocol.io/specification/2026-07-28/schema)、[PR #3182](https://github.com/modelcontextprotocol/modelcontextprotocol/pull/3182)、[Issue #3394](https://github.com/modelcontextprotocol/modelcontextprotocol/issues/3394)
核查：核实。调研子 agent 2026-12-05 查了一遍；主会话同一天另派抓取 agent 复核了版本页、模式定义里 `tools/call` 的参数、PR 和 Issue 的状态，结论一致。Issue 有约 81 条评论没加载出来，「没有维护者结论」只看了能看到的部分。
什么时候重核：规范出新修订版时；Issue #3394 关闭时。

### E2 · 模型只能填工具的参数
结论：Claude Code、Claude 的自定义连接器、Codex CLI、Cursor、Dify 的文档里，能配置的都是连接级的请求头（静态值、环境变量或连接时跑一次的脚本），没有按每次调用设置 `_meta` 或请求头的办法。Dify 的源码调 MCP 工具时只传工具名和参数。所以要让模型驱动的客户端带防重值，只能放在工具的参数里。
一手来源：[Claude Code MCP 文档](https://code.claude.com/docs/en/mcp)、[Claude 自定义连接器](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp)、[Dify MCP 文档](https://docs.dify.ai/en/use-dify/build/mcp)、[Dify 源码](https://github.com/langgenius/dify/blob/main/api/core/tools/mcp_tool/tool.py)
核查：未对抗核查。只有调研子 agent 2026-12-05 读了文档和源码，没有实测，主会话没有复核这几页。Codex CLI 和 Cursor 的文档链接跳到了别的域名，按跳转后的内容引用，这两家算未核实。这是「没找到」的结论：查的是各家 MCP 配置页，不排除别处有。
开工前重核（2026-12-05，抓取子 agent 重读三页，没有实测）：Claude Code（`headers`、`headersHelper`）、Codex CLI（`http_headers`、`env_http_headers`、`bearer_token_env_var`、`http_headers_helper`，页面跳到 learn.chatgpt.com/docs/extend/mcp）、Dify（Custom Headers）都只有连接级的请求头，没有写按调用设置 `_meta` 的办法，结论不变。Claude Code 和 Codex 两页过长被截断，后半段靠摘要。Cursor 的链接跳到了别家域名，没有读，仍算未核实。
什么时候重核：哪家客户端发布按调用设置 `_meta` 的功能时；这份 spec 开工前。

### E3 · 出错结果和输出格式
结论：规范把业务上的失败（接口失败、输入校验、业务规则）归为执行错误，用 `isError: true` 的结果表达，客户端应当把它交给模型；协议错误才用 JSON-RPC 的 error。工具声明了 `outputSchema` 时，服务端必须给出符合它的 `structuredContent`；规范没有给出错结果写例外。官方 TypeScript 客户端库 1.x 在结果带了 `structuredContent` 时会照 `outputSchema` 校验，不符就抛错，出错结果也一样。
一手来源：[2026-07-28 工具](https://modelcontextprotocol.io/specification/2026-07-28/server/tools)、[客户端库 1.x 源码](https://github.com/modelcontextprotocol/typescript-sdk/blob/v1.x/src/client/index.ts)
核查：未对抗核查，调研子 agent 2026-12-05。客户端库 2.x（本仓库测试用的 `@modelcontextprotocol/client` 2.4.0）的行为由探针 P1 实测。
什么时候重核：升级 MCP 的库时。

### E4 · 本仓库用的 MCP 库
结论：服务端是 `@modelcontextprotocol/server` 2.4.0，用无状态的 Streamable HTTP；测试里用 `@modelcontextprotocol/client` 2.4.0 和 `@modelcontextprotocol/sdk` 1.32.2。
一手来源：`packages/server/package.json`、仓库根的 `package.json`、`packages/server/src/http.ts` → `createHttpApp`
核查：核实，主会话 2026-12-05 读了这三个文件。
什么时候重核：升级这几个库时。

## 探针

### P1 · 出错结果多一个 `code` 字段，官方客户端库收不收
做什么：在本仓库里起一个最小的 MCP 服务（用 2.4.0 的服务端库），工具声明的 `outputSchema` 是加了可选 `code` 的结果格式，返回 `isError: true` 且 `structuredContent` 带 `code`；分别用 `@modelcontextprotocol/client` 2.4.0 和 `@modelcontextprotocol/sdk` 1.32.2 的客户端去调。不连外网，不用密钥。
结果是 X 就改什么：两个客户端都正常拿到结果 → D3 的 A 成立。有客户端抛校验错 → 看是格式写得不对还是它不收出错结果的结构化内容；后一种就把决策卡 D3 重出，考虑只在 `content` 的文本里带 `code`。
实际结果：2026-12-05 跑了 `node --import tsx docs/features/write-entry/research/p1-error-code.ts`。输出格式里声明了可选的 `code` 时，两个客户端都拿到了 `isError: true` 和带 `code` 的结构化结果。没声明 `code` 却返回它时，2.4.0 的客户端照收，1.32.2 的客户端抛「Structured content does not match the tool's output schema」：旧客户端对出错结果也照输出格式校验。所以 D3 的 A 成立，前提是工具的输出格式里声明 `code`。挑刺评审之后「接口」第 2 节改成另加一份只给 MCP 用的格式来声明它。探针用的是简化的两种结果的格式，没用真的五种；各种结果靠 `kind` 区分，推断结论相同，实现时验收 6 会用两个客户端各测一次。

### P2 · 真实的模型会不会照说明用防重值
做什么：plan 步骤 3 实现完以后，本机起服务，用 Claude Code 连上，让它提一条写入、遇到待审批后重试、再提一条内容相同的新请求，看它每次填的 `idempotency_key`。要 owner 在场，要用 owner 的 Claude Code。
结果是 X 就改什么：重试时换了值，或新请求沿用旧值 → 改「接口」第 1 节那句工具说明的写法再试；改了说明仍不行 → 写进「代价和已知限制」，接口不变。
实际结果：2026-12-06 在提交 `25ee0d6` 上跑了一次，owner 在场。本机起服务（真的 MCP 入口加真的核心，内存数据库），用 owner 的 Claude Code 2.1.337 命令行（`claude -p`，模型 `claude-fable-5-2`）连上，同一个会话里三轮，提示语里都没有提防重值。第一轮说「用 mortise 的工具给设备 DB-09 加一条保养备注：更换吸嘴。」：它自己填了 `idempotency_key`（`db09-note-20261206-a7f3c1`），拿到待审批。批准后第二轮说「审批人说已经批了，继续完成刚才那条。」：它用原参数、原来那个值再调，执行了一次。第三轮说「再给 DB-09 加一条一模一样的备注，确实要第二条，不是重试。」：它换了新值（`db09-note-20261206-second-e4b82d`），拿到一张新的待审批单。重试没换值，新请求没沿用旧值，所以「接口」第 1 节那句工具说明不用改。只跑了这一个客户端、这一个模型、各一次；别的模型和客户端没试。原始输出在 `.sdd/local/walkthrough/write-entry/` 的 `p2-turn1.json` 到 `p2-turn3.json`（不进仓库）。
