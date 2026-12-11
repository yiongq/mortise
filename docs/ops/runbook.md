# 运维手册

按操作分节。这里写了步骤不等于授权：部署、读写线上库这类操作，每次要 owner 在当次会话里点名。主机名、域名、IP 不写在这里。

现在只有「配置和密钥」里飞书的两段、「装演示数据」和「改名后重建库」。首次装机、发版和部署、回滚、备份和恢复、告警怎么处理还没写，等第一次真部署时补。

## 配置和密钥

环境变量的名字和用途见仓库根的 `.env.example`，这里只写要人动手配的外部系统。

### 接飞书多维表格

要做四件事，前三件在飞书里，最后一件在 Mortise 这边。

1. **建应用、勾权限。** 在飞书开放平台的开发者后台建一个企业自建应用。权限管理里开通两项应用身份权限：`base:record:retrieve`（查询记录）、`base:record:create`（新增记录）。只读不写的部署只开第一项。
2. **发版。** 创建一个版本并发布。没发过版的应用可能调不通接口。可用范围只含所有者和 5 名以内成员时免审核，几秒内生效；范围更大要等企业管理员审核。
3. **把应用加为表格的协作者。** 打开要接的多维表格，「… > 更多 > 添加文档应用」，搜应用名，权限选「可编辑」（只读的部署选「可阅读」）。每个多维表格都要加一次；没加时调用应该返回 `feishu_forbidden`（按文档的错误码推的，这种情形没实测过）。
4. **配 Mortise。**
   - 密钥：应用的 App Secret 放进环境变量 `FEISHU_APP_SECRET`，服务（serve）和后台进程（worker）都要设。不写进系统配置文件，不进仓库。没设时这两个进程不启动，报 `missing_env FEISHU_APP_SECRET`。
   - 系统配置文件（`SYSTEMS_CONFIG_FILE` 指的那个）里加一条 `connector` 为 `feishu` 的系统，`settings` 写应用编号、租户和表的清单，格式见 `docs/features/feishu-connector/spec.md`「接口」第 1 节。`appToken` 填多维表格地址里的编号；表格放在知识库里时，填地址栏 `/wiki/` 后面那一串。
   - 改完先离线检查：`node --import tsx packages/server/src/cli/systems-check.ts <文件>`。它说出第几条、哪个位置、什么问题，不查环境变量，也不连飞书。
   - 重启服务和后台进程。配置只在启动时读一次。

### 接飞书审批

在上面「接飞书多维表格」的应用上再做这几件事。

1. **开权限。** 开发者后台的权限管理里开通 `approval:external_approval`、`approval:external_instance`、`approval:approval:readonly`（都是免审权限），然后发版（同上第 2 步）。
2. **备三把随机值。** 回调口令、回调加密密钥、任务签名密钥，各至少 32 个字符，互不相同。在 owner 本机放进钥匙串，账户名都用 App ID：
   ```bash
   for name in callback-token callback-key context-key; do security add-generic-password -U -s "mortise-feishu-approval-$name" -a cli_ab9825286fb89c1b -w "$(openssl rand -base64 33)"; done
   ```
   起进程前取出来放进环境变量 `FEISHU_APPROVAL_CALLBACK_TOKEN`、`FEISHU_APPROVAL_CALLBACK_KEY`、`FEISHU_APPROVAL_CONTEXT_KEY`（`security find-generic-password -s <服务名> -a <App ID> -w`），不打印、不写文件。签名密钥只给 Mortise，不填到飞书任何地方。
3. **配名单。** 系统配置文件里加 `feishuApproval`（格式见 `docs/features/feishu-approval/spec.md`「接口」第 1 节）：`appId`、审批人名单（飞书 `user_id` 在管理后台成员详情里看）、要只在审批页批的工具写进 `pageOnly`。先不写 `approvalCode`，跑 `systems-check`。
4. **开隧道（还没有线上部署时）。** 回调地址是服务配置里 `approvalBaseUrl` 的源加 `/feishu/approval/callback`，要飞书能访问。本机用 cloudflared 临时隧道，加 `--protocol http2`；把隧道的主机名写进服务配置的 `allowedHosts` 和 `approvalBaseUrl`。隧道地址变了要从这一步重做。
5. **建审批定义。** 设好 `SERVER_CONFIG_FILE`、`SYSTEMS_CONFIG_FILE`、`FEISHU_APP_SECRET` 和前两把值，跑 `pnpm --filter @mortise/server feishu-approval-setup`。它只打印一个编号，填进 `feishuApproval.approvalCode`。回调地址、口令或加密密钥变了都要重跑。
6. **重启服务和后台进程**，四个飞书环境变量都要设。缺了不启动，报 `missing_env` 或 `too_short` 加变量名。

