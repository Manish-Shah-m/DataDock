import { desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { activityLogs, users } from "@/db/schema";
import { getActiveWorkspace } from "@/server/auth";
import { api } from "@/server/http";

/** Audit log of important operations (admins only). */
export const GET = api(async ({ user }) => {
  const { active } = await getActiveWorkspace(user.id);
  if (!active || active.role !== "admin") return { items: [], restricted: true };
  const items = await db
    .select({ id: activityLogs.id, action: activityLogs.action, target: activityLogs.target, meta: activityLogs.meta, user: users.name, createdAt: activityLogs.createdAt })
    .from(activityLogs)
    .leftJoin(users, eq(users.id, activityLogs.userId))
    .where(eq(activityLogs.workspaceId, active.id))
    .orderBy(desc(activityLogs.createdAt))
    .limit(100);
  return { items, restricted: false };
});
