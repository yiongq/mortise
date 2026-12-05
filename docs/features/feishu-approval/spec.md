# feishu-approval

Status: draft
Tier: heavy — 碰凭据（飞书应用的密钥和令牌）和审批，审批相关的内容要出 Mortise 进飞书，并且要先实测飞书发消息的真实行为

## 给你看的一页
做什么：有新的待批单时，Mortise 往飞书群里发一张卡片，告诉审批人有单在等批，点卡片上的按钮打开现有的审批页去批。批准、拒绝还是只在审批页上做。
你会看到：
- 系统配置文件里多一段 `approvalNotice`：写上飞书应用编号，和「哪个租户的哪个系统 → 发到哪个群」的路由。
- AI 发起一笔要审批的写操作，调用照旧马上返回「待审批」；一两秒内群里出现一张卡片：哪个系统、哪个工具、什么时候过期、单号末 8 位，一个「去审批页」按钮。
- 同一个人用同样的参数再调一次，拿到的还是那张单，群里不会再多一张卡片。
- 飞书限流、超时，后台自己重试；飞书明确拒绝（机器人不在群里、群解散了），这条通知标成失败，审批人在现有的「失败写回」页看得到。单子本身不受影响，照样能在审批页批。
- 没配 `approvalNotice`，一切和现在一样。
不做：
- 不在飞书里批准或拒绝，卡片上没有批准按钮。
- 不私信给个人，只发群。
- 卡片上不放调用参数，也不放发起人。
- 批完、拒了、过期后不回头改那张卡片。
- 审批单、发件箱的表结构不改，不加新表。
代价和已知限制：
- 群里不是审批人的人也看得到「某系统某工具有一张单在等批」和过期时间；看不到参数，点进审批页没有审批人身份就看不到单子。
- 审批人在飞书里看不出要批的具体内容，要点进审批页才知道。
- 通知最多晚一轮后台进程（默认 1 秒）加飞书的耗时；后台进程没在跑，通知就一直不发，工具调用不受影响。
- 每条通知占一次飞书月调用量，和飞书连接器共用一个额度（免费版的数文档前后不一致）。超了以后通知直接标失败、不重试。
- 飞书的去重只管 1 小时。一次发送超时、其实飞书已经发出，而重试又落在 1 小时以后，群里会多一张一样的卡片。
- 飞书会按它自己的规则审查消息内容，Mortise 管不了；被拦下的通知标失败。
- 群卡片里的按钮打开审批页时要不要重新登录、手机上能不能打开，要等实测（人工走查时看）。
- 过期前一直没发出去的通知（比如飞书挂了几个小时）就不发了，标成失败。
- 能改系统配置文件的人能把通知路由到任何一个机器人在的群，这点不防。
- 应用密钥在环境变量里，令牌只在内存里；能读到这两处的人不防。
要你定的：4 张卡（D1 到 D4），都标了推荐；选错难退的 0 张（D3 选了带参数之后发出去的收不回，选推荐项不受影响）；另有 9 项 agent 自定，列在 decisions.md。
怎么算做完：
1. 配了路由的租户和系统有新待批单时，后台进程跑一轮后群里收到一张卡片，内容和按钮链接对（验收 1、2）
2. 同一张单只发一次；不需要审批的调用、被拒的调用、没配路由的不发（验收 3、4）
3. 卡片、发件箱和审计里都没有调用参数和发起人（验收 5）
4. 飞书一时失败会重试、明确拒绝标失败并在失败页看得到；通知发不出不影响审批和写操作（验收 6、7、8、9）
5. 配置写错、缺密钥时起不来，报错不带值；不配就和现在一样（验收 10、11、12）
6. 密钥和令牌不进任何记录和报错（验收 13）
7. 真飞书群里收到卡片，按钮能打开审批页（验收 14、15）

## 外部依据
飞书事实都在 evidence.md，按编号引用：
- 发消息的接口、权限、机器人能力要发版生效：E1。
- 发群要机器人在群里，发个人要在可用范围内：E2。
- 去重参数 `uuid` 只管 1 小时、最长 50 字符：E3。
- 限频、卡片 30 KB 上限、错误码和它们的 HTTP 状态：E4。
- 卡片 JSON 2.0 和只打开链接的按钮：E5。
- 发消息占月调用量：E6。
- 已发卡片的更新（只在 D4 选 B 时用）：E7。

旧调研稿 `research/approval-practices.md` 哪些结论还能用，见 evidence.md「旧调研稿怎么用」。换令牌、令牌缓存、`redirect: "error"` 这些沿用飞书连接器已核实的做法（`docs/reference/feishu.md`「换应用令牌」一行）。

## 接口

