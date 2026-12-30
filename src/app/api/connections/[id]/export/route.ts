import { logQuery } from "@/server/audit";
import { ApiError } from "@/server/errors";
import { api } from "@/server/http";
import { getAdapter, loadConnection } from "@/server/connections";
import { recordQueryFromUrl, targetFromUrl } from "@/server/helpers";

const MAX_EXPORT = 100_000;

function csvCell(v: unknown): string {
  if (v === null || v === undefined) return "";
  let s = typeof v === "object" ? JSON.stringify(v) : String(v);
  // Neutralise spreadsheet formula injection.
  if (/^[=+@\t\r]/.test(s) || (/^-/.test(s) && !/^-?\d/.test(s))) s = "'" + s;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
function sqlLit(v: unknown): string {
  if (v === null || v === undefined) return "NULL";
  if (typeof v === "number") return Number.isFinite(v) ? String(v) : "NULL";
  if (typeof v === "boolean") return v ? "TRUE" : "FALSE";
  const s = typeof v === "object" ? JSON.stringify(v) : String(v);
  return `'${s.replace(/'/g, "''")}'`;
}

/** Exports the current (filtered, sorted) view. Authorised and paginated server-side; capped at 100k rows. */
export const GET = api(async ({ user, params, url }) => {
  const { row } = await loadConnection(params.id, user.id, "viewer");
  const ref = targetFromUrl(url);
  const format = url.searchParams.get("format") ?? "csv";
  if (!["csv", "json", "sql"].includes(format)) throw new ApiError(400, "Format must be csv, json or sql.");
  if (format === "sql" && row.provider === "mongodb") throw new ApiError(400, "SQL export is not available for MongoDB. Use JSON.");
  const adapter = await getAdapter(row, ref.database);
  const base = recordQueryFromUrl(url);
  const started = Date.now();
  const all: Record<string, unknown>[] = [];
  let columns: string[] = [];
  for (let page = 1; all.length < MAX_EXPORT; page++) {
    const r = await adapter.getRecords(ref, { ...base, page, pageSize: 500 });
    if (page === 1) columns = r.columns.map((c) => c.name);
    all.push(...r.rows);
    if (r.rows.length < 500) break;
  }
  const cols = [...new Set([...columns, ...all.flatMap((r) => Object.keys(r))])];
  let out: string;
  let type: string;
  if (format === "json") {
    out = JSON.stringify(all, null, 2);
    type = "application/json";
  } else if (format === "csv") {
    out = [cols.map(csvCell).join(","), ...all.map((r) => cols.map((c) => csvCell(r[c])).join(","))].join("\r\n");
    type = "text/csv";
  } else {
    const q = (id: string) => (row.provider === "postgres" ? `"${id.replace(/"/g, '""')}"` : "`" + id.replace(/`/g, "``") + "`");
    const tn = row.provider === "postgres" ? `${q(ref.schema || "public")}.${q(ref.name)}` : q(ref.name);
    out = all.map((r) => `INSERT INTO ${tn} (${cols.map(q).join(", ")}) VALUES (${cols.map((c) => sqlLit(r[c])).join(", ")});`).join("\n");
    type = "application/sql";
  }
  await logQuery({
    workspaceId: row.workspaceId, connectionId: row.id, userId: user.id, operation: `EXPORT ${format.toUpperCase()}`, source: "editor",
    language: row.provider === "mongodb" ? "mongo" : "sql", statement: `export ${ref.name} (${all.length} rows)`, database: ref.database ?? row.databaseName,
    status: "success", durationMs: Date.now() - started, rowCount: all.length,
  });
  const safeName = ref.name.replace(/[^A-Za-z0-9_.-]/g, "_");
  return new Response(out, {
    headers: {
      "Content-Type": `${type}; charset=utf-8`,
      "Content-Disposition": `attachment; filename="${safeName}.${format}"`,
      "Cache-Control": "no-store",
      "X-Row-Count": String(all.length),
    },
  });
});