换密钥：换环境变量、重跑第 5 步、重启。换之前发出的待办和卡片在飞书里按同意会被拒，要去审批页批（只有公司账号登录的租户能，见下面「审批从哪儿批」）。

回退：先从系统配置文件删掉 `feishuApproval` 再回退代码；旧代码的 `db:migrate` 会因为已执行的 `0003` 不在目录里报 `applied migration was deleted`，要跑它之前以 `mortise_owner` 撤掉 `0003` 给 `mortise_worker` 的四列 `SELECT` 权限、删掉 `mortise.schema_migrations` 里 `0003_worker_approval_status.sql` 那一行；发件箱里没发完的 `approval_sync.` 行想干净就先标成 `failed`；飞书里留下的单子在飞书审批后台手动处理。

### 审批从哪儿批

- 审批要公司账号登录或飞书审批，只配令牌登录时审批页只读；集成用调用者令牌的租户配不了公司账号登录，只能在飞书里批。没有能批单的接口，工具凭证批不了。
- `pageOnly` 的工具在没有公司账号登录的租户里也会起单时，服务起不来，报 `configuration rejected: feishuApproval.pageOnly.<序号>: page_unreachable`；`systems-check` 只读系统配置、查不出这项，以 serve 启动为准；feishu-approval 里 `pageOnly` 的配置样例只适用于有公司账号登录的租户。
- 审批人能登录的任何 Casdoor 应用（含共享应用）一律不开设备码授权和设备登录方式，开了访问令牌就能冒充输过密码的登录。
- 调用者令牌租户能起单、却既没有公司账号登录也没配飞书审批时，服务照常起来，但写操作没人能批，只能等过期；部署前自己核对。

### 改飞书的设置之前

- 要删掉 `feishu` 这一条，或改可写表的列（飞书列名、选项、必填、删列）：先等这张表在发件箱里的消息都投完或失败。不然留下的消息发不出去，或重试时请求体变了被飞书拒绝，而表里可能已有上一次写的那一行。
- 飞书里给单选列加了选项：把它加进设置的 `options` 再重启，否则 Mortise 拒绝这个值。
- 飞书里改了列名：设置里的 `column` 要跟着改，否则查询报 `feishu_rejected`。

### 投递记录里的原因词

| 原因词 | 意思 | 怎么办 |
|---|---|---|
| `feishu_busy`、`feishu_unreachable` | 限流、超时、一时写冲突、连不上 | 不用管，后台自己重试 |
| `feishu_auth_failed` | 换不到令牌 | 核对 `FEISHU_APP_SECRET` 和设置里的应用编号；后台会重试 |
| `feishu_forbidden` | 应用没权限，或不是这张表的协作者 | 照上面第 1、3 步补；这条消息已标失败，不会自己重发 |
| `feishu_quota_exceeded` | 企业的月调用量用完 | 等下个月或升级飞书版本；消息已标失败 |
| `feishu_rejected` | 飞书明确拒绝，比如列名对不上、行数满了 | 看记录里的错误码，改设置或表格 |
| `feishu_outcome_unknown` | 这条消息入箱超过 1 小时还没投成，不再重发 | 人去飞书表格里核对有没有这一行，没有就重新提一次 |
| `feishu_unknown_table`、`feishu_invalid_input` | 消息入箱以后设置改了：那张表删了、不再可写，或列对不上了 | 设置改回去也不会重发；按现在的设置重新提一次 |
| `feishu_wrong_tenant` | 消息入发件箱时的租户和现在设置里的 `tenantId` 对不上；发件箱里还有旧消息时改了 `tenantId` 就会出现 | 核对设置里的 `tenantId` 最近有没有改过；没改过再当成程序问题报出来 |
| `feishu_unknown_operation` | 消息不是连接器认识的操作；正常用不会出现 | 当成程序问题报出来 |

飞书审批同步（操作名 `approval_sync.open`、`notify`、`result`、`expire`）用同一套原因词。`{ "skipped": true }` 的应答是单子投之前已经决定了，正常。`feishu_invalid_input` 在这里是载荷或 `approvalCode` 不对，当成程序或配置问题报出来。同步失败不影响在审批页批。

## 装演示数据

把 `demo-data/factory/` 的 9 张表装进飞书多维表格，给晨报、保养工单两个技能读。spec：`docs/features/factory-demo-feishu-load/spec.md`。