### 1. 系统配置文件
顶层在 `systems` 之外多一个可选的键 `approvalNotice`：

```json
{
  "systems": [{ "connector": "feishu", "rbac": { "roles": {} }, "settings": {} }],
  "approvalNotice": {
    "feishu": { "appId": "cli_ab9825286fb89c1b" },
    "routes": [{ "tenant": "acme", "system": "feishu_maint", "chatId": "oc_a0553eda9014c201e6969b478895c230" }]
  }
}
```

- `feishu.appId`：和飞书连接器设置里 `appId` 的格式规则一样。
- `routes`：1 到 64 条；`tenant` 是 1 到 128 字节的标识；`system` 必须是这个文件 `systems` 里某个系统的名字（连接器的 `system`）；`chatId` 以 `oc_` 开头、后面 1 到 64 个字母或数字；同一对 `tenant` + `system` 只能出现一次，一对只配一个群。
- 任何一处多了未知的键、格式不对，`loadSystemsConfig` 拒绝，报错只带位置和原因词，不带值（和现在的系统配置报错一样）。
- 有 `approvalNotice` 时，`FEISHU_APP_SECRET` 是必需的环境变量：服务和后台进程启动时缺了就不启动；`systems-check` 只查文件，不查环境变量（和现在一样）。

实现位置：`packages/server/src/systems.ts` → `loadSystemsConfig`

### 2. 核心：建单时入队通知

```ts
// packages/core/src/governance.ts，GovernanceOptions 新增
approvalNotice?: {
  /** 这张待批单要通知谁；返回空数组表示不通知。只读内存，不调外部系统。 */
  recipientsFor(tenantId: string, system: string): readonly string[];
};

// packages/core/src/types.ts 新增
export const APPROVAL_NOTICE_OPERATION = "approval_notice";
export interface ApprovalNoticePayload {
  approval_id: string;
  tool: string;
  expires_at: string; // ISO 8601
  url: string;        // `${approvalBaseUrl}/${approval_id}`
  recipient: string;
}
```

- `approvalGate` 返回 `pending` 时，在同一个租户事务里、提交之前，对 `recipientsFor` 给出的每个收件人往 `biz.outbox` 插一行：`system` 是审批单的系统，`operation` 是 `approval_notice`，`payload` 是 `ApprovalNoticePayload`，`idempotency_key` 是 `approval_notice:<审批单号>:<收件人>`，`status` 是 `pending`，`attempts` 是 0，`next_at` 是现在，没有租约。用 `ON CONFLICT (tenant_id, idempotency_key) DO NOTHING`，所以重复调用拿到同一张单时不会多插。
- 不当场投递：这一行只由后台进程领取。
- 连接器经 `Tx.enqueue` 入队时用 `approval_notice` 当 `operation`，按入队失败处理（和现在 `operation` 为空时一样）。

实现位置：`packages/core/src/governance.ts` → `createGovernance`

### 3. 核心：后台进程把通知交给通知发送器

```ts
// packages/core/src/outbox.ts，createOutboxWorker 的参数新增
notifier?: {
  deliver(m: OutboxDelivery, o: { deadline: Date; signal: AbortSignal }): Promise<DeliveryOutcome>;
};
```

- 领到 `operation` 为 `approval_notice` 的行时，调 `notifier.deliver`，不调那个系统连接器的 `deliver`；其余的行照旧。没传 `notifier` 时，这种行不领取，留在 `pending`。
- 重试间隔、试满 10 次标失败、每次尝试进审计链、应答按系统的抹字段规则存，都沿用 `attemptDelivery`，不另写一套。

实现位置：`packages/core/src/outbox.ts` → `createOutboxWorker`；`packages/core/src/delivery.ts` → `attemptDelivery`

### 4. 飞书通知发送器

```ts
// packages/connectors/src/feishu-notice.ts
export function createFeishuApprovalNotifier(options: {
  appId: string;
  /** 只读 FEISHU_APP_SECRET。 */
  env: NodeJS.ProcessEnv;
  fetch?: typeof fetch;
  now?: () => number;
}): { deliver(m: OutboxDelivery, o: { deadline: Date; signal: AbortSignal }): Promise<DeliveryOutcome> };
```

