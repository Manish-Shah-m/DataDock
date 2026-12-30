import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { savedQueries } from "@/db/schema";
import { getRole } from "@/server/auth";
import { ApiError } from "@/server/errors";
import { api } from "@/server/http";

export const DELETE = api(async ({ user, params }) => {
  const [q] = await db.select().from(savedQueries).where(eq(savedQueries.id, params.id)).limit(1);
  const role = q ? await getRole(q.workspaceId, user.id) : null;
  if (!q || !role) throw new ApiError(404, "Saved query not found.");
  if (q.userId !== user.id && role !== "admin") throw new ApiError(403, "Only the author or an admin can delete this query.");
  await db.delete(savedQueries).where(and(eq(savedQueries.id, q.id)));
  return { ok: true };
});
