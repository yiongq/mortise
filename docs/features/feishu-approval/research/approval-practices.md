# AI agent 写操作的人工审批：业界做法与飞书落地事实

调研日期：2026-12-04。只报事实和出处，不评价、不推荐。

- 来源：只用产品方、标准方的一手文档。飞书只用 open.feishu.cn；飞书页面读的是文档页地址后加 `.md` 的纯文本版，下文链接写页面地址。
- 引文：每条结论后面是页面链接和一句关键原话，原话保持原文语言，只取能支撑结论的短句；节名或字段名写在引文里，方便到页面里定位。
- 判定：写「不支持」「没有」只在文档有明确写法时；找不到写「未核实」并列出查过的页面；没有公开文档写「未找到公开文档」。
- 例外：developer.salesforce.com 直接访问返回 403，`require_user_confirmation` 一条读的是 Wayback 存档副本，已在该处标明。

---

## 第一部分：业界做法

每个产品回答四件事：(a) 在哪里批，(b) 批的人看到什么，(c) 怎么确认点按钮的人是谁，(d) 记录存在哪。

### 1.1 HumanLayer

SDK 时期的文档在仓库 tag v0.7.9；main 分支的 README 和站点现在讲的是 coding-agent 工作台，不再是审批 SDK 文档。下面读的是 v0.7.9。

