import { eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { users } from "@/db/schema";
import { getActiveWorkspace } from "@/server/auth";
import { limits } from "@/server/query-service";
import { api, body } from "@/server/http";

export const GET = api(async ({ user }) => {
  const { memberships, active } = await getActiveWorkspace(user.id);
  return {
    user,
    workspaces: memberships,
    activeWorkspaceId: active?.id ?? null,
    role: active?.role ?? null,
    security: {
      allowPrivateHosts: process.env.DATADOCK_ALLOW_PRIVATE_HOSTS === "true",
      hostAllowlist: (process.env.DATADOCK_ALLOWED_HOSTS ?? "").split(",").map((s) => s.trim()).filter(Boolean),
      aiConfigured: !!process.env.AI_API_KEY,
      aiModel: process.env.AI_API_KEY ? (process.env.AI_MODEL ?? "gpt-4o-mini") : null,
      ...limits(),
    },
  };
});

const patch = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  preferences: z.record(z.string(), z.unknown()).optional(),
});
export const PATCH = api(async ({ req, user }) => {
  const b = await body(req, patch);
  const prefs = b.preferences ? { ...user.preferences, ...b.preferences } : undefined;
  if (prefs && JSON.stringify(prefs).length > 4000) throw new Error("Preferences are too large");
  await db.update(users).set({ ...(b.name ? { name: b.name } : {}), ...(prefs ? { preferences: prefs } : {}) }).where(eq(users.id, user.id));
  return { ok: true };
});
