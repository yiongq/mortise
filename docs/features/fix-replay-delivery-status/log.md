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

## 评审 · 2026-12-06 · 审过 803acac
结论：不通过    评审：新派子 agent，Opus（claude-opus-5-5），视角全面；只读评审包，突变在仓库副本里打，跑 test:pg（本机 Postgres 测试容器）和 test；没有 PR，自动合并留给 owner
突变：14 个（M1–M12，其中 M7 分 a、b、c），都打在 packages/core/src/governance.ts → lookupWrite，先跑相关测试再跑全量；首跑存活 7 个。全量后 M1–M3、M5、M7b、M7c、M11 变红；M6 被验收 6 杀死但不稳定（相关测试重复 8 次红 4 次）；M4（所有条目都按发件箱重算）、M7a（事务改读写）、M10（回执子查询去掉 outcome 条件）是等价突变；M8、M9、M12 在 test:pg 116 条、test 全量和 tsc 上都绿，存活，写成下面两条 major，处置待作者。test 全量在沙箱里另有一条基线就红的 cli 用例（AGENTS.md 记过的 EPERM），不计
核对：验收 1–7 都有点名用例，在 803acac 上全绿，逐条读过断言（问题见发现）；把 c651035 的 governance.ts 放回去跑，验收 1（复现）、2、5、6 变红，3、4 照常绿。三处旧测试改了期望值，log.md 三行「测试改动」和 diff 对得上：原来断言的都是这次要修的 bug（发件箱已有结果，重放仍回答存下的 queued），改后没有放松，有一处从 toMatchObject 收紧成 toEqual，M1 退回旧行为时三条都红，理由成立。硬规矩和本项目补充没被删改。A 到 D：没有迁移、配置和环境变量，退得回去；没有新加的检查脚本；外部依据为无；没有验收以外的状态、机制、接口或配置项
发现：
- [major] 「一直要成立的规矩」第 4 条（重放只查这条防重记录自己记着的那几个 outboxId，不按别的条件查发件箱）没有测试守 · 证据：存活突变 M9，把 lookupWrite 里发件箱查询的 `AND o.id = ANY($2::uuid[])` 连同第二个参数删掉，改成查整个租户的发件箱、再靠内存里的 Map 按 id 取；输出不变，test:pg、test 全量和 tsc 都绿，但每次重放要读这个租户的全部发件箱行并逐行跑回执子查询，第 4 条不再成立。这是删掉一处条件的普通漏写；spec 没有「防谁和怎么定级」，按「违反规矩至少 major」的底线定 · 处置待作者提出
- [major] 「不带 response 这个键」在新用例里没有被真正断言 · 证据：存活突变 M12，把 lookupWrite 里的 `...(row.status === "delivered" && row.response !== null ? { response: row.response } : {})` 写成 `response: row.status === "delivered" && row.response !== null ? row.response : undefined`，后台最终失败的条目在核心返回的结果里带着值为 undefined 的 `response` 键，违反验收 2「没有 response 这个键」；验收 2 的用例用 `toEqual`，它把值为 undefined 的键当成没有，所以 test:pg、test 全量和 tsc 都绿（旧用例「当场拒绝返回 failed 无回执」用的是 `not.toHaveProperty("response")`）。经 HTTP、MCP 序列化后这个键会消失，受影响的是核心的进程内结果。同一类还有存活突变 M8：删掉 `&& row.response !== null`，后台投成且回执为 null 时重放带 `response: null`，违反「接口」第 3 条，回执为 null 的后台投成没有用例。都是普通的写法差异或漏写，按「违反验收至少 major」的底线定 · 处置待作者提出
- [建议] 验收 6 的用例只能随机抓到「按下标而不是按 outboxId 对行」的写法 · 证据：突变 M6（`current.get(write.outboxId)` 换成 `rows[i]`），相关测试重复 8 次红 4 次、绿 4 次，全量跑一次红；后台进程改写两条发件箱行的先后不定，查询返回的行序跟着变。用例只有「两条都排队」一种，加一条「一条当场投成、一条排队」的情形，下标必然错位，就能稳定抓到 · 不修：只算建议
- [建议] 验收 5 的 pg 用例分不出回执是存的时候抹的还是重放时抹的 · 证据：突变 M5（重放时不再按系统规则抹 writes[].response）在 test:pg 全绿，只被 test 门禁的「01 验收 21」用存下来的回执杀死；「接口」第 3 条要求现查出来的回执也按重放时的规则抹，后台投成之后权限收紧的情形没有用例 · 不修：只算建议
- [建议] docs-sync 的警告：docs/architecture/overview.md「写调用」写「同样的请求重放旧结果」，00-baseline「一直要成立的规矩」写「重放返回第一次的结果」，现在只对 data 成立，writes 的投递状态是现查的；overview 可在改 implemented 的 PR 里补半句，00-baseline 那条规矩不在本 spec 页头的 Changes（§接口）里，要不要连上由作者判断 · 无证据 · 不修：只算建议

