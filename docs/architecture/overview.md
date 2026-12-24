# Mortise · 架构总览

## 给你看的一页
Mortise 是一个放在 AI 技能和企业系统之间的服务。技能想查数据或改数据，都要先经过它。

现在有三块，外加一个技能包：
- 核心：判断这个人能不能做这件事，要不要先找人批，同样的请求是不是做过了，并把每一步记进带签名的记录里。
- 服务入口：对外开网络接口，认出调用的人是谁，再把请求交给核心；另有一个审批用的网页和一个在后台补发消息的进程。
- 连接器：真正去调外部系统的代码。现在有三个：接飞书多维表格的、演示用的，和一个给记录盖可信时间戳的客户端。
- 技能包（`skill-packs/manufacturing/`）：装进 Claude Code、Codex 这类客户端的 AI 技能，改编自 Anthropic 的 Claude for Manufacturing。现在有两个技能：「晨报」经 Mortise 按调用者本人的权限读工厂数据，用自带的 Python 脚本算出早会要看的数，写成一页晨报，只读；「故障诊断并起草保养工单」读设备、停机、工单和保养计划，用脚本算出这台设备的证据，写候选原因和一张「计划保养」工单草稿，用户说「提交」后经 Mortise 审批写进飞书。

一次典型的写操作：技能发来请求 → 服务入口验明身份 → 核心查权限、查是不是重复请求 → 需要审批就先返回一个审批链接，等人在网页上批 → 批了之后执行，把结果、待发的消息和签名记录一起存进数据库 → 把消息发给外部系统，发不出去就由后台进程接着重试。

还没有的：这两个以外的行业技能、飞书以外的国内系统的连接器、Mortise 本身的安装文档。

运行在哪：设计成在 owner 的 Mac 上用 `compose.deploy.yaml` 常驻，外网只经 Cloudflare 隧道进来，数据库不出本机；文件和脚本已有，还没真部署。步骤见 `docs/ops/runbook.md`「首次装机」。

