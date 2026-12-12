import type { PoolClient } from "pg";
import { lexSql } from "./sql-lexer.js";
import type { Tx } from "./types.js";

export class TxStatementError extends Error {
  constructor() {
    super("事务语句不允许");
    this.name = "TxStatementError";
  }
}

/** The lexer discards empty statements; check the discarded prefix/tail too. */
function permitted(text: string): boolean {
  try {
    const statements = lexSql(text);
    if (statements.length !== 1) return false;
    const statement = statements[0]!;
    if (!/^(select|insert|update|delete|with)$/.test(statement.words[0] ?? "")) return false;
    if (statement.words.includes("set_config")) return false;
    const start = text.indexOf(statement.text);
    if (start !== 0) return false;
    const tail = text.slice(statement.text.length);
    if (tail) {
      // One trailing terminator is legal. Any subsequent real delimiter resets text.
      const rest = tail.slice(1) + "\nselect 1";
      if (tail[0] !== ";" || lexSql(rest)[0]?.text !== rest) return false;
    }
    return true;
  } catch {
    return false;
  }
}

export function createTx(
  client: Pick<PoolClient, "query">,
  o: {
    tenantId: string;
    readOnly: boolean;
    enqueue?: (m: {
      system: string;
      operation: string;
      payload: unknown;
    }) => Promise<{ outboxId: string }>;
  },
): { tx: Tx; close(): void; violations(): number } {
  let closed = false;
  let rejected = 0;
  function deny(): never {
    rejected++;
    throw new TxStatementError();
  }
  const tx: Tx = Object.freeze({
    tenantId: o.tenantId,
    readOnly: o.readOnly,
    async query<R = Record<string, unknown>>(text: string, params: readonly unknown[]) {
      if (closed || !permitted(text)) deny();
      const statement = { text, values: [...params], queryMode: "extended" as const };
      const result = await client.query(statement);
      return { rows: result.rows as R[], rowCount: result.rowCount ?? 0 };
    },
    async enqueue(m: { system: string; operation: string; payload: unknown }) {
      if (closed || o.readOnly || !o.enqueue) deny();
      return o.enqueue(m);
    },
  });
  return {
    tx,
    close: () => {
      closed = true;
    },
    violations: () => rejected,
  };
}

export async function verifyConnection(
  client: Pick<PoolClient, "query">,
  tenantId: string,
  role = "mortise_app",
): Promise<void> {
  const {
    rows: [current],
  } = await client.query(
    "SELECT current_setting('app.tenant_id', true) AS tenant, current_user AS role",
  );
  if (current?.tenant !== tenantId || current?.role !== role) throw new TxStatementError();
}
