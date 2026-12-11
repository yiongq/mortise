# write-row-check · log

## 挑刺评审 · 2026-12-11 · 审过 205a38e2
评审：新上下文的子 agent（Opus），没参与起草，只读评审包（本目录四个文件、00 和 feishu-connector 的相关节、相关代码和测试）。角度：正确性、权限安全、测试、范围和兼容。
结论：可以往下走，没有 blocker。在没改的代码上跑过：验收 1、2、6 是红的，3、4、5、7、8、9 是绿的（spec 写明是补的回归测试）；给飞书连接器包一层按增补写的 `preimage`、核心不改，验收 6、7、8 全绿、`onPending` 0 次。没找到 spec 接受范围之外、只靠填参数就能绕过的路。复跑：`research/probes.md` 里后两段代码各存成文中写的测试文件，跑 `pnpm exec vitest run --project unit <文件> --silent=false`。
突变：无（审 spec）
- [major] 实现位置写了 `guard.ts` → `filterResult` 又说签名不变，照字面在里面拒列表，读的列表结果也会被拒（`invokeRead` 调它的参数和没前像的写一样） · 证据：`packages/core/src/governance.ts` → `invokeRead` 调 `filterResult(data, role, principal, false)`；`tests/core/guard.test.ts`「01 验收 17: 字段脱敏移除 salary 并保留普通字段」会被迫改弱 · 依据：定级表 blocker 行「读工具的列表结果被拒了」，有验收 9 拦着降为 major · 已修：「接口」写明新检查只在写的路径上、`executeWriteTransaction` 里调 `filterResult` 之前，读的路径不变；去掉 `filterResult` 那行实现位置
- [建议] 验收 6 的「`listPending` 是空的」在共用一个库的测试文件里不稳 · 证据：同文件先跑别的用例，列表里有 2 张别的单 · 已修：改成调用前后条数相同、里面没有这张 DA-02 单
- [建议] 规矩 3 没有编号验收；验收 8 拦不住不校验日期的 `preimage` · 证据：评审用不校验日期的包装跑，验收 8 照样绿 · 已修：规矩 3 升成验收 10（连接器单独调，三者深度相等、不碰 `tx`、不合法时返回 `undefined`），加进矩阵；验收 8 加一组「日期内容不对」
- [建议] 规矩 2 写得太宽：执行事务里那次前像核对拒掉时，审批单已经建了 · 证据：`tests/core/governance.approval.test.ts`「01 验收 7: 消费后前像重核拒绝仍回滚审批单，修复目标后可重试」 · 已修：规矩 2 改成「审批前那次前像核对拒掉的写」；对 00 的增补写明执行时那次拒掉的处理和现在一样
- [建议] 对 00 的增补里「角色没有行规则时，`undefined` 以外都放行（`null` 仍然拒绝）」前后矛盾 · 证据：`packages/core/src/guard.ts` → `checkPreimage`；`tests/core/governance.approval.test.ts`「01 验收 17: 无行规则的写调用也拒绝不存在的前像且不开审批单」 · 已修：改成「除了 `null` 都放行；`null` 拒绝，`rule` 是空串」
- [建议] 验收 1 的连接器没写要实现 `deliver`，否则 `enqueue` 抛错、结果是 `error` · 证据：`packages/core/src/governance.ts` → `connectorTx` 里连接器没有 `deliver` 时报错 · 已修：验收 1 写明
- [建议] feishu-connector 规矩里「新增碰不到这个缺口」这次之后不准，页头只连了 §5 · 证据：evidence.md P2、P4 · 已修：对 feishu-connector 的增补里写明那条该怎么读，`Changes` 和那边的 `Changed by` 加上「一直要成立的规矩」
- [建议] 探针编号写 P1 到 P4，实际有 P5 · 已修：统一成 P1 到 P5
- 既有问题（不属于这份 spec）：前像核过的写不再查写完的结果，以后有前像的更新工具能把自己的行改到范围之外；现在没有更新工具，碰不到 · 这次的增补把它写成了通用约定，所以已写进「代价和已知限制」和「不防什么」；收尾时记进总参考「以后再说」（做第一个更新工具时处理）；碰权限，plan「需要你」里告诉 owner

