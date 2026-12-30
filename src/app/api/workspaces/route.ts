import { cookies } from "next/headers";
import { z } from "zod";
import { WORKSPACE_COOKIE, createWorkspace } from "@/server/auth";
import { logActivity } from "@/server/audit";
import { api, body } from "@/server/http";

export const POST = api(async ({ req, user, ip }) => {
  const b = await body(req, z.object({ name: z.string().trim().min(1).max(80) }));
  const ws = await createWorkspace(user.id, b.name);
  (await cookies()).set(WORKSPACE_COOKIE, ws.id, { httpOnly: true, sameSite: "lax", path: "/" });
  await logActivity({ workspaceId: ws.id, userId: user.id, action: "workspace.create", target: b.name, ip });
  return { id: ws.id };
});
