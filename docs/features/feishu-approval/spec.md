# feishu-approval

Status: implemented
Approved: ready · 2026-12-06 · 「feishu-approval 改 ready」 · 对话
Approved: implemented · 2026-12-06 · 「feishu-approval 改 implemented」 · owner 和主会话的对话，由主会话转达
Tier: heavy — 碰凭据（飞书应用密钥、回调口令和加密密钥）和审批权，审批内容要进飞书，还要先实测飞书审批的真实行为

## 给你看的一页
做什么：AI 发起一笔要审批的写操作时，这张单同时出现在审批人飞书「审批」应用的待办里，审批人还会收到审批机器人的消息卡片；在待办或卡片上按「同意」「拒绝」就批完，Mortise 照审批页同样的规矩判定（有没有审批权、是不是自己的单、过没过期）。现有的审批页留着，两边批的结果互相同步。
你会看到：
- 系统配置文件里多一段 `feishuApproval`：飞书应用编号、飞书审批定义编号、审批人名单（飞书 `user_id` 对上 Mortise 登录身份和各系统的角色）。
- 跑一次 `feishu-approval-setup`，飞书审批应用里出现「Mortise 写操作审批」。
- AI 发起要审批的写，调用照旧马上返回「待审批」；几秒内名单里有审批权的人（不含发起人）待办里多一张单，标题是系统和工具，摘要是过期时间和抹过敏感字段的参数，同时收到一条机器人卡片。
- 手机上在待办或卡片上按「同意」，单子批准，待办移到已办，其他审批人的这条也消失；AI 再调就执行。按「拒绝」同理。点「查看详情」在飞书侧边栏打开现有的审批页。
- 在网页上批的，飞书里跟着变；单子过期没人批，飞书里变「已终止」。
- 飞书一时调不通，后台自己重试；明确失败的在「失败写回」页看得到，单子照样能在网页上批。
不做：
- 审批流程不搬进飞书：一张单一个人批就算数，不做多级、会签、转交、加签。
- 不做飞书账号自动绑定，名单手写在配置里。
- 不在飞书里发起审批，单子只由 AI 的写操作产生。
- 不改审批单、发件箱、审计事件的格式。
代价和已知限制：
- 要一个飞书能访问的公网地址收回调；现在没有线上部署，开发和走查用临时隧道。
- 飞书的回调本身只靠一个固定口令和一把加密密钥证明来源，没有时间戳和签名。所以 Mortise 给每条任务另加一个签名，签名的密钥只在 Mortise 这边、从不发给飞书；只泄漏口令和加密密钥，伪造不出回调。但签名跟着那条任务走、不分同意还是拒绝：拿到某条任务完整内容的人（比如飞书平台本身），能以那位审批人的名义对那一张单任选同意或拒绝。重放已处理的回调不会改结果。
- 配置里标成「只能在审批页批」的工具，飞书里只有「查看详情」，没有一键同意。
- 参数摘要（最多 5 项，每项最多 100 字，敏感字段已抹）会存进飞书，审批人的飞书里看得到；超过 5 项要点详情看全。
- 快捷「同意」「拒绝」在手机待办列表和审批机器人卡片上能用（电脑端的卡片也实测过能按）；电脑上的待办列表没有快捷按钮，要点详情去审批页批。卡片上的「查看详情」在电脑上用系统浏览器打开，不是飞书侧边栏。
- 一个人批了之后，其他审批人卡片上的按钮还在，按了会提示「已经处理过了」；待办列表里的会消失。
- 待办列表上每项只显示一行，长的会被截断，要点进详情看全。
- 回调口令、加密密钥、签名密钥要定期换：换环境变量、重跑一次 setup 命令；换任何一把之后，换之前发出的待办和卡片在飞书里按同意会被拒，要去审批页批。
- 名单里的角色和身份提供方里的角色是两份，对不上时以名单为准（只对在飞书里批生效）。
- 单子没批完时改了名单：结果同步按改后的名单算，被删掉的人的待办会一直留着，按了会被拒；要在飞书审批后台手动处理。
- 每张单大约占 2 次加审批人数次飞书月调用量，和飞书连接器共用额度（你的企业是基础免费版，这个月上限 100 万次）；超了以后同步标失败、不重试，单子照样能在网页上批。
- 飞书的去重只管 1 小时，超时后的重试偶尔会让审批人多收一条卡片。
- 后台进程要多一个只读权限：读审批单的租户、编号、状态、过期时间（看不到参数），用来判断还要不要同步。过期后要再等 1 分钟才把飞书里的单收成「已终止」，免得和刚好压线的批准撞上。
- 飞书基础免费版能用三方审批，已实测。
要你定的：6 张卡（D1 到 D6），都标了推荐，选错难退的 1 张（D3：选 A 后已同步到飞书的摘要收不回）；另有 14 项 agent 自定，列在 decisions.md。
怎么算做完：
1. 新待批单同步到飞书：名单里有审批权的人收到待办和卡片，内容对，参数摘要抹过、转义过（验收 1、2、3）
2. 同一张单只同步一次；不该同步的情形不同步；连接器冒充不了同步消息，回滚了不留同步（验收 4、5、21、22、23）
3. 飞书回调的同意、拒绝照审批页的规矩生效；口令、密钥、任务签名、人、单、状态任何一样不对都不改状态；只能在审批页批的工具在飞书里批不了；报错不泄露名单（验收 6、7、8、9、20、27）
4. 网页上批、飞书上批、过期，飞书里都跟着变；压线批准、先批后同步也不出错（验收 10、11、25、26）
5. 飞书出错时重试或标失败，从不挡住网页审批和写操作（验收 12、13）
6. 配置写错、缺密钥时起不来；不配就和现在一样；建审批定义的命令能用（验收 14、15、16）
7. 密钥、口令、令牌不进任何记录和报错；后台进程看不到参数（验收 17、24）
8. 真飞书里走一遍：待办出现、手机上一键同意、AI 再调执行；侧边栏打开审批页（验收 18、19）

