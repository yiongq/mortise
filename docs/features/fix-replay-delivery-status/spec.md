# fix-replay-delivery-status

Status: implemented
Tier: standard — 修的是核心里防重重放返回的投递状态，这个结果技能和客户端都在用；不动权限判定、凭据和表结构
Phase: 1
Changes: 00-baseline（§接口）
Approved: ready · 2026-12-06 · 「fix-replay-delivery-status 改 ready」 · 对话
Approved: implemented · 2026-12-06 · 「fix-replay-delivery-status 改 implemented」 · 对话

## 给你看的一页
做什么：修一个 bug。一笔写入执行完以后，往企业系统的投递如果当场没成，会留给后台进程接着投。现在用同一个防重值再调一次，看到的投递状态永远停在「排队中」，哪怕后台早就投成了或者彻底失败了。修成：再调时返回这一刻真实的投递状态。write-entry 的 spec 里写过「再调一次返回最新的投递状态」，当时代码做不到，这份把它补上。
你会看到：
- 写入当场没投成（比如飞书超时），结果里这条投递标着「排队中」，和现在一样。
- 过一会儿用同样的参数、同样的防重值再调：后台已经投成的，标「已投递」，并带上企业系统的回执；后台最终失败的，标「失败」；还没轮到的，仍是「排队中」。
- 再调不会再执行一次，也不会再投一次，和现在一样。
- 当场就投成的写入，再调看到的和现在完全一样。
不做：
- 不加「查投递状态」的新工具，还是靠同值再调。
- 不改后台进程，不让它回头去改防重记录。
- 不改第一次调用返回的结果，不改结果的形状，HTTP 和 MCP 的接口文档都不变。
- 不延长防重的 24 小时：过期以后再调是一笔新请求，这点不变。
代价和已知限制：
- 再调一次要多查一次数据库。
- 状态是再调那一刻的。还在重试中的投递显示「排队中」，其中有一种情形是对方其实已经收到、只是回执丢了，这种要等后台下一次重试确认后才变成「已投递」。
- 回执只在投成时才有；失败的投递不带失败原因，要看原因还是去现有的「失败写回」页。
- 防重记录里存的那份状态不更新，仍是当场那一刻的；只有再调时返回的结果是新的。
要你定的：1 张卡（D1，怎么修），标了推荐，选错不难退；另有 6 项 agent 自定，列在 decisions.md。
怎么算做完：
1. 当场没投成、后台后来投成的写入，同值再调看到「已投递」和回执，没有多执行、多投递（验收 1）
2. 后台最终失败的看到「失败」，还没轮到的看到「排队中」（验收 2、3）
3. 当场就投成的，再调看到的和现在一样；回执里该抹掉的字段照样抹掉（验收 4、5）
4. 一笔写入有多条投递时，每条各看各的状态（验收 6）
5. 再调不改数据库里的防重记录和投递记录（验收 7）

## 外部依据
无外部依赖，未调研。依据都是本仓库的代码：
- 投递状态只在执行后当场投递那一次写进防重记录：`packages/core/src/governance.ts` → `afterWriteCommit`。
- 后台进程投递改的是发件箱那一行，不碰防重记录：`packages/core/src/delivery.ts` → `attemptDelivery`；后台进程的数据库角色 `biz_worker` 对 `biz.idempotency_records` 没有任何权限（`packages/core/migrations/0001_init.sql`）。
- 重放时照防重记录里存的那份返回：`packages/core/src/governance.ts` → `lookupWrite`。

## 接口
改的是 00-baseline「接口」第 1 节「核心的公开入口」里 `replayed` 结果的 `writes`。签名和形状都不变：

```ts
| { kind: "replayed"; data: unknown; firstSeenAt: string; writes?: WriteRef[] }
// WriteRef: { outboxId: string; system: string; status: "delivered" | "queued" | "failed"; response?: unknown }
```

