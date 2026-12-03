export interface SqlStatement {
  text: string;
  /** Keywords and identifiers, including unescaped quoted identifiers, in lowercase. */
  words: string[];
}

/** Split SQL without interpreting literals or comments as executable words.
 * Ordinary strings require standard_conforming_strings=on.
 */
export function lexSql(sql: string): SqlStatement[] {
  const statements: SqlStatement[] = [];
  let words: string[] = [];
  let start = 0;
  let i = 0;
  let hasContent = false;
  const finish = (end: number) => {
    if (hasContent) statements.push({ text: sql.slice(start, end), words });
    words = [];
    hasContent = false;
    start = end + 1;
  };
  // PostgreSQL joins single-quoted strings separated by a newline (including
  // line comments), preserving the initial E-string escape mode.
  const continuation = (offset: number): number | undefined => {
    let next = offset;
    let newline = false;
    while (next < sql.length) {
      if (/[ \t\n\r\f\v]/.test(sql[next])) {
        newline ||= sql[next] === "\n" || sql[next] === "\r";
        next++;
      } else if (sql.startsWith("--", next)) {
        next += 2;
        while (next < sql.length && sql[next] !== "\n" && sql[next] !== "\r") next++;
      } else break;
    }
    return newline && sql[next] === "'" ? next + 1 : undefined;
  };
  const quoted = (quote: string, escape: boolean): string => {
    const opening = i++;
    let value = "";
    while (i < sql.length) {
      const ch = sql[i++];
      if (escape && ch === "\\") {
        if (i >= sql.length) break;
        value += sql[i++];
      } else if (ch === quote) {
        if (sql[i] === quote) {
          value += quote;
          i++;
        } else {
          const next = quote === "'" ? continuation(i) : undefined;
          if (next === undefined) return value;
          i = next;
        }
      } else value += ch;
    }
    throw new Error(`Unclosed SQL quote at offset ${opening}`);
  };
  while (i < sql.length) {
    const ch = sql[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (sql.startsWith("--", i)) {
      i += 2;
      while (i < sql.length && sql[i] !== "\n" && sql[i] !== "\r") i++;
      continue;
    }
    if (sql.startsWith("/*", i)) {
      const opening = i;
      let depth = 1;
      i += 2;
      while (i < sql.length && depth) {
        if (sql.startsWith("/*", i)) {
          depth++;
          i += 2;
        } else if (sql.startsWith("*/", i)) {
          depth--;
          i += 2;
        } else i++;
      }
      if (depth) throw new Error(`Unclosed SQL comment at offset ${opening}`);
      continue;
    }
    if (ch === ";") {
      finish(i);
      i++;
      continue;
    }
    hasContent = true;
    if ((ch === "E" || ch === "e") && sql[i + 1] === "'") {
      i++;
      quoted("'", true);
    } else if (ch === "'") quoted("'", false);
    else if (ch === '"') words.push(quoted('"', false).toLowerCase());
    else if (
      ch === "$" &&
      /^\$(?:[a-zA-Z_\u0080-\uffff][\w\u0080-\uffff]*)?\$/.test(sql.slice(i))
    ) {
      const tag = sql.slice(i).match(/^\$(?:[a-zA-Z_\u0080-\uffff][\w\u0080-\uffff]*)?\$/)![0];
      const end = sql.indexOf(tag, i + tag.length);
      if (end < 0) throw new Error(`Unclosed SQL dollar quote at offset ${i}`);
      i = end + tag.length;
    } else if (/[a-zA-Z_\u0080-\uffff]/.test(ch)) {
      const word = sql.slice(i).match(/^[a-zA-Z_\u0080-\uffff][\w$\u0080-\uffff]*/)![0];
      words.push(word.toLowerCase());
      i += word.length;
    } else i++;
  }
  finish(sql.length);
  return statements;
}