## 模块和边界
| 模块 | 管什么 | 不管什么 | 代码在哪 |
|---|---|---|---|
| 治理入口 | 解析角色、工具白名单、读写管线、提交后当场投递 | 平台协议、身份令牌 | `packages/core/src/governance.ts` → `createGovernance` |
| 审批与守卫 | 审批单的开单、决定、消费；归属预检、行级过滤、字段脱敏 | 审批界面 | `packages/core/src/approvals.ts` → `ApprovalDesk`；`packages/core/src/guard.ts`；`packages/core/src/rbac.ts` → `loadRbacConfig` |
| 幂等 | 查键、占键、保存结果；请求摘要 | 适配层自己的去重 | `packages/core/src/idempotency.ts` → `requestDigest` |
| 审计链 | 每租户一条链，追加、签名、导出、离线校验 | 签名密钥从哪来 | `packages/core/src/audit-chain.ts` → `appendAudit`；`packages/core/src/audit-export.ts` → `exportAudit`、`verifyAuditExport` |
| 发件箱与投递 | 事务内入队、当场投递、后台重试 | 外部系统的协议 | `packages/core/src/delivery.ts` → `attemptDelivery`；`packages/core/src/outbox.ts` → `createOutboxWorker` |
| 锚定 | 定期把链头摘要交给时间戳服务并保存回执 | 发网络请求 | `packages/core/src/anchor.ts` → `createAnchorer` |
| 迁移与事务 | 数据库迁移（含运行时建的 `mortise.schema_migrations`）、租户事务、限制连接器能跑的 SQL | 连接池 | `packages/core/src/migrate.ts` → `migrate`；`packages/core/src/tenant-tx.ts` → `withTenantTx`；`packages/core/src/tx.ts` → `createTx` |
| 网页会话存储 | 会话记录的存取 | Cookie、表单校验 | `packages/core/src/web-session.ts` → `createWebSessionStore` |
| HTTP 与 MCP 入口 | 路由、工具注册、参数校验、OpenAPI 文档、MCP 端点（写工具可带防重值 `idempotency_key`；内置只读工具 `mortise_approval_status` 查审批单状态） | 审批和幂等的状态 | `packages/server/src/http.ts` → `createHttpApp`；`packages/server/src/openapi.ts` → `buildOpenApi` |
| 身份与令牌 | 调用者令牌、OAuth 访问令牌的验证，映射出租户和角色 | 客户端授权与撤销 | `packages/server/src/token.ts` → `verifyActorIdentity`、`verifyOAuthAccessToken`；`packages/server/src/config.ts` → `loadRequestConfig` |
| 客户端授权 | 可选的 Mortise 授权入口。发现接口只公布动态注册，显式提供的客户端元数据网址仍须核实。复用公司登录，登录成功前授权请求只放在签名 Cookie 里、不占服务端名额，员工确认后签发令牌，按授权轮换和撤销。个人令牌仅供 HTTP 取数 | 公司身份和角色的来源仍是 Casdoor，审批决定由核心处理 | `packages/server/src/oauth-consent.ts` → `mountOAuthConsent`、`packages/server/src/oauth-grants.ts` → `createOAuthGrants` |
| 审批网页 | 登录、待批列表、审批详情、失败投递。参数的值原样显示，看不见的字符写成代码；工具和参数的中文名来自系统配置，参数的原名留在旁边，工具的原名收在折叠里。跟随系统深浅色，没有脚本 | 审批决定本身（调核心） | `packages/server/src/web-routes.ts`、`web-views.ts`、`text-views.ts`、`web-auth.ts`、`web-oidc.ts` |
| 本机自动演示报告 | 在独立合成环境核实首次写入、同参重试、读回、实际行数和审计验签终点。清理后生成离线 HTML | 交互审批单的执行证明、原始响应与审计原文 | `packages/server/demo/report.mjs` → `renderReport` |
| 本机交互演示 | 专用入口预置两张合成申请。指定主管可额外发起一张练习单，用公司账号决定，由原发起程序经治理入口提交。只有练习单可在写入后重试一次，按单核对实际业务行和审计摘要 | 通用查表、导出审计、替人审批 | `packages/server/src/interactive-demo.ts` → `startInteractiveDemo`，`packages/server/src/cli/interactive-serve.ts` → `interactiveReviewer` |
| 后台进程 | 循环跑发件箱重试和锚定 | 重试策略的判定（在核心） | `packages/server/src/worker.ts`；入口 `packages/server/src/cli/worker.ts` |
| 系统配置 | 接哪些系统、每个系统的权限，以及可选的 `feishuApproval`（飞书审批的应用、定义编号、审批人名单、只能在审批页批的工具；配了就要四个飞书环境变量）：演示开关打开时接写死的演示系统；设了 `SYSTEMS_CONFIG_FILE` 时再照文件接，文件有错就不启动。每个系统可以带一份 `settings`，原样交给那种连接器自己检查；还可以带一份 `labels`，给工具和参数写中文名，只给网页用，不进工具说明、审计和接口；连接器种类可以声明必需的环境变量，启动时缺了就不启动（检查命令不查）。服务和后台进程读同一个文件，启动时读一次 | 从文件加载代码（连接器种类只有编进程序的那几种）；把密钥写进文件（密钥走环境变量）；不重启就生效 | `packages/server/src/systems.ts` → `loadSystemsConfig`、`createRuntimeSystems`、`builtinConnectorTypes`、`ConnectorType`；`packages/server/src/tool-labels.ts` → `readLabels`、`checkLabels`、`createToolTexts`；`packages/server/src/runtime-config.ts` → `readSystemsConfigFile` |
| 飞书审批同步 | 配了 `feishuApproval` 时：待批单在建单事务里写同步消息进发件箱，决定时再写一条结果；后台进程按操作名（`approval_sync.` 开头）交给飞书侧投递，投之前看单子是否已决定，过期加 60 秒后才收成「已终止」。审批人、任务编号、任务签名、参数摘要（抹字段、取前 5 项、截断）都在服务端算 | 多级审批、飞书账号自动绑定、在飞书里发起审批 | `packages/server/src/feishu-approval.ts` → `createApprovalSync`；`packages/server/src/feishu-approval-config.ts`；`packages/core/src/approvals.ts` → `insertApprovalSync`；`packages/core/src/outbox.ts` → `OperationDeliver`；`packages/connectors/src/feishu-approval.ts` → `createFeishuApprovalBridge` |
| 飞书回调入口 | `POST /feishu/approval/callback`：解密、核口令和格式（`readCallback`），再按名单、任务编号、任务签名、`pageOnly` 查，最后只经 `ApprovalDesk.decide` 改状态。不配时不注册 | 审批规矩本身（同审批页） | `packages/server/src/feishu-approval.ts` → `createFeishuCallback`；`packages/server/src/http.ts` → `createHttpApp` |
| 命令行 | 起服务、起后台进程、生成密钥、签发令牌、导出审计、离线检查系统配置文件（`systems-check`）、建飞书审批定义（`feishu-approval-setup`） | — | `packages/server/src/cli/` |
| 技能包 | 技能的格式（插件清单、MCP 声明、每个技能目录自带要用的文件、出处行和 `NOTICE`）；晨报技能：取数脚本带调用者本人的凭据经 HTTP 工具接口取数、只往配置的地址发请求，计算脚本照上游规则算数、看不到的数写「算不出」；故障诊断技能：计算脚本按本机、同型号、模板备注、安全关键词整理证据，起草脚本给出防重值和开单日期，写操作照 `write-protocol.md` 先待批、批了用原值再调 | 治理本身（全在 Mortise）；看板和历史存档；定时触发 | `.claude-plugin/marketplace.json`；`skill-packs/manufacturing/`（`shared/scripts/mortise_fetch.py`、`skills/morning-plant-pulse/scripts/pulse_compute.py`、`skills/breakdown-diagnosis/scripts/facts.py`、`draft.py`）；格式检查 `tests/skill-packs/manufacturing/format.test.ts` |
| 连接器 | RFC 3161 时间戳客户端；合成的演示连接器；飞书多维表格连接器：按设置里的表生成查询工具和新增工具，新增只入发件箱，投递时带防重值，同一个多维表格的写排队，自己守租户、输入格式、请求只发到写死的两个地址 | 飞书的更新和删除、翻页、按用户的飞书身份调用；飞书以外的业务系统（还没有） | `packages/connectors/src/tsa.ts` → `createRfc3161Authority`；`packages/connectors/src/demo.ts` → `createDemoConnector`；`packages/connectors/src/feishu.ts` → `createFeishuConnector`、`checkFeishuSettings` |

