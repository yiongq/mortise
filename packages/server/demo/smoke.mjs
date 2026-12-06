import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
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

const id = `demo-${Date.now()}`;
const args = { id, value: "synthetic-order" };
const pending = await call(requester, "demo_write", args, 1);
if (pending.kind !== "pending") throw new Error("synthetic approval was not required");
// The REST decision endpoint is gone: an operator approves inside the serve container.
const approve = demoCompose(directory, [
  "exec",
  "-T",
  "serve",
  "node",
  "--import",
  "tsx",
  "demo/approve-as-operator.mjs",
  pending.approvalId,
]);
const decision = spawnSync("docker", approve.args, {
  env: approve.env,
  encoding: "utf8",
  timeout: 60_000,
  stdio: ["ignore", "pipe", "pipe"],
});
if (decision.status !== 0 || decision.error) throw new Error("synthetic approval failed");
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
process.stdout.write("Synthetic MCP approval and replay succeeded.\n");
