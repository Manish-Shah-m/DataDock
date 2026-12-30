import { z } from "zod";
import { api, body } from "@/server/http";
import { loadConnection } from "@/server/connections";
import { runOrPreflight } from "@/server/query-service";

const schema = z.object({
  language: z.enum(["sql", "mongo"]),
  statement: z.string().min(1).max(200_000),
  database: z.string().max(256).optional(),
  confirm: z.boolean().optional(),
  dryRun: z.boolean().optional(),
  limit: z.number().int().min(1).max(100_000).optional(),
  source: z.enum(["studio", "ai", "viz"]).optional(),
});

/**
 * Single entry point for user-authored queries. Read statements run in database-enforced read-only
 * transactions. Writes need the editor role, a writable connection AND explicit confirmation.
 */
export const POST = api(
  async ({ req, user, params }) => {
    const b = await body(req, schema);
    // Minimum is "viewer"; runOrPreflight raises the bar for writes.
    const { row, role } = await loadConnection(params.id, user.id, "viewer");
    return runOrPreflight({ row, role, userId: user.id, ...b });
  },
  { rate: { key: "query", limit: 120, windowMs: 60_000 } },
);
