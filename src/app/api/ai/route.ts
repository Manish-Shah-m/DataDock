import { z } from "zod";
import { aiConfigured, generateProposal, textTask } from "@/server/ai";
import { logActivity } from "@/server/audit";
import { getAdapter, loadConnection } from "@/server/connections";
import { api, body } from "@/server/http";

const schema = z.object({
  connectionId: z.string().uuid(),
  task: z.enum(["generate", "explain", "explainError", "improve", "summarize", "relationships"]),
  database: z.string().max(256).optional(),
  prompt: z.string().max(1000).optional(),
  statement: z.string().max(20_000).optional(),
  error: z.string().max(2000).optional(),
  sample: z.object({ columns: z.array(z.string()).max(60), rows: z.array(z.array(z.unknown())).max(50), total: z.number() }).optional(),
});

export const GET = api(async () => ({ configured: aiConfigured() }));

/**
 * AI is advisory only: this endpoint returns proposals/explanations. Execution always goes through
 * the normal query endpoint with its own validation, permission checks and explicit confirmation.
 */
export const POST = api(
  async ({ req, user, ip }) => {
    const b = await body(req, schema);
    const { row } = await loadConnection(b.connectionId, user.id, "viewer");
    if (b.task === "generate") {
      const adapter = await getAdapter(row, b.database);
      const graph = await adapter.getSchemaGraph();
      const r = await generateProposal(row.provider, graph, b.prompt ?? "");
      await logActivity({ workspaceId: row.workspaceId, userId: user.id, action: "ai.generate", target: row.name, meta: { ok: !!r.proposal }, ip });
      return r;
    }
    const graph = b.task === "relationships" ? await (await getAdapter(row, b.database)).getSchemaGraph() : undefined;
    const text = await textTask(b.task, row.provider, { statement: b.statement, error: b.error, graph, sample: b.sample, prompt: b.prompt });
    return { text };
  },
  { rate: { key: "ai", limit: 20, windowMs: 60_000 } },
);