## 实施 · 2026-12-06 · 评审后的处置
只动了 `tests/core/replay-delivery-status.pg.test.ts`，生产代码没改。作者提出的处置清单，等复审核对：
- major「规矩 4 没有测试守」：已修（本提交）。新用例「规矩 4: 重放查发件箱时只按自己记着的 outboxId 查」记下重放那一次发出的全部 SQL，断言碰 `biz.outbox` 的只有一句，参数里带着这条记录的 outboxId。把 M9 打回去，这一条红。
- major「不带 response 这个键没被真正断言」：已修（本提交）。重放的 `writes` 断言从 `toEqual` 换成 `toStrictEqual`，验收 2 另加 `not.toHaveProperty("response")`；新用例「接口 3: 后台投成但回执为空的，不带 response 这个键」。把 M12 打回去，验收 2、接口 3、验收 6 三条红；把 M8 打回去，接口 3 红。
- 建议「验收 6 只能随机抓到按下标对行」：已修（本提交）。新用例「验收 6: 一条当场投成、一条后台投成，各对各的 outboxId」，下标必然错位。把 M6 打回去，这一条红。
- 建议「验收 5 分不出存时抹还是重放时抹」：不修：单元门禁的「01 验收 21」已经守着重放时抹字段，M5 在那里红。
- 建议「overview 和 00-baseline 的『重放旧结果』」：不修：只算建议；overview 那半句放到改 implemented 的 PR 里补，记在 plan。
跑过：`pnpm check` 全绿（沙箱外，67 个文件 1068 条）；`pnpm test:pg` 24 个文件 119 条全绿。