依赖方向：connectors 只能依赖 core，server 可以依赖 core 和 connectors，core 谁都不依赖（`config/workspace-layers.json`）。`pnpm lint:deps` 按它检查；提交钩子和 CI 的 `checks` job 都跑 `pnpm lint`，会带上它。演示连接器没从 connectors 的入口导出，`packages/server/src/systems.ts` 按相对路径引它。

## 数据流
下面三段在 00-baseline 第 1 步逐条对过代码，核对记录见 `docs/architecture/00-baseline/log.md`。

**读调用。** 入口验明身份，得到每个请求的调用者（租户、角色）；集成允许的工具和核心白名单取交集，参数严格校验后进核心。核心解析角色、核对白名单，连接器在只读的租户事务里执行，结果做行级过滤和字段脱敏，再单独写一条审计。审计写失败就不返回数据。

**写调用。** 解析角色和白名单 → 查幂等（同样的请求重放旧结果，其中每条投递的状态是重放时现查发件箱得到的；不同请求用了同一个键算冲突）→ 归属预检 → 审批。待批返回审批链接；获准后在一个事务里占幂等键、消费审批单、执行、存结果和发件箱、写审计，然后提交。提交后对刚入队的消息当场投一次。

归属预检要连接器给前像（`Connector.preimage`）：更新、删除给写之前的那一行；新建可以给将要写进去的那一行（飞书新建就是这样），越权的单在审批前就被拒、不开审批单。前像核过的写不再查写完的结果。没给前像的写，角色有行规则时，写完的结果就当写进去的那一行：只收一个比得上行规则的对象，列表、空值或比不上的，整个事务回滚、返回 `row_denied`（write-row-check spec）。

**后台。** 一个后台进程里有两个循环，都在 `packages/server/src/worker.ts`，默认各隔 1 秒跑一轮；核心只提供跑一轮的函数。投递循环领取到期的消息去发，失败按退避重试（首次等 1 分钟，逐次翻倍到 1 小时封顶），试满 10 次或被对方明确拒绝就标成失败。锚定循环看各租户的链头：有新记录，并且从没盖过、或距上次满 1 小时、或新增满 1000 条，就把链头摘要交给时间戳服务，保存回执。

**飞书审批（配了才有）。** 待批单建出来的同一个事务里写 `approval_sync.open`、每个审批人一条 `notify`、一条推迟到过期加 60 秒的 `expire`；决定的事务里写 `result`。后台进程把它们同步成飞书「审批」里的待办和审批机器人卡片。审批人在飞书里按同意或拒绝，飞书回调 Mortise，照审批页的规矩决定。

对外的入口：`POST /api/v1/tools/{tool}`、`/mcp`、两份 OpenAPI 文档（`/api/openapi-3.1.json`、`/api/openapi-3.0.json`）、审批单的只读接口（`GET /api/v1/approvals/{id}`）和审批网页（`/approvals`、`/login`；批准和拒绝只在公司账号登录的会话里）、健康检查（`/health/live`、`/health/ready`）、飞书审批回调（`/feishu/approval/callback`，配了 `feishuApproval` 才有）。

