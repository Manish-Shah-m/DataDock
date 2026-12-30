/**
 * Lightweight SQL classifier used for server-side execution safeguards.
 * It is a defence layer, NOT the only one: read-only mode is additionally enforced by the database
 * itself through READ ONLY transactions.
 */

export type SqlClass = "read" | "dml" | "ddl" | "other";
export interface SqlAnalysis {
  statements: string[];
  klass: SqlClass;
  /** First keyword, upper-cased: SELECT, INSERT, DROP ... */
  operation: string;
  destructive: boolean;
  /** true if there's no WHERE on UPDATE/DELETE. */
  missingWhere: boolean;
  error?: string;
}

/** Replace comments and string literals with spaces/placeholders so keyword scans are not fooled. */
export function maskSql(sql: string): string {
  let out = "";
  let i = 0;
  const n = sql.length;
  while (i < n) {
    const c = sql[i];
    const c2 = sql[i + 1];
    if (c === "-" && c2 === "-") {
      while (i < n && sql[i] !== "\n") i++;
      out += " ";
    } else if (c === "#" ) {
      // MySQL line comment; harmless to treat as a comment for classification of MySQL, but '#' is an operator in PG.
      // We keep it conservative: treat as normal char.
      out += c;
      i++;
    } else if (c === "/" && c2 === "*") {
      i += 2;
      while (i < n && !(sql[i] === "*" && sql[i + 1] === "/")) i++;
      i += 2;
      out += " ";
    } else if (c === "'" || c === '"' || c === "`") {
      const q = c;
      i++;
      while (i < n) {
        if (sql[i] === "\\" && q === "'") {
          i += 2;
          continue;
        }
        if (sql[i] === q) {
          if (sql[i + 1] === q) {
            i += 2;
            continue;
          }
          break;
        }
        i++;
      }
      i++;
      out += q === "'" ? "''" : '"x"';
    } else if (c === "$" && /^\$[A-Za-z_]*\$/.test(sql.slice(i))) {
      const tag = /^\$[A-Za-z_]*\$/.exec(sql.slice(i))![0];
      const end = sql.indexOf(tag, i + tag.length);
      i = end === -1 ? n : end + tag.length;
      out += "''";
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

export function splitStatements(sql: string): string[] {
  const masked = maskSql(sql);
  const parts: string[] = [];
  let start = 0;
  // positions in masked map 1:1 only when masking preserves length; it does not, so split the original by scanning it again.
  // Simple approach: scan the original with the same literal/comment rules.
  let i = 0;
  const n = sql.length;
  void masked;
  while (i < n) {
    const c = sql[i];
    const c2 = sql[i + 1];
    if (c === "-" && c2 === "-") {
      while (i < n && sql[i] !== "\n") i++;
    } else if (c === "/" && c2 === "*") {
      i += 2;
      while (i < n && !(sql[i] === "*" && sql[i + 1] === "/")) i++;
      i += 2;
    } else if (c === "'" || c === '"' || c === "`") {
      i++;
      while (i < n) {
        if (sql[i] === "\\" && c === "'") {
          i += 2;
          continue;
        }
        if (sql[i] === c) {
          if (sql[i + 1] === c) {
            i += 2;
            continue;
          }
          break;
        }
        i++;
      }
      i++;
    } else if (c === "$" && /^\$[A-Za-z_]*\$/.test(sql.slice(i))) {
      const tag = /^\$[A-Za-z_]*\$/.exec(sql.slice(i))![0];
      const end = sql.indexOf(tag, i + tag.length);
      i = end === -1 ? n : end + tag.length;
    } else if (c === ";") {
      parts.push(sql.slice(start, i));
      start = i + 1;
      i++;
    } else i++;
  }
  parts.push(sql.slice(start));
  return parts.map((p) => p.trim()).filter((p) => p.length > 0 && maskSql(p).trim().length > 0);
}

const READ_FIRST = new Set(["SELECT", "SHOW", "DESCRIBE", "DESC", "EXPLAIN", "VALUES", "TABLE", "WITH"]);
const DML_FIRST = new Set(["INSERT", "UPDATE", "DELETE", "MERGE", "REPLACE", "COPY", "UPSERT"]);
const OTHER_FIRST = new Set(["CALL", "DO", "SET", "BEGIN", "START", "COMMIT", "ROLLBACK", "LOCK", "ANALYZE", "USE", "PREPARE", "EXECUTE", "DEALLOCATE", "LISTEN", "NOTIFY", "UNLISTEN", "DISCARD", "RESET", "SAVEPOINT", "RELEASE", "LOAD", "HANDLER", "FLUSH", "KILL", "OPTIMIZE", "CHECK", "REPAIR", "IMPORT", "SECURITY"]);
const DDL_FIRST = new Set(["CREATE", "ALTER", "DROP", "TRUNCATE", "RENAME", "COMMENT", "GRANT", "REVOKE", "REINDEX", "VACUUM", "CLUSTER", "REFRESH"]);

export function analyzeSql(sql: string): SqlAnalysis {
  const statements = splitStatements(sql);
  if (statements.length === 0) return { statements, klass: "read", operation: "", destructive: false, missingWhere: false, error: "The statement is empty." };
  if (statements.length > 1)
    return {
      statements,
      klass: "other",
      operation: "MULTI",
      destructive: true,
      missingWhere: false,
      error: "Run one statement at a time. Remove the extra statements separated by ';'.",
    };
  const masked = maskSql(statements[0]).replace(/\s+/g, " ").trim();
  const upper = masked.toUpperCase();
  let first = /^[(\s]*([A-Z]+)/.exec(upper)?.[1] ?? "";
  let klass: SqlClass = "other";
  if (READ_FIRST.has(first)) {
    klass = "read";
    if (first === "WITH") {
      // CTEs may hide data-modifying statements.
      if (/\b(INSERT\s+INTO|UPDATE\s+\w|DELETE\s+FROM|MERGE\s+INTO)\b/.test(upper)) klass = "dml";
    }
    if (first === "EXPLAIN" && /\bANALYZE\b/.test(upper.slice(0, 60))) {
      const inner = upper.replace(/^EXPLAIN\s*(\([^)]*\)|(ANALYZE|VERBOSE)\s*)*/, "").trim();
      const innerFirst = /^[(\s]*([A-Z]+)/.exec(inner)?.[1] ?? "";
      if (!READ_FIRST.has(innerFirst)) klass = "dml";
    }
    if (/\bINTO\s+(OUTFILE|DUMPFILE)\b/.test(upper)) klass = "other";
    else if (first === "SELECT" && /\bINTO\s+[A-Z_@"]/.test(upper)) klass = "dml"; // SELECT ... INTO new_table
    if (/\bFOR\s+(UPDATE|NO\s+KEY\s+UPDATE|SHARE)\b/.test(upper)) klass = "dml";
    if (/\bPG_SLEEP\s*\(|\bSLEEP\s*\(|\bBENCHMARK\s*\(|\bPG_READ_FILE\b|\bLO_IMPORT\b|\bLOAD_FILE\s*\(|\bDBLINK\b|\bPG_TERMINATE_BACKEND\b/.test(upper)) klass = "other";
  } else if (DML_FIRST.has(first)) klass = "dml";
  else if (DDL_FIRST.has(first)) klass = "ddl";
  else if (!OTHER_FIRST.has(first))
    return { statements, klass: "other", operation: first || "UNKNOWN", destructive: false, missingWhere: false, error: first ? `“${first}” is not a recognised SQL command. Check the spelling (for example SELECT, INSERT, UPDATE).` : "That doesn’t look like an SQL statement." };

  const missingWhere = (first === "UPDATE" || first === "DELETE") && !/\bWHERE\b/.test(upper);
  const destructive = klass === "ddl" || klass === "other" || missingWhere || first === "DELETE" || first === "TRUNCATE" || first === "DROP";
  return { statements, klass, operation: first, destructive: klass === "read" ? false : destructive, missingWhere };
}

/** Very small client/server-shared sanity check: balanced quotes and parentheses. */
export function basicSyntaxCheck(sql: string): string | null {
  const masked = maskSql(sql);
  let depth = 0;
  for (const ch of masked) {
    if (ch === "(") depth++;
    if (ch === ")") depth--;
    if (depth < 0) return "Unmatched closing parenthesis.";
  }
  if (depth > 0) return "Unclosed parenthesis.";
  const stripped = sql.replace(/--[^\n]*/g, "").replace(/\/\*[\s\S]*?\*\//g, "");
  const singles = (stripped.match(/(?<!\\)'/g) ?? []).length;
  if (singles % 2 === 1 && !/\$[A-Za-z_]*\$/.test(stripped)) return "Unclosed string literal.";
  return null;
}
