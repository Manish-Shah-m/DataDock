import { desc, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { visualizations } from "@/db/schema";
import { getActiveWorkspace } from "@/server/auth";
import { loadConnection } from "@/server/connections";
import { api, body } from "@/server/http";

export const GET = api(async ({ user }) => {
  const { active } = await getActiveWorkspace(user.id);
  if (!active) return { items: [] };
  return { items: await db.select().from(visualizations).where(eq(visualizations.workspaceId, active.id)).orderBy(desc(visualizations.createdAt)) };
});

export const POST = api(async ({ req, user }) => {
  const b = await body(req, z.object({ connectionId: z.string().uuid(), title: z.string().trim().min(1).max(120), config: z.record(z.string(), z.unknown()) }));
  if (JSON.stringify(b.config).length > 60_000) throw new Error("Chart configuration is too large");
  const { row } = await loadConnection(b.connectionId, user.id, "editor");
  const [item] = await db.insert(visualizations).values({ workspaceId: row.workspaceId, connectionId: row.id, userId: user.id, title: b.title, config: b.config }).returning();
  return { item };
});