## 可测性试译 · 2026-12-11 · 审过 b879c006
试译：新上下文的子 agent（Sonnet），只读 spec.md。
- 验收 1 到 5、9，规矩 1、2、4、5 · 权限配置怎么写、防重值放哪、业务表、发件箱、幂等记录、审计从哪读、发件箱怎么入都没给 · 改了 spec：「接口」加「验收里用到的几样东西」，写明权限配置的写法（指 00 第 2 小节）、`idempotencyKey`、`tx.enqueue`、三张表名和审计的 `event.decision`、`event.reason`
- 验收 2、3 · 「和验收 1 一样」没说含不含审计 · 改了 spec：两条都列明结果、业务表、发件箱、幂等记录、审计最后一条
- 验收 6、7、8、10，规矩 3 · `work_orders` 的列、飞书列名、租户、假飞书怎么搭都指向别的 spec · 改了 spec：验收 6 写全三列、飞书列名、类型、必填、租户和假飞书的行为
- 验收 6 · `listPending` 怎么比、`approvalSync` 要实现什么没写 · 改了 spec：只比调用前后条数；「接口」写明 `approvalSync` 要实现 `onPending`、`onDecided`，只数 `onPending`
- 验收 7（连带 6、8）· 谁批准、发件箱什么时候投到假飞书没写 · 改了 spec：写明批准调 `decide`，写提交后核心当场投递一次（`afterWriteCommit`），不用另跑后台进程
- 验收 10、规矩 3 · 假 `tx` 要实现什么、补齐只补哪一样、`payload.fields` 的键是哪种名字 · 改了 spec：假 `tx` 的 `query`、`enqueue` 只记调用、存消息；只补 `payload.fields`，键是配置里的列名
- 验收 9 · 拒绝的完整形状没写 · 改了 spec：写全 `{ kind, reason, rule }`；读没有写入，不断言回滚
- 规矩 1、验收 1 到 5 · 「比得上」没定义（怎么比相等、多条规则、字段缺失、多余字段） · 改了 spec：「接口」写明沿用 `guard.ts` → `matchesRow` 的判法，逐项写出
- 规矩 2 · 前像哪几种形状算拒绝、不要审批的工具上做不做 · 改了 spec：列出四种形状；不要审批时照样做
- 规矩 4 · 「和改动前相同」没写具体值 · 改了 spec：写明 `null`、对象、列表都原样 `ok`，前像 `null` 照样拒、`rule` 空串
- 规矩 5 · 读结果是 `null` 或全不匹配的列表时没写 · 改了 spec：全不匹配是空列表、`ok`；`null` 比不上就拒绝