## 信任边界
- 每次授权都向 Casdoor 重新登录。确认页区分客户端填写的名字和来自已核实域名的说明，跳回地址逐字核对。确认页和授权管理页通过 `packages/core/src/guard.ts` 的 `ApprovalPolicy.approvalMode` 按需获取目标角色的写入审批分类。普通客户端单列内置审批状态查询，个人取数令牌只列可用的业务读工具。客户端仅持有 Mortise 令牌，工具调用按上游用户编号核对有效授权，审批页对同一编号禁止自批。上游续期令牌逐条加密，授权码、个人令牌和本地续期令牌只存摘要，审计只加客户端编号。
- 调用方到服务入口：请求里的一切都不可信，包括经 AI 转述的内容。入口验明身份，参数按工具的模式严格校验。
- 权限、行规则、抹字段、审批、防重放都在核心，连接器不做这些。连接器是编进同一个进程的代码，没有机制拦它绕过核心，靠评审。
- 连接器给的前像要和它真正写的内容一致，核心不核对这一点；前像核过的写不再查写完的结果，所以有前像的更新工具能把调用者本人的行改到行规则之外，现在没有更新工具，做第一个时处理（write-row-check spec「防谁和怎么定级」）。
- 连接器到外部系统：连接器自己守四件事：调用者的租户对不对、输入格式、请求发到哪、结果里放什么。外部系统的应答当不可信的数据处理，它写的文字不带给调用方。
- 连接器的密钥只走环境变量，不进系统配置文件、结果、报错和日志；访问令牌只在内存里。能读进程环境变量或内存的人不防。
- 有权改系统配置文件的人可信：他能决定接哪些表、谁能用哪些工具。
- 审批决定只从刚用凭证登录过（输密码或飞书授权）的公司账号会话（Casdoor 交互登录，身份令牌带新鲜的 `auth_time`）和飞书回调进来，工具凭证（平台凭证、调用者令牌、服务账号、OAuth 访问令牌）一律当作 AI 拿得到：没有决定审批的 REST 接口和 MCP 工具，令牌登录的审批页会话只读。能操作审批人已登录浏览器或飞书客户端的 AI 不防（approval-decision-channel spec「防谁和怎么定级」）。
- 飞书 → 回调入口：请求不可信，能访问这个地址的人都算。依次过四道：`readCallback`（64 KiB、解密、口令、格式）、名单、任务编号和任务签名（密钥 `FEISHU_APPROVAL_CONTEXT_KEY` 只在 Mortise）、`decide`。签名验过之前的报错都是同一句。拿到某条任务 `action_context` 的人能对那一张单任选同意或拒绝，这是接受的剩余风险（feishu-approval spec「防谁和怎么定级」）。
- 查询条件是原样发给外部系统的，行规则和抹字段在结果回来后才做；所以哪些列能当条件由设置标明，要抹掉的列不能标。

## 结构图
```text
AI 客户端 / 平台
      │ 平台凭证 + 调用者令牌，或 OAuth 访问令牌
      ▼
packages/server ── HTTP / MCP 入口、身份、审批网页
      │ 调用者 + 工具调用
      ▼
packages/core ── 角色 → 白名单 → 查幂等 → 归属 → 审批
      │ 执行事务：业务写入 + 发件箱 + 幂等结果 + 签名审计
      ▼
当场投递 / 后台进程 ──► packages/connectors ──► 外部系统
PostgreSQL：每租户一条审计链 ──► 锚定 ──► connectors ──► 时间戳服务
      │ JSONL 导出
      └──► 离线校验（哈希链和签名由 Node 验，时间戳回执由 OpenSSL 3 验）
```

## 技术栈
版本取自 2026-12-04 本机 `node_modules` 里装的。「在哪定的」一列：写「沿用原仓库」的是从原仓库带过来的，本仓库还没有对应的 spec；其余写的是本仓库定它的那份 spec。