## 外部依据
飞书事实都在 evidence.md，按编号引用：三方审批的分工（E1）、建审批定义（E2）、同步实例和任务（E3）、快捷审批回调（E4）、审批机器人消息（E5）、校验实例（E6）、审批中心只按天聚合提醒（E7）、`user_id` 和 `open_id`（E8）、月调用量（E9）。旧调研稿哪些还能用，见 evidence.md「旧调研稿怎么用」。换令牌、令牌缓存、只发写死的地址、`redirect: "error"` 沿用飞书连接器已核实的做法（`docs/reference/feishu.md`「换应用令牌」一行）。

## 接口

### 1. 系统配置文件
顶层在 `systems` 之外多一个可选的键：

```json
"feishuApproval": {
  "appId": "cli_ab9825286fb89c1b",
  "approvalCode": "<feishu-approval-setup 打印的编号>",
  "approvers": [
    { "tenant": "acme", "feishuUserId": "a987sf9s", "issuer": "https://casdoor.example.com", "sub": "u-123",
      "roles": { "feishu_maint": "supervisor" } }
  ],
  "pageOnly": [{ "system": "feishu_maint", "tool": "feishu_maint_create" }]
}
```

- `appId` 的格式规则同飞书连接器设置里的 `appId`。`approvalCode` 可以先不写（第一次跑 setup 之前），但服务和后台进程见到 `feishuApproval` 而没有 `approvalCode` 时不启动。
- `approvers` 1 到 200 条。`feishuUserId` 在整份名单里唯一；同一对 `tenant` + `issuer` + `sub` 只出现一次；`tenant` 的 UTF-8 不超过 48 字节（要放进 `action_context`，见「接口」第 4 节）。`roles` 的每个键必须是 `systems` 里某个系统，值必须是那个系统权限表里的角色。
- `pageOnly` 可选，最多 64 条，每条的系统必须在 `systems` 里，同一对系统 + 工具只出现一次；列在这里的工具只能在审批页批（D6）。工具名只查格式（同工具名规则），不查是否存在：连接器的工具清单要到运行时才有。
- 名单里一条的 Mortise 身份是 `{ tenantId: tenant, userId: actorUserId(issuer, sub), role: "", rolesBySystem: roles, via: "feishu" }`，和网页登录算出的用户编号相同（`packages/server/src/identity.ts` → `actorUserId`）。
- 有 `feishuApproval` 时这四个环境变量必需，服务、后台进程缺了就不启动：`FEISHU_APP_SECRET`、`FEISHU_APPROVAL_CALLBACK_TOKEN`、`FEISHU_APPROVAL_CALLBACK_KEY`、`FEISHU_APPROVAL_CONTEXT_KEY`（后三个各至少 32 个字符）；setup 命令只要前三个。前三个飞书那边也有；`FEISHU_APPROVAL_CONTEXT_KEY` 只在 Mortise，从不发给飞书。
- 写错时 `loadSystemsConfig` 拒绝，报错只带位置和原因词，不带值；`systems-check` 同样检查文件，不查环境变量。
- 回调地址是 `approvalBaseUrl` 的源加 `/feishu/approval/callback`；详情链接 `approvalBaseUrl/<审批单号>` 是去掉 `approvalBaseUrl` 结尾的斜杠再拼。后台进程的配置里没有 `approvalBaseUrl`，所以由服务端在入队时把回调地址写进 `open`、`notify` 的载荷；setup 命令读 `serve` 的配置自己算。
- `loadSystemsConfig` 的返回值多一个解析好的 `feishuApproval`（没配时没有）。

实现位置：`packages/server/src/systems.ts` → `loadSystemsConfig`

### 2. 核心：建单和决定时入队同步消息

