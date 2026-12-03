import { createDemoConnector } from "../../connectors/src/demo.js";
import type { SystemBinding } from "../../core/src/guard.js";
import { loadRbacConfig } from "../../core/src/rbac.js";

export function createRuntimeSystems(options: { demoEnabled: boolean }): SystemBinding[] {
  const systems: SystemBinding[] = [];
  if (options.demoEnabled)
    systems.push({
      connector: createDemoConnector(),
      rbac: loadRbacConfig({
        roles: {
          requester: {
            tools: ["demo_read", "demo_write"],
            rows: [{ field: "owner", equals: "$self.userId" }],
            mask: ["secret"],
            approval: ["demo_write"],
          },
          reviewer: { tools: [], approver: true },
          readOnly: {
            tools: ["demo_read"],
            rows: [{ field: "owner", equals: "$self.userId" }],
            mask: ["secret"],
          },
        },
      }),
    });
  return systems;
}