- 先查 `payload`：形状不对按 `rejected` 处理，原因词 `invalid_payload`；`expires_at` 已过，不调飞书，按 `rejected` 处理，原因词 `expired`。
- 发一次 `POST https://open.feishu.cn/open-apis/im/v1/messages?receive_id_type=chat_id`，请求体 `receive_id` 是收件人、`msg_type` 是 `interactive`、`content` 是序列化的卡片、`uuid` 是防重值的 SHA-256 前 32 位十六进制。换令牌、令牌缓存、只发到写死的地址、`redirect: "error"`、单次请求 10 秒上限，和飞书连接器一样（可以抽出共用）。
- 卡片（JSON 2.0）：标题「有一张单在等批」；正文四行「系统」「工具」「过期时间（北京时间，到分钟）」「单号末 8 位」，最后一行「在飞书里不能直接批，以审批页为准」；一个按钮「去审批页」，`behaviors` 只有一条 `open_url`，`default_url` 是 `payload.url`。文字一律用 `plain_text`，不用会解析格式的 `markdown`。
- 应答怎么分：
  - `code` 为 0 且带 `data.message_id` → `delivered`，`response` 只放 `{ message_id }`。
  - 没连上、超时、HTTP 5xx、HTTP 429、`code` 99991400 或 230020 或 230049、换令牌失败 → `retryable`。令牌失效（99991663）的处理和飞书连接器一样。
  - `code` 99991403（月调用量用完）和其余所有非 0 的 `code`、成功却没有 `message_id` → `rejected`。
  - `retryable`、`rejected` 的 `response` 是 `{ reason, code?, log_id? }`，`message` 也写原因词；原因词沿用飞书连接器的 `feishu_busy`、`feishu_unreachable`、`feishu_quota_exceeded`、`feishu_forbidden`、`feishu_rejected`，加上这里的 `expired`、`invalid_payload`。飞书返回的 `msg`、`error` 文字不放进去。

实现位置：`packages/connectors/src/feishu-notice.ts` → `createFeishuApprovalNotifier`

### 5. 接线
- 服务（`serve`）：有 `approvalNotice` 时，按路由给核心传 `recipientsFor`（查表：租户 + 系统 → 群编号，查不到返回空数组）。
- 后台进程（`worker`）：有 `approvalNotice` 时，建一个飞书通知发送器传给 `createOutboxWorker`。

### 迁移和回退
- 不改表结构、不加迁移。配置只扩不改：不写 `approvalNotice` 的文件，新旧版本读起来一样。
- 回退到旧版本：先从配置文件里删掉 `approvalNotice`（旧版本见到它会拒绝启动）。发件箱里没发完的通知行，旧版本会交给那个系统连接器的 `deliver`：飞书连接器不认识这个操作、标失败，演示连接器会假装送达；都不会往外发东西。想干净就在回退前等它们发完，或把 `operation = 'approval_notice'` 且 `pending` 的行标成 `failed`。
- 没有回不去的点。

## 一直要成立的规矩
- 通知行只在新建待批单的那个事务里写；那个事务回滚，就没有通知行。
- 同一张待批单、同一个收件人，发件箱里最多一行通知。
- 通知行的 `payload`、发给飞书的请求体、发件箱的尝试记录和审计事件里，都不出现调用参数的值和发起人编号。
- 卡片里的按钮链接只会是 `approvalBaseUrl` 加审批单号，不来自调用参数或飞书的应答。
- 通知发送器的网络请求只发往换令牌和发消息这两个写死的地址，都带 `redirect: "error"`。
- 工具调用的返回不等飞书：返回「待审批」之前不发任何飞书请求。
- 通知发送失败（不管哪种）不改审批单的状态，也不影响之后的批准、拒绝和执行。
- 没配路由的租户和系统，发件箱里不出现通知行。
- `FEISHU_APP_SECRET` 的值和令牌不出现在发件箱、审计、日志、报错和工具结果里。
- 不配 `approvalNotice` 时，核心和后台进程的行为和这份 spec 之前一样。

## 防谁和怎么定级
- 保护什么：调用参数（怕泄漏到飞书）；审批的决定权（怕绕过审批页被批）；应用密钥和令牌（怕泄漏）。
- 边界：Mortise → 飞书是出边界，出去的只有通知行里 Mortise 自己的字段；飞书的应答当不可信数据，只取 `code`、`message_id` 和追踪号。调用参数来自 AI，不可信，但这份不把它放进任何出边界的东西。
- 防谁：群里不是审批人的成员（看得到卡片，拿不到审批人登录）；构造调用参数的 AI 调用方（控制参数，控制不了系统名、工具名和链接）；控制飞书应答内容的人（应答里的文字不进任何记录和界面）。
- 不防什么：能改系统配置文件的人，他能把通知发到任何机器人在的群（他本来就能决定谁有审批权，兜底是谁能改这个文件）；飞书平台本身和群里的人看到「有单在等批」这类元数据（D2、D3 认的代价）；1 小时后的重试偶尔多发一张卡片（E3，后果只是多一条提醒）；能读进程环境变量或内存的人。
- 资源预算：卡片内容是固定模板，系统名不超过 128 字节、工具名不超过 64 字符，整张卡远小于飞书的 30 KB；路由最多 64 条；每条通知一次发送请求、单次 10 秒上限，后台一轮的总时限沿用租约的一半；同一个群 5 QPS 的限频撞上就按可重试处理。
- 定级表：
  - blocker：调用参数的值、发起人编号、密钥或令牌出现在发给飞书的请求或任何记录里；卡片或别的飞书交互能让人不经审批页就改变审批单状态；通知发到了别的租户的路由。
  - major：违反上面任何一条验收或规矩但不泄漏、不越权（比如同一张单发了两次、明确拒绝的被无限重试、通知失败拖住了工具调用）。
  - 建议：卡片文案、格式；需要两个后台进程同时领同一行、又恰好在某两步之间中断才出现的重复发送。

