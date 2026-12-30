import { desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { connections } from "@/db/schema";
import { getActiveWorkspace, requireRole } from "@/server/auth";
import { logActivity } from "@/server/audit";
import { encryptJson } from "@/server/crypto";
import { ApiError, explainDbError } from "@/server/errors";
import { api, body } from "@/server/http";
import { connectionInput, normalizeInput, publicConnection, testNormalized } from "@/server/connections";
import { randomUUID } from "node:crypto";

export const GET = api(async ({ user }) => {
  const { active } = await getActiveWorkspace(user.id);
  if (!active) return { connections: [] };
  const rows = await db.select().from(connections).where(eq(connections.workspaceId, active.id)).orderBy(desc(connections.createdAt));
  return { connections: rows.map(publicConnection) };
});

export const POST = api(
  async ({ req, user, ip }) => {
    const { active } = await getActiveWorkspace(user.id);
    if (!active) throw new ApiError(400, "Create a workspace first.");
    await requireRole(active.id, user.id, "admin");
    const input = await body(req, connectionInput);
    const n = normalizeInput(input);
    // A connection can only be saved after the backend has verified connectivity.
    let test;
    try {
      test = await testNormalized(n);
    } catch (e) {
      const ex = explainDbError(e, [n.secret.password, n.secret.uri]);
      throw new ApiError(400, `Connection test failed: ${ex.message}`, ex.hint, ex.code);
    }
    const id = randomUUID();
    const name = input.name || `${n.databaseName || n.host}`;
    const [row] = await db
      .insert(connections)
      .values({
        id,
        workspaceId: active.id,
        createdBy: user.id,
        name,
        provider: n.provider,
        host: n.host,
        port: n.port,
        databaseName: n.databaseName,
        username: n.username,
        ssl: n.ssl,
        secretEnc: encryptJson(n.secret, id),
        readOnly: true,
        lastStatus: "connected",
        lastLatencyMs: test.latencyMs,
        lastCheckedAt: new Date(),
        serverVersion: test.serverVersion,
      })
      .returning();
    await logActivity({ workspaceId: active.id, userId: user.id, action: "connection.create", target: name, meta: { provider: n.provider, host: n.host }, ip });
    return { connection: publicConnection(row), test };
  },
  { rate: { key: "conn-create", limit: 30, windowMs: 3600_000 } },
);
