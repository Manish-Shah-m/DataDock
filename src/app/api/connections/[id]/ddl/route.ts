import { z } from "zod";
import { logActivity, logQuery } from "@/server/audit";
import { ApiError, explainDbError } from "@/server/errors";
import { api, body } from "@/server/http";
import { assertWritable, getAdapter, loadConnection } from "@/server/connections";
import { buildDdl, ddlOp, describeDdl, mongoDdlOp, TYPE_OPTIONS } from "@/server/ddl";
import { publishChange } from "@/server/realtime";
import type { MongoAdapter } from "@/server/adapters/mongo";

const wrap = z.object({ database: z.string().max(256).optional(), preview: z.boolean().default(true), confirm: z.boolean().optional(), op: z.unknown() });

/**
 * Controlled schema changes. The browser sends a *structured* operation; SQL is generated here from
 * allow-listed types and quoted identifiers. Preview first, then apply with explicit confirmation.
 */
export const POST = api(async ({ req, user, params, ip }) => {
  const b = await body(req, wrap);
  const { row, role } = await loadConnection(params.id, user.id, "viewer");
  const needAdmin = !b.preview;
  if (needAdmin) {
    const { roleAtLeast } = await import("@/server/auth");
    if (!roleAtLeast(role, "admin")) throw new ApiError(403, "Applying schema changes requires the admin role.", "Ask a workspace admin.");
    assertWritable(row, role);
  }
  const adapter = await getAdapter(row, b.database);

  if (row.provider === "mongodb") {
    const op = mongoDdlOp.safeParse(b.op);
    if (!op.success) throw new ApiError(400, "Invalid operation: " + op.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
    const desc = JSON.stringify(op.data);
    const d = describeDdl(op.data);
    if (b.preview) return { statements: [desc], destructive: d.destructive, transactional: false, note: "MongoDB structural changes apply immediately and cannot be rolled back." };
    if (!b.confirm) throw new ApiError(400, "Confirmation is required to apply schema changes.");
    const m = adapter as MongoAdapter;
    const o = op.data;
    try {
      if (o.op === "createCollection") await m.createCollection(o.name);
      else if (o.op === "dropCollection") await m.dropCollection(o.name);
      else if (o.op === "createIndex") await m.createIndex(o.collection, o.keys, { unique: o.unique, name: o.name });
      else await m.dropIndex(o.collection, o.name);
    } catch (e) {
      const ex = explainDbError(e);
      throw new ApiError(400, ex.message, ex.hint, ex.code);
    }
    await logQuery({ workspaceId: row.workspaceId, connectionId: row.id, userId: user.id, operation: "DDL", source: "schema", language: "mongo", statement: desc, database: b.database ?? row.databaseName, status: "success", durationMs: 0 });
    publishChange(row.id, "datadock", { operation: "DDL" });
    return { ok: true };
  }

  const op = ddlOp.safeParse(b.op);
  if (!op.success) throw new ApiError(400, "Invalid operation: " + op.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
  // Referenced objects must exist (also validates spelling before we generate SQL).
  if (op.data.op !== "createTable") await adapter.getStructure({ name: op.data.table, schema: op.data.schema, database: b.database });
  const statements = buildDdl(row.provider, op.data, b.database || row.databaseName);
  const d = describeDdl(op.data);
  const transactional = row.provider === "postgres";
  if (b.preview) return { statements, destructive: d.destructive, transactional, note: transactional ? "Applied in a single transaction: if any statement fails, nothing changes." : "MySQL/MariaDB DDL commits implicitly and cannot be rolled back." };
  if (!b.confirm) throw new ApiError(400, "Confirmation is required to apply schema changes.");
  const started = Date.now();
  try {
    await adapter.runDdl(statements);
  } catch (e) {
    const ex = explainDbError(e);
    await logQuery({ workspaceId: row.workspaceId, connectionId: row.id, userId: user.id, operation: "DDL", source: "schema", language: "sql", statement: statements.join(";\n"), database: b.database ?? row.databaseName, status: "error", durationMs: Date.now() - started, error: ex.message });
    throw new ApiError(400, ex.message, ex.hint, ex.code);
  }
  await logQuery({ workspaceId: row.workspaceId, connectionId: row.id, userId: user.id, operation: "DDL", source: "schema", language: "sql", statement: statements.join(";\n"), database: b.database ?? row.databaseName, status: "success", durationMs: Date.now() - started });
  await logActivity({ workspaceId: row.workspaceId, userId: user.id, action: "schema.change", target: row.name, meta: { op: op.data.op }, ip });
  publishChange(row.id, "datadock", { operation: "DDL" });
  return { ok: true, statements };
});

export const GET = api(async ({ user, params }) => {
  const { row } = await loadConnection(params.id, user.id, "viewer");
  return { types: row.provider === "mongodb" ? [] : TYPE_OPTIONS[row.provider] };
});
