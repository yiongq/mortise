import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { demoCompose } from "./compose-command.mjs";

const directory = resolve(process.argv[2] ?? "");
const platform = readFileSync(join(directory, "platform-credential"), "utf8").trim();
const requester = readFileSync(join(directory, "requester-token"), "utf8").trim();
const base = "http://127.0.0.1:18080";
const headers = (token) => ({
  authorization: `Bearer ${platform}`,
  "x-actor-token": token,
  accept: "application/json, text/event-stream",
  "content-type": "application/json",
});

async function call(token, name, args, id) {
  const response = await fetch(`${base}/mcp`, {
    method: "POST",
    headers: headers(token),
    body: JSON.stringify({
      jsonrpc: "2.0",
      id,
      method: "tools/call",
      params: { name, arguments: args },
    }),
  });
  const text = await response.text();
  if (response.status !== 200 || text.includes("synthetic-demo-secret"))
    throw new Error("synthetic call failed");
  const payload = response.headers.get("content-type")?.includes("text/event-stream")
    ? /^data: (.+)$/m.exec(text)?.[1]
    : text;
  if (!payload) throw new Error("synthetic response missing");
  const body = JSON.parse(payload);
  if (
    !body.result?.structuredContent ||
    body.result.content?.[0]?.text !== JSON.stringify(body.result.structuredContent)
  )
    throw new Error("synthetic result mismatch");
  return body.result.structuredContent;
}

function compose(...args) {
  const command = demoCompose(directory, args);
  const result = spawnSync("docker", command.args, {
    env: command.env,
    encoding: "utf8",
    timeout: 60_000,
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (result.status !== 0 || result.error) throw new Error("synthetic command failed");
  return result.stdout;
}

const id = `demo-${Date.now()}`;
const args = { id, value: "synthetic-order" };
const pending = await call(requester, "demo_write", args, 1);
if (pending.kind !== "pending") throw new Error("synthetic approval was not required");
// The REST decision endpoint is gone: an operator approves inside the serve container.
compose(
  "exec",
  "-T",
  "serve",
  "node",
  "--import",
  "tsx",
  "demo/approve-as-operator.mjs",
  pending.approvalId,
);
const executed = await call(requester, "demo_write", args, 2);
const replayed = await call(requester, "demo_write", args, 3);
const read = await call(requester, "demo_read", { id }, 4);
if (
  executed.kind !== "ok" ||
  replayed.kind !== "replayed" ||
  read.kind !== "ok" ||
  executed.data.id !== id ||
  read.data.id !== id ||
  "secret" in executed.data ||
  "secret" in read.data
)
  throw new Error("synthetic closed loop failed");
if (process.argv.includes("--report")) {
  if (
    executed.data.value !== args.value ||
    !isDeepStrictEqual(executed.data, replayed.data) ||
    !isDeepStrictEqual(executed.data, read.data)
  )
    throw new Error("synthetic replay mismatch");

  // 这轮独占一个新库，核实整张表只有这一行。只查合成记录的可见字段。
  const output = compose(
    "exec",
    "-T",
    "db",
    "psql",
    "-U",
    "postgres",
    "-d",
    "mortise_demo",
    "-XAtc",
    "SELECT count(*) OVER (), tenant_id, id, owner, value FROM demo.records LIMIT 1",
  );
  const [count, ...record] = output.replace(/\n$/, "").split("|");
  if (
    count !== "1" ||
    !isDeepStrictEqual(record, ["demo-tenant", id, executed.data.owner, args.value])
  )
    throw new Error("synthetic database mismatch");
  process.stdout.write(
    JSON.stringify({
      id: executed.data.id,
      first: executed.kind,
      retry: replayed.kind,
      rows: Number(count),
    }) + "\n",
  );
} else {
  process.stdout.write("Synthetic MCP approval and replay succeeded.\n");
}