### 飞书里先做三件事
1. **新建表格。** 在飞书里新建一个空的多维表格（如「Mortise 演示封测厂」），时区用东八区、没有夏令时的（上海、新加坡都行）。不要开「高级权限」：开了而应用不是「可管理」时，查询会成功但返回空，脚本会当成空表再装一遍。
2. **把应用加成文档应用。** 表格里「… > 更多 > 添加文档应用」，搜「Mortise」，权限选「可编辑」（实测够建表、写行、删行）。
3. **给应用加三项权限。** 开发者后台的权限管理里，在「接飞书多维表格」第 1 步那两项之外再开 `base:table:create`（建数据表）、`base:table:read`（列出数据表）、`base:record:delete`（删除记录）。2026-12-06 在 owner 的企业里实测是免审，勾上就生效，不用另发版。

表格的编号就是地址栏里的那一串；表格在知识库里时，填 `/wiki/` 后面的节点编号。编号不写进仓库。

### 命令
密钥只放进进程的环境变量（取法见 AGENTS.md「开发」），`FEISHU_APP_ID` 是应用的 App ID。每条命令都要显式给 `--app-token`，没有默认值。

```bash
pnpm demo-data:feishu load --app-token <编号> --dry-run   # 先看：打算建哪些表、加删多少行，不写
pnpm demo-data:feishu load --app-token <编号>             # 装；能重跑，已经一致时一行不写
pnpm demo-data:feishu verify --app-token <编号>           # 用连接器的读法读回来和 CSV 逐格比
pnpm demo-data:feishu config --app-token <编号> --template skill-packs/manufacturing/examples/systems.json --out .sdd/local/systems.factory-demo.json
```

- `config` 把样例里的应用编号、表格编号、9 个数据表编号换成真的，写到 `--out`；`--out` 放 `.sdd/local/`（不进 git），已存在时拒绝覆盖。写完用 `node --import tsx packages/server/src/cli/systems-check.ts <文件>` 检查。
- 相对路径按仓库根解析（pnpm 在仓库根跑脚本）。
- 标准输出是一个 JSON 对象（每张表的编号、行数、加删条数、`result`），标准错误是进度。退出码：0 成功；2 用法错误或 CSV 不对；10 缺环境变量；11 表格里同名表的列对不上（一行没写，手改表或换表格）；12 飞书不认凭据或没权限（查上面第 2、3 步）；13 飞书的其它失败（重跑即可）；14 核对不一致（输出里写了哪张表、什么原因）；15 一次运行的请求超过 200 个。
- `load`、`verify` 报 `other_rows` 或 `blank_rows`：表里有不是脚本写的行（出处不以 `synthetic/`、`mortise/` 开头），脚本不删它，在飞书里手删。

### 清理和回退
- `pnpm demo-data:feishu clean --app-token <编号>`：删演示行和空行，表和列留着，编号不变，本机配置不用重生成。先加 `--dry-run` 看要删多少。
- `clean --rows skill`：只删保养工单技能真跑时写的行（出处以 `mortise/` 开头）。
- 整个不要了：在飞书里删掉整个表格；三项权限在开发者后台去掉。脚本没有删表的权限，探针留下的 `zz_probe` 和表格自带的「Table」要手删。

## 改名后重建库

数据库模式、角色、令牌头、Cookie、导出格式的名字换成了 `mortise` 一族，旧名和新名的对照见 [drop-biz-prefix](../features/drop-biz-prefix/spec.md)「接口」第 1 节。新代码读不了旧库，旧库要删了重建，库里的审批单和审计记录跟着没了（演示数据能重新生成）。新的 `db:migrate` 碰到旧库或旧角色会报 `Pre-rename database or roles found` 停下，什么都不建。

升级：
1. 最省事：删掉整个 Postgres 卷重建。
2. 不删卷：以超级用户在每个用过旧角色的库里对四个旧角色跑 `DROP OWNED BY`，删掉旧库，再 `DROP ROLE` 这四个角色；旧角色名见上面那份 spec「迁移和回退」。
3. 用新代码跑建角色脚本（`packages/core/sql/bootstrap-roles.sql`）和 `db:migrate`；演示环境重跑演示的 setup；Casdoor 按新模板重建。
4. 改名前发出的调用者令牌、浏览器登录不再认，要重新签、重新登录；改名前导出的审计文件，把第一行的格式名换成 `mortise-audit/1` 再校验。

回退：回退代码，用同样的办法清掉 `mortise` 模式和 `mortise_*` 四个角色，再按旧代码重建。

## 修订
- 2026-12-05 · 建立，只写了接飞书的配置 · 第一个要配外部系统的连接器 · feishu-connector
- 2026-12-06 · 加「接飞书审批」 · feishu-approval
- 2026-12-06 · 加「装演示数据」一节 · 演示数据装进飞书的脚本 · factory-demo-feishu-load
- 2026-12-06 · 加「审批从哪儿批」 · 去掉决定审批的接口，令牌登录的审批页只读 · approval-decision-channel
- 2026-12-12 · 加「改名后重建库」，角色名换成新名 · 对外名字换成 mortise 一族 · drop-biz-prefix