## 评审 · 2026-12-11 · 审过 665f4869
结论：不通过    评审：heavy 三个视角，各派一个新上下文的子 agent：对照 spec（Opus）、安全（Opus）、突变（Opus），都只读评审包；没有反驳者（带复现的发现都附了机器证据：存活突变和测试输出）；汇总评审 Sonnet；这是第一轮；未开自动合并：没有 PR，不开自动合并
突变：三个视角共出了 19 个以上，登记 16 个块（突变视角的 M1–M16），首跑存活 1 个（M8）。突变视角另出的 M17（`guard.ts` → `checkPreimage` 的 `undefined` 分支把 `ownershipPreVerified: false` 改成 `true`，被 `tests/core/guard.test.ts`「01 验收 17」杀死）和两个等价突变（M18、M19）不登记；对照 spec 视角试的 M1（同本记录的 M8）、M2（同 M17）和另外 5 个被杀的突变，安全视角试的 M1、M2（同上），按它们的描述和上面的块是同一处，不另登记。存活的 M8 挂在下面第 1 条 major 下，补测试后应变红；登记之后 CI 的 `--mutants` 重放会一直报它存活，直到作者补上那条测试
说明：①各视角回复里自己的编号（对照 spec、安全视角的「M1」「M2」）不是本记录登记的块；对应关系：它们的 M1 是下面的块 M8，M2 是未登记的 M17。②三个视角都读了验收矩阵里 10 条验收的测试和断言：10 条都有测试，读过断言都不空心；在 665f4869 上相关测试文件全绿（对照 spec 视角 169/169，突变视角相关 320 条），`--project unit` 全量只红沙箱里必红的 `tests/server/cli.test.ts` 那一条；`--red-on-base` 在沙箱里建不了临时 worktree，对照 spec、突变两个视角改成手工：把三个生产文件换回 3c4ce8d 的版本跑新测试，验收 1、2、6、10 红（对照 spec 视角数到 6 条红：验收 1、2、6 和验收 10 的 3 条），3、4、5、7、8、9 绿（守的是原有行为）；安全视角在沙箱外跑 `--red-on-base`，脚本报「目标分支的旧代码上 test 就不绿」后中止，没有结果。③没有跑 `pnpm test:pg`，核心测试只在 pglite 上跑过；`governance.pg.test.ts` 里没有守着第 1 条的用例（对照 spec 视角 grep 过，安全视角读过代码）。④三个视角核对过的篡改标记：`feishu.core.test.ts` 删掉的 2 行只是 import 改动，两个飞书测试文件没有放宽已有断言；没有门禁文件改动，没有规矩被删改。⑤第 1 条是三个视角各自报的同一个问题，三边都定 major，定级一致，不用查表；依据是「违反规矩至少 major」的底线。⑥处置栏：各视角写的「留给作者」和没写处置，在这里记成「待作者处置」，不是三种合法开头之一；作者还没处置，所以结论是不通过。
发现：
- [major] 规矩 1 和「对 00 的增补」第 4 条写明：连接器实现了 `preimage` 但返回 `undefined`，不算做过事前检查，写结果照样要过行规则检查；这一支没有测试守着（对照 spec、安全、突变三个视角各自报的，三边都是 major）。验收 1 到 5 用的连接器要么不提供 `preimage`，要么（验收 5 乙）返回比得上的对象；`tests/core/governance-fixture.ts` 的 `preimage` 对新建返回 `undefined`，但它的 `execute` 总返回调用者本人的行。所以把 `executeWriteTransaction` 里的一处接线改错，有行规则的角色就能把列表或比不上的对象写进去并提交。三个视角的定级说明：对照 spec 视角，突变的后果落在定级表 blocker 行「有行规则的角色，把比不上行规则的内容写进去了，包括结果是列表的情形」，突变本身是普通写法会写出的无心之失，违反规矩 1，按底线定 major；它也不算既有问题：被改的那行在 base 上就有，但这份 spec 才把「返回 `undefined`」写进规矩 1，这个 PR 又给飞书加了一个在正式路径上会返回 `undefined` 的 `preimage`；安全视角，现在的代码是对的，所以是测试缺口，不是实际漏洞，列表那一种是本 PR 新承诺的行为，单个对象那一种在 origin/main 上大概也没人守，但没在旧代码上复现，所以一起按这次的发现报；突变视角，不报 blocker（提交的代码本身是对的，blocker 行说的是实际写进去了），不降成建议（飞书的 `preimage` 自己就有三个分支返回 `undefined`，不是刻意构造的连接器），不算既有问题（飞书是仓库里唯一实现 `preimage` 的生产连接器，是这次才加的，这条路径从这次起才在生产接线上走得到）。 · 证据：存活突变 M8（`packages/core/src/governance.ts` → `executeWriteTransaction`，把 `ownershipPreVerified = checked.ownershipPreVerified;` 改成 `ownershipPreVerified = true;`）。对照 spec 视角：相关的三个测试文件全绿（169/169），`--project unit` 全量只红 `tests/server/cli.test.ts` 那条已知的沙箱用例，`test` 门禁跑的就是 `vitest --project unit`；探针（临时副本里加的测试，没进仓库）用 `setup(tenant, [{owner:"someone-else"}], { preimage: undefined })` 调 `expectRolledBackDenial`，665f4869 上绿，打上突变后返回 `{ kind: "ok", data: [{ owner: "someone-else" }] }`，列表被提交了。安全视角：突变后全量 unit 失败的 5 条和不打突变时完全相同（`cli.test.ts` 那条加 4 条 server 防重测试，那 4 条在临时 worktree 里因为模块被加载两份、`instanceof` 认不出，打突变前就是红的，杀不了突变），另外 1239 条全绿，其中 `tests/core`、`tests/connectors` 的 706 条；临时文件 `tests/zz-sec-undefined-preimage.test.ts`（跑完已删）：连接器 `preimage: async () => undefined`、`execute` 插一行业务数据后返回 data，角色 `member` 的 rows 是 `[{ field: "owner", equals: "$self.userId" }]`，两种写结果，打了突变：列表 `{"kind":"ok","data":[{"owner":"someone-else"}],"maskedFields":[]} business= 1 idempotency= 1`，比不上的对象 `{"kind":"ok","data":{"owner":"someone-else"},"maskedFields":[]} business= 1 idempotency= 1`，`Tests  2 failed (2)`；原样代码（665f4869）：两种都是 `{"kind":"refusal","reason":"row_denied","rule":"owner==$self.userId"} business= 0 idempotency= 0`，`Tests  2 passed (2)`。突变视角：相关测试 320 条全绿，全量 1244 条里只有 `cli.test.ts` 那条红（另有 `audit-cli` 和 `http-tools-core` 两条在负载下偶尔失败，在突变下单独重跑两次都是绿的）；探针 `setup(..., { preimage: undefined })`，写结果分别是 `[{ owner: "someone-else" }]` 和 `{ owner: "someone-else" }`，再调 `expectRolledBackDenial`，原代码下通过，突变下返回 `kind: "ok"`，含别人那一行的列表被提交了。同一处改坏如果打在辅助函数上（`packages/core/src/guard.ts` → `checkPreimage` 的 `undefined` 分支，把 `ownershipPreVerified: false` 改成 `true`，对照 spec 视角叫 M2、安全视角叫 M2、突变视角叫 M17），只有 `tests/core/guard.test.ts`「01 验收 17」那条直接测辅助函数的用例变红，换到调用方这一侧就挡不住了，`governance.ts` 里的接线没有集成测试盯着。建议的补法（三个视角一致）：在 `tests/core/write-row-check.test.ts` 加一条「`preimage` 返回 `undefined`，写结果是列表或比不上的对象，整笔拒绝」的用例 · 待作者处置
- [建议] 调用者能故意绕过飞书新建在审批前的行检查（安全视角报的；spec「代价和已知限制」接受「输入本身不合法时，仍会先送到审批人那里」，这里不当发现报，是认为那条接受的理由站不住：它写的是偶然写错的输入，可「防谁」一节说调用者能任意填参数）：越权的 `asset_id`，只要配一个内容不对、格式对的日期，就能过入口的输入校验，再让 `preimage` 返回 `undefined`，一张注定失败的单照样送到审批人那里，而「审批人的注意力」是 spec 写明要保护的东西；写不进飞书，后果只是打扰审批人。 · 证据：安全视角在临时文件（已删）里复现：requester 的行规则是 `asset_id==BG-01`、要审批，调用参数是 `{ asset_id: "DA-02", summary: "更换劈刀", due: "2026-13-45T00:00:00.000Z" }`，输出 `schema accepts: true`、`first: pending onPending calls: 1 pending for reviewer: 1`、`after approve: {"kind":"error","message":"执行失败","traceId":"t"} feishu requests: 0` · 不修：只算建议
- [建议] 验收 4、7 的 spec 写的是 `data` 等于那个对象，测试用的是 `toMatchObject`，结果里多出字段也会通过（突变视角报的）。 · 无证据（没有存活的突变作证据） · 不修：只算建议

