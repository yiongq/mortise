// 挑刺评审用：同一条发件箱消息，内联投递和后台投递拿到的 payload 键序不同。
// 跑法（仓库根目录，先 pnpm install）：node docs/features/feishu-connector/research/jsonb-key-order.mjs
// 用仓库已有的开发依赖 PGlite（真 PostgreSQL 编译成 wasm），不连网。
import { createRequire } from "node:module";

const require = createRequire(new URL("../../../../packages/core/package.json", import.meta.url));
const { PGlite } = await import(require.resolve("@electric-sql/pglite"));

const payload = { table: "work_orders", fields: { asset_id: "BG-01", summary: "更换劈刀", due: "2026-12-05T00:00:00.000Z" } };
// governance.ts 入发件箱：payloadJson = canonicalJson(m.payload)（键排序），内联投递用 JSON.parse(payloadJson)
const sortKeys = (v) =>
  v && typeof v === "object" && !Array.isArray(v)
    ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortKeys(v[k])]))
    : v;
const payloadJson = JSON.stringify(sortKeys(payload));
const inline = JSON.parse(payloadJson);

// outbox.ts 认领：o.payload 从 biz.outbox.payload（jsonb）读回
const db = new PGlite();
const { rows } = await db.query("SELECT $1::jsonb AS p", [payloadJson]);
const worker = rows[0].p;
await db.close();

console.log("内联投递 payload.fields 键序:", Object.keys(inline.fields).join(", "));
console.log("后台投递 payload.fields 键序:", Object.keys(worker.fields).join(", "));
console.log("两次 JSON.stringify(payload.fields) 相同:", JSON.stringify(inline.fields) === JSON.stringify(worker.fields));