```ts
// packages/core/src/types.ts 新增
export interface ApprovalSyncMessage {
  operation: `approval_sync.${string}`;
  key: string;          // 和审批单号一起组成防重值
  payload: unknown;
  notBefore?: Date;     // 不早于这个时间投
  onlyIfUndecided?: boolean; // 投之前看审批单：已批准或已拒绝就跳过
}
export interface ApprovalSync {
  /** 只读内存，不调外部系统。返回空数组表示不同步。 */
  onPending(tenantId: string, a: ApprovalView): ApprovalSyncMessage[];
  onDecided(tenantId: string, a: ApprovalView): ApprovalSyncMessage[];
}
// GovernanceOptions 和 createApprovalDesk 的参数各新增 approvalSync?: ApprovalSync
```

- `approvalGate` 返回 `pending` 时，在同一个租户事务里、提交之前，把 `onPending` 给的每条消息插进 `biz.outbox`：`system` 是审批单的系统，`operation` 照给的，`idempotency_key` 是 `approval_sync:<审批单号>:<key>`，`attempts` 0，`next_at` 是 `notBefore` 或现在，没有租约；`payload` 存成 `{ approval_id, only_if_undecided, data }`。用 `ON CONFLICT (tenant_id, idempotency_key) DO NOTHING`，重复调用拿到同一张单不会多插。
- `ApprovalDesk.decide` 成功改了状态时，在同一个事务里对 `onDecided` 给的消息做同样的事。
- 都不当场投递，只由后台进程领。连接器经 `Tx.enqueue` 用 `approval_sync.` 开头的操作名，按入队失败处理。

实现位置：`packages/core/src/governance.ts` → `createGovernance`；`packages/core/src/approvals.ts` → `createApprovalDesk`

### 3. 核心：后台进程按操作名分派

```ts
// packages/core/src/outbox.ts，createOutboxWorker 的参数新增
export type OperationDeliver = (m: OutboxDelivery, o: { deadline: Date; signal: AbortSignal }) => Promise<DeliveryOutcome>;
operations?: Record<string, OperationDeliver>;
```

- 领到 `approval_sync.` 开头的行：`operations` 里有这个名字才领，交给它而不是系统连接器的 `deliver`；`m.payload` 是入队时的 `data`。
- `only_if_undecided` 为真时，投之前读这张审批单：已批准或已拒绝，就不调 `operations`，这一行记成已送达、应答 `{ skipped: true }`。
- `approval_sync.expire` 另加一道：按数据库时钟 `now()`，审批单的过期时间加 60 秒还没到就不投、改期到那一刻。`ApprovalDesk.decide` 用事务开始时取的时间判过期，事务可能在过期之后才提交；60 秒要大于决定事务的最长时长加服务端和数据库的时钟偏差。
- 重试、试满标失败、审计、应答按系统抹字段存，沿用 `attemptDelivery`。
- 迁移 `0003`：`GRANT SELECT (tenant_id, id, status, expires_at) ON biz.approvals TO biz_worker`（D5 卡写的三列）。租户隔离用 `0001` 已有的 `tenant` 策略（不限角色，`biz_worker` 也受它管），不另加策略，不加放开所有行的策略。

实现位置：`packages/core/src/outbox.ts` → `createOutboxWorker`；`packages/core/migrations/0003_worker_approval_status.sql`

### 4. 服务端：要同步什么
服务端给核心的 `ApprovalSync`（只用配置和权限表，不调飞书）：

- `onPending`：先算审批人＝名单里同租户、`roles[系统]` 在这个系统权限表里 `approver` 为真、且编号不等于发起人的人；一个都没有就返回空数组。有就返回：一条 `approval_sync.open`（key `open`，`onlyIfUndecided`）；每个审批人一条 `approval_sync.notify`（key `notify:<feishuUserId>`，`onlyIfUndecided`）；一条 `approval_sync.expire`（key `expire`，`notBefore` 是过期时间加 60 秒，`onlyIfUndecided`）。
- `onDecided`：按当前名单算出的审批人一个都没有时返回空数组；否则一条 `approval_sync.result`（key `result`），带决定、决定时间、决定人对应的 `feishuUserId`（网页上批的、名单里没有这个人时为空）和按当前名单重算的审批人清单（`ApprovalView` 里没有当初的清单；名单中途改过的后果见「代价和已知限制」）。`result` 带和 `open` 一样的完整实例字段，摘要用同一个函数从同一份参数算，这样 `open` 因为单子已决定被跳过时，`result` 也能在飞书里建出终态的单。
- 载荷里有：审批单号、系统、工具、建单时间、过期时间、回调地址、详情链接 `approvalBaseUrl/<审批单号>`、审批人的 `feishuUserId` 和任务编号（`SHA-256(审批单号 + "\n" + feishuUserId)` 的小写十六进制前 32 位）、这张单能不能一键批（工具在 `pageOnly` 里就不能）、参数摘要。不放密钥、口令、任务签名，不放发起人编号。
- 参数摘要：先按这个系统所有角色 `mask` 的并集把参数递归抹一遍，规则和核心的 `maskFields`（`packages/core/src/guard.ts`）一样按键名、嵌套对象和数组里同名的键也算，但被抹的键留着、值换成「已隐藏」（`maskFields` 是把键删掉，读结果和投递应答在用它，不改它，服务端另写一个）；再取顶层键，按键名排序，取前 5 项；值不是字符串的转成 JSON；换行换成空格；值超过 100 个 Unicode 码点的截成前 99 个加「…」（共 100）；最后才按下面的写法转义，转义后可以超过 100。同一份摘要有两种写法（P4）：给同步实例 `form` 的是纯文字，飞书不渲染、会把 `\` 原样显示，所以不加转义；给机器人消息 `summaries` 的会按 Markdown 渲染，键和值里的 Markdown 符号（`\ * _ [ ] ( ) # > ~ |` 和反引号）前面加 `\`，`://` 换成 `：//`（全角冒号），因为光转义挡不住飞书把裸网址自动变成可点的链接。

