import { expect, test } from "vitest";
import { lexSql } from "../../packages/core/src/sql-lexer.js";

test("01 验收 18: SQL 词法处理引号、嵌套注释和事务词", () => {
  const sql = String.raw`-- comment ;
    select '-- $$ ;', 'it''s', 'trailing\';
    /* outer /* inner ; */ done */ COMMIT;
    select E'escaped\'quote', e'backslash\\', "a""b";
    do $$ begin perform 1; end $$;
    do $tag$ begin perform '--'; end $tag$;
    select "set_config", "SET_CONFIG";
  `;
  expect(lexSql(sql).map((statement) => statement.words)).toEqual([
    ["select"],
    ["commit"],
    ["select", 'a"b'],
    ["do"],
    ["do"],
    ["select", "set_config", "set_config"],
  ]);
  expect(lexSql("-- only comment\n /* nested /* fine */ */;")).toEqual([]);
  expect(lexSql("select foo$tag$, $1;").map((s) => s.words)).toEqual([["select", "foo$tag$"]]);
});

test.each([
  "select 'x",
  'select "x',
  "select E'x\\",
  "do $$x",
  "do $tag$x",
  "/* x",
  "/* x /* y */",
])("01 验收 18: 未闭合 SQL 拒绝：%s", (sql) => expect(() => lexSql(sql)).toThrow(/Unclosed SQL/));

test("01 验收 18: CR 和 CRLF 也结束行注释，不能隐藏 COMMIT", () => {
  for (const newline of ["\r", "\r\n", "\n"])
    expect(lexSql(`-- comment${newline}COMMIT;`).map((s) => s.words)).toEqual([["commit"]]);
});

test("01 验收 18: E 字符串续行保持转义模式，不能隐藏 COMMIT", () => {
  for (const separator of ["\n", "\r", " -- comment\n", "\n-- comment\n"])
    expect(
      lexSql(String.raw`SELECT E'a'${separator}'\''; COMMIT; -- '`).map((s) => s.words),
    ).toEqual([["select"], ["commit"]]);
});
