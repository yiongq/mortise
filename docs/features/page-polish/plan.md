# page-polish · plan

## 当前 / 需要你
当前：做完了。代码在 PR yiongq/mortise#69，2026-12-24 合进 `main` 并上线。owner 点名改 implemented，原话在 spec 页头和 log。真手机那一遍没有做，owner 2026-12-29「这个后面再测吧 pc能看就好了」，记在总参考「以后再说」。
需要你：合并前确认一句：page-polish 维持 implemented，验收 13 的真手机部分按没有验证接受。不同意就在合并前改回 ready，其余记录照留。

## 步骤
- [x] 1. 渲染现有页面、核对字段名来源，起草 spec 和决策卡
- [x] 2. owner 定卡、批 ready
- [x] 2a. 交互演示合进 `main` 后对照代码挑刺，收紧规格
- [x] 2b. 文档 PR 先合进 `main`
- [x] 3. 从更新后的 `main` 起实现分支
- [x] 4. 配置里的名字和检查（验收 1、2、3），示例配置补上；浏览器测试的夹具要能配名字和授权服务
- [x] 5. 审批页（验收 4、5、6）。`tests/server/web-views.test.ts` 里创建时间的写法、决定表单和参数原文的先后，`tests/browser/security.spec.ts` 点「查看参数原文（JSON）」的地方要跟着改，写「测试改动」
- [x] 6. 授权页和已授权的客户端（验收 7、8），同时改 mcp-consent 原文并记修订；`tests/server/mcp-consent-flow.test.ts`、`mcp-consent-flow.pg.test.ts` 里「1 项读取」「写入 · 需审批」等断言跟着改，写「测试改动」
- [x] 7. 提示、导航、手机排版、浅色（验收 9 到 12）
- [x] 8. 同一个 PR 里更新运维手册（怎么写 `labels`、升级和回退的先后；「回滚」写「0 条：起上一个镜像，数据不动」的那段要加上先删 `labels`）、overview
- [x] 9. 跑 `pnpm check`、`pnpm test:pg`、`pnpm test:oauth`、`pnpm test:browser` 和 `python3 .sdd/spec-check.py`；新上下文里独立评审
- [x] 10. 准备走查，本机走查通过（真手机那一遍在部署后）
- [x] 11. owner 验收 → 改 Status

## 交接
2026-12-29：没有剩下的步骤。线上是 a35d8778 加 `labels`，退回旧版本之前要先删掉 `labels`，见运维手册「回滚」。演示环境（`pnpm demo:web`）不能配 `labels`，要看中文名得另起一个带 `labels` 的本机环境。

## Open
（无）
