<div align="center">

<h1><img src="docs/assets/banner.svg" alt="Mortise" width="100%"></h1>

**AI 技能和企业系统之间的治理底座。**

[![CI](https://github.com/yiongq/mortise/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/yiongq/mortise/actions/workflows/ci.yml)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)
![Node](https://img.shields.io/badge/node-%E2%89%A5%2022.15-339933.svg)
![Status](https://img.shields.io/badge/status-pre--release-orange.svg)

[English](README.md) · **简体中文**

</div>

AI 技能要读写企业系统时，都先经过 Mortise：按调用者本人的权限判定，写操作先审批，同样的请求不重复执行，每一步进签名审计链。

名字取自榫卯的「卯」：各行业的技能包是榫，插在同一个底座上。

> [!NOTE]
> Mortise 还没有发布版本，接口可能还会变。

## 在本地跑一次演示

想自己发起、审批、重试一笔写入？装好依赖后，直接用 [交互演示台](#在浏览器里自己审批)（`pnpm demo:web`）。下面的 `pnpm demo` 会自动完成演示。

看看一次 MCP 写入请求怎样经过审批、执行，再试一次会发生什么。演示用合成数据，由本地脚本扮演审批人，时间戳也由本地服务签发。无需 AI 客户端、飞书账号或 API 密钥。

准备好 Node.js 22.15 以上、pnpm 10.30.2、OpenSSL 3 和 `tar`，启动支持 `docker compose` 的本机 Docker。确保 `127.0.0.1:18080` 空闲。第一次运行需要联网下载依赖和镜像。

```sh
git clone https://github.com/yiongq/mortise.git
cd mortise
pnpm install --frozen-lockfile
pnpm demo
```

看到 `pending -> approved -> ok`，说明写入先等审批，通过后才执行。重试返回 `replayed`，复用上次结果。读回记录时，敏感字段已被移除。接着脚本会导出签名审计记录，离线校验，再测停机和重启。

请等脚本运行结束。成功时最后两行如下，服务也会停止。Docker 可能保留镜像和构建缓存。中途强行退出可能留下容器、数据卷或临时文件。

```text
Synthetic image, MCP, audit and shutdown checks passed.
Synthetic demo containers, volumes and local files removed.
```

如果卡在准备阶段，检查 `openssl version`，也可以用 `OPENSSL_BIN` 指定 OpenSSL 3 的可执行文件。构建失败时先检查 `docker info` 和 `docker compose version`。要接入真实飞书环境，另见[运维手册](docs/ops/runbook.md)。

### 看同一笔写入重试的结果

以下是只读的离线报告。想亲手点重试，请用[交互演示台](#在浏览器里自己审批)。

运行 `pnpm demo:report`，等终端打印 `Report:` 后，用浏览器打开后面的 HTML 文件。页面把批准后的首次执行（`ok`）和同一请求的重试（`replayed`）放在一起，还显示数据库实际留下的行数和审计验签进度。重试复用首次结果，业务表里只有一行。

这是一次独立的自动演示，使用全新的合成数据。它与 `pnpm demo:web` 共用端口，先按下方说明停止交互演示。演示环境清理后，报告仍保留在 `reports/`，可离线查看，用完删除该文件即可。

## 在浏览器里自己审批

按上面的步骤装好依赖后，在仓库根目录运行 `pnpm demo:web`。可以跳过 `pnpm demo`。三个演示共用端口，请分开运行。交互演示还需要 `127.0.0.1:18081` 供本机 Casdoor 登录。

1. 等终端显示就绪，打开[待审批列表](http://127.0.0.1:18080/approvals)，点「用公司账号登录 · demo-org」。用 `mgr-a` 登录。用本机文本编辑器打开终端提示的 `reviewer-password` 文件，取本轮临时密码。只在可信电脑上使用，别分享密码或目录。
2. 在「交互演示台」点「发起申请」，核对 `WO-1003` 的维修内容，点「批准」。看到「已写入」和 1 行后，点「重试同一请求」。核对结果 `replayed`、同一行内容和第 4 步「重试复用结果」。若选「拒绝」，则只有申请和拒绝，写入 0 行。每轮一张练习单，最多重试一次，想换一种决定可清理后重新启动。
3. 在「本轮演示」打开 `WO-1001`，核对申请内容，点「批准」。原发起程序会自动再次提交。看到「已写入」后，对照实际记录编号和内容，查看申请、批准和写入三条审计记录。
4. 返回列表，打开 `WO-1002`，点「拒绝」。这张单不会写入，审计止于拒绝。两张都能任选决定。待批清空后仍可从「本轮演示」回看。若暂时无法核实，点「刷新」只会重新查询。页面只展示逐单摘要，完整验签见自动演示。

审批表单最多有效 5 分钟。若打开详情后停留较久，先点「刷新」再决定。若提示表单可能已过期，点「重新打开审批单」，核对最新状态后再操作。工单的剩余时间单独计算。

关闭浏览器不会停止服务。结束后复制终端打印的 `node packages/server/demo/oauth-demo.mjs down <演示目录>` 命令，删除本轮容器、卷、网络和临时目录。清理后再启动会生成新单和新密码。启动中断后若清理失败，用同一命令重试。

## 它保证什么

| | 保证 | 怎么做到 |
|---|---|---|
| 🔐 | **按调用者本人的权限** | 每个请求都带着背后那个人的身份。角色、工具白名单、行级过滤和字段脱敏决定这个人能看什么、能做什么。 |
| ✋ | **写操作先审批** | 需要审批的写操作不会直接执行，先返回一个审批链接；有审批权的人在审批网页或飞书审批里批了才执行。 |
| ♻️ | **同样的请求只执行一次** | 请求带幂等键。重放返回存下的旧结果；不同的请求用了同一个键，按冲突拒绝。 |
| 🧾 | **每一步都有记录** | 每个租户一条哈希链式的审计记录，用 Ed25519 签名，定期交给 RFC 3161 时间戳服务盖时间戳，可以离线校验。 |

## 架构

<p align="center">
  <img src="docs/assets/architecture.zh-CN.svg" alt="Mortise 架构图：AI 客户端调用服务入口，治理核心依次查角色、幂等、归属和审批，在同一个事务里写业务数据、发件箱和签名审计记录，连接器去调企业系统和时间戳服务" width="100%">
</p>

依赖只朝一个方向：`connectors` 只能依赖 `core`，`server` 可以依赖 `core` 和 `connectors`，`core` 两个都不依赖。`pnpm lint:deps` 会检查。

## 一次写操作怎么走

```mermaid
sequenceDiagram
    autonumber
    actor Approver as 审批人
    participant Skill as AI 技能
    participant Server as 服务入口
    participant Core as 治理核心
    participant DB as PostgreSQL
    participant System as 企业系统

    Skill->>Server: 工具调用 + 幂等键
    Server->>Server: 验明身份 → 租户和角色
    Server->>Core: 调用者 + 工具调用
    Core->>DB: 这个键见过吗？
    alt 同样的请求已经执行过
        DB-->>Skill: 返回旧结果，不再执行
    else 新请求
        Core->>Core: 角色 → 白名单 → 归属预检
        Core-->>Skill: 需要审批 + 审批链接
        Approver->>Server: 在网页或飞书里批准
        Skill->>Server: 同样的调用，同一个键
        rect rgba(124, 58, 237, 0.08)
            Note over Core,DB: 同一个事务
            Core->>DB: 占幂等键 · 消费审批单 · 业务写入
            Core->>DB: 发件箱消息 · 签名审计记录
        end
        Core->>System: 提交后当场投递
        Note over DB,System: 发不出去就由后台进程按退避重试
        Core-->>Skill: 结果
    end
```

读操作的路更短：验身份、查角色和白名单，连接器在只读的租户事务里执行，结果做行级过滤和字段脱敏，再写一条审计。审计写失败就不返回数据。

## 仓库里有什么

| 目录 | 内容 |
|---|---|
| `packages/core` | 权限与行级过滤、审批、幂等、签名审计链、发件箱与投递、时间戳锚定、数据库迁移 |
| `packages/server` | HTTP 与 MCP 入口、身份与令牌、OAuth 登录（Casdoor）、审批网页、后台进程、命令行工具 |
| `packages/connectors` | 飞书多维表格连接器、飞书审批客户端、RFC 3161 时间戳客户端、合成的演示连接器 |
| `skill-packs/manufacturing` | 制造业技能包：晨报、故障诊断 |
| `tests` | 上面三个包和技能包的单元测试、真库测试、浏览器测试和仓库级守卫 |

### 对外的入口

| 入口 | 地址 |
|---|---|
| REST 工具调用 | `POST /api/v1/tools/{tool}` |
| MCP 工具调用 | `/mcp` |
| OpenAPI 文档 | `/api/openapi-3.1.json`, `/api/openapi-3.0.json` |
| 审批状态（只读） | `GET /api/v1/approvals/{id}` |
| 审批网页（批准、拒绝要用公司账号登录） | `/approvals`, `/login` |
| 飞书审批回调（配了飞书审批才有） | `POST /feishu/approval/callback` |
| 给 MCP 客户端的 OAuth 元数据（配了 OAuth 才有） | `/.well-known/oauth-protected-resource` |
| 健康检查 | `/health/live`, `/health/ready` |

同时提供 MCP 和 OpenAPI 两种接口，AI 客户端和编排平台都能接，不绑定某一家。

### 校验审计记录

```mermaid
flowchart LR
    chain[("每租户一条<br/>审计链")] -->|"audit-export"| file["JSONL 导出文件"]
    chain -->|"每小时，或每新增 1000 条"| anchor["链头摘要"]
    anchor --> authority["RFC 3161<br/>时间戳服务"]
    authority -->|"回执"| chain
    file --> verify{"离线<br/>校验"}
    verify -->|"Node"| a["哈希链<br/>和签名"]
    verify -->|"OpenSSL 3"| b["时间戳<br/>回执"]
```

导出的审计文件不用连运行中的系统就能校验：哈希链和 Ed25519 签名由 Node 验，时间戳回执由 OpenSSL 3 验。

## 还没有的

- 更多行业技能。制造业技能包以 Anthropic 开源的 Claude for Manufacturing 为底，按国内工厂改编，目前有两个技能：晨报（只读）和故障诊断（起草保养工单，批了才写进飞书）。
- 飞书以外的连接器。飞书多维表格连接器能查、能新建记录，还不能改、不能删；别的业务系统还没接。

## 开发

需要 Node 22.15 以上和 pnpm 10.30.2。

```sh
pnpm install
pnpm exec lefthook install   # 装提交钩子，每个克隆跑一次
pnpm check                   # 格式、代码检查、类型检查、单元测试
pnpm test:pg                 # 真库测试，要先用 scripts/pg-test-up.sh 起本机 PostgreSQL
```

用到 TypeScript、PostgreSQL、Hono、MCP 服务端 SDK、zod 和 OpenTelemetry。版本和每项为什么选，见[架构总览](docs/architecture/overview.md)。

## 文档

项目按规格驱动开发：先写 spec，再实现。

| 文档 | 讲什么 |
|---|---|
| [架构总览](docs/architecture/overview.md) | 模块和边界、数据流、技术栈 |
| [总参考](docs/architecture/master-reference.md) | 目标、不做什么、阶段表 |
| [spec 索引](docs/README.md) | 每份 spec 和它的状态 |
| [AGENTS.md](AGENTS.md) | AI 编码 agent 在这个仓库里干活的规矩 |

## 安全

发现漏洞请私下报告，见 [SECURITY.md](SECURITY.md)。

## 许可证

Apache License 2.0，全文见 [LICENSE](LICENSE)。

Mortise 由作者本人的早期项目 biz-agent-kit、mcp-foundry 演进而来。从这两个项目带过来的代码，以及改编自 Anthropic Claude for Manufacturing 的文件，逐条登记在 [NOTICE](NOTICE)。
