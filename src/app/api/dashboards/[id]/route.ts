import { eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { dashboards } from "@/db/schema";
import { requireRole } from "@/server/auth";
import { ApiError } from "@/server/errors";
import { api, body } from "@/server/http";

async function load(id: string, userId: string) {
  const [d] = await db.select().from(dashboards).where(eq(dashboards.id, id)).limit(1);
  if (!d) throw new ApiError(404, "Dashboard not found.");
  await requireRole(d.workspaceId, userId, "editor");
  return d;
}

export const PATCH = api(async ({ req, user, params }) => {
  const d = await load(params.id, user.id);
  const b = await body(req, z.object({ title: z.string().trim().min(1).max(120).optional(), widgets: z.array(z.object({ id: z.string().max(60), vizId: z.string().uuid(), span: z.number().int().min(1).max(3) })).max(40).optional() }));
  const [item] = await db.update(dashboards).set({ ...(b.title ? { title: b.title } : {}), ...(b.widgets ? { widgets: b.widgets } : {}) }).where(eq(dashboards.id, d.id)).returning();
  return { item };
});

export const DELETE = api(async ({ user, params }) => {
  const d = await load(params.id, user.id);
  await db.delete(dashboards).where(eq(dashboards.id, d.id));
  return { ok: true };
});