- 任务签名：`HMAC-SHA256(FEISHU_APPROVAL_CONTEXT_KEY 的 UTF-8 字节, 租户 + "\n" + 审批单号 + "\n" + 任务编号 + "\n" + feishuUserId)`，写成 base64url。只在后台进程发 `open`、`notify` 的那一刻算，不进载荷和发件箱。
- 任务上下文 `taskContext`：`v1.<租户的 UTF-8 写成 base64url>.<审批单号>.<任务编号>.<任务签名>`，放进 `action_context`。飞书的卡片回调只带操作人、`message_id` 和 `action_context`，不带单号和任务编号（P3），所以单号、任务编号只能从这里读。名单里的租户编号 UTF-8 不超过 48 字节（配置校验拦），这样整串不超过 200 个字符（P3 实测 200 个字符原样带回）。

实现位置：`packages/server/src/feishu-approval.ts` → `createApprovalSync`、`taskContext`

### 5. 飞书侧

```ts
// packages/connectors/src/feishu-approval.ts
export function createFeishuApprovalBridge(options: {
  appId: string; approvalCode?: string;
  /** 读 FEISHU_APP_SECRET、FEISHU_APPROVAL_CALLBACK_TOKEN、FEISHU_APPROVAL_CALLBACK_KEY、FEISHU_APPROVAL_CONTEXT_KEY。 */
  env: NodeJS.ProcessEnv; fetch?: typeof fetch; now?: () => number;
}): {
  operations: Record<`approval_sync.${"open" | "notify" | "result" | "expire"}`, OperationDeliver>;
  setup(callbackUrl: string): Promise<{ approvalCode: string }>;
  readCallback(body: Uint8Array): FeishuCallback | { kind: "invalid"; reason: string };
};
export type FeishuCallback = { kind: "action"; action: "approved" | "denied"; feishuUserId: string; tenantId: string; approvalId: string; taskId: string; signature: string };
```

- `setup`：调 E2，定义名「Mortise 写操作审批」，回调地址、口令、密钥照配置，可见人 `viewers` 设成 NONE（单子都由 Mortise 发起，没人需要在飞书里发起；按人设可见要带 `user_id_type`，就要多开通讯录权限，P1），请求不带 `user_id_type`，`approval_code` 每次都传固定的自定义编号 `mortise_write_approval`：飞书按这个传入值匹配，匹配到就更新；传它返回的那个编号反而会新建一个定义（P3）。返回飞书给的编号。
- `open`：调 E3，`update_mode` 为 UPDATE，`instance_id` 是审批单号，状态 PENDING，发起人只写 `user_name`「AI 技能（经 Mortise）」，标题「<系统> · <工具>」，`form` 两项：「过期时间」（北京时间，写成 `YYYY-MM-DD HH:mm`，秒截掉）和「参数」（摘要各项写成「键：值」、用「；」连起来），`start_time`、实例的 `update_time`、任务的 `create_time` 和 `update_time` 都是建单时间（毫秒），不用发送时刻，`links` 两端都是详情链接，`display_method` 为 SIDEBAR，每个审批人一条 PENDING 任务；能一键批的单，任务带 `action_context`（这条任务的 `taskContext`）和 APPROVE、REJECT 两个快捷操作、不要求填意见，不能的这三样都不带。
- `notify`：调 E5，模板 1028，收件人是那个审批人，`uuid` 是防重值的 SHA-256 前 32 位（防重值里有审批人的 `feishuUserId`；飞书这个模板只按 `uuid` 去重、不看收件人，同一个 `uuid` 发给第二个人会被吞掉，E5 核查），`summaries` 每项一条「键：值」（最多 5 条，写法用 Markdown 那种，见第 4 节），「查看详情」链到详情链接，能一键批的单带 `action_callback`：载荷里的回调地址、口令、密钥（发送时从环境变量取）和 `action_context`（这条任务的 `taskContext`）；快捷操作的 `action_configs` 里 APPROVE 带 `next_status` APPROVED、REJECT 带 REJECTED，不带的话飞书在回调成功后不更新卡片（E5 核查）；不能一键批的不带 `action_callback` 和 `action_configs`，只有「查看详情」。四端链接 `url`、`android_url`、`ios_url`、`pc_url` 都填详情链接。
- `result`：调 E3，实例状态 APPROVED 或 REJECTED；决定人的任务记同样的结果，其余任务记 DONE；实例和任务的 `update_time` 用决定时间（毫秒，至少比建单时间大 1），所以晚到的 `open` 重试盖不掉它（P2：飞书丢掉 `update_time` 较小的同步）。
- `expire`：调 E3，带和 `open` 一样的完整实例字段，实例 TERMINATED，所有任务 DONE，`update_time` 用过期时间（毫秒）。
- 应答分类、原因词、`response` 只放 `{ reason, code?, log_id? }`（成功时 `open`、`result`、`expire` 放 `{}`，`notify` 放 `{ message_id }`），全部同飞书连接器（feishu-connector spec「接口」第 7 节）。
- `readCallback`：请求体先限 64 KiB 再解析；必须是带 `encrypt` 的 JSON，按 E4 解密，解出来的 `token` 和配置的口令按定长比较；`action_type` 只认 APPROVE、REJECT；`action_context` 必须有，并按 `taskContext` 的格式拆成租户、单号（UUID）、任务编号（32 位十六进制）、签名（43 个字符）。回调有两种形状（P3）：机器人卡片上按的只有 `user_id`、`message_id`、`action_context`；待办列表上按的另有 `approval_code`、`instance_id`、`task_id`。有 `instance_id` 就按待办形状：三项缺一就 `invalid`，`approval_code` 要等于配置的，`instance_id`、`task_id` 要等于 `action_context` 里的；没有 `instance_id` 而带了 `approval_code` 的，`approval_code` 也要等于配置的。不读 `message_id`：飞书把它写成超过 2^53 的 JSON 数字，按普通 JSON 解析会丢精度。任何一处不对返回 `invalid` 和原因词，不抛出飞书原文。

