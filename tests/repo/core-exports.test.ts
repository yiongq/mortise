import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";
import * as core from "../../packages/core/src/index.js";

test("00 验收 4: core 的 exports 指向 index，公开入口可从包名解析", () => {
  const require = createRequire(new URL("../../packages/connectors/package.json", import.meta.url));
  expect(require.resolve("@mortise/core")).toBe(
    fileURLToPath(new URL("../../packages/core/src/index.ts", import.meta.url)),
  );
  for (const name of [
    "createGovernance",
    "loadRbacConfig",
    "IdempotencyConflictError",
    "exportAudit",
    "verifyAuditExport",
    "createOutboxWorker",
    "createAnchorer",
  ] as const)
    expect(core[name]).toBeTypeOf("function");
});
