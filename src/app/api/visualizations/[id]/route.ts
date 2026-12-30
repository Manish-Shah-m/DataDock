import { eq } from "drizzle-orm";
import { db } from "@/db";
import { visualizations } from "@/db/schema";
import { getRole } from "@/server/auth";
import { ApiError } from "@/server/errors";
import { api } from "@/server/http";

export const DELETE = api(async ({ user, params }) => {
  const [v] = await db.select().from(visualizations).where(eq(visualizations.id, params.id)).limit(1);
  const role = v ? await getRole(v.workspaceId, user.id) : null;
  if (!v || !role) throw new ApiError(404, "Visualization not found.");
  if (v.userId !== user.id && role !== "admin") throw new ApiError(403, "Only the author or an admin can delete this chart.");
  await db.delete(visualizations).where(eq(visualizations.id, v.id));
  return { ok: true };
});