实现位置：`packages/connectors/src/feishu-approval.ts` → `createFeishuApprovalBridge`

### 6. 服务端：回调入口和命令
- `POST /feishu/approval/callback`：不要登录会话和防跨站表单令牌。`readCallback` 不是 `action` → HTTP 400。签名验过之前的各种 400 都回同一句 `message`「这张单没法在飞书里处理，请到审批页」，免得从报错里试出名单里有谁；验过之后才回具体原因。是 `action` → 按租户和 `feishuUserId` 找名单（找不到 → 400）；`taskId` 要等于这个人在这张单上的任务编号（不等 → 400）；按租户、单号、任务编号、`feishuUserId` 重算任务签名，和 `signature` 定长比较（不等 → 400）；单子的工具在 `pageOnly` 里 → 400，提示「这张单要在审批页批」；用名单那条的身份调 `ApprovalDesk.decide`，拒绝（没审批权、自己的单、已处理、过期、找不到）→ 400。
- 回调入口的应答：成功 → HTTP 200，响应体 `{"code":0}`（P3 实测空响应体和 `{"code":0}` 都让卡片变成已同意；HTTP 500 时待办状态不变）。400 时带 `message` 和 `without_prefix: true`：签名验过之后，已处理的单回「这张单已经处理过了」、过期的回「这张单已经过期了」、`pageOnly` 的回「这张单要在审批页批」、其余回「你不能批这张单」；飞书会不会把这句显示给审批人没实测，显示不出来也不影响状态。日志只记原因词。
- `feishu-approval-setup`：读和 `serve` 一样的配置，调 `setup`，把返回的编号加一个换行打印到标准输出，别的不打印；没有 `feishuApproval` 或缺前三个环境变量时非零退出，报错写法同服务启动时。
- 不配 `feishuApproval` 时不注册 `/feishu/approval/callback`（404）。
- `serve` 给核心和审批台传 `createApprovalSync` 的结果；`worker` 给 `createOutboxWorker` 传 `operations`。

实现位置：`packages/server/src/http.ts` → `createHttpApp`；`packages/server/src/cli/feishu-approval-setup.ts`

### 迁移和回退
- 加迁移 `0003`，只加列权限，不改表、不加策略。配置只扩不改。
- 回退：先从配置删掉 `feishuApproval`（旧版本见到会拒绝启动），再回退代码；`0003` 给的权限留着无害。旧版本的 `db:migrate` 见到已执行的 `0003` 不在目录里会报 `applied migration was deleted` 拒绝执行（服务和后台进程不跑迁移，照常启动）；下次要跑旧版本的迁移之前，以 `biz_owner` 执行 `REVOKE SELECT (tenant_id, id, status, expires_at) ON biz.approvals FROM biz_worker` 并删掉 `biz.schema_migrations` 里 `name = '0003_worker_approval_status.sql'` 那一行。发件箱里没发完的 `approval_sync.` 行，旧版本会交给系统连接器：飞书连接器标失败，演示连接器假装送达，都不往外发；想干净就先把它们标成 `failed`。飞书里已经同步的单子留在审批人的已办或待办里，要在飞书审批后台手动处理。
- 回不去的点：已经同步到飞书的参数摘要。

