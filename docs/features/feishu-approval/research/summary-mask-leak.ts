// Written against the spec BEFORE commit 3947942 (current spec masks recursively); kept as the counter-example.
// Spec review 2026-12-06: the spec's summary masks top-level keys only, then JSON-encodes
// non-string values; core's maskFields masks by key name recursively.
// Run: node_modules/.bin/tsx docs/features/feishu-approval/research/summary-mask-leak.ts
import { maskFields } from "../../../../packages/core/src/guard.js";

const mask = ["phone"]; // union of the system's role masks
const args = { customer: { name: "Li", phone: "13800000000" }, note: "x" };

// 「接口」第 4 节: top-level keys, sorted; masked keys -> 已隐藏; non-strings -> JSON; 100 chars.
const summary = Object.keys(args)
  .sort()
  .slice(0, 5)
  .map((k) => {
    const v = (args as Record<string, unknown>)[k];
    const text = mask.includes(k) ? "已隐藏" : typeof v === "string" ? v : JSON.stringify(v);
    return [k, text.length > 100 ? text.slice(0, 100) + "…" : text];
  });
console.log("spec summary :", JSON.stringify(summary));
console.log("core masked  :", JSON.stringify(maskFields(args, mask)));
console.log("leaks masked value into Feishu:", JSON.stringify(summary).includes("13800000000"));