### 突变 M1 · write-row-check 验收 1 · 门禁 test
文件：packages/core/src/governance.ts
原文：
```ts
const result = filterWriteResult(data, ctx.role, ctx.principal, ownershipPreVerified);
```
改成：
```ts
const result = filterResult(data, ctx.role, ctx.principal, ownershipPreVerified);
```

### 突变 M2 · write-row-check 验收 2 · 门禁 test
文件：packages/core/src/guard.ts
原文：
```ts
if (!ownershipPreVerified && role.rows.length > 0 && Array.isArray(data)) {
```
改成：
```ts
if (!ownershipPreVerified && role.rows.length > 0 && Array.isArray(data) && data.some((row) => !matchesRow(row, role.rows, principal))) {
```

### 突变 M3 · write-row-check 验收 2 · 门禁 test
文件：packages/core/src/guard.ts
原文：
```ts
if (!ownershipPreVerified && role.rows.length > 0 && Array.isArray(data)) {
```
改成：
```ts
if (!ownershipPreVerified && role.rows.length > 0 && Array.isArray(data) && data.length > 0) {
```

### 突变 M4 · write-row-check 验收 3 · 门禁 test
文件：packages/core/src/guard.ts
原文：
```ts
return filterResult(data, role, principal, ownershipPreVerified);
```
改成：
```ts
return filterResult(data, role, principal, true);
```

