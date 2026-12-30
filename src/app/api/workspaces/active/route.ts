import { cookies } from "next/headers";
import { z } from "zod";
import { WORKSPACE_COOKIE, requireRole } from "@/server/auth";
import { api, body } from "@/server/http";

export const POST = api(async ({ req, user }) => {
  const b = await body(req, z.object({ id: z.string().uuid() }));
  await requireRole(b.id, user.id, "viewer");
  (await cookies()).set(WORKSPACE_COOKIE, b.id, { httpOnly: true, sameSite: "lax", path: "/" });
  return { ok: true };
});