## 验收标准
1. 配了路由的租户 + 系统里，有人发起一笔要审批的写操作：工具调用返回「待审批」；后台进程跑一轮后，假飞书收到一次发消息请求，地址是 `…/im/v1/messages?receive_id_type=chat_id`，`receive_id` 是路由里的群编号，`msg_type` 是 `interactive`，请求带应用令牌。
2. 那张卡片里有系统名、工具名、按北京时间写到分钟的过期时间、审批单号末 8 位，和一个按钮，按钮唯一的行为是打开 `approvalBaseUrl/<审批单号>`；卡片里所有文字元素都是 `plain_text`。
3. 同一个人用同样的参数在过期前再调一次（拿到同一张待批单），发件箱里不多出通知行，假飞书不再收到请求；换了参数产生新的待批单，再发一张。
4. 这些情况发件箱里没有通知行、假飞书收不到发消息请求：不需要审批的写、读、被拒的调用（角色不对、工具不在白名单、审批被拒后重调）、配了路由的系统但租户不在路由里、没有 `approvalNotice` 的配置。
5. 用标记值当调用参数的值和发起人编号，跑完验收 1 的流程：标记值不出现在通知行的 `payload`、发给假飞书的任何请求、发件箱尝试记录、审计导出里。
6. 假飞书依次回限流（HTTP 429、99991400）、HTTP 500、不应答到超时：每次都按现有退避重试，每次请求的 `uuid` 相同；之后回成功，通知标成已送达，尝试记录里的应答只有 `message_id`。
7. 假飞书回 230002（机器人不在群里）：通知标成失败、不再重试；这个系统的审批人在「失败写回」页看得到一行，操作名 `approval_notice`；非审批人看不到。回 99991403 时同样标失败、不重试。
8. 通知一直发不出（假飞书一直挂着）时：工具调用照样立即返回「待审批」，不发任何飞书请求；审批人在审批页批准后，发起人再调，写操作照常执行。
9. 后台进程领到通知时审批单已经过期：不调假飞书，通知标成失败，原因词 `expired`。
10. 建单的事务在写完通知行之后、提交之前失败：数据库里既没有这张待批单，也没有通知行。
11. 系统配置文件里 `approvalNotice` 有这些错时，`loadSystemsConfig` 拒绝，报错带位置和原因词、不带写的值：多了未知的键、`appId` 格式不对、`chatId` 不以 `oc_` 开头、路由的系统不在 `systems` 里、同一对租户 + 系统出现两次、路由为空或超过 64 条。`systems-check` 对同样的文件报同样的错。
12. 配了 `approvalNotice` 而没设 `FEISHU_APP_SECRET`：服务和后台进程都不启动，报错只说缺哪个变量名；不配 `approvalNotice` 时，现有的测试和行为不变。
13. 用标记值当 `FEISHU_APP_SECRET` 和假飞书发的令牌，跑完验收 1、6、7：标记值不出现在发件箱、尝试记录、审计导出、进程日志和报错里；假飞书回的 `msg`、`error.message` 标记文字也不出现在这些地方。
14. 用 owner 的应用「Mortise」和一个测试群，发起一笔要审批的写操作：群里收到卡片，内容和验收 2 一致。（live）
15. 在飞书桌面端点卡片上的按钮能打开那张单的审批页，登录后能批；手机端的结果照实记录。（人工）

## 开放问题
1. 探针 P1 到 P4 还没跑，要 owner 在开发者后台开机器人能力、开权限、建测试群后逐个批准再跑；结果出来后照 evidence.md 各探针的「结果是 X 就改什么」改这份 spec。批 ready 之前跑完 P1 到 P3；P4 可以放到走查时。
2. 飞书免费版这个月的调用量上限是多少：owner 在飞书管理后台「费用中心 > 权益数据」看一眼就能定，定了写进 evidence.md 的 E6 和「代价和已知限制」。

## 修订记录
从 ready 起每次改动记一行：日期 · 哪一节 · 为什么 · 相关的提交号或 PR 号。
