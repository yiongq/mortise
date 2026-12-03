import { createServer } from "node:http";
import { readFileSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { createTestTsa } from "../../core/test/tsa.ts";

const tsa = createTestTsa();
const certificate = readFileSync(tsa.caFile);
writeFileSync(
  join(process.env.TSA_CA_DIR, `root-${randomBytes(8).toString("hex")}.pem`),
  certificate,
  { mode: 0o600, flag: "wx" },
);
const server = createServer(async (request, response) => {
  if (request.method === "GET" && request.url === "/health") {
    response.writeHead(200).end("ok");
    return;
  }
  if (request.method !== "POST" || request.url !== "/timestamp") {
    response.writeHead(404).end();
    return;
  }
  const parts = [];
  let size = 0;
  for await (const part of request) {
    size += part.length;
    if (size > 64 * 1024) {
      response.writeHead(413).end();
      return;
    }
    parts.push(part);
  }
  try {
    const result = tsa.reply(Buffer.concat(parts));
    response.writeHead(200, { "content-type": "application/timestamp-reply" }).end(result.response);
  } catch {
    response.writeHead(400).end();
  }
});
server.listen(8080, "0.0.0.0", () => process.stdout.write("Synthetic TSA ready.\n"));
const stop = () => server.close(() => tsa.close());
process.once("SIGTERM", stop);
process.once("SIGINT", stop);
