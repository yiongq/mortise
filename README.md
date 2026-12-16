<div align="center">

<h1><img src="docs/assets/banner.svg" alt="Mortise" width="100%"></h1>

**The governance layer between AI skills and enterprise systems.**

[![CI](https://github.com/yiongq/mortise/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/yiongq/mortise/actions/workflows/ci.yml)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)
![Node](https://img.shields.io/badge/node-%E2%89%A5%2022.15-339933.svg)
![Status](https://img.shields.io/badge/status-pre--release-orange.svg)

**English** · [简体中文](README.zh-CN.md)

</div>

When an AI skill reads from or writes to an enterprise system, the call goes through Mortise. Every call is checked against the caller's own permissions, writes wait for a human to approve them, the same request never runs twice, and every step lands in a signed audit chain.

The name comes from the mortise-and-tenon joint (榫卯). Skill packs for each industry are the tenons; this is the mortise they all fit into.

> [!NOTE]
> Mortise is pre-release. There are no published versions yet and interfaces may still change.

## Run a local demo

To submit, approve and retry a write yourself, install the dependencies and go straight to the [interactive demo](#approve-a-write-yourself) (`pnpm demo:web`). The `pnpm demo` command below runs automatically.

Watch an MCP client submit a write, retry it after approval, then read the result. The demo uses synthetic data, a scripted approver and a local timestamp service. You don't need an AI client, a Feishu account or API keys.

Use Node.js 22.15+, pnpm 10.30.2, OpenSSL 3, `tar` and a running local Docker engine with `docker compose`. Keep `127.0.0.1:18080` free. The first run needs network access to download dependencies and images.

```sh
git clone https://github.com/yiongq/mortise.git
cd mortise
pnpm install --frozen-lockfile
pnpm demo
```

Look for `pending -> approved -> ok`, then `replayed`. The retry returns the saved result. The read omits the secret field. Mortise exports the signed audit trail and verifies it offline, then tests shutdown and restart.

Let the demo finish. A successful run ends with the two lines below and leaves no service running. Docker may retain the image and build cache. Interrupting the script can leave containers, volumes or temporary files behind.

```text
Synthetic image, MCP, audit and shutdown checks passed.
Synthetic demo containers, volumes and local files removed.
```

If setup fails, check `openssl version` or set `OPENSSL_BIN` to your OpenSSL 3 executable. For build failures, check `docker info` and `docker compose version`. For the full deployment with Feishu, see the [operations guide (Chinese)](docs/ops/runbook.md).

### Inspect a retried write

This offline report is read-only. Use the [interactive demo](#approve-a-write-yourself) to trigger the retry yourself.

Run `pnpm demo:report` and open the HTML file printed after `Report:` in your browser. The Chinese report compares the approved write (`ok`) with the same request sent again (`replayed`). It shows the actual database row count and how far signature verification reached. The retry reuses the first result, leaving one row.

This runs a separate automated demo with fresh synthetic data. It shares a port with `pnpm demo:web`, so stop any interactive run first as described below. The report stays in `reports/` after cleanup. You can read it offline and delete the file when finished.

## Approve a write yourself

After installing dependencies as above, run `pnpm demo:web` from the repository root. You can skip `pnpm demo`. Run only one demo at a time. The interactive demo also needs `127.0.0.1:18081` for local Casdoor sign-in. The approval page is in Chinese.

1. Once startup finishes, open [Approvals](http://127.0.0.1:18080/approvals) and choose **用公司账号登录 · demo-org**. Sign in as `mgr-a`. Open the `reviewer-password` file named in the terminal in a local text editor to get the temporary password. Use a trusted machine and keep the directory private.
2. Under **交互演示台**, click **发起申请** to create `WO-1003`. Review it and click **批准**. Once **已写入** shows one row, click **重试同一请求**. Check for `replayed`, the same single row and a fourth event **重试复用结果**. Choosing **拒绝** leaves zero rows and just the request and denial events. Each run allows one exercise and one retry. Clean up and restart to try the other decision.
3. Under **本轮演示**, open `WO-1001` and approve it (**批准**). The original requester automatically resubmits the write. Look for **已写入**, compare the stored ID and text with the request, and check the three audit entries for the request, approval and write.
4. Return to the list and deny (**拒绝**) `WO-1002`. No row is written and its audit history ends at denial. Either decision works on either sample. Both links remain after the queue empties. Refreshing (**刷新**) only reads the result. The page shows a per-request summary. Run the automated demo for offline signature verification.

The decision form lasts at most five minutes. If you leave it open, refresh the details before deciding. If the form may have expired, choose **重新打开审批单** and check the latest status first. The request itself has a separate expiry.

Closing the browser leaves the services running. Copy the printed `node packages/server/demo/oauth-demo.mjs down <demo-directory>` command to remove this run's containers, volumes, networks and temporary files. Starting again creates fresh requests and a new password. If cleanup fails after interruption, retry the same command.

## What it guarantees

| | Guarantee | How |
|---|---|---|
| 🔐 | **The caller's own permissions** | Each request carries the identity of the person behind it. Roles, a tool allowlist, row filters and field masking decide what that person may see and do. |
| ✋ | **Writes wait for approval** | A write that needs sign-off returns an approval link instead of running. It runs only after someone with approval rights approves it, in the approval web page or in Feishu (Lark) Approval. |
| ♻️ | **The same request runs once** | Requests carry an idempotency key. A replay returns the stored result; a different request reusing the key is rejected as a conflict. |
| 🧾 | **Everything is on the record** | Each tenant has a hash-chained audit log signed with Ed25519, periodically anchored to an RFC 3161 timestamp authority, and verifiable offline. |

## Architecture

<p align="center">
  <img src="docs/assets/architecture.svg" alt="Mortise architecture: AI clients call the server entry, the governance core checks roles, idempotency, ownership and approval, then writes business rows, outbox and a signed audit record in one transaction; connectors reach enterprise systems and a timestamp authority" width="100%">
</p>

Dependencies point one way: `connectors` may depend only on `core`, `server` may depend on `core` and `connectors`, and `core` depends on neither. `pnpm lint:deps` enforces this.

## Life of a write

```mermaid
sequenceDiagram
    autonumber
    actor Approver
    participant Skill as AI skill
    participant Server as server
    participant Core as core
    participant DB as PostgreSQL
    participant System as Enterprise system

    Skill->>Server: tool call + idempotency key
    Server->>Server: verify identity → tenant and role
    Server->>Core: caller + tool call
    Core->>DB: seen this key before?
    alt same request already ran
        DB-->>Skill: stored result, nothing runs again
    else new request
        Core->>Core: role → allowlist → ownership check
        Core-->>Skill: approval required + link
        Approver->>Server: approve in the web page or in Feishu
        Skill->>Server: same call, same key
        rect rgba(124, 58, 237, 0.08)
            Note over Core,DB: one transaction
            Core->>DB: claim key · consume approval · business write
            Core->>DB: outbox message · signed audit record
        end
        Core->>System: deliver right after commit
        Note over DB,System: on failure the worker retries with backoff
        Core-->>Skill: result
    end
```

Reads take a shorter path: identity, role and allowlist, then the connector runs in a read-only tenant transaction, the result is row-filtered and field-masked, and an audit record is written. If the audit write fails, no data is returned.

## What's in the box

| Path | Contents |
|---|---|
| `packages/core` | Permissions and row filters, approvals, idempotency, the signed audit chain, outbox and delivery, timestamp anchoring, database migrations |
| `packages/server` | HTTP and MCP endpoints, identity and tokens, OAuth sign-in (Casdoor), the approval web page, the background worker, command-line tools |
| `packages/connectors` | Feishu Bitable connector, Feishu Approval client, RFC 3161 timestamp client and a synthetic demo connector |
| `skill-packs/manufacturing` | Manufacturing skill pack: the morning brief and breakdown diagnosis |
| `tests` | Unit tests, real-database tests, browser tests and repository-level guards for the three packages and the skill pack |

### Interfaces

| Interface | Where |
|---|---|
| Tool calls over REST | `POST /api/v1/tools/{tool}` |
| Tool calls over MCP | `/mcp` |
| OpenAPI documents | `/api/openapi-3.1.json`, `/api/openapi-3.0.json` |
| Approval status (read-only) | `GET /api/v1/approvals/{id}` |
| Approval web page (approve or deny only after a company login) | `/approvals`, `/login` |
| Feishu Approval callback (only when Feishu Approval is configured) | `POST /feishu/approval/callback` |
| OAuth metadata for MCP clients (only when OAuth is configured) | `/.well-known/oauth-protected-resource` |
| Health checks | `/health/live`, `/health/ready` |

MCP and OpenAPI are both first-class, so AI clients and orchestration platforms can connect without Mortise being tied to any one of them.

### Verifying the audit trail

```mermaid
flowchart LR
    chain[("Per-tenant<br/>audit chain")] -->|"audit-export"| file["JSONL export"]
    chain -->|"hourly, or every 1000 records"| anchor["Chain head digest"]
    anchor --> authority["RFC 3161<br/>timestamp authority"]
    authority -->|"receipt"| chain
    file --> verify{"Offline<br/>verification"}
    verify -->|"Node"| a["Hash chain<br/>and signatures"]
    verify -->|"OpenSSL 3"| b["Timestamp<br/>receipts"]
```

An exported audit file can be checked without access to the running system: Node verifies the hash chain and the Ed25519 signatures, and OpenSSL 3 verifies the timestamp receipts.

## Not there yet

- More industry skills. The manufacturing pack, adapted from Anthropic's open-source Claude for Manufacturing for Chinese factories, has two skills so far: the morning brief (read-only) and breakdown diagnosis, which drafts a maintenance work order and writes it to Feishu only after approval.
- Connectors beyond Feishu (Lark). The Feishu Bitable connector can query and add records; there is no update or delete, and no other business system is connected yet.

## Development

Requires Node 22.15 or later and pnpm 10.30.2.

```sh
pnpm install
pnpm exec lefthook install   # install the commit hooks, once per clone
pnpm check                   # format, lint, type check, unit tests
pnpm test:pg                 # real-database tests; start a local PostgreSQL first with scripts/pg-test-up.sh
```

Built with TypeScript, PostgreSQL, Hono, the MCP server SDK, zod and OpenTelemetry. Versions and the reasons behind each choice are in the [architecture overview](docs/architecture/overview.md).

## Documentation

The project is developed spec-first, and the design documents are written in Chinese.

| Document | What it covers |
|---|---|
| [Architecture overview](docs/architecture/overview.md) | Modules and their boundaries, data flow, tech stack |
| [Master reference](docs/architecture/master-reference.md) | Goals, non-goals and the phase plan |
| [Spec index](docs/README.md) | Every spec and its status |
| [AGENTS.md](AGENTS.md) | Rules for AI coding agents working in this repository |

## Security

Please report vulnerabilities privately. See [SECURITY.md](SECURITY.md).

## License

Apache License 2.0. See [LICENSE](LICENSE).

Mortise grew out of two earlier projects by the same author, biz-agent-kit and mcp-foundry. Code carried over from them, and files adapted from Anthropic's Claude for Manufacturing, are listed file by file in [NOTICE](NOTICE).