## 一直要成立的规矩
- 同步消息只在建单或决定的那个事务里写；事务回滚就没有。
- 同一张单、同一种消息、同一个收件人，发件箱里最多一行。
- 飞书回调能改变的只有审批单的状态（以及 `decide` 本来就会写的审计和发件箱行），而且只经 `ApprovalDesk.decide`，和审批页走同一套检查。
- 回调里的人只按名单认：名单外的 `user_id`、不在这个系统审批人里的、发起人本人，都改不了状态。
- 口令不对、解密失败、审批定义编号不对、单号或任务编号不对、任务签名不对或缺失的回调，不改任何状态。
- `FEISHU_APPROVAL_CONTEXT_KEY` 不出现在任何发往飞书的请求里；只知道口令和加密密钥算不出任务签名。
- `pageOnly` 里的工具，飞书单据和卡片上没有快捷操作，经回调批不了。
- 这份 spec 新增的东西里（同步消息载荷、它们的发件箱尝试记录和审计事件、回调日志和响应、报错），不出现参数里被抹字段的值、发起人编号、`FEISHU_APP_SECRET`、回调口令、回调密钥、签名密钥、任务签名和访问令牌。
- 送到飞书的参数摘要只来自「接口」第 4 节那一个摘要函数（`open`、`notify`、`result`、`expire` 都用它），被抹的字段只出现「已隐藏」。
- 工具调用返回「待审批」、审批页的「批准」「拒绝」按钮、飞书回调入口返回之前，都不发飞书请求。
- 飞书同步失败（不管哪种）不改审批单状态，也不影响之后在网页上批和执行。
- 已批准或已拒绝的单，不会被同步成「已终止」。
- 后台进程从审批单只读租户、编号、状态、过期时间。
- 同一张单发往飞书的实例同步，`update_time` 按建单、决定或过期时间排，决定和过期的总比建单的大。
- 不配 `feishuApproval` 时，行为和这份 spec 之前一样。

## 防谁和怎么定级
- 保护什么：审批决定权（怕被冒充）；调用参数里的敏感字段（怕泄漏进飞书）；应用密钥、回调口令、加密密钥和签名密钥（怕泄漏）。
- 边界：飞书 → Mortise 回调入口是不可信输入，过 `readCallback`（大小、解密、口令）、任务签名、名单、`decide` 四道；Mortise → 飞书只出同步载荷里的字段；飞书的同步应答只取 `code`、`message_id`、追踪号。
- 防谁：能访问回调地址的任何人，包括拿到了口令和加密密钥的人（这两个值飞书也有、每条机器人消息都带着，按会泄漏算；他能发任意请求、能重放截到的回调，但算不出任务签名）；名单外或没审批权的飞书用户；构造调用参数的 AI 调用方（控制参数文字，控制不了系统名、工具名、链接）。
- 不防什么：同时拿到口令、加密密钥和签名密钥的人，他能以名单里任何人的名义批能一键批的单（兜底是签名密钥只在 Mortise 的环境变量、定期换，高风险工具放进 `pageOnly`）；拿到某条任务 `action_context` 的人（飞书平台本身；能解开并截下回调的人，前提是能破开到回调地址的 HTTPS），他能以那位审批人的名义对那一张单任选同意或拒绝，因为签名不含操作类型、飞书也不让按钮各带各的上下文；截到一条还没处理成功的回调，改成相反的决定再发，同样有效；能改配置文件的人（能改名单和角色，他现在就能改权限表）；飞书平台和审批人看到摘要；能读进程环境变量或内存的人；1 小时后的重试偶尔多一条卡片。
- 资源预算：回调请求体 64 KiB，超了先拒再解密；每次回调最多一次名单查找和一次 `decide`，飞书给 10 秒；同步载荷固定字段加最多 5 项、每项 100 字的摘要；名单 200 人，一张单的任务数不超过名单里有审批权的人数（飞书上限 300）；每次飞书请求 10 秒上限。
- 定级表：
  - blocker：既没拿到那条任务的 `action_context`、也不知道签名密钥，就能经回调改变审批单状态；`pageOnly` 里的工具经回调被批；签名密钥出现在发往飞书的请求里；名单外、没审批权或发起人本人能经回调批单；被抹字段的值、发起人编号、密钥、口令、令牌进了飞书请求或任何记录；已决定的单被同步成相反或终止的状态。
  - major：违反其余验收或规矩但不越权、不泄漏（比如同一张单同步两次、飞书失败拖住了工具调用、过期单没同步成已终止）。
  - 建议：飞书里的文案和展示；要两个后台进程恰好在某两步之间同时中断才出现的重复同步。

