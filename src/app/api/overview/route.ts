import { and, desc, eq, gte } from "drizzle-orm";
import { db } from "@/db";
import { connections, queryHistory, users } from "@/db/schema";
import { getActiveWorkspace } from "@/server/auth";
import { publicConnection } from "@/server/connections";
import { api } from "@/server/http";

/** Everything the Overview needs: connection health plus operation telemetry from real history. */
export const GET = api(async ({ user }) => {
  const { active } = await getActiveWorkspace(user.id);
  if (!active) return { connections: [], recent: [] };
  const since = new Date(Date.now() - 7 * 86400_000);
  const conds = [eq(queryHistory.workspaceId, active.id), gte(queryHistory.createdAt, since)];
  if (active.role !== "admin") conds.push(eq(queryHistory.userId, user.id));
  const [conns, hist] = await Promise.all([
    db.select().from(connections).where(eq(connections.workspaceId, active.id)),
    db
      .select({
        id: queryHistory.id, connectionId: queryHistory.connectionId, operation: queryHistory.operation, statement: queryHistory.statement, status: queryHistory.status,
        durationMs: queryHistory.durationMs, rowCount: queryHistory.rowCount, database: queryHistory.databaseName, source: queryHistory.source, createdAt: queryHistory.createdAt, user: users.name,
      })
      .from(queryHistory)
      .leftJoin(users, eq(users.id, queryHistory.userId))
      .where(and(...conds))
      .orderBy(desc(queryHistory.createdAt))
      .limit(500),
  ]);
  const perConn = conns.map((c) => {
    const mine = hist.filter((h) => h.connectionId === c.id);
    const lastOk = mine.find((h) => h.status === "success");
    const durations = mine.filter((h) => h.status === "success").slice(0, 30).reverse().map((h) => ({ at: h.createdAt, ms: h.durationMs }));
    const avg = durations.length ? Math.round(durations.reduce((a, d) => a + d.ms, 0) / durations.length) : null;
    return {
      ...publicConnection(c),
      lastSuccessAt: lastOk?.createdAt ?? null,
      lastSuccessMs: lastOk?.durationMs ?? null,
      lastDatabase: mine[0]?.database ?? c.databaseName,
      ops7d: mine.length,
      errors7d: mine.filter((h) => h.status === "error").length,
      avgMs: avg,
      durations,
    };
  });
  return { connections: perConn, recent: hist.slice(0, 15).map((h) => ({ ...h, connection: conns.find((c) => c.id === h.connectionId)?.name ?? "" })) };
});