变的只是 `writes` 里每一条的 `status` 和 `response` 从哪来：
1. 防重记录里存的 `status` 是 `delivered` 或 `failed` 的条目，照存的返回，和现在一样。
2. 存的是 `queued` 的条目，重放时按 `outboxId` 查发件箱 `biz.outbox` 那一行现在的状态：`pending` 回答 `queued`，`delivered` 回答 `delivered`，`failed` 回答 `failed`。
3. 查到 `delivered` 时带 `response`：取这条投递成功的那次尝试在 `biz.outbox_attempts` 里记下的响应，抹字段的方式和现在重放时一样；响应是 `null` 时不带 `response` 这个键，和当场投成时一样。
4. 发件箱里查不到这一行时，照存的返回。
5. 这次查询和读防重记录在同一个只读事务里，不写任何表。`data`、`firstSeenAt`、审计（一条 `REPLAYED`）都和现在一样。

第一次调用返回的 `ok` 结果不变。HTTP 和 MCP 两个入口都是照核心的结果原样转出去，所以两边重放的结果跟着变，接口文档不用改。没有迁移，没有新的配置和环境变量。

实现位置：packages/core/src/governance.ts → lookupWrite

## 一直要成立的规矩
- 重放不调连接器的 `execute`，也不调 `deliver`。
- 重放不写 `biz.idempotency_records`、`biz.outbox`、`biz.outbox_attempts`。
- `writes` 里每一条只有 `outboxId`、`system`、`status`、`response` 这几个键，条数和顺序跟第一次返回的一样。
- 重放只查这条防重记录自己记着的那几个 `outboxId`，不按别的条件查发件箱。

## 验收标准
共用的准备：一个真的核心和数据库；一个写工具 W，它的连接器把写入排进发件箱，并且有 `deliver`；调用者 U 调 W 不用审批。「当场没投成」指第一次调用时 `deliver` 抛错，第一次的结果是 `ok`，`writes` 里这一条的 `status` 是 `queued`。「后台投一轮」指跑一次后台进程的投递（`packages/core/src/outbox.ts` → `createOutboxWorker`）。「再调」指 U 用同样的参数、同样的防重值再调一次 W。

1. （复现）当场没投成；之后 `deliver` 改成返回投成、响应是 `{ id: "r1" }`，后台投一轮。再调：结果是 `replayed`，`data` 和 `firstSeenAt` 跟第一次对得上，`writes` 深度等于 `[{ outboxId, system, status: "delivered", response: { id: "r1" } }]`，`outboxId` 和 `system` 跟第一次返回的一样。从第一次调用算起，`execute` 一共被调 1 次，`deliver` 被调 2 次（当场 1 次，后台 1 次）。
2. 当场没投成；之后 `deliver` 改成返回对方明确拒绝，后台投一轮。再调：`writes` 深度等于 `[{ outboxId, system, status: "failed" }]`，没有 `response` 这个键。
3. 当场没投成，后台一轮也没投。再调：`writes` 深度等于 `[{ outboxId, system, status: "queued" }]`。
4. 第一次调用时 `deliver` 当场投成，响应是 `{ id: "r1" }`。再调：`writes` 深度等于第一次返回的 `writes`。
5. 权限配置里有角色抹掉字段 `secret`。`deliver` 的响应是 `{ id: "r1", secret: "s" }`。分两种情形各做一遍：当场投成；当场没投成、后台投一轮才投成。两种情形再调得到的 `writes` 深度相等，里面都找不到字符串 `"s"`。
6. W 的一次写入排两条投递，当场都没投成；之后让第一条投成、第二条被明确拒绝，后台投一轮。再调：`writes` 有两条，顺序和第一次一样，第一条 `status` 是 `delivered`，第二条是 `failed`。
7. 验收 1 的情形里，再调之前把 `biz.idempotency_records`、`biz.outbox`、`biz.outbox_attempts` 三张表的全部行读出来；再调之后重读，三张表都和之前逐行相同（防重记录里存的 `writes` 仍是 `queued`）。

## 开放问题
（无）

## 修订记录
从 ready 起每次改动记一行：日期 · 哪一节 · 为什么 · 相关的提交号或 PR 号。