## 验收标准
下面「后台跑一轮」指让后台进程一直领，直到没有到期的行；要越过过期时间的，测试直接改库里的 `expires_at` 和 `next_at`，不真等。
1. 名单里有两人在系统 S 有审批权（一人是发起人），一人没有：发起人发起 S 上要审批的写，调用立即返回「待审批」；后台跑一轮后，假飞书收到一次同步实例请求（PENDING、`instance_id` 是单号、只有另一位审批人的一条任务、带同意和拒绝两个快捷操作、两端链接都是 `approvalBaseUrl/<单号>`、`display_method` 为 SIDEBAR、发起人只有 `user_name`），和一次发给这位审批人的模板 1028 机器人消息（带回调地址和口令）；任务和消息的 `action_context` 都等于按「接口」第 4 节算出的 `taskContext`。
2. 同步请求和机器人消息里有系统名、工具名、`YYYY-MM-DD HH:mm` 写法的北京时间过期时间；摘要按键名排序后取前 5 项，超过 100 个码点的值截成 99 个加「…」。
3. 参数里被抹的字段只显示「已隐藏」，包括嵌套在对象和数组里的同名字段（比如 `customer.phone`、`contacts[0].phone`），被抹的值不出现在发件箱载荷和发给假飞书的请求里；参数值里有 Markdown 链接写法、星号、换行和一个 `https://` 网址时：同步请求的 `form` 里换行变空格、没有加 `\`；机器人消息的 `summaries` 里符号前加了 `\`、换行变空格、`://` 变成 `：//`。
4. 同一个人用同样参数在过期前再调一次，发件箱不多行，假飞书不再收到请求。
5. 这些情况发件箱里没有同步行：没配 `feishuApproval`；租户不在名单里；系统 S 在名单里没有发起人以外的审批人；不需要审批的写、读、权限检查就拒绝了（没建单）的调用。
6. 用正确的口令和密钥按 E4 加密一个 APPROVE 回调（操作人是那位审批人、`action_context` 是这条任务的 `taskContext`），卡片形状（只有 `user_id`、`message_id`、`action_context`，`message_id` 是超过 2^53 的数字）和待办形状（另有 `approval_code`、`instance_id`、`task_id`）各测一次：回调返回 200，单子变已批准，审计导出里有一条审批决定，审批人是名单里他的 Mortise 编号；发起人再调，写操作执行。
7. 同样方式的 REJECT 回调：单子变已拒绝，发起人再调得到「审批被拒」。
8. 这些回调都返回 400、单子状态不变：口令错；密钥错或没加密；超过 64 KiB；待办形状里 `approval_code` 不对、`instance_id` 或 `task_id` 和 `action_context` 里的不一致；`action_context` 格式不对或单号不存在；名单外的 `user_id`；名单里但在 S 没审批权；操作人是发起人；任务编号是别人的；`action_context` 缺失、单号换成另一张存在的待批单（任务编号和签名还是这张的）、是别人的签名、或用别的签名密钥算的；单子已过期。
9. 第 6 条的回调原样再发一次：返回 400，`message` 是「这张单已经处理过了」，状态和审计不变。
10. 在网页审批页批准一张已同步的单：后台跑一轮后假飞书收到 APPROVED 同步，这位审批人的任务 APPROVED、其余 DONE；经回调批的同样。之后到了过期时间，不再有任何同步请求。
11. 一张单到过期时间还没批：过期后 60 秒内（按数据库时钟）后台不发 TERMINATED；60 秒后的一轮里同步 TERMINATED、所有任务 DONE。
12. 假飞书对同步依次回限流、HTTP 500、超时（形式同 feishu-connector spec「接口」第 7 节），第四次回成功：按现有退避（`attemptDelivery`）重试、最终送达，同一条机器人消息每次的 `uuid` 相同；明确拒绝的标失败、不重试，用身份提供方给的角色在这个系统有审批权的人在现有的「失败写回」页看得到这一行，操作名 `approval_sync.open` 之类。
13. 假飞书收到请求一直不回时：不起后台进程，工具调用 1 秒内返回「待审批」，审批页批准 1 秒内生效，写操作照常执行，假飞书收到的请求数是 0。
14. `feishuApproval` 写错时 `loadSystemsConfig` 和 `systems-check` 拒绝，报错带位置和原因词、不带值：多了未知键、`appId` 格式不对、名单为空或超过 200 条、`tenant` 超过 48 字节、`feishuUserId` 重复、同一身份重复、`roles` 里的系统不存在、角色不在那个系统的权限表里。
15. 配了 `feishuApproval` 而缺任一必需环境变量、口令或密钥短于 32 个字符、或没有 `approvalCode` 时，服务和后台进程启动时抛错退出，报错只说第一个不合格的是哪一项（长度按字符数，空字符串算缺）；不配时现有测试和行为不变。
16. `feishu-approval-setup` 对假飞书发一次建定义请求（回调地址是 `approvalBaseUrl` 的源加 `/feishu/approval/callback`，`approval_code` 是 `mortise_write_approval`，可见人是 NONE、请求不带 `user_id_type`），把假飞书返回的编号加一个换行打印到标准输出，输出里没有别的内容（换应用令牌的请求不算在「一次」里）；没有 `feishuApproval` 时非零退出。
17. 用标记值当 `FEISHU_APP_SECRET`、回调口令、回调密钥、签名密钥、假飞书发的令牌、被抹字段的值和发起人编号，跑完验收 1、6、8、12、16：标记值不出现在这份 spec 新增的发件箱行、它们的尝试记录和审计事件、进程日志、报错和回调响应里（发起人编号在原有的审计事件里照旧）（口令和加密密钥只出现在发给假飞书的建定义和机器人消息请求里，签名密钥在任何发给假飞书的请求里都不出现，任务签名只出现在 `action_context` 里）；假飞书回的 `msg`、`error.message` 标记文字也不出现在这些地方。
18. 用 owner 的应用和飞书：AI 发起一笔要审批的写，owner 的飞书待办和审批机器人里出现这张单；手机上按「同意」，单子批准，AI 再调执行；另一张在电脑端卡片上按「同意」也批准。（live）
19. 在飞书电脑端的待办列表里点这张单的「查看详情」，侧边栏打开这张单的审批页，登录后能批。（人工）
20. 工具列在 `pageOnly` 里时：同步请求的任务不带快捷操作和 `action_context`，机器人消息不带 `action_callback` 和 `action_configs`；即使发来一个口令、加密、任务签名都正确的 APPROVE 回调，也返回 400、单子状态不变；在审批页照常能批。
21. 连接器在 `Tx.enqueue` 里用 `approval_sync.` 开头的操作名：`Tx.enqueue` 抛错（同现有的入队失败），发件箱没有这一行；只拦带点的 `approval_sync.` 前缀。
22. 后台进程的 `operations` 里没有某个 `approval_sync.` 开头的名字：这一行不被领，`attempts` 不变，不交给系统连接器。
23. 建单事务在插完同步消息之后、提交之前出错回滚（怎么注入由测试定，比如数据库层让提交失败）：调用方拿到报错，没有审批单，发件箱里也没有这张单的同步行；决定事务回滚同样。
24. 以 `biz_worker` 身份读 `biz.approvals`：租户、编号、状态、过期时间四列能读，读参数等其他列报权限错误；在一个租户的事务里读不到别的租户的行（零行）。
25. 单子在过期前批准、但决定事务在过期之后、过期加 60 秒之前才提交：后台在这期间跑的各轮都不发 TERMINATED，之后发 APPROVED，从头到尾没有 TERMINATED 同步。
26. 单子在 `open` 投出之前就被批准：`open` 和各条 `notify` 都记成跳过，假飞书没收到卡片；收到的唯一一次实例同步是带完整字段的 APPROVED。另一张单 `open` 的请求已经发出、被假飞书拖住，`result` 先到、`open` 后到：假飞书按 E3 丢掉 `update_time` 较小的同步，最终是 APPROVED；`open` 的 `update_time` 是建单时间，`result` 的比它大。
27. 签名验过之前的所有 400（`readCallback` 的各种 `invalid`、名单外、任务编号不对、签名不对）回的 `message` 完全相同。