## 评审 · 2026-12-06 · 审过 4370f25
结论：通过    评审：复审，第 2 轮；增量：只看 803acac..4370f25（1284c30 是上一轮的记录）；新派子 agent，Opus（claude-opus-5-5），只读上一轮的发现、这段差异和作者的处置清单，突变在仓库副本里重打，跑 test:pg（本机 Postgres 测试容器）和 test 的相关用例；没有 PR，自动合并留给 owner
突变：只重跑上一轮存活的 M8、M9、M12 和不稳定的 M6，不出新突变。M8、M9、M12 各变红；M6 重复 8 次 8 次红。另打一个对照改写 V1（合规写法，不算突变），见最后一条发现
核对：生产代码没改，差异只有 tests/core/replay-delivery-status.pg.test.ts 和 log.md；测试只收紧（重放的 writes 从 toEqual 改成 toStrictEqual，setup 加了默认取 appPool 的 pool 参数），没有放松；4370f25 上这个文件 9 条连跑 5 次全绿，test:pg 全量 119 条全绿。规矩 4 的新用例抓不到 SQL 时是红不是绿，不空心
发现：
- [major] 「一直要成立的规矩」第 4 条没有测试守 · 证据：上一轮存活突变 M9（删掉发件箱查询的 `AND o.id = ANY($2::uuid[])` 和参数） · 已修 4370f25：新用例「规矩 4: 重放查发件箱时只按自己记着的 outboxId 查」，复审重打 M9 变红；没带风险清单
- [major] 「不带 response 这个键」在新用例里没有被真正断言 · 证据：上一轮存活突变 M12（response 写成可能为 undefined 的键）、M8（删掉 `&& row.response !== null`） · 已修 4370f25：重放断言改成 toStrictEqual，验收 2 加 `not.toHaveProperty("response")`，新用例「接口 3: 后台投成但回执为空的，不带 response 这个键」；复审重打 M12 红在验收 2、接口 3、验收 6 三条，M8 红在接口 3；没带风险清单
- [建议] 验收 6 的用例只能随机抓到「按下标而不是按 outboxId 对行」的写法 · 证据：上一轮突变 M6 相关测试 8 次红 4 次 · 已修 4370f25：新用例「验收 6: 一条当场投成、一条后台投成，各对各的 outboxId」，复审重打 M6 8 次 8 次红在这条；没带风险清单
- [建议] 验收 5 的 pg 用例分不出回执是存的时候抹的还是重放时抹的 · 证据：突变 M5 在 test:pg 全绿 · 不修：单元门禁的「01 验收 21」已经守着重放时抹字段，M5 在那里红（复审核对：属实，上一轮 M5 就红在这条；重放时抹字段是存下的和现查的回执共用的一步，照录）
- [建议] docs-sync 的警告：overview.md「写调用」和 00-baseline 规矩里「重放旧结果」的说法现在只对 data 成立 · 无证据 · 不修：只算建议；overview 那半句放到改 implemented 的 PR 里补（复审核对：照录；处置里说的「记在 plan」在 4370f25 上找不到，plan.md 最后一次改动在 803acac，要补上）
- [建议] 规矩 4 的新用例绑定了实现的形状 · 证据：对照改写 V1，把那一句 `o.id = ANY($2::uuid[])` 改成逐条 `o.id = $2::uuid` 查（每句只带这条记录自己的一个 outboxId，仍守规矩 4，tsc 通过），这条用例变红，其余用例全绿；它要求碰 biz.outbox 的正好一句、参数里有 outboxId 数组，改成逐条查或并进读防重记录那一句的 JOIN 都会误报。M9 这类漏写守得住，误报的方向是红不是绿，不影响结论 · 不修：只算建议

## 走查 · 2026-12-06
在 4370f25 的代码上（之后只动过 log、plan）。agent 操作，owner 看输出；脚本和录下的输出在 `.sdd/local/walkthrough/fix-replay-delivery-status/`（`walk.ts`、`walk-4370f25.txt`，不进仓库）。真的核心加真的后台进程（`createOutboxWorker`），内存数据库，外部系统用替身。
- 场景（验收 1）：提一条写入时外部系统连不上，结果 `ok`、投递 `queued`；同值再调仍是 `queued`；外部系统恢复、过一分钟后台投一轮（投成 1 条）；同值再调是 `replayed`，投递 `delivered`，带回执 `{"record_id":"rec-walk-001"}`。有自动测试守着：`tests/core/replay-delivery-status.pg.test.ts` 的「验收 1、7」。owner：「场景对」。

单点核对：a111fa5 · 看了 docs/architecture/overview.md「写调用」补的半句「其中每条投递的状态是重放时现查发件箱得到的」，对照 packages/core/src/governance.ts → lookupWrite 和 spec「接口」第 1–4 条：存下是 queued 的才现查，delivered、failed 是终态、和发件箱一致，查不到行时照存的返回，按结果说法成立；4370f25..a111fa5 其余改动只在 log.md（只增）、plan.md、spec 页头 Status 和 Approved、总参考状态列和「以后再说」、重新生成的 docs/README.md，代码和门禁文件没动 · 通过
