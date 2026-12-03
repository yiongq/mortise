import { expect, test } from "vitest";
import { canonicalJson } from "../../packages/core/src/canonical-json.js";

test("01 验收 25: canonicalJson 遇到不是 JSON 基本类型的值就抛错", () => {
  class Example {
    value = 1;
  }
  const cycle: Record<string, unknown> = {};
  cycle.self = cycle;
  for (const value of [
    new Date(),
    1n,
    undefined,
    () => 1,
    Symbol("x"),
    NaN,
    Infinity,
    -Infinity,
    new Map(),
    new Set(),
    new Example(),
    { absent: undefined },
    [undefined],
    Array(1),
    { [Symbol("key")]: 1 },
    cycle,
    {
      get value() {
        return 1;
      },
    },
  ]) {
    expect(() => canonicalJson(value)).toThrow(TypeError);
    expect(() => canonicalJson({ nested: value })).toThrow(TypeError);
  }
});

test("01 验收 25: canonicalJson 递归排序并保留 JSON 值", () => {
  expect(canonicalJson({ z: [null, false, 1.5, "中\n文"], a: { y: 2, x: true } })).toBe(
    '{"a":{"x":true,"y":2},"z":[null,false,1.5,"中\\n文"]}',
  );
  const shared = { a: 1 };
  expect(canonicalJson([shared, shared])).toBe('[{"a":1},{"a":1}]');
  expect(canonicalJson(Object.assign(Object.create(null), { b: 1, a: 2 }))).toBe('{"a":2,"b":1}');
});

test("01 验收 25: canonicalJson 拒绝自有 __proto__ 键", () => {
  expect(() => canonicalJson(JSON.parse('{"__proto__":{"tampered":true}}'))).toThrow(TypeError);
});

test("01 验收 25: 键按字符顺序排序并正确转义", () => {
  const value = { 中: 7, ä: 6, z: 5, a: 4, Z: 3, 'a"': 1, "a\\": 2, "a\n": 0 };
  expect(canonicalJson(value)).toBe(
    '{"Z":3,"a":4,"a\\n":0,"a\\\"":1,"a\\\\":2,"z":5,"ä":6,"中":7}',
  );
  expect(canonicalJson({ 'a":1,"b': 2 })).not.toBe(canonicalJson({ a: 1, b: 2 }));
  expect(() => canonicalJson(Object.assign([1], { extra: 2 }))).toThrow(TypeError);
});