### 突变 M5 · write-row-check 验收 4 · 门禁 test
文件：packages/core/src/guard.ts
原文：
```ts
if (!ownershipPreVerified && role.rows.length > 0 && Array.isArray(data)) {
```
改成：
```ts
if (!ownershipPreVerified && role.rows.length > 0) {
```

### 突变 M6 · write-row-check 验收 5 · 门禁 test
文件：packages/core/src/guard.ts
原文：
```ts
if (!ownershipPreVerified && role.rows.length > 0 && Array.isArray(data)) {
```
改成：
```ts
if (!ownershipPreVerified && Array.isArray(data)) {
```

### 突变 M7 · write-row-check 验收 5 · 门禁 test
文件：packages/core/src/guard.ts
原文：
```ts
if (!ownershipPreVerified && role.rows.length > 0 && Array.isArray(data)) {
```
改成：
```ts
if (role.rows.length > 0 && Array.isArray(data)) {
```

### 突变 M8 · write-row-check 验收 1 · 门禁 test
文件：packages/core/src/governance.ts
原文：
```ts
ownershipPreVerified = checked.ownershipPreVerified;
```
改成：
```ts
ownershipPreVerified = true;
```

### 突变 M9 · write-row-check 验收 6 · 门禁 test
文件：packages/core/src/governance.ts
原文：
```ts
    if (checked.kind === "refusal") return denied(ctx, checked);
```
改成：
```ts
```

### 突变 M10 · write-row-check 验收 6 · 门禁 test
文件：packages/connectors/src/feishu.ts
原文：
```ts
if (!table || principal.tenantId !== settings.tenantId) return undefined;
```
改成：
```ts
if (!table || principal.tenantId === settings.tenantId) return undefined;
```

### 突变 M11 · write-row-check 验收 7 · 门禁 test
文件：packages/connectors/src/feishu.ts
原文：
```ts
payload: { table: table.name, fields: { ...given }, enqueued_at: now() },
```
改成：
```ts
payload: { table: table.name, fields: newRow(table, given), enqueued_at: now() },
```

### 突变 M12 · write-row-check 验收 8 · 门禁 test
文件：packages/connectors/src/feishu.ts
原文：
```ts
if (error instanceof FeishuError) return undefined;
```
改成：
```ts
if (error instanceof FeishuError) return null;
```

### 突变 M13 · write-row-check 验收 8 · 门禁 test
文件：packages/connectors/src/feishu.ts
原文：
```ts
return newRow(table, parseRecord(table, toolCall.args));
```
改成：
```ts
return newRow(table, toolCall.args as Record<string, unknown>);
```

### 突变 M14 · write-row-check 验收 9 · 门禁 test
文件：packages/core/src/governance.ts
原文：
```ts
const result = filterResult(data, ctx.role, ctx.principal, false);
```
改成：
```ts
const result = filterWriteResult(data, ctx.role, ctx.principal, false);
```

### 突变 M15 · write-row-check 验收 10 · 门禁 test
文件：packages/connectors/src/feishu.ts
原文：
```ts
return newRow(table, parseRecord(table, toolCall.args));
```
改成：
```ts
return parseRecord(table, toolCall.args);
```

