import { eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { passwordResets, users } from "@/db/schema";
import { randomToken, sha256 } from "@/server/crypto";
import { api, body } from "@/server/http";

const schema = z.object({ email: z.string().trim().toLowerCase().max(200) });

export const POST = api(
  async ({ req }) => {
    const b = await body(req, schema);
    const [u] = await db.select().from(users).where(eq(users.email, b.email)).limit(1);
    let devLink: string | undefined;
    if (u) {
      const token = randomToken(32);
      await db.insert(passwordResets).values({ userId: u.id, tokenHash: sha256(token), expiresAt: new Date(Date.now() + 3600_000) });
      const origin = req.headers.get("origin") ?? req.nextUrl.origin;
      const link = `${origin}/reset?token=${token}`;
      // No SMTP transport is bundled. Operators wire one in here; until then the link is only
      // surfaced when DATADOCK_DEV_RESET_LINKS=true (never enable that in production).
      if (process.env.DATADOCK_DEV_RESET_LINKS === "true") {
        console.log(`[datadock] password reset link for ${u.email}: ${link}`);
        devLink = link;
      }
    }
    // Always respond identically so the endpoint cannot be used to discover accounts.
    return { ok: true, message: "If that account exists, a reset link has been issued.", devLink };
  },
  { auth: false, rate: { key: "forgot", limit: 5, windowMs: 3600_000 } },
);
