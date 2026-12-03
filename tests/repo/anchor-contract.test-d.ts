import { expectTypeOf, test } from "vitest";
import type { createRfc3161Authority } from "../../packages/connectors/src/tsa.js";
import type { createAnchorer, TimestampAuthority } from "../../packages/core/src/index.js";

test("01 验收 15: RFC 3161 客户端返回核心公开的 TimestampAuthority 并可用于锚定", () => {
  expectTypeOf<ReturnType<typeof createRfc3161Authority>>().toEqualTypeOf<TimestampAuthority>();
  expectTypeOf<ReturnType<typeof createRfc3161Authority>>().toExtend<
    Parameters<typeof createAnchorer>[0]["authorities"][number]
  >();
});