### 突变 M16 · write-row-check 验收 10 · 门禁 test
文件：packages/connectors/src/feishu.ts
原文：
```ts
if (!table || principal.tenantId !== settings.tenantId) return undefined;
```
改成：
```ts
if (!table) return undefined;
```

## 评审 · 2026-12-11 · 审过 2942ba4e
结论：通过    评审：复审，第 2 轮；增量：只看 665f4869..2942ba4e；单个新上下文的子 agent（Sonnet 5.5），读评审包、上一轮记录和增量 diff（去掉 log.md），不出新突变；未开自动合并：没有 PR，不开自动合并
突变：不出新的；只重跑上一轮存活的 M8 一个：在临时 worktree（2942ba4e）里打上，`pnpm exec vitest run --project unit tests/core/write-row-check.test.ts`，没打突变时 12 条全绿，打上后变红（1 failed | 11 passed），杀死 M8；M1–M7、M9–M16 上一轮就已被杀，这一轮不重跑
说明：①增量里没有生产代码改动：`665f4869..2942ba4e` 只动了 `tests/core/write-row-check.test.ts`、`tests/connectors/feishu.core.test.ts`、plan.md、`docs/README.md`、总参考「以后再说」和 log.md，所以「修复改动的代码和调用方有没有被改坏」这一项没有对象；`governance.ts`、`guard.ts`、`feishu.ts` 与 665f4869 逐字一致。②测试改动里没有放宽：`write-row-check.test.ts` 新增「验收 1: 前像返回 undefined 也算没核过，列表和比不上的对象都整笔拒绝」，用 `setup(..., { preimage: undefined })`（`"preimage" in options` 为真，连接器的 `preimage` 返回 `undefined`），列表和比不上的对象各一次 `expectRolledBackDenial`，断言拒绝、三张表都没留下东西、审计最后一条是 DENY；验收 4 和飞书验收 7 的 `toMatchObject` 改成 `toMatchObject({ kind: "ok" })` 加 `result.data` 的 `toEqual`，是收紧，顺带处理了上一轮第二条建议。③`tests/core/write-row-check.test.ts`、`tests/connectors/feishu.core.test.ts`、`tests/core/guard.test.ts` 三个文件 96 条全绿；没有重跑全量和 `pnpm test:pg`（增量只动测试和文档）。④spec-check 现在报的 4 条拦（结论不通过、第 1 轮那条 major 没处置、`aa4baa28` 改了审过提交之后的两个测试文件）都是针对上一条记录的，由这一条记录接上：增量里的测试改动就是它审的内容。⑤plan.md 的验收矩阵「突变」列写上了 M1–M16 的对应关系，和 log.md 登记的块一致，没有核出对不上的。
发现：
- [major] 上一轮第 1 条：规矩 1 和「对 00 的增补」第 4 条写明 `preimage` 返回 `undefined` 不算做过事前检查，写结果照样要过行规则检查，这一支没有测试守着（存活突变 M8） · 证据：复审重跑 M8（`packages/core/src/governance.ts` → `executeWriteTransaction`，`ownershipPreVerified = checked.ownershipPreVerified;` 改成 `ownershipPreVerified = true;`）：665f4869 上全绿，2942ba4e 上打突变后新用例红，`× write-row-check 验收 1: 前像返回 undefined 也算没核过，列表和比不上的对象都整笔拒绝`，`Tests 1 failed | 11 passed (12)`；去掉突变后 12 条全绿 · 已修 aa4baa28（只补了测试，没有新增状态、机制、接口或配置项，不需要问 owner；没有生产代码改动，所以没有新风险清单可核）
- [建议] 上一轮第二条建议（调用者能故意绕过飞书新建在审批前的行检查） · 无新证据 · 不修：只算建议；作者已记进总参考「以后再说」，复审核对过那一行在
- [建议] 上一轮第三条建议（验收 4、7 用 `toMatchObject`） · 无证据 · 不修：只算建议；作者在 aa4baa28 里顺手收紧成 `toEqual` 比 `data`，复审核对属实，这条不再算数