## 开放问题
1. P1 到 P4 已跑完（2026-12-06），结果和据此做的改动见 evidence.md。剩 P5（侧边栏里登录审批页、卡片「查看详情」在电脑端走系统浏览器），放到走查时跑。
2. （已定）回调成功时回 HTTP 200 加 `{"code":0}`，P3 实测，见「接口」第 6 节。
3. 要不要再只收飞书出口 IP 发来的回调：P3 里 4 次回调来自 4 个不同的 IP，有 IPv4 也有 IPv6，还没和飞书公布的出口 IP 清单比对。比对后都在清单里就写成以后的一份 spec，否则不做。
4. （已定）owner 的企业是基础免费版，12 月 API 调用上限 100 万次、已用 76 次（2026-12-06 管理后台），见 evidence.md E9。

## 修订记录
从 ready 起每次改动记一行：日期 · 哪一节 · 为什么 · 相关的提交号或 PR 号。
- 2026-12-06 · 接口第 4 节参数摘要 · 澄清：`maskFields` 删键而验收 3 要「已隐藏」，写明服务端另写一个保留键的递归抹法 · PR 评审（yiongq/mortise#14）
- 2026-12-06 · 接口第 5 节 `open` · 澄清：实例的 `update_time` 也用建单时间 · 同上
- 2026-12-06 · 给你看的一页 · 和正文对齐：后台读四列、补列验收 21–27，选错难退改成 1 张 · 同上
- 2026-12-06 · 接口第 3 节迁移、迁移和回退 · 澄清：`0003` 不另加策略，靠 `0001` 的 `tenant` 策略隔离租户（效果相同，另加的策略还会让迁移测试的策略快照对不上）；回退写明旧版本 `db:migrate` 会拒绝、要撤权限并删迁移记录 · 实现评审（安全视角）
