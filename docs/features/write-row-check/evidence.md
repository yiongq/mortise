# write-row-check · evidence

这里放这份 spec 依赖的事实和动手前先跑的探针。探针是动手前先做的小实验，每个都事先写好「结果是 X 就改什么」。这份不依赖第三方行为，只有本仓库现有代码的实测。

探针的做法（P1 到 P4 相同，P5 见它自己那一条）：2026-12-11，在 63d54d63 上临时写一个测试文件，复用 `tests/connectors/feishu.core.test.ts` 里的 `governed()`（假飞书 + pglite 上的真核心），表 `work_orders`，角色的行规则是 `asset_id` 等于 `BG-01`；`pnpm exec vitest run --project unit <文件> --silent=false` 跑，看打印出的结果和假飞书收到的新增请求数。跑完文件已删，源码留在 `research/probes.md`。

## 探针

### P1 · 越权的飞书新建现在会不会写进去
做什么：角色能用 `feishu_work_orders_create`、不要审批，新建 `asset_id: "DA-02"`；再新建 `BG-01` 对照。
结果是写进去了就改什么：照原任务写，问题是「飞书新建不比行规则」。
结果是被拒就改什么：原任务的前提不成立，回头找 owner 重新定范围。
实际结果：`DA-02` 返回 `{"kind":"refusal","reason":"row_denied","rule":"asset_id==BG-01"}`，假飞书新增请求 0 次；`BG-01` 返回 `ok`、`writes[0].status` 是 `delivered`，新增 1 次。拦住它的是 `packages/core/src/governance.ts` → `executeWriteTransaction` 在 `execute` 之后调的 `filterResult`：单个对象比不上，抛 `OwnershipChanged`，整个事务（含 `tx.enqueue` 写的发件箱消息）回滚。已回头找 owner，owner 选了新范围（decisions.md「owner 原话」）。

### P2 · 要审批时，越权的单在哪一步被拒
做什么：同 P1，但工具要审批，另配一个审批人角色。越权新建、审批人批准、再调一次。
结果是第一次就被拒就改什么：不用管审批顺序。
结果是先进审批就改什么：把「审批前就拒」写进范围。
实际结果：第一次返回 `pending`（审批单已建；`gateWrite` 里配了 `approvalSync` 时，这一步会把审批发出去）；审批人批准成功；再调返回 `row_denied`，新增 0 次。进了范围，见 spec 验收 6。

### P3 · 行规则的字段在表里没有时
做什么：行规则写 `workshop` 等于 `A`（表里没有这一列），新建 `BG-01`。
结果是放行就改什么：在 spec 里加一条验收守住。
结果是被拒就改什么：不改。
实际结果：`row_denied`，`rule` 是 `workshop==A`，新增 0 次。只少给，不改。

### P4 · 写结果是列表时会不会放行
做什么：同 P1，把连接器的 `execute` 包一层，返回 `{ data: [原来的对象] }`，新建 `DA-02`。
结果是放行就改什么：这是真漏洞，写进范围。
结果是被拒就改什么：只剩审批顺序和缺测试两件事。
实际结果：返回 `{"kind":"ok","data":[],...,"writes":[{"system":"feishu","status":"delivered",...}]}`，新增 1 次：越权的那条写进了飞书。原因是 `packages/core/src/guard.ts` → `applyRowRules` 对列表是滤掉比不上的行，不是拒绝。进了范围，见 spec 验收 1、2。

### P5 · 输入不合法、又越权的飞书新建，现在报什么
做什么：同 P1，不要审批，新建 `{ asset_id: "DA-02" }`（缺必填的 `summary`），直接经核心调（不过 HTTP、MCP 的输入格式校验）。
结果是 `error` 就改什么：不改，保留 spec 验收 8。
结果是 `row_denied` 或别的就改什么：验收 8 照实际改写，或删掉。
实际结果：2026-12-11，返回 `{"kind":"error","message":"执行失败","traceId":"probe"}`，假飞书 0 次请求。保留验收 8。另核了 `packages/server/src/tool-schema.ts` → `compileToolInput`：HTTP、MCP 进来的参数先按飞书新建工具的输入格式（`packages/connectors/src/feishu.ts` → `createTool` 生成的严格对象）校验，缺必填列、类型不对、多了列在核心之前就被挡下。

## 核过的代码事实（不是第三方行为，不编 E 号）
- 仓库里的写工具都返回单个对象：`packages/connectors/src/demo.ts` → `createDemoConnector` 的 `demo_write` 返回插入的那一行（`owner` 是调用者），`packages/connectors/src/feishu.ts` → `createFeishuConnector` 的新建返回按表列铺开的要写内容。两个都没实现 `preimage`。
- `skill-packs/manufacturing/examples/systems.json` 里飞书的角色都没配 `rows`；配了 `rows` 又能写的只有演示系统的 `requester`（systems-config spec 的样例）。
- 在 `tests/` 里搜过，没有「没前像、有行规则的写，结果比不上 → `row_denied` 且发件箱没消息」的用例；`tests/connectors/feishu.core.test.ts` 的行规则只测了读（feishu-connector 验收 8）。改写结果的测试里返回列表的只有一个读工具（`tests/core/governance.approval.test.ts` 的「读 execute 改参数…」），这次的改动碰不到它。