## 验收 · 2026-12-11
走查：主会话当着 owner 跑，owner 本机，提交 9df4049d（PR yiongq/mortise#36 的 head）；没有界面，用命令走：
`pnpm exec vitest run --project unit tests/connectors/feishu.core.test.ts -t 'write-row-check 验收 (6|7)' --reporter=verbose`
结果：3 passed、6 skipped（`-t` 匹配到的是 describe 名「write-row-check 验收 6 到 8」，所以验收 6、7、8 三条都跑了，其余用例跳过）。主会话逐条向 owner 讲了断言：
- 场景 1（验收 6）：只能碰 BG-01 的 `requester` 新建 DA-02 的工单，第一次调用就是 `row_denied`；`reviewer` 的待审批条数不变；`approvalSync.onPending` 没被调用；假飞书零请求。
- 场景 2（验收 7）：同一个角色新建 BG-01 的工单，先 `pending`；批准后再调写入成功；假飞书正好收到一次新建请求，字段是 设备编号 BG-01、工单内容 更换劈刀。
owner 原话：主会话问「write-row-check 这两个场景对吗？」，owner 答「write-row-check 改 implemented」（主会话对话）。
不对之处：无；没有重放。
真飞书：没走（要调真接口，owner 没要求）。
spec「你会看到」第三条（没配行规则的角色，写操作和现在一样）没单独走：spec 里没有（人工）条目，这条由验收 5、9 的自动测试守着。
录制：命令和原始输出由主会话存在主检出的 `.sdd/local/walkthrough/write-row-check/2026-12-11.md`（不进仓库）。

## 评审 · 2026-12-11 · 审过 9d4bff6a
结论：通过    评审：收尾 PR，单个新上下文的子 agent（Sonnet 5.5），只给 9df4049d..9d4bff6a 的完整 diff 和 spec 路径，按 review.md「收尾 PR」核对四件事；未开自动合并：草稿 PR yiongq/mortise#36，不开
突变：不出（收尾 PR 只改记录和页头）
说明：diff 只有 log.md、plan.md、spec.md 页头（Status、Approved）、`docs/README.md` 一行状态；spec 正文没动，不用加修订记录；spec「开放问题」、plan「Open」都是（无），各轮「不修」或进以后再说的条目都有去处；Approved 的原话点名了 spec；评审重跑了走查命令，3 passed、6 skipped；spec-check 拦 0 条
发现：
- [major] 两个场景共用 owner 一句话：主会话问「write-row-check 这两个场景对吗？」，owner 答「write-row-check 改 implemented」，没有按场景说对或不对 · 证据：docs/spec-driven-dev.md「开工与交接」「每个场景要 owner 明确说对或不对，笼统的一句「通过」不算」；walkthrough.md「请 owner 按场景回，或者明说哪几个看过」 · 交 owner
- [minor] spec「你会看到」第三条没走，记录里没写原因 · 证据：spec「给你看的一页」三条 vs 走查记录两个场景 · 已修 2c59b92b（走查记录补一句：没有（人工）条目，由验收 5、9 的测试守着）
- [minor] 走查的命令和原始输出没有留档到 `.sdd/local/walkthrough/write-row-check/` · 证据：log.md「录制：…没有另存」 · 不修：走查由主会话跑，原始输出只在主会话的对话里，本会话拿不到；记录如实写明了去处
- [建议] spec「代价和已知限制」里有三条没有「以后再说」的行（没前像的写工具先进审批、以后一次写多行的连接器必须给前像、前像和实际写入不一致不防） · 无证据 · 不修：只算建议；这三条是 spec 批 ready 时就接受的代价，已定，不是跟进事项
- [建议] 走查记录说 `-t` 正则同时选中验收 6、7、8，原因写得不准 · 证据：重跑后是 describe 名「验收 6 到 8」被匹配 · 已修 2c59b92b（更正走查记录那一句）
owner 回复：两个场景共用 owner 一句话 · 「场景 1 对，场景 2 对」（2026-12-11，主会话问「两个场景各自对吗？」，主会话对话）
补记：收尾评审第二条 minor（录制没留档）主会话已补存，走查记录的「录制」一行已更正。
