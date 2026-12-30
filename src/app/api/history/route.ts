import { and, desc, eq, ilike, sql } from "drizzle-orm";
import { db } from "@/db";
import { connections, queryHistory, users } from "@/db/schema";
import { getActiveWorkspace } from "@/server/auth";
import { api } from "@/server/http";

/** Workspace admins see everyone's history; other roles only see their own. */
export const GET = api(async ({ user, url }) => {
  const { active } = await getActiveWorkspace(user.id);
  if (!active) return { items: [], total: 0 };
  const conds = [eq(queryHistory.workspaceId, active.id)];
  if (active.role !== "admin") conds.push(eq(queryHistory.userId, user.id));
  const p = url.searchParams;
  if (p.get("connectionId")) conds.push(eq(queryHistory.connectionId, p.get("connectionId")!));
  if (p.get("operation")) conds.push(eq(queryHistory.operation, p.get("operation")!.toUpperCase()));
  if (p.get("status") === "success" || p.get("status") === "error") conds.push(eq(queryHistory.status, p.get("status") as "success" | "error"));
  if (p.get("source")) conds.push(eq(queryHistory.source, p.get("source")!));
  if (p.get("q")) conds.push(ilike(queryHistory.statement, `%${p.get("q")!.replace(/[%_\\]/g, "\\$&")}%`));
  const where = and(...conds);
  const limit = Math.min(Number(p.get("limit")) || 50, 200);
  const offset = Math.max(Number(p.get("offset")) || 0, 0);
  const items = await db
    .select({
      id: queryHistory.id, connectionId: queryHistory.connectionId, connection: connections.name, provider: connections.provider, user: users.name,
      operation: queryHistory.operation, source: queryHistory.source, language: queryHistory.language, statement: queryHistory.statement,
      database: queryHistory.databaseName, status: queryHistory.status, durationMs: queryHistory.durationMs, rowCount: queryHistory.rowCount,
      error: queryHistory.error, createdAt: queryHistory.createdAt,
    })
    .from(queryHistory)
    .innerJoin(connections, eq(connections.id, queryHistory.connectionId))
    .leftJoin(users, eq(users.id, queryHistory.userId))
    .where(where)
    .orderBy(desc(queryHistory.createdAt))
    .limit(limit)
    .offset(offset);
  const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(queryHistory).where(where);
  const ops = await db.selectDistinct({ op: queryHistory.operation }).from(queryHistory).where(eq(queryHistory.workspaceId, active.id)).limit(50);
  return { items, total: n, operations: ops.map((o) => o.op).sort() };
});
