import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { users, workspaceMembers, workspaces } from "@/db/schema";
import { requireRole } from "@/server/auth";
import { logActivity } from "@/server/audit";
import { ApiError } from "@/server/errors";
import { api, body } from "@/server/http";

const role = z.enum(["admin", "editor", "viewer"]);

export const GET = api(async ({ user, params }) => {
  await requireRole(params.id, user.id, "viewer");
  const rows = await db
    .select({ userId: users.id, name: users.name, email: users.email, role: workspaceMembers.role })
    .from(workspaceMembers)
    .innerJoin(users, eq(users.id, workspaceMembers.userId))
    .where(eq(workspaceMembers.workspaceId, params.id));
  return { members: rows };
});

/** Adds an existing DataDock user to the workspace by email (invitation-by-email transport is not bundled). */
export const POST = api(async ({ req, user, params, ip }) => {
  await requireRole(params.id, user.id, "admin");
  const b = await body(req, z.object({ email: z.string().trim().toLowerCase().email(), role }));
  const [u] = await db.select().from(users).where(eq(users.email, b.email)).limit(1);
  if (!u) throw new ApiError(404, "No DataDock account uses that email yet.", "Ask them to register first, then add them here.");
  await db.insert(workspaceMembers).values({ workspaceId: params.id, userId: u.id, role: b.role }).onConflictDoUpdate({ target: [workspaceMembers.workspaceId, workspaceMembers.userId], set: { role: b.role } });
  await logActivity({ workspaceId: params.id, userId: user.id, action: "workspace.member_add", target: b.email, meta: { role: b.role }, ip });
  return { ok: true };
});

async function assertNotLastAdmin(workspaceId: string, userId: string) {
  const [ws] = await db.select().from(workspaces).where(eq(workspaces.id, workspaceId));
  if (ws?.ownerId === userId) throw new ApiError(400, "The workspace owner cannot be demoted or removed.");
}

export const PATCH = api(async ({ req, user, params, ip }) => {
  await requireRole(params.id, user.id, "admin");
  const b = await body(req, z.object({ userId: z.string().uuid(), role }));
  if (b.role !== "admin") await assertNotLastAdmin(params.id, b.userId);
  await db.update(workspaceMembers).set({ role: b.role }).where(and(eq(workspaceMembers.workspaceId, params.id), eq(workspaceMembers.userId, b.userId)));
  await logActivity({ workspaceId: params.id, userId: user.id, action: "workspace.member_role", target: b.userId, meta: { role: b.role }, ip });
  return { ok: true };
});

export const DELETE = api(async ({ req, user, params, ip }) => {
  const b = await body(req, z.object({ userId: z.string().uuid() }));
  if (b.userId !== user.id) await requireRole(params.id, user.id, "admin");
  await assertNotLastAdmin(params.id, b.userId);
  await db.delete(workspaceMembers).where(and(eq(workspaceMembers.workspaceId, params.id), eq(workspaceMembers.userId, b.userId)));
  await logActivity({ workspaceId: params.id, userId: user.id, action: "workspace.member_remove", target: b.userId, ip });
  return { ok: true };
});
