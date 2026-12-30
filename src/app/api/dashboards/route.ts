import { desc, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { dashboards } from "@/db/schema";
import { getActiveWorkspace, requireRole } from "@/server/auth";
import { api, body } from "@/server/http";

export const GET = api(async ({ user }) => {
  const { active } = await getActiveWorkspace(user.id);
  if (!active) return { items: [] };
  return { items: await db.select().from(dashboards).where(eq(dashboards.workspaceId, active.id)).orderBy(desc(dashboards.createdAt)) };
});

export const POST = api(async ({ req, user }) => {
  const { active } = await getActiveWorkspace(user.id);
  if (!active) throw new Error("No workspace");
  await requireRole(active.id, user.id, "editor");
  const b = await body(req, z.object({ title: z.string().trim().min(1).max(120) }));
  const [item] = await db.insert(dashboards).values({ workspaceId: active.id, userId: user.id, title: b.title, widgets: [] }).returning();
  return { item };
});
