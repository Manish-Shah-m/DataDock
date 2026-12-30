import { and, eq, ne } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { sessions, users } from "@/db/schema";
import { SESSION_COOKIE, hashPassword, validatePasswordStrength, verifyPassword } from "@/server/auth";
import { sha256 } from "@/server/crypto";
import { ApiError } from "@/server/errors";
import { api, body } from "@/server/http";
import { cookies } from "next/headers";

const schema = z.object({ current: z.string().max(200), next: z.string().max(200) });

export const POST = api(
  async ({ req, user }) => {
    const b = await body(req, schema);
    const [row] = await db.select().from(users).where(eq(users.id, user.id));
    if (!(await verifyPassword(b.current, row.passwordHash))) throw new ApiError(400, "Your current password is incorrect.");
    const weak = validatePasswordStrength(b.next);
    if (weak) throw new ApiError(400, weak);
    await db.update(users).set({ passwordHash: await hashPassword(b.next) }).where(eq(users.id, user.id));
    const token = (await cookies()).get(SESSION_COOKIE)?.value;
    if (token) await db.delete(sessions).where(and(eq(sessions.userId, user.id), ne(sessions.tokenHash, sha256(token))));
    return { ok: true };
  },
  { rate: { key: "pw", limit: 10, windowMs: 3600_000 } },
);
