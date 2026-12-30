import { and, eq, gt, isNull } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { passwordResets, sessions, users } from "@/db/schema";
import { hashPassword, validatePasswordStrength } from "@/server/auth";
import { sha256 } from "@/server/crypto";
import { ApiError } from "@/server/errors";
import { api, body } from "@/server/http";

const schema = z.object({ token: z.string().min(10).max(200), password: z.string().max(200) });

export const POST = api(
  async ({ req }) => {
    const b = await body(req, schema);
    const weak = validatePasswordStrength(b.password);
    if (weak) throw new ApiError(400, weak);
    const [r] = await db
      .select()
      .from(passwordResets)
      .where(and(eq(passwordResets.tokenHash, sha256(b.token)), isNull(passwordResets.usedAt), gt(passwordResets.expiresAt, new Date())))
      .limit(1);
    if (!r) throw new ApiError(400, "This reset link is invalid or has expired.", "Request a new one from the sign-in page.");
    await db.update(users).set({ passwordHash: await hashPassword(b.password) }).where(eq(users.id, r.userId));
    await db.update(passwordResets).set({ usedAt: new Date() }).where(eq(passwordResets.id, r.id));
    await db.delete(sessions).where(eq(sessions.userId, r.userId)); // sign out everywhere
    return { ok: true };
  },
  { auth: false, rate: { key: "reset", limit: 10, windowMs: 3600_000 } },
);
