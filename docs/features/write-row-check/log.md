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
