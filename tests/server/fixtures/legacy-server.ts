import { createHash } from "node:crypto";
import type {
  ApprovalDesk,
  Connector,
  Governance,
  ToolSpec,
} from "../../../packages/core/src/index.js";
import { z } from "zod";
import { createHttpServer } from "../../../packages/server/src/http.js";
import type { LoadedRequestConfig } from "../../../packages/server/src/config.js";

const credential = "synthetic-python-client-credential";
const hosts: string[] = [];
const tool: ToolSpec = {
  name: "sample_read",
  description: "Synthetic protocol check",
  input: z.strictObject({ value: z.string() }),
  output: z.unknown(),
  effect: "read",
};
const connector: Connector = {
  system: "synthetic",
  tools: () => [tool],
  execute: async () => ({ data: {} }),
};
const config: LoadedRequestConfig = {
  integrations: [
    {
      id: "python-test",
      credentialSha256: createHash("sha256").update(credential).digest("hex"),
      tenantIds: ["synthetic-tenant"],
      tools: [tool.name],
      issuers: [],
      serviceAccount: { tenantId: "synthetic-tenant", userId: "synthetic-user", role: "reader" },
    },
  ],
  issuers: [],
  allowedHosts: hosts,
  allowedOrigins: [],
  approvalBaseUrl: "http://localhost/approvals",
};
const governance: Governance = {
  allowedTools: () => [tool],
  invoke: async (_connector, principal, call) => ({
    kind: "ok",
    data: { value: call.args.value, via: principal.via, userId: principal.userId },
    maskedFields: [],
  }),
};
const approvals: ApprovalDesk = {
  getApproval: async () => null,
  listPending: async () => [],
  decide: async () => ({ kind: "refusal", reason: "not_found" }),
};
const server = createHttpServer({ config, connectors: [connector], governance, approvals });
server.listen(0, "127.0.0.1", () => {
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected TCP address");
  hosts.push(`127.0.0.1:${address.port}`);
  process.stdout.write(JSON.stringify({ port: address.port }) + "\n");
});
process.once("SIGTERM", () => server.close());
