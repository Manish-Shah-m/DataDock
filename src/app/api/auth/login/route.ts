import { eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { users } from "@/db/schema";
import { createSession, verifyPassword } from "@/server/auth";
import { logActivity } from "@/server/audit";
import { ApiError } from "@/server/errors";
import { api, body, isSecureRequest } from "@/server/http";

const schema = z.object({ email: z.string().trim().toLowerCase().max(200), password: z.string().max(200) });
// Used to keep response time similar whether or not the account exists.
const DUMMY = "$2b$12$C6UzMDM.H6dfI/f/IKcEeO5H2cV0yG1o1l0c3zVfUq3jZk1m8y8jW";

export const POST = api(
  async ({ req, ip }) => {
    const b = await body(req, schema);
    const [u] = await db.select().from(users).where(eq(users.email, b.email)).limit(1);
    const ok = await verifyPassword(b.password, u?.passwordHash ?? DUMMY);
    if (!u || !ok) {
      await logActivity({ action: "auth.login_failed", target: b.email.slice(0, 3) + "***", ip });
      throw new ApiError(401, "Incorrect email or password.");
    }
    await createSession(u.id, { secure: isSecureRequest(req), userAgent: req.headers.get("user-agent") });
    await logActivity({ userId: u.id, action: "auth.login", ip });
    return { ok: true };
  },
  { auth: false, rate: { key: "login", limit: 10, windowMs: 15 * 60_000 } },
);
