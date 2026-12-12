import { expect, test, vi } from "vitest";
import { createTx, TxStatementError, verifyConnection } from "../../packages/core/src/tx.js";
import { rejectedSql } from "./governance-fixture.js";

const client = () => ({ query: vi.fn().mockResolvedValue({ rows: [{ n: 1 }], rowCount: null }) });
test.each(rejectedSql)("01 验收 24: 拒绝 SQL %j 且不发往数据库", async (sql) => {
  const c = client();
  const h = createTx(c, { tenantId: "tenant", readOnly: false });
  await expect(h.tx.query(sql, [])).rejects.toBeInstanceOf(TxStatementError);
  expect(c.query).not.toHaveBeenCalled();
  expect(h.violations()).toBe(1);
});
test.each([
  "select 1",
  "(select 1)",
  "insert into t values (1)",
  "update t set n=1",
  "delete from t",
  "with t as (select 1) insert into u select * from t",
  "select 1;",
  "select 'commit set_config /*' /* commit set_config ; */; -- comment ;",
  "select $$commit;set_config$$",
  "select 1; /* comment ; /* ; */ */",
])("01 验收 24: 放行 %j 只发扩展协议", async (sql) => {
  const c = client();
  const h = createTx(c, { tenantId: "tenant", readOnly: false });
  expect(await h.tx.query(sql, [])).toEqual({ rows: [{ n: 1 }], rowCount: 0 });
  expect(c.query).toHaveBeenCalledExactlyOnceWith({ text: sql, values: [], queryMode: "extended" });
});
test("01 验收 24: enqueue 限制、违规计数和调用结束后的 Tx 失效", async () => {
  const c = client();
  const enqueue = vi.fn(async () => ({ outboxId: "outbox" }));
  const ro = createTx(c, { tenantId: "tenant", readOnly: true, enqueue });
  const rw = createTx(c, { tenantId: "tenant", readOnly: false });
  const message = { system: "test", operation: "write", payload: {} };
  await expect(ro.tx.enqueue(message)).rejects.toBeInstanceOf(TxStatementError);
  await expect(rw.tx.enqueue(message)).rejects.toBeInstanceOf(TxStatementError);
  expect(enqueue).not.toHaveBeenCalled();
  expect(rw.violations()).toBe(1);
  const active = createTx(c, { tenantId: "tenant", readOnly: false, enqueue });
  expect(await active.tx.enqueue(message)).toEqual({ outboxId: "outbox" });
  active.close();
  await expect(active.tx.query("select 1", [])).rejects.toBeInstanceOf(TxStatementError);
  await expect(active.tx.enqueue(message)).rejects.toBeInstanceOf(TxStatementError);
  expect(active.violations()).toBe(2);
  expect(c.query).not.toHaveBeenCalled();
});
test.each([
  { tenant: "other", role: "mortise_app" },
  { tenant: "tenant", role: "postgres" },
  undefined,
])("01 验收 26: 提交前身份不符 %j 就拒绝", async (current) => {
  const c = client();
  c.query.mockResolvedValue({ rows: current ? [current] : [] });
  await expect(verifyConnection(c, "tenant")).rejects.toBeInstanceOf(TxStatementError);
});
test("01 验收 26: 提交前身份相符才通过", async () => {
  const c = client();
  c.query.mockResolvedValue({ rows: [{ tenant: "tenant", role: "mortise_app" }] });
  await verifyConnection(c, "tenant");
  expect(c.query).toHaveBeenCalledExactlyOnceWith(
    "SELECT current_setting('app.tenant_id', true) AS tenant, current_user AS role",
  );
});
