# Mortise

给 AI 技能包用的治理底座：技能要读写企业系统时都经过这里，按调用者本人的权限判定，写操作先审批，同样的请求不重复执行，每一步进签名审计链。

名字取自榫卯的「卯」：各行业的技能包是榫，插在同一个底座上。

## 现状

2026-11-28 从 biz-agent-kit（提交 e8dfa4b）搬入底座，尚未发布。

| 目录 | 内容 |
|---|---|
| `packages/core` | 权限与行级过滤、审批、幂等、签名审计链、发件箱、时间戳锚定、数据库迁移 |
| `packages/server` | HTTP 与 MCP 入口、身份与令牌、OAuth 登录（Casdoor）、审批网页、后台投递进程 |
| `packages/connectors` | 时间戳客户端、合成演示连接器 |
| `tests` | 上面三个包的单元测试、真库测试、浏览器测试和仓库级守卫 |

还没有的：行业技能包、面向技能的统一写入入口、国内系统的连接器、安装文档。

## 开发

```sh
pnpm install          # Node >= 22.15，pnpm 10.30
pnpm exec lefthook install   # 装提交钩子，每个克隆跑一次
pnpm check            # 格式、代码检查、类型检查、单元测试
pnpm test:pg          # 真库测试，要先用 scripts/pg-test-up.sh 起本机 PostgreSQL
```

## 搬迁时暂时拿掉的东西

下面这些在 biz-agent-kit 里有，搬过来时因为依赖旧的目录结构先拿掉了，要按新结构补回：

- 分层边界的守卫测试（`boundaries`、`workspace`）。依赖方向检查本身还在，`pnpm lint:deps` 照常跑。
- CI 里的登录测试、浏览器测试和突变分片这三个 job，以及检查它们的测试（`oauth-gate`、`mutants-ci`）。提交钩子和 CI 的其余部分已经补回。
- Python 侧的检查（`py-gate`），等仓库里有 Python 代码时再加。
- 数据库角色 `biz_importer` 还留在 `packages/core/sql/bootstrap-roles.sql` 里，对应的导入器已经不带了，要在一次迁移里清掉。
- 登录这部分（OAuth、桌面客户端接入）在原仓库只完成了实现和测试，最后一轮独立评审没做，要在这里补。

## 许可证

Apache License 2.0，全文见 [LICENSE](LICENSE)。从其他仓库搬入的代码登记在 [NOTICE](NOTICE)。
