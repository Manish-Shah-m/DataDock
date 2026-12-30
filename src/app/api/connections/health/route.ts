import { eq } from "drizzle-orm";
import { db } from "@/db";
import { connections } from "@/db/schema";
import { getActiveWorkspace } from "@/server/auth";
import { explainDbError } from "@/server/errors";
import { api } from "@/server/http";
import { getAdapter, publicConnection, recordHealth } from "@/server/connections";

const withTimeout = <T,>(p: Promise<T>, ms: number) =>
  Promise.race([p, new Promise<T>((_, rej) => setTimeout(() => rej(Object.assign(new Error("Timed out"), { code: "ETIMEDOUT" })), ms))]);

/** Actively pings every connection in the workspace and records latency/status. */
export const GET = api(async ({ user }) => {
  const { active } = await getActiveWorkspace(user.id);
  if (!active) return { connections: [] };
  const rows = await db.select().from(connections).where(eq(connections.workspaceId, active.id));
  await Promise.all(
    rows.map(async (row) => {
      try {
        const ms = await withTimeout((await getAdapter(row)).ping(), 9000);
        await recordHealth(row.id, { ok: true, latencyMs: ms });
      } catch (e) {
        await recordHealth(row.id, { ok: false, error: explainDbError(e).message });
      }
    }),
  );
  const fresh = await db.select().from(connections).where(eq(connections.workspaceId, active.id));
  return { connections: fresh.map(publicConnection) };
}, { rate: { key: "health", limit: 30, windowMs: 60_000 } });