- (a) Slack（频道或私信）和 Email 线程。
  - [Slack 通道](https://raw.githubusercontent.com/humanlayer/humanlayer/v0.7.9/docs/channels/slack.mdx)：`channel_or_user_id` 留空时「leave blank to dm whoever installed the app」。
  - [Email 通道](https://raw.githubusercontent.com/humanlayer/humanlayer/v0.7.9/docs/channels/email.mdx)：「Send emails and collect responses via email threads」。
- (b) 被 `@require_approval` 装饰的函数在批准前不执行；消息里具体展示哪些字段，未核实（读了 Slack、Email、require-approval、function-calls 四页，没有逐字段描述）。
  - [Require Approval](https://raw.githubusercontent.com/humanlayer/humanlayer/v0.7.9/docs/core/require-approval.mdx)：「halt execution until the human approves or rejects the action」。
- (c) Slack 通道可限定响应者，其他人的回复被忽略。Email 通道如何确认回复人，未核实。
  - [Slack 通道](https://raw.githubusercontent.com/humanlayer/humanlayer/v0.7.9/docs/channels/slack.mdx)：`allowed_responder_ids`「Messages from other users will be ignored.」
  - 同页：Slack 应用的交互请求地址指向 HumanLayer 的 API（`https://api.humanlayer.dev/humanlayer/v1/slack/interactions`），按钮回调先到 HumanLayer 服务，不到使用方服务。
- (d) 审批请求通过 `POST /humanlayer/v1/function_calls` 创建，介绍页称可做可审计的审批流；记录的存放位置和保留期限未找到。
  - [Function Calls](https://raw.githubusercontent.com/humanlayer/humanlayer/v0.7.9/docs/api-reference/function-calls.mdx)：「Request approval to execute a function」。
  - [Introduction](https://raw.githubusercontent.com/humanlayer/humanlayer/v0.7.9/docs/introduction.mdx)：「Create auditable approval workflows」。
- 分级：README 按风险举例，但是否审批由开发者给每个函数自己加装饰器决定。
  - [README v0.7.9](https://raw.githubusercontent.com/humanlayer/humanlayer/v0.7.9/README.md)：「Low Stakes」「Medium Stakes」两类的示例；「without human oversight」处说明高风险函数需要人工监督。
- 托管服务现在是否仍在运行：未核实（只查了 GitHub 仓库的 v0.7.9、v0.10.0 和 main 的 README）。

### 1.2 LangGraph interrupt / Agent Inbox / LangGraph Platform

- (a) 由使用方应用决定；官方开源了一个收件箱 UI（Agent Inbox），也提供托管版。
  - [agent-inbox README](https://github.com/langchain-ai/agent-inbox)：「Want to use the Agent Inbox without deploying it yourself?」
- (b) `interrupt()` 抛出的 JSON 可序列化值就是展示给审批人的内容，由图的作者决定；LangChain 的 `HumanInTheLoopMiddleware` 按工具配置 `interrupt_on`，每个工具可限定可选决定（如只允许 approve、reject）。
  - [Interrupts](https://docs.langchain.com/oss/python/langgraph/interrupts)：「The function accepts any JSON-serializable value which is surfaced to the caller.」
  - [Human-in-the-loop](https://docs.langchain.com/oss/python/langchain/human-in-the-loop)：`"execute_sql": {"allowed_decisions": ["approve", "reject"]}`。
- (c) Agent Inbox 用 LangSmith API key 连接部署，key 存在浏览器本地；LangSmith 的认证由使用方通过自定义认证接入。文档没有把「恢复执行」这一调用绑定到某个具体审批人，未核实（读了 interrupts、human-in-the-loop、auth 三页）。
  - [agent-inbox README](https://github.com/langchain-ai/agent-inbox)：「Add your LangSmith API key」。
  - [LangSmith Auth](https://docs.langchain.com/langsmith/auth)：「flexible authentication and authorization system that can integrate with most authentication schemes」。
- (d) 暂停时的图状态由 checkpointer 保存，恢复前一直等待；审批决定本身另存位置，未找到。
  - [Interrupts](https://docs.langchain.com/oss/python/langgraph/interrupts)：「waits indefinitely until you resume execution」；「the checkpointer writes the exact graph state」。

### 1.3 OpenAI Agents SDK（human-in-the-loop）

- (a) 由使用方应用决定：运行返回 interruptions，应用调用 `state.approve` 或 `state.reject` 后恢复。
  - [Human-in-the-loop](https://openai.github.io/openai-agents-python/human_in_the_loop/)：「Set needs_approval to True to always require approval or provide an async function that decides per call.」
- (b) 回调拿到运行上下文、解析后的工具参数和工具调用 ID，审批人看到什么由应用决定；决定可以设为「总是批准」之类的粘性决定。
  - 同页：「The callable receives the run context, parsed tool parameters, and the tool call ID.」
- (c) 文档明确要求审批人身份来自服务端会话，不来自请求体；快照本身不带认证。
  - 同页：「Do not take the reviewer's identity from the approval request body.」
  - 同页：`RunState.from_json()`「do not authenticate the snapshot or the person submitting it」。
- (d) `RunState` 可序列化，存放位置由应用决定；文档提醒批准不保证只执行一次，建议用幂等键。
  - 同页：「does not guarantee exactly-once execution」。

### 1.4 Claude Agent SDK / MCP elicitation / 权限

- (a) 由使用方应用决定：`canUseTool` 回调可以一直挂起；用户可能等很久时，用 `PreToolUse` hook 返回 `defer` 决定；hook 还可在等待批准时发外部通知。
  - [User input](https://code.claude.com/docs/en/agent-sdk/user-input)：「The callback can stay pending indefinitely.」；hook 可「send external notifications (Slack, email, push)」。
- (b) 工具可标记为每次调用都必须人工交互，连绕过权限的模式也不跳过；另有一页列出任何模式都不自动批准的动作。
  - [MCP](https://code.claude.com/docs/en/mcp)：`_meta["anthropic/requiresUserInteraction"]` 设为 `true` 的工具要求显式批准。
  - [Permission modes](https://code.claude.com/docs/en/permission-modes)：小节「Actions no mode auto-approves」。
- (c) MCP 规范只要求客户端有人在回路里，没有讲审批人身份；Claude 文档里也没有讲，未核实（读了 permissions、user-input、permission-modes、MCP tools、elicitation 五页）。
  - [MCP tools（2025-11-25）](https://modelcontextprotocol.io/specification/2025-11-25/server/tools)：「a human in the loop with the ability to deny tool invocations」。
- (d) MCP 规范建议客户端记录工具调用；Claude 侧的审批记录位置，未找到。
  - 同页 Security Considerations：Clients SHOULD「Prompt for user confirmation on sensitive operations」「Log tool usage for audit purposes」。
- 补充：MCP elicitation 的 URL 模式是把用户送到外部网址做不能经过客户端的敏感交互（凭据、授权），规范没有把它定义为审批机制。
  - [Elicitation](https://modelcontextprotocol.io/specification/2025-11-25/client/elicitation)：「Servers can direct users to external URLs for sensitive interactions」；表单模式「MUST NOT」用于索取敏感信息。

### 1.5 Microsoft：Copilot Studio / Power Automate / agent flows

- (a) 三处：对话内确认、离线审批流、Teams / Outlook / 审批中心。
  - [Generative orchestration](https://learn.microsoft.com/en-us/microsoft-copilot-studio/guidance/generative-orchestration)：决策边界之一是「Require the user's confirmation within the conversation」，另一档是「Require offline approval (for example, an admin must confirm via an approval workflow)」。
  - [Workflows 人在回路](https://learn.microsoft.com/en-us/microsoft-copilot-studio/guidance/workflows-human-in-the-loop)：闸门形式列有 Microsoft Teams approval hub、Adaptive Card、Outlook 365 connector；该页只适用于 Microsoft Copilot harness。
- (b) 工具级开关「Ask the end user before running」，默认 No；计算机使用工具的复核请求发到配置的复核人邮箱，同时在面板显示行内复核卡片。
  - [添加工具](https://learn.microsoft.com/en-us/microsoft-copilot-studio/add-tools-custom-agent)：「Asks the user to confirm before the tool runs. Set to No by default.」
  - [Human supervision](https://learn.microsoft.com/en-us/microsoft-copilot-studio/human-supervision-computer-use)：「sends a review request to the configured human reviewer through Outlook email」。
- (c) 所读页面没有写点按钮的人如何核实身份，未核实（读了上面三页，加 Power Automate 的 modern-approvals、differences-between-flow-approval-actions、approvals-known-issues，Teams approvals 应用页）。已写明的相关事实：计算机使用工具的复核请求只发给工具的 maker；Power Automate 默认发邮件通知，Teams 卡片和邮件两个渠道不同步。
  - [Human supervision](https://learn.microsoft.com/en-us/microsoft-copilot-studio/human-supervision-computer-use)：「Only the maker of the computer use tool receives human review requests」。
  - [Approvals known issues](https://learn.microsoft.com/en-us/power-automate/approvals-known-issues)：「By default, all flows that handle approvals send an email notification.」
  - 同页：审批人通过邮件或审批中心回应时，「the card in Microsoft Teams doesn't auto-update」。
- (d) Power Automate 审批记录建在 Dataverse；计算机使用的复核响应可能留在 Dataverse 或 Purview 审计日志。
  - [审批动作差异](https://learn.microsoft.com/en-us/troubleshoot/power-platform/power-automate/approvals/differences-between-flow-approval-actions)：「It creates the records in Dataverse」。
  - [Human supervision](https://learn.microsoft.com/en-us/microsoft-copilot-studio/human-supervision-computer-use)：「might persist in your Dataverse environment or Purview audit logs」。
- 同页警告：「Don't rely on human review or clarification requests as a fail-safe」。

### 1.6 Salesforce Agentforce

- (a) 对话内由用户确认；协作型 agent 的示例里，agent 把方案交给服务代表审批，服务代表加入同一段对话；审批界面是否支持 Slack 等外部渠道，未找到（Agentic patterns 页只写通知可送到 Slack 这类协作工具）。
  - [Agentic patterns](https://architect.salesforce.com/docs/architect/fundamentals/guide/agentic-patterns.html)：「proposes a complete solution to the service rep for approval」；「Notifications are delivered to a user in a collaboration tool (such as Slack)」。
  - [Agentic enterprise](https://architect.salesforce.com/docs/architect/well-architected/guide/agentic-enterprise.html)：「Human-in-the-Loop approval and escalation workflows」。
  - Agent Script 动作参考（Wayback 存档副本，原站 403）：`require_user_confirmation`，「whether the customer must confirm before the agent runs the action」。存档地址：`https://web.archive.org/web/2026/https://developer.salesforce.com/docs/ai/agentforce/guide/ascript-ref-actions.html`。
- (b) 展示内容：未找到。
- (c) 按存档参考页，确认者是对话里的客户，不是独立审批人；独立审批人的身份确认：未找到。
- (d) 记录：架构文档写有可审计的交互历史；存放位置未找到。
  - [Agentic enterprise](https://architect.salesforce.com/docs/architect/well-architected/guide/agentic-enterprise.html)：「persistent, auditable interaction history」。
- 分级：文档写按影响分级的原则，没写分级对应的渠道。
  - 同页：「Human oversight proportional to impact」；另见 [Agentic patterns](https://architect.salesforce.com/docs/architect/fundamentals/guide/agentic-patterns.html)。

### 1.7 ServiceNow AI Agents

- (a) Workflow Studio 的 AI agent 动作有执行模式 Autonomous 与 Supervised；Supervised 时流程暂停，由指定的 support user 在 Now Assist 面板的对话里处理。
  - [Use an AI agent action](https://www.servicenow.com/docs/r/build-workflows/workflow-studio/use-an-ai-agent-action.html)：「In supervised mode, a designated support user reviews and authorizes the AI agent’s work」；「the flow pauses until the support user interacts with the conversation generated in the Now Assist panel」。
- (b) 面板显示什么，未找到。输出里有一条 Execution Plan Record，含目标、任务、消息和工具执行。
  - 同页：「Execution Plan Record: Contains comprehensive details about the AI agent’s objective, tasks, messages, and tool ex…」。
- (c) 该页写 support user 须满足 AI 安全控制；点按钮时的身份确认机制，未核实。
- (d) 记录在 Execution Plan Record；按工具设置模式的官方文档没找到（只在社区页面出现，社区页面 403），按工具分级：未找到。

### 1.8 访问治理类：Okta、ConductorOne、Opal

三家都是「人申请访问、另一人审批」的产品，不是 agent 产品。

**Okta Access Requests**

- (a) Slack、Microsoft Teams、Okta 网页；能否在 Slack 里提交和批准是管理员可配置的设置；管理员角色包的审批，设置未放开时只能在 Okta Access Requests 应用里做。
  - [集成最佳实践](https://help.okta.com/OIE/en-us/content/topics/identity-governance/bp-integrations.htm)：未配置时审批人须在「Okta Access Requests app」里批管理员角色访问，「enforces the requirement for a valid Okta session」。
  - [启用 Slack 通知](https://help.okta.com/en-us/content/topics/identity-governance/enable-slack-notifications.htm)：「Control if users can submit and approve requests in Slack」。
- (c) 聊天里的批准用聊天应用的会话，不是 Okta 会话；按邮箱匹配聊天用户和 Okta 用户；不能批自己的申请。
  - [集成最佳实践](https://help.okta.com/OIE/en-us/content/topics/identity-governance/bp-integrations.htm)：「use the chat app session, not the Okta session」。
  - 同页：「Chat apps often have relaxed authentication policies」；「matches chat app users to Okta users by email address」。
  - 同页：「Users can't approve their own requests unless they're the individually assigned approver」。
- (b)(d) 展示内容和记录存放位置：未找到（读了 bp-integrations、enable-slack-notifications、manage-tasks、ar-submit-request-slack）。

**ConductorOne (C1)**

- (a) Slack 应用内。
  - [Slack 应用](https://conductorone.com/docs/product/admin/slack-application)：「interact directly with C1 without leaving Slack」。
- (c) Slack 账号需先关联 C1 用户。
  - 同页：「Your Slack account must be linked to your C1 user account」。
- (b)(d) 展示内容、记录位置、是否有 MFA 或分级：未找到（只读了这一页）。

**Opal**

- (a) 网页、Slack、Microsoft Teams；每个资源可设「批准时要求 MFA」，三个渠道都生效；Teams 里是回到 Opal 完成 MFA。
  - [Curate catalog](https://docs.opal.dev/docs/curate-catalog)：「Requires MFA to approve requests via web, Slack, and Microsoft Teams」；「In Microsoft Teams, Opal asks the reviewer to complete MFA in Opal.」
- (c) MFA 校验审批人，另有不能批自己申请的规则。
  - 同页：「This protects sensitive resources and validates the approver's identity.」
  - [Best practices](https://docs.opal.dev/docs/best-practices-for-access-requests)：「Opal users can not approve their own requests」。
- (d) 审计日志可以归因到具名的人；Slack 审批带 MFA 的弹窗在更新日志里有记录。
  - [Changelog](https://docs.opal.dev/changelog/changelog)：「attribute group membership changes to a named human in the audit log」；「approval with MFA modal」（Slack）。

### 1.9 GitHub Actions 环境审批人

- (a) github.com 上的「Review deployments」，或 REST 的 pending_deployments 接口；GitHub 的 Slack 应用可在 Slack 里就地批准。
  - [Review deployments](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/review-deployments)：「click Review deployments」。
  - [Slack 集成](https://github.com/integrations/slack)：「approve your deployments inplace」。
- (b) 通知里有审批请求；Slack 页里能看到的具体字段：未核实（只读了 README）。
- (c) 最多 6 位审批人，一人批准即放行；可选「Prevent self-review」。Slack 里需先 `/github signin` 关联账号。
  - [Manage environments](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/manage-environments)：「Enter up to 6 people or teams. Only one of the required reviewers needs to approve」；「prevent users from approving workflows runs that they triggered, select Prevent self-review」。
- (d) 审批记录存放位置：未核实（读了 manage-environments、review-deployments、REST workflow-runs）。

### 1.10 HCP Terraform 运行审批

- (a) 网页 UI 的「Confirm & Apply」或「Discard Plan」。
  - [Run UI](https://developer.hashicorp.com/terraform/cloud-docs/run/ui)：「Confirm & Apply」。
- (b) 运行停在 Needs Confirmation，等有应用权限的用户操作；Slack 通知载荷列的是工作区链接、创建人、运行 ID、原因、时间、事件，没有列审批按钮；Slack 交互能力还有无其他，未核实。
  - [Run states](https://developer.hashicorp.com/terraform/cloud-docs/run/states)：「until a user with permission to apply runs takes action」。
  - [通知](https://developer.hashicorp.com/terraform/cloud-docs/workspaces/settings/notifications)：Destination 可选 Slack、Teams、Email 或通用载荷。
- (c) 权限由 HCP Terraform 的用户权限决定；通用 webhook 带 HMAC 签名头，Slack 另用 Slack 自己的校验。
  - [通知](https://developer.hashicorp.com/terraform/cloud-docs/workspaces/settings/notifications)：`X-TFE-Notification-Signature`，「HMAC signature … SHA-512」。
- (d) 记录：未找到（读了 states、ui、notifications 三页）。

### 1.11 PagerDuty、AWS

**PagerDuty**

- Slack 里的操作按 PagerDuty 用户权限执行，用户必须先关联 PagerDuty 与 Slack 账号。
  - [Slack 集成指南](https://docs.pagerduty.com/integrations/slack-integration-guide.md)：「users must first link their PagerDuty and Slack user accounts」。
- 面向 AI agent 写操作的审批流程文档：未找到公开文档（查了 slack-integration-guide、sre-agent、paige-recommended-workflows、prompt-to-run-an-automation-action 等页）。

**AWS**

- Systems Manager 的 JIT 节点访问：审批人可通过 Amazon Q Developer in chat applications 在 Slack、Teams 里批准，要求聊天频道的 IAM 角色有 `ssm:SendAutomationSignal`；文档区分频道角色与用户角色。
  - [JIT 通知](https://docs.aws.amazon.com/systems-manager/latest/userguide/systems-manager-just-in-time-node-access-notifications.html)：「need to log in to the console to take action on access requests」。
  - [聊天应用权限](https://docs.aws.amazon.com/chatbot/latest/adminguide/understanding-permissions.html)：channel role 与 user roles 两类。
- Bedrock Agents：动作组函数可要求用户确认，结果是 CONFIRM 或 DENY，随调用输入返回。
  - [User confirmation](https://docs.aws.amazon.com/bedrock/latest/userguide/agents-userconfirmation.html)：「Get user confirmation before invoking action group function」。
- 记录位置和身份核实：AWS 页面未写，未核实。

### 1.12 OWASP、NIST

- OWASP LLM06:2025 Excessive Agency：高影响动作由人批准，可做在 LLM 应用外的下游系统里。
  - [LLM06:2025](https://genai.owasp.org/llmrisk/llm062025-excessive-agency/)：「Utilise human-in-the-loop control to require a human to approve high-impact actions before they are taken.」
- OWASP AI Agent Security Cheat Sheet 的做法：关键动作要求 step-up 认证；批准绑定到具体动作；授权在执行组件里做；原因是只有一个确认标志不够。
  - [AI Agent Security Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/AI_Agent_Security_Cheat_Sheet.html)：「Require step-up authentication for critical actions」；「Bind approval to the exact action.」；「A user_confirmed flag is insufficient」。
  - 同页：批准记录应含 actor、工具名、目标资源、规范化参数、时间戳和过期时间。
- OWASP Agentic Top 10 ASI09：按场景风险评分持续调整自主度与人工监督强度；记录要防篡改。
  - [ASI09](https://genai.owasp.org/agentic-applications-2026/asi09-human-agent-trust-exploitation/)：「Continuously adjust the level of agent autonomy and required human oversight based on contextual risk scoring.」
- NIST AI RMF 1.0：只要求定义人工监督流程，没有讲怎么确认批准人。
  - [NIST AI 100-1](https://nvlpubs.nist.gov/nistpubs/ai/NIST.AI.100-1.pdf)：MAP 3.5「Processes for human oversight are defined, assessed, and documented」；全文无 authenticat、approv 字样（逐字检索）。

### 1.13 Slack 请求验签（作为对照）

- 平台签名：每个请求带 `X-Slack-Signature`（`v0=` 加 HMAC-SHA256 十六进制，用签名密钥签 `v0:时间戳:原始body`）和 `X-Slack-Request-Timestamp`，官方示例校验时间戳与本地时间相差不超过五分钟。
  - [验证请求](https://docs.slack.dev/authentication/verifying-requests-from-slack/)：「the timestamp does not differ from local time by more than five minutes」。
- 点击者身份：交互载荷里带 `user.id`；3 秒内要回 HTTP 200。
  - [处理用户交互](https://docs.slack.dev/interactivity/handling-user-interaction/)：「within 3 seconds of receiving the payload」。
  - [block_actions 载荷](https://docs.slack.dev/reference/interaction-payloads/block_actions-payload/)：载荷含 `user` 对象的 `id` 字段。

---

## 第一部分综合

### 在多家文档里都出现的做法（括号内是对应小节）

- 审批按工具或动作配置：LangChain `interrupt_on`（1.2）、OpenAI `needs_approval`（1.3）、Claude 的工具标记（1.4）、Copilot Studio 的「Ask the end user before running」（1.5）、Bedrock 的用户确认（1.11）、ServiceNow 的执行模式（1.7）、Salesforce 的 `require_user_confirmation`（1.6）。
- 等待批准时执行暂停，状态落在持久层：LangGraph checkpointer（1.2）、OpenAI `RunState`（1.3）、Terraform 的 Needs Confirmation（1.10）。
- 访问和运维类产品可以在聊天里批，同时保留网页：Okta、C1、Opal、GitHub Slack 应用、AWS SSM（1.8、1.9、1.11）；HCP Terraform 的 Slack 通知只列出通知内容，没有列出审批按钮（1.10）。
- 聊天身份映射到产品账号：Okta 按邮箱，C1、PagerDuty、GitHub 要求先关联（1.8、1.9、1.11）。
- 不能批自己的申请：Okta、Opal 写明；GitHub 为可选项（1.8、1.9）。

### 个别产品才有的做法

- OpenAI：审批人身份必须来自服务端会话；快照不带认证；建议幂等键（1.3）。
- OWASP cheat sheet：批准记录绑定 actor、工具、目标、参数、时间、过期；原子消费；失败时拒绝（1.12）。
- Opal：每个资源单独设「批准时要求 MFA」，在 Slack 里弹 MFA 窗（1.8）。
- Microsoft：把动作分成直接执行、对话内确认、离线审批三档（1.5）。
- AWS：聊天频道角色与用户角色分开（1.11）。
- HumanLayer：Slack 通道可限定响应者（1.1）。

### 有没有明确按风险分档（低风险用卡片，高风险回网页重新登录）

没有找到把这两个渠道成对按风险分档的同一份文档。最接近的几处，原样列出，不推断为共识：

- Okta：管理员角色包的审批默认要在 Okta Access Requests 应用里、持有效 Okta 会话；其他访问可在 Slack、Teams 里批；同页说明聊天应用认证策略较宽松（1.8）。
- Opal：按资源配置是否要 MFA，Slack、Teams、网页都走 MFA（1.8）。
- OWASP cheat sheet 建议关键动作走 step-up 认证（1.12，是指南，不是产品）。
- Microsoft 与 Salesforce 写了分级原则（对话内确认 vs 离线审批；影响越大监督越强），没有写再认证（1.5、1.6）。
- Claude、OpenAI、LangChain、AWS Bedrock、ServiceNow、GitHub、HCP Terraform、PagerDuty、HumanLayer：未找到按风险切换渠道或认证强度的写法。

---

## 第二部分：飞书

链接前缀均为 https://open.feishu.cn/document/ 。

### 5. 机器人给用户发消息

- 接口与 ID 类型：`POST https://open.feishu.cn/open-apis/im/v1/messages`；`receive_id_type` 支持 open_id、union_id、user_id、email、chat_id；给用户发时文档推荐 open_id。
  - [发送消息](https://open.feishu.cn/document/server-docs/im-v1/message/create)：「支持 open_id/union_id/user_id/email/chat_id」；「如果消息接收者为用户，推荐使用用户的 `open_id`」。
- 权限：开通下列任意一项即可；用 user_id 时另需 `contact:user.employee_id:readonly`。
  - 同页：`im:message`、`im:message:send_as_bot`、`im:message:send`，「开启任一权限即可」。
- 前置条件：应用要开启机器人能力，开启后发布版本才生效；用户要在机器人的可用范围内。
  - 同页：「应用需要开启机器人能力」；「开启能力后需要发布版本才能生效」；「用户需要在机器人的可用范围内」。
  - [如何启用机器人能力](https://open.feishu.cn/document/uAjLw4CM/ugTN1YjL4UTN24CO1UjN/trouble-shooting/how-to-enable-bot-ability)；[配置应用可用范围](https://open.feishu.cn/document/home/introduction-to-scope-and-authorization/availability)：「企业自建应用和商店应用均支持配置应用可用范围」。
- 目标用户不在范围内时报 230013。
  - 发送消息页错误码表：`230013`「Bot has NO availability to this user.」
- 限制：同一用户 5 QPS；接口 1000 次/分钟、50 次/秒；`uuid` 1 小时内去重。
  - 同页：「向同一用户发送消息的限频为 ==5 QPS==」；「1 小时内至多成功发送一条消息」；接口频率限制行「1000 次/分钟、50 次/秒」。

### 6. 卡片按钮回调

- 回调类型：新版 `card.action.trigger`（卡片 JSON 2.0）和旧版 `card.action.trigger_v1` 并存；新版回调接口页写明推送方式为 Webhook，长连接另有页面。
  - [卡片回传交互回调](https://open.feishu.cn/document/feishu-cards/card-callback-communication)：「卡片回传交互作用于飞书卡片的请求回调交互组件」。
  - [配置回调请求地址（旧版）](https://open.feishu.cn/document/ukTMukTMukTM/uYzMxEjL2MTMx4iNzETM)：旧版结构见 [消息卡片回传交互（旧）](https://open.feishu.cn/document/ukTMukTMukTM/uYzM3QjL2MzN04iNzcDN/configuring-card-callbacks/card-callback-structure)。
- 送达方式二选一：
  - Webhook：每个应用一个请求地址，保存时飞书发带 `challenge` 的 POST，须 1 秒内原样返回。[将回调发送至开发者服务器](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/event-subscription-guide/callback-subscription/step-1-choose-a-subscription-mode/send-callbacks-to-developers-server)：「你需要在 1 秒内将 `challenge` 值（JSON 格式）原样返回」。
  - 长连接（WebSocket）：服务器需能访问公网，不需要公网 IP 或域名；仅企业自建应用；每应用最多 50 个连接；集群模式，同一应用多个客户端时只有随机一个收到；旧版 v1 回调不支持长连接。[使用长连接接收回调](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/event-subscription-guide/callback-subscription/configure-callback-request-address)：「无需提供公网 IP 或域名」；「长连接模式仅支持企业自建应用」；「每个应用最多建立 50 个连接」；「只有其中随机一个客户端会收到消息」。
  - [处理卡片回调](https://open.feishu.cn/document/uAjLw4CM/ukzMukzMukzM/feishu-cards/handle-card-callbacks)：旧版「不支持 **使用长连接接收回调**」，只能发送至开发者服务器。
- 点击者 ID 字段：`event.operator` 含 open_id、union_id、user_id、tenant_key；`user_id` 要开通 `contact:user.employee_id:readonly` 才返回；其他字段含 `event.action`（value、form_value 等）、`event.context.open_message_id`、`open_chat_id`、`header.event_id`、`header.token`、`header.create_time`、`header.app_id`。
  - [卡片回传交互回调](https://open.feishu.cn/document/feishu-cards/card-callback-communication)：「回调触发者信息」；「仅当应用开启“获取用户 user ID”权限后才会返回」。
- 验证：
  - 新版回调有两种方式，Verification Token 校验和签名校验；配置了 Encrypt Key 时用签名校验：把 `X-Lark-Request-Timestamp`、`X-Lark-Request-Nonce`、`encrypt_key`、原始 body 依次拼接，做 SHA-256，与 `X-Lark-Signature` 比较。[接收并处理回调](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/event-subscription-guide/callback-subscription/receive-and-handle-callbacks)：「签名校验和 Verification Token 校验」；「将 `b` 用 sha256 算法得到字符串 `s`」。
  - Encrypt Key 的加密方式：AES-256-CBC，密钥是 Encrypt Key 的 SHA-256。[接收并处理回调](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/event-subscription-guide/callback-subscription/receive-and-handle-callbacks)：示例代码 `'AES-256-CBC', hash('sha256', $encrypt_key, true)`。
  - 旧版回调：SHA-1，顺序是 timestamp、nonce、Verification Token、body；不支持用 Encrypt Key 签名。[配置回调请求地址（旧版）](https://open.feishu.cn/document/ukTMukTMukTM/uYzMxEjL2MTMx4iNzETM)：「对 `byte[] b1` 进行 **SHA-1** 加密」；「不支持使用应用的 Encrypt Key 进行签名校验」。
  - 文档把防重放写成安全校验的用途之一，没有给出时间戳容忍窗口，未核实。[配置回调请求地址（旧版）](https://open.feishu.cn/document/ukTMukTMukTM/uYzMxEjL2MTMx4iNzETM)：「应用防止被重放攻击」。
  - 长连接模式自带加密和认证，不需要自己写解密和验签：[使用长连接接收回调](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/event-subscription-guide/callback-subscription/configure-callback-request-address)：「加密传输，无需额外处理加密解密逻辑」。
- 响应时限和更新卡片：3 秒内响应，响应体可以是提示、整张卡片、或空；响应里直接返回卡片即立即更新；延时更新用 `event.token`，30 分钟有效，最多更新 2 次；已发送卡片的回调交互 30 天有效，可更新 14 天。
  - [卡片回传交互回调](https://open.feishu.cn/document/feishu-cards/card-callback-communication)：「需要在 3 秒内响应回调请求」；token「有效期为 30 分钟，最多可更新 2 次」。
  - [处理卡片回调](https://open.feishu.cn/document/uAjLw4CM/ukzMukzMukzM/feishu-cards/handle-card-callbacks)：「其请求回调交互的有效期为 30 天」；「其可更新的的有效期为 14 天」。
- 按钮组件：交互类型包括 `callback`（回传到服务端）和 `open_url`（跳转链接）；有二次确认弹窗 `confirm`，文档写明它只在带提交属性的组件上生效。
  - [按钮组件](https://open.feishu.cn/document/uAjLw4CM/ukzMukzMukzM/feishu-cards/card-json-v2-components/interactive-components/button)：`"type": "callback"`；`"type": "open_url"`；`confirm`「二次确认弹窗配置」。
  - 同页对 confirm 的限定：「confirm 字段仅在用户点击包含提交属性的按钮时才会触发二次确认弹窗」。
- 「回调地址能否按卡片维度设置」：不能，文档明说。
  - [处理卡片回调](https://open.feishu.cn/document/uAjLw4CM/ukzMukzMukzM/feishu-cards/handle-card-callbacks)：「不支持卡片维度设置回调的请求地址」。

### 7. open_id 的作用域与对外部账号的映射

- open_id 只在一个应用内有效；跨应用要用 union_id（同一开发者）或 user_id（同一租户）。
  - [用户身份概述](https://open.feishu.cn/document/home/user-identity-introduction/introduction)：「同一个 user_id 在不同应用中的 open_id 不同」；「不要在跨应用的数据通信过程中使用 open_id」。
  - [如何选择使用哪种 ID](https://open.feishu.cn/document/home/user-identity-introduction/user-id)：「推荐开发者优先使用 Union ID」。
  - user_id 仅限自建应用，需申请「获取用户 User ID」权限，也叫 employee_id。同页：「仅支持**自建应用**申请 User ID」。
- 映射到外部账号的现成能力：
  - 用邮箱或手机号换用户 ID：`batch_get_id`，需 `contact:user.id:readonly`，一次最多 50 个，不支持企业邮箱。[批量获取用户 ID](https://open.feishu.cn/document/server-docs/contact-v3/user/batch_get_id)：「最多可传入 50 条」；「不支持企业邮箱」。
  - 读用户邮箱、手机号要另申请权限；[获取单个用户信息](https://open.feishu.cn/document/server-docs/contact-v3/user/get)里 `email` 需 `contact:user.email:readonly`，`mobile` 需 `contact:user.phone:readonly`。
  - 官方建议企业自己的 user_id 取值与既有系统一致（邮箱前缀、工号或手机号）：[如何选择使用哪种 ID](https://open.feishu.cn/document/home/user-identity-introduction/user-id)。
- 补充：网页应用 OAuth，授权页在飞书客户端内打开时可免确认；授权码 5 分钟有效、只能用一次。
  - [获取授权码](https://open.feishu.cn/document/authentication-management/access-token/obtain-oauth-code)：「在飞书客户端内打开网页应用时可免确认直接跳转」；「授权码的有效期为 5 分钟，且只能被使用一次」。

### 8. 飞书审批的开放能力

- 在审批应用里建原生审批：自建应用和商店应用都能调 `POST /open-apis/approval/v4/approvals` 创建定义，但文档说明通过 API 建的定义不能在后台或用 API 停用、删除，且不推荐自建应用用它。
  - [创建审批定义](https://open.feishu.cn/document/server-docs/approval-v4/approval/create)：「无法从审批管理后台或以 API 方式停用、删除」；「不推荐企业自建应用使用该 API 创建审批定义」。
- 发起实例：`POST /open-apis/approval/v4/instances`，需发起人 user_id 或 open_id、`approval_code`、`form`；`uuid` 做幂等，冲突报 60012；100 次/分钟。
  - [创建审批实例](https://open.feishu.cn/document/server-docs/approval-v4/instance/create)：「同一个 uuid 只能用于创建一个审批实例」；「100 次/分钟」。
- 状态回传：先订阅审批 `POST /open-apis/approval/v4/approvals/:approval_code/subscribe`，再订阅事件 `approval_instance`（状态含 PENDING、APPROVED、REJECTED 等），也有 `approval_task`。
  - [审批实例状态变更](https://open.feishu.cn/document/ukTMukTMukTM/uIDO24iM4YjLygjN/event/common-event/approval-instance-event)：「用户创建审批后，触发该事件并推送 PENDING（审批中）状态」。
  - [订阅审批事件](https://open.feishu.cn/document/server-docs/approval-v4/approval/subscribe)。
- 审批任务接口：存在同意、拒绝任务的接口 `POST /open-apis/approval/v4/tasks/approve`、`/reject`（权限 `approval:approval`）；审批域用 tenant_access_token 时默认拥有租户下所有数据权限。
  - [审批概述](https://open.feishu.cn/document/server-docs/approval-v4/approval-overview)：「默认拥有租户下的所有数据权限」。
- 三方审批：流程留在三方系统，飞书审批中心负责展示、状态操作和通知。
  - [三方审批接入指南](https://open.feishu.cn/document/ukTMukTMukTM/uAzNyYjLwcjM24CM3IjN)：「实际审批流程仍然是在三方审批系统内完成」。
  - 三方审批定义 `POST /open-apis/approval/v4/external_approvals`：配置 `action_callback_url`、`action_callback_token`、`action_callback_key`。[创建三方审批定义](https://open.feishu.cn/document/server-docs/approval-v4/external_approval/create)：「审批中心调用该 URL 通知三方系统」。
  - 实例和任务同步用 `POST /open-apis/approval/v4/external_instances`。[同步三方审批实例](https://open.feishu.cn/document/server-docs/approval-v4/external_instance/create)。
- 在飞书里批还是跳回：两种都有文档依据。
  - 审批中心「待办」「已办」里每条任务带跳转链接，打开方式由 `display_method` 决定（BROWSER 系统浏览器、SIDEBAR 侧边抽屉、NORMAL 飞书内嵌页面、TRUSTEESHIP 托管）。[同步三方审批实例](https://open.feishu.cn/document/server-docs/approval-v4/external_instance/create)：「用于跳转回三方审批系统查看任务详情」。
  - 任务可配快捷同意、拒绝（`action_configs`），文档写明只支持移动端；`is_need_reason` 为 true 时，操作后还要跳转填审批意见。同页：「快捷审批目前仅支持在飞书移动端操作」；「审批人在审批中心操作任务后，还需要跳转填写审批意见」。
  - 审批 Bot 消息 `POST /open-apis/approval/v1/message/send`（权限 `approval:approval:readonly`）：审批人在消息卡片内即可批。[发送审批 Bot 消息](https://open.feishu.cn/document/ukTMukTMukTM/ugDNyYjL4QjM24CO0IjN)；[三方审批接入指南](https://open.feishu.cn/document/ukTMukTMukTM/uAzNyYjLwcjM24CM3IjN)：「审批人可以在消息通知的卡片内一键完成审批」。
  - 快捷审批回调给三方的内容：`action_type` 为 APPROVE 或 REJECT，带操作人 user_id 和 `token`（等于 `action_callback_token`）；配置了 `action_callback_key` 时参数加密放在 `encrypt` 里；10 秒超时，超时则卡片报错且不更新。[三方快捷审批回调](https://open.feishu.cn/document/server-docs/approval-v4/approval-reference/quick-approval-callback)：「回调超时时间 10s」。
  - PC 端「待办」列表能否不跳转直接批：未核实（读了 external_instance/create、external_task/overview、external_approval/overview、三方审批接入指南）。

### 9. 基础免费版、未认证企业的可用性（只列文档写明的限制）

- 自建应用 API 调用量：基础免费版内，单租户下所有自建应用的 API 调用总量有每月上限，每月 1 号刷新；未认证与认证企业的上限在该页写为相同。页面写的数值是 2026 年 6 月份限时 100 万次；12 月现行数值页面没有写，未核实。
  - [自建应用 API 调用量上限调整说明](https://open.feishu.cn/document/platform-notices/platform-updates-/custom-app-api-call-limit)：「未认证企业和认证企业的自建应用 API 调用总量上限均为 2026 年 6 月份限时 100 万次」。
- 超量：HTTP 429，错误码 99991403；90%、100% 时向管理员和开发者推送预警。
  - 同页：「继续调用将会失败，并返回 `99991403` 错误码」。
- 计量范围：除不计量清单外的 OpenAPI 都计量；清单含认证授权、事件订阅、通讯录、人事、招聘、AI 能力等。发消息和审批接口不在清单里，通讯录（含 `batch_get_id`）在清单里。
  - 同页：「除下表 **不计算调用量的 OpenAPI** 之外的其他 OpenAPI 均计算 API 调用量」。
- 不计量：失败的 4xx、5xx 调用不占用量；群里自定义机器人以 webhook 方式发消息不占用量。
  - 同页 FAQ：「调用 API 失败，返回 4xx/5xx 错误码，是否占用企业的 API 调用量？」答「不占用」；自定义机器人 webhook「不会计入 API 调用量」。
- 长连接模式仅企业自建应用（见第 6 项）。机器人发消息、卡片回调、审批 API 这几页里没有写版本限制，我对「免费、基础、认证」做了全文检索，无命中；但「没有写」不等于「没有限制」，且飞书版本对比页（feishu.cn/service）是前端渲染，读不到正文，版本能力差异未核实。
- API 列表页里标示各接口是否计入调用量的那一列：页面是前端渲染，未取到可靠正文，未核实（上面「计量范围」一条以调用量说明页的清单为准）。

---

## 未核实清单

- 飞书：2026 年 12 月现行的基础免费版调用量上限；审批、机器人、卡片能力是否按版本或是否认证限制；API 列表页里各接口是否计入调用量的标注；回调签名的时间戳容忍窗口；PC 待办列表是否不跳转即可批。
- HumanLayer：托管服务现状、记录保留期、Email 通道的响应人确认。
- LangGraph：恢复调用与具体审批人的绑定；审批决定的单独存放位置。
- Claude / MCP：审批人身份与审批记录位置。
- Microsoft：点击者身份核实。
- Salesforce：独立审批人的身份与存放位置；`require_user_confirmation` 一条来自存档副本。
- ServiceNow：按工具设置模式、点击者身份、面板展示内容。
- Okta、GitHub、HCP Terraform、AWS：审批记录存放位置；HCP Terraform 的 Slack 是否有审批以外的交互。
- PagerDuty：AI agent 审批流程文档，未找到公开文档。
- ConductorOne：展示内容、记录位置、MFA 或分级，未找到。
