import { z } from "zod";
import { api, body } from "@/server/http";
import { ApiError } from "@/server/errors";
import { getAdapter, loadConnection } from "@/server/connections";
import { refSchema } from "@/server/helpers";
import { runOrPreflight, limits } from "@/server/query-service";
import { logQuery } from "@/server/audit";

const source = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("table"),
    ref: refSchema,
    x: z.string().min(1).max(256),
    y: z.string().max(256).optional(),
    agg: z.enum(["count", "sum", "avg", "min", "max", "none"]),
    bucket: z.enum(["none", "day", "month", "year"]).default("none"),
    limit: z.number().int().min(1).max(5000).default(200),
  }),
  z.object({ kind: z.literal("query"), statement: z.string().min(1).max(50_000), database: z.string().max(256).optional() }),
]);

/** Chart data is always produced by a read-only query against the live database. */
export const POST = api(async ({ req, user, params }) => {
  const b = await body(req, z.object({ source }));
  const { row, role } = await loadConnection(params.id, user.id, "viewer");
  const s = b.source;
  const lang = row.provider === "mongodb" ? "mongo" : "sql";
  if (s.kind === "query") {
    const r = await runOrPreflight({ row, role, userId: user.id, language: lang, statement: s.statement, database: s.database, limit: 5000, source: "viz" });
    if ("requiresConfirmation" in r) throw new ApiError(400, "Charts can only be built from read-only queries.");
    return r;
  }
  const adapter = await getAdapter(row, s.ref.database);
  const st = await adapter.getStructure(s.ref);
  const has = (c: string) => st.columns.some((x) => x.name === c);
  if (!has(s.x) || (s.y && !has(s.y))) throw new ApiError(400, "Unknown column selected.");
  if (s.agg !== "count" && s.agg !== "none" && !s.y) throw new ApiError(400, "Choose a value column for this aggregation.");
  const xKind = st.columns.find((c) => c.name === s.x)!.kind;
  const isDate = xKind === "date" || xKind === "datetime";
  const { timeoutMs } = limits();
  const started = Date.now();
  let statement: string;
  if (row.provider === "mongodb") {
    const xExpr = isDate && s.bucket !== "none" ? { $dateToString: { format: s.bucket === "day" ? "%Y-%m-%d" : s.bucket === "month" ? "%Y-%m" : "%Y", date: `$${s.x}` } } : `$${s.x}`;
    const acc = s.agg === "count" || !s.y ? { $sum: 1 } : { [`$${s.agg === "none" ? "first" : s.agg}`]: `$${s.y}` };
    const pipeline = [{ $group: { _id: xExpr, y: acc } }, { $sort: { _id: 1 } }, { $limit: s.limit }, { $project: { _id: 0, x: "$_id", y: 1 } }];
    statement = JSON.stringify({ collection: s.ref.name, operation: "aggregate", pipeline });
  } else {
    const pg = row.provider === "postgres";
    const q = (id: string) => (pg ? `"${id.replace(/"/g, '""')}"` : "`" + id.replace(/`/g, "``") + "`");
    const tn = pg ? `${q(s.ref.schema || "public")}.${q(s.ref.name)}` : `${q(s.ref.database || row.databaseName)}.${q(s.ref.name)}`;
    const fmt = s.bucket === "day" ? ["YYYY-MM-DD", "%Y-%m-%d"] : s.bucket === "month" ? ["YYYY-MM", "%Y-%m"] : ["YYYY", "%Y"];
    const xe = isDate && s.bucket !== "none" ? (pg ? `to_char(${q(s.x)}, '${fmt[0]}')` : `DATE_FORMAT(${q(s.x)}, '${fmt[1]}')`) : q(s.x);
    if (s.agg === "none") statement = `SELECT ${xe} AS x${s.y ? `, ${q(s.y)} AS y` : ""} FROM ${tn} LIMIT ${s.limit}`;
    else {
      const ye = s.agg === "count" ? (s.y ? `COUNT(${q(s.y)})` : "COUNT(*)") : `${s.agg.toUpperCase()}(${q(s.y!)})`;
      statement = `SELECT ${xe} AS x, ${ye} AS y FROM ${tn} GROUP BY ${xe} ORDER BY ${xe} LIMIT ${s.limit}`;
    }
  }
  const result = await adapter.executeQuery(statement, { mode: "read", limit: s.limit, timeoutMs });
  await logQuery({ workspaceId: row.workspaceId, connectionId: row.id, userId: user.id, operation: "CHART", source: "viz", language: lang, statement, database: s.ref.database ?? row.databaseName, status: "success", durationMs: Date.now() - started, rowCount: result.rowCount });
  return result;
});