| 技术 | 版本 | 为什么选 | 在哪定的 |
|---|---|---|---|
| Node.js | 22.15 以上（本机 22.22.0） | 沿用原仓库 | 沿用原仓库 |
| pnpm | 10.30.2 | workspace | 沿用原仓库 |
| TypeScript | 7.0.2 | dependency-cruiser 18 要 TS 6 的解析器接口，在 `pnpm-workspace.yaml` 的 `packageExtensions` 里单独给它配了 TS 6 | 沿用原仓库 |
| PostgreSQL | 18.6（演示 compose 里的镜像） | 沿用原仓库 | 沿用原仓库 |
| pg | 8.23.1 | 数据库驱动 | 沿用原仓库 |
| PGlite | 0.5.16 | 单元测试里不起真库 | 沿用原仓库 |
| Hono / @hono/node-server | 4.13.18 / 2.1.7 | HTTP 框架 | 沿用原仓库 |
| @modelcontextprotocol/server | 2.4.0 | MCP 端点 | 沿用原仓库 |
| zod | 4.6.7 | 参数和配置校验 | 沿用原仓库 |
| OpenTelemetry（api / sdk-trace） | 1.10.0 / 3.1.1 | 链路追踪 | 沿用原仓库 |
| oidc-provider | 9.16.1 | 处理授权码、PKCE、令牌签发与轮换。固定版本以便核对适配器行为，首次兑换在调用库之前由数据库事务标记，验证失败也作废 | mcp-consent |
| Casdoor | v4.30.0（演示 compose 里的镜像） | OAuth 登录的身份提供方 | 沿用原仓库 |
| vitest | 5.1.0 | 单元测试和真库测试 | 沿用原仓库 |
| Playwright | 1.65.0 | 浏览器测试 | 沿用原仓库 |
| lefthook | 2.2.4 | 提交钩子：格式、lint、类型检查、spec-check 的暂存检查、提交信息格式 | restore-hooks-ci |
| SDD | 2.10.0 | 本机默认拦截整批重放。CI 保留旧代码全量基线，定向验证证据不足时回退全量。超时或门禁异常不计作检出 | ci-replay 的本机保护和测试报告校验需要此版本 |
| GitHub Actions | `.github/workflows/ci.yml` | CI：`checks`、`pg`、`image`（构建镜像）、`spec-check`、`red-on-base`、`mutants`（分三组），汇总成 `ci-ok` | restore-hooks-ci、deploy-tunnel、ci-replay |
| oxlint / oxfmt | 1.93.0 / 0.78.0 | 代码检查和格式 | 沿用原仓库 |
| dependency-cruiser | 18.7.2 | 依赖方向检查 | 沿用原仓库 |
| Python | 3.9 以上（本机 3.12；CI 的 ubuntu-24.04 自带 3.12） | 技能包的脚本跑在客户端机器上，只用标准库、不加依赖；上游晨报的计算脚本就是 Python，改写成 TypeScript 等于重写一遍 | morning-brief |
| 飞书开放平台接口 | 多维表格 v1、三方审批（定义 v4、实例 v4、审批机器人消息 v1）、令牌 `oauth/v3/token` | 不用官方 SDK，不加依赖：SDK 默认还在调旧的令牌接口，而要用的只有三个接口，直接用 Node 自带的 `fetch`。现行事实见 `docs/reference/feishu.md` | feishu-connector |

## 修订
- 2026-12-20 · 授权页面按角色说明写入审批规则和内置查询，实际调用的判定不变 · mcp-consent
- 2026-12-04 · 建立 · 接入 sdd 时按代码和原仓库的总览写的现状
- 2026-12-04 · 模块和边界、数据流、结构图 · 对代码后改掉四处不准的说法（依赖方向、检查不是自动的、校验不只靠 OpenSSL、定时循环在 server） · 00-baseline
- 2026-12-04 · 模块和边界、技术栈 · 提交钩子和 CI 补回：依赖方向检查改成自动跑，技术栈表加 lefthook 和 GitHub Actions 两行 · restore-hooks-ci
- 2026-12-05 · 给你看的一页、模块和边界、信任边界（新增）、技术栈 · 加了飞书多维表格连接器；第一次有连接器自己守的边界，所以写出信任边界一节 · feishu-connector
- 2026-12-06 · 模块和边界、数据流、信任边界、技术栈 · 加了飞书审批同步和回调入口 · feishu-approval
- 2026-12-06 · 数据流、信任边界 · 去掉决定审批的 REST 接口，令牌登录的审批页只读，审批决定只从公司账号会话和飞书回调进来 · approval-decision-channel
- 2026-12-06 · 信任边界 · 飞书回调四道校验的顺序改成和代码一致（先名单，再任务编号和签名） · 对照 `packages/server/src/feishu-approval.ts` → `createFeishuCallback`
- 2026-12-06 · 给你看的一页、模块和边界 · 技能包加了「故障诊断并起草保养工单」 · maintenance-workorder
- 2026-12-13 · 信任边界 · 上线的公司账号登录改用飞书，「输过密码」改成「刚用凭证登录过（输密码或飞书授权）」 · feishu-login
- 2026-12-24 · 模块和边界 · 系统配置可以给工具和参数写中文名，审批页和授权页改了排版、加了浅色 · page-polish
