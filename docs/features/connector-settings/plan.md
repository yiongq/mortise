# connector-settings · plan

## 当前 / 需要你
当前：spec 还是 draft，等 owner 批。
需要你：读 spec 开头的「给你看的一页」，批 ready。请回一句点名这份的话，比如「connector-settings 改 ready」。

## 步骤
- [ ] 1. 文件格式和形状检查：条目认识 `settings`，不是对象按 `invalid_shape` 报。先写验收 1、5 的测试（`tests/server/connector-settings.test.ts`，用例名带「connector-settings 验收 N」），看它红再写实现
- [ ] 2. 连接器种类的两个新成员和 `create` 的参数：`checkSettings` 的问题接到位置里一次报全，不收设置的写了 `settings` 报 `unexpected_settings`，工具名按带设置创建的连接器查。先写验收 2、3、4、6、7 的测试，再实现
- [ ] 3. 必需的环境变量：`createRuntimeSystems` 收 `env` 和 `types`，缺了报 `missing_env`；服务和后台进程把环境变量传进去，检查命令不传。先写验收 8、9、10 的测试，再实现
- [ ] 4. 同一个 PR 里更新文档：`docs/architecture/overview.md` 里讲系统配置文件的那一段；systems-config 的 spec 页头加一行 `Changed by`；重新生成 `docs/README.md`
- [ ] 5. 跑 `pnpm check` 和 `python3 .sdd/spec-check.py`；新上下文里独立评审，带证据的问题按细则分类处置
- [ ] 6. 准备走查：带 owner 看两个场景，确认每个都有自动测试守着。一是给演示连接器的条目加一个 `settings`，跑 `systems-check` 看它报第几条、什么原因；二是用测试里的种类 S 演示「设置写对了，工具名跟着设置变」。agent 先自己开着录制走通一遍
- [ ] 7. owner 验收 → 改 Status

## 交接
2026-12-04：spec 和 plan 刚起草，还没批 ready，没有代码。它是 feishu-connector 的前置：飞书连接器的设置要靠这份加的 `settings` 键才有地方写。分支 `feishu-connector`，还没提交。下一步：owner 批 ready 后从步骤 1 开始。

## Open
（无）
