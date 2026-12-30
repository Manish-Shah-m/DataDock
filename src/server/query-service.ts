import { analyzeSql } from "./adapters/sqlsafety";
import { analyzeMongoSpec } from "./adapters/mongo-safety";
import type { MongoSpec, QueryResult } from "./adapters/types";
import type { Role } from "./auth";
import { logQuery } from "./audit";
import { assertWritable, getAdapter, recordHealth, type ConnectionRow } from "./connections";
import { ApiError, explainDbError } from "./errors";
import { publishChange } from "./realtime";

export function limits() {
  return {
    timeoutMs: Math.min(Math.max(Number(process.env.DATADOCK_QUERY_TIMEOUT_MS) || 30_000, 1000), 300_000),
    maxRows: Math.min(Math.max(Number(process.env.DATADOCK_MAX_ROWS) || 10_000, 10), 100_000),
  };
}

export interface RunInput {
  row: ConnectionRow;
  role: Role;
  userId: string;
  language: "sql" | "mongo";
  statement: string;
  database?: string | null;
  confirm?: boolean;
  dryRun?: boolean;
  limit?: number;
  source?: string;
}

export interface Preflight {
  requiresConfirmation: true;
  operation: string;
  destructive: boolean;
  missingWhere: boolean;
  database: string;
  connection: string;
  canRollback: boolean;
  rollbackNote: string;
  warnings: string[];
}

function rollbackInfo(provider: string, klass: string) {
  if (provider === "postgres") return { can: true, note: "PostgreSQL runs this in a transaction. Use “Dry run” to execute and roll it back, or run it to commit." };
  if (provider === "mongodb") return { can: false, note: "MongoDB operations are applied immediately and cannot be rolled back by DataDock." };
  if (klass === "dml") return { can: true, note: "Runs in a transaction. Use “Dry run” to roll it back (works on transactional engines such as InnoDB; MyISAM tables are not transactional)." };
  return { can: false, note: "MySQL/MariaDB DDL statements commit implicitly and cannot be rolled back." };
}

export async function runStatement(i: RunInput): Promise<QueryResult & { analysis: { operation: string; write: boolean } }> {
  return (await runOrPreflight(i)) as never;
}

/** Validates, authorises, (optionally) asks for confirmation, executes, and records history — all server-side. */
export async function runOrPreflight(i: RunInput): Promise<(QueryResult & { analysis: { operation: string; write: boolean } }) | Preflight> {
  const { timeoutMs, maxRows } = limits();
  const limit = Math.min(i.limit ?? 1000, maxRows);
  const dbLabel = i.database || i.row.databaseName || i.row.host;
  let operation: string;
  let write: boolean;
  let destructive = false;
  let missingWhere = false;
  let klass = "read";
  const warnings: string[] = [];

  if (i.language === "sql") {
    if (i.row.provider === "mongodb") throw new ApiError(400, "SQL cannot be run against a MongoDB connection. Use the MongoDB workspace.");
    const a = analyzeSql(i.statement);
    if (a.error) throw new ApiError(400, a.error);
    operation = a.operation;
    write = a.klass !== "read";
    klass = a.klass;
    destructive = a.destructive;
    missingWhere = a.missingWhere;
    if (a.missingWhere) warnings.push(`${a.operation} without a WHERE clause will affect every row in the table.`);
    if (a.klass === "other") warnings.push("This statement type is not classified as a plain read or data change. Review it carefully.");
  } else {
    if (i.row.provider !== "mongodb") throw new ApiError(400, "MongoDB operations require a MongoDB connection.");
    let spec: MongoSpec;
    try {
      spec = JSON.parse(i.statement) as MongoSpec;
    } catch {
      throw new ApiError(400, "The MongoDB operation is not valid JSON.");
    }
    const a = analyzeMongoSpec(spec);
    if (a.error) throw new ApiError(400, a.error);
    operation = a.operation.toUpperCase();
    write = a.write;
    destructive = a.destructive;
    klass = a.write ? "dml" : "read";
    if (/delete/i.test(a.operation) && !spec.filter) warnings.push("No filter was given — this will match every document in the collection.");
  }

  if (write) {
    assertWritable(i.row, i.role);
    const rb = rollbackInfo(i.row.provider, klass);
    if (!i.confirm)
      return {
        requiresConfirmation: true,
        operation,
        destructive,
        missingWhere,
        database: dbLabel,
        connection: i.row.name,
        canRollback: rb.can,
        rollbackNote: rb.note,
        warnings,
      };
    if (i.dryRun && !rb.can) throw new ApiError(400, "A dry run is not possible here.", rb.note);
  }

  const started = Date.now();
  const adapter = await getAdapter(i.row, i.database);
  try {
    const result = await adapter.executeQuery(i.statement, { mode: write ? "write" : "read", limit, timeoutMs, dryRun: write && !!i.dryRun });
    await logQuery({
      workspaceId: i.row.workspaceId,
      connectionId: i.row.id,
      userId: i.userId,
      operation: i.dryRun && write ? `${operation} (dry run)` : operation,
      source: i.source ?? "studio",
      language: i.language,
      statement: i.statement,
      database: dbLabel,
      status: "success",
      durationMs: result.durationMs,
      rowCount: result.rowCount,
    });
    void recordHealth(i.row.id, { ok: true, latencyMs: null }).catch(() => {});
    if (write && !i.dryRun) {
      adapter.invalidate();
      publishChange(i.row.id, "datadock", { operation });
    }
    return { ...result, analysis: { operation, write } };
  } catch (err) {
    const ex = explainDbError(err);
    await logQuery({
      workspaceId: i.row.workspaceId,
      connectionId: i.row.id,
      userId: i.userId,
      operation,
      source: i.source ?? "studio",
      language: i.language,
      statement: i.statement,
      database: dbLabel,
      status: "error",
      durationMs: Date.now() - started,
      error: ex.message,
    });
    throw new ApiError(400, ex.message, ex.hint, ex.code);
  }
}
