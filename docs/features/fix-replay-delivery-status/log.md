# fix-replay-delivery-status · log

## 实施 · 2026-12-06
- 步骤 3：先写 `tests/core/replay-delivery-status.pg.test.ts`（验收 1 到 7，验收 1 的用例名带「复现」）。没有实现时验收 1、2、5、6 的四条红，验收 3、4 是保持现状的回归，本来就绿。第一次看到的红里有我测试自己的问题：后台进程跑的时间点早于第一次重试的 60 秒间隔，一条也没投；改成 61 秒后，又把实现临时撤掉重跑了一次，四条仍然红，这次是因为 bug 本身。
- 步骤 4：`packages/core/src/governance.ts` → `lookupWrite` 在读防重记录的同一个只读事务里，对存下来是 `queued` 的条目按 `outboxId` 查 `biz.outbox` 现在的状态，投成的从 `biz.outbox_attempts` 取那次成功尝试记下的响应。没有迁移，没动后台进程。
- 测试层：放在 `test:pg` 门禁。后台进程用自己的数据库角色 `biz_worker`，已有的后台投递测试也都在这一层。
- 连带的一处行为变化：当场投递其实已经有结果（投成或被拒）、但把结果写回防重记录那一步失败时，以前重放照存的回答 `queued`，现在照发件箱回答真实状态。这是 spec「接口」第 2 条的直接结果，三条旧测试的期望值跟着改了，见下面三行。
- 测试改动：tests/core/governance.outbox.pg.test.ts · 01 验收 8: 当场投递成功带回执，超时返回 queued 后台补投同一幂等键 · 末尾原来断言后台投成后重放仍是 `queued`，这正是要修的 bug，改成断言 `delivered` 加回执
- 测试改动：tests/core/governance.outbox.test.ts · 01 验收 8: 提交之后的投递出任何错都不改变 ok，重放照发件箱现在的状态回答 · 写回防重记录失败但发件箱已是 `delivered` 的那一种情形，重放的期望从存下来的 `queued` 改成 `delivered` 加回执；另两种情形不变。用例名跟着改了
- 测试改动：tests/core/governance.outbox.test.ts · 01 验收 8: failed 写回失败时首次返回已存的 queued，重放照发件箱回答 failed · 重放的期望从存下来的 `queued` 改成 `failed`。用例名跟着改了
- `docs/architecture/overview.md` 没改：它没有写到重放返回什么投递状态。
