import { z } from "zod";
import { logQuery } from "@/server/audit";
import { ApiError, explainDbError } from "@/server/errors";
import { api, body } from "@/server/http";
import { assertWritable, getAdapter, loadConnection, type ConnectionRow } from "@/server/connections";
import { opLabel, recordQueryFromUrl, refSchema, targetFromUrl } from "@/server/helpers";
import { publishChange } from "@/server/realtime";
import type { Role } from "@/server/auth";
import type { TargetRef } from "@/server/adapters/types";

export const GET = api(async ({ user, params, url }) => {
  const { row, role } = await loadConnection(params.id, user.id, "viewer");
  const ref = targetFromUrl(url);
  const started = Date.now();
  try {
    const adapter = await getAdapter(row, ref.database);
    const res = await adapter.getRecords(ref, recordQueryFromUrl(url));
    return { ...res, durationMs: Date.now() - started, readOnlyConnection: row.readOnly, role, fetchedAt: new Date().toISOString() };
  } catch (e) {
    if (e instanceof ApiError) throw e;
    const ex = explainDbError(e);
    throw new ApiError(400, ex.message, ex.hint, ex.code);
  }
});

async function mutate(
  row: ConnectionRow,
  role: Role,
  userId: string,
  ref: TargetRef & { database?: string },
  op: "INSERT" | "UPDATE" | "DELETE",
  cols: string[],
  fn: (adapter: Awaited<ReturnType<typeof getAdapter>>) => Promise<{ affected: number } & Record<string, unknown>>,
) {
  assertWritable(row, role);
  const adapter = await getAdapter(row, ref.database);
  const started = Date.now();
  try {
    const out = await fn(adapter);
    await logQuery({
      workspaceId: row.workspaceId, connectionId: row.id, userId, operation: op, source: "editor",
      language: row.provider === "mongodb" ? "mongo" : "sql", statement: opLabel(row.provider, op, ref, cols),
      database: ref.database ?? row.databaseName, status: "success", durationMs: Date.now() - started, rowCount: out.affected,
    });
    publishChange(row.id, "datadock", { operation: op, table: ref.name });
    return { ...out, durationMs: Date.now() - started };
  } catch (e) {
    const ex = e instanceof ApiError ? { message: e.message, hint: e.hint, code: e.code } : explainDbError(e);
    await logQuery({
      workspaceId: row.workspaceId, connectionId: row.id, userId, operation: op, source: "editor",
      language: row.provider === "mongodb" ? "mongo" : "sql", statement: opLabel(row.provider, op, ref, cols),
      database: ref.database ?? row.databaseName, status: "error", durationMs: Date.now() - started, error: ex.message,
    });
    throw e instanceof ApiError ? e : new ApiError(400, ex.message, ex.hint, ex.code);
  }
}

const keySchema = z.record(z.string(), z.unknown());

export const POST = api(async ({ req, user, params }) => {
  const { row, role } = await loadConnection(params.id, user.id, "editor");
  const b = await body(req, z.object({ ref: refSchema, values: z.record(z.string(), z.unknown()) }));
  return mutate(row, role, user.id, b.ref, "INSERT", Object.keys(b.values), (a) => a.insertRecord(b.ref, b.values));
});

export const PATCH = api(async ({ req, user, params }) => {
  const { row, role } = await loadConnection(params.id, user.id, "editor");
  const b = await body(req, z.object({ ref: refSchema, key: keySchema, values: z.record(z.string(), z.unknown()), unset: z.array(z.string()).max(200).optional() }));
  return mutate(row, role, user.id, b.ref, "UPDATE", [...Object.keys(b.values), ...(b.unset ?? [])], (a) => a.updateRecord(b.ref, b.key, b.values, b.unset));
});

export const DELETE = api(async ({ req, user, params }) => {
  const { row, role } = await loadConnection(params.id, user.id, "editor");
  const b = await body(req, z.object({ ref: refSchema, keys: z.array(keySchema).min(1).max(500), confirm: z.literal(true) }));
  return mutate(row, role, user.id, b.ref, "DELETE", [], (a) => a.deleteRecords(b.ref, b.keys));
});
