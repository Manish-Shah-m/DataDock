import { desc, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { savedQueries } from "@/db/schema";
import { getActiveWorkspace } from "@/server/auth";
import { loadConnection } from "@/server/connections";
import { redactStatement } from "@/server/audit";
import { api, body } from "@/server/http";

export const GET = api(async ({ user }) => {
  const { active } = await getActiveWorkspace(user.id);
  if (!active) return { items: [] };
  return { items: await db.select().from(savedQueries).where(eq(savedQueries.workspaceId, active.id)).orderBy(desc(savedQueries.createdAt)).limit(300) };
});

export const POST = api(async ({ req, user }) => {
  const b = await body(req, z.object({ connectionId: z.string().uuid(), name: z.string().trim().min(1).max(120), folder: z.string().trim().max(60).default(""), language: z.enum(["sql", "mongo"]), body: z.string().min(1).max(100_000) }));
  const { row } = await loadConnection(b.connectionId, user.id, "viewer");
  const [item] = await db.insert(savedQueries).values({ workspaceId: row.workspaceId, connectionId: row.id, userId: user.id, name: b.name, folder: b.folder, language: b.language, body: redactStatement(b.body) }).returning();
  return { item };
});
