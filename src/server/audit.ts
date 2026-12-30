import { db } from "@/db";
import { activityLogs, queryHistory } from "@/db/schema";

import { redactStatement } from "./redact";
export { redactStatement };

export async function logActivity(entry: {
  workspaceId?: string | null;
  userId?: string | null;
  action: string;
  target?: string;
  meta?: Record<string, unknown>;
  ip?: string;
}) {
  try {
    await db.insert(activityLogs).values({
      workspaceId: entry.workspaceId ?? null,
      userId: entry.userId ?? null,
      action: entry.action,
      target: entry.target ?? null,
      meta: entry.meta ?? {},
      ip: entry.ip ?? null,
    });
  } catch (e) {
    console.error("[audit] failed to write activity log", (e as Error).message);
  }
}

export async function logQuery(entry: {
  workspaceId: string;
  connectionId: string;
  userId: string;
  operation: string;
  source: string;
  language: "sql" | "mongo";
  statement: string;
  database?: string | null;
  status: "success" | "error";
  durationMs: number;
  rowCount?: number | null;
  error?: string | null;
}) {
  try {
    await db.insert(queryHistory).values({
      ...entry,
      statement: redactStatement(entry.statement),
      databaseName: entry.database ?? null,
      error: entry.error ? entry.error.slice(0, 1000) : null,
      rowCount: entry.rowCount ?? null,
    });
  } catch (e) {
    console.error("[audit] failed to write query history", (e as Error).message);
  }
}
