# connector-settings · plan

## 当前 / 需要你
当前：全部做完。owner 2026-12-05 验收并批了 implemented。代码在分支 `feishu-connector`、草稿 PR yiongq/mortise#6 上，CI 四项（含 `pg`）全绿，还没合入 `main`。
需要你：合并 PR（或说一声让 agent 把草稿转成正式）。

## 步骤
- [x] 1. 文件格式和形状检查：条目认识 `settings`，不是对象按 `invalid_shape` 报。先写验收 1、5 的测试（`tests/server/connector-settings.test.ts`，用例名带「connector-settings 验收 N」），看它红再写实现
- [x] 2. 连接器种类的两个新成员和 `create` 的参数：`checkSettings` 的问题接到位置里一次报全，不收设置的写了 `settings` 报 `unexpected_settings`，工具名按带设置创建的连接器查。先写验收 2、3、4、6、7 的测试，再实现
- [x] 3. 必需的环境变量：`createRuntimeSystems` 收 `env` 和 `types`，缺了报 `missing_env`；服务和后台进程把环境变量传进去，检查命令不传。先写验收 8、9、10 的测试，再实现
- [x] 4. 同一个 PR 里更新文档：`docs/architecture/overview.md` 里讲系统配置文件的那一段；systems-config 的 spec 页头加一行 `Changed by`；重新生成 `docs/README.md`
- [x] 5. 跑 `pnpm check` 和 `python3 .sdd/spec-check.py`；新上下文里独立评审，带证据的问题按细则分类处置
- [x] 6. 准备走查：带 owner 看两个场景，确认每个都有自动测试守着。一是给演示连接器的条目加一个 `settings`，跑 `systems-check` 看它报第几条、什么原因；二是用测试里的种类 S 演示「设置写对了，工具名跟着设置变」。agent 先自己开着录制走通一遍
- [x] 7. owner 验收 → 改 Status

## 交接
2026-12-05：owner 说「connector-settings 改 implemented」，Status 已改。分支 `feishu-connector` 已推送，草稿 PR yiongq/mortise#6 的 CI 全绿，没合入。这份 spec 从此正文不动，要改就新写一份。feishu-connector 等 PR 合入后从它的步骤 4 做起。

## Open
（无）
