import { eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { users } from "@/db/schema";
import { createSession, createWorkspace, hashPassword, validatePasswordStrength } from "@/server/auth";
import { logActivity } from "@/server/audit";
import { ApiError } from "@/server/errors";
import { api, body, isSecureRequest } from "@/server/http";

const schema = z.object({
  name: z.string().trim().min(1).max(80),
  email: z.string().trim().toLowerCase().email().max(200),
  password: z.string().max(200),
  workspace: z.string().trim().max(80).optional(),
});

export const POST = api(
  async ({ req, ip }) => {
    const b = await body(req, schema);
    const weak = validatePasswordStrength(b.password);
    if (weak) throw new ApiError(400, weak);
    const existing = await db.select({ id: users.id }).from(users).where(eq(users.email, b.email)).limit(1);
    if (existing.length) throw new ApiError(409, "An account with that email already exists.", "Try signing in instead.");
    const [u] = await db.insert(users).values({ email: b.email, name: b.name, passwordHash: await hashPassword(b.password) }).returning();
    const ws = await createWorkspace(u.id, b.workspace || `${b.name}'s workspace`);
    await createSession(u.id, { secure: isSecureRequest(req), userAgent: req.headers.get("user-agent") });
    await logActivity({ workspaceId: ws.id, userId: u.id, action: "auth.register", ip });
    return { ok: true };
  },
  { auth: false, rate: { key: "register", limit: 10, windowMs: 3600_000 } },
);
