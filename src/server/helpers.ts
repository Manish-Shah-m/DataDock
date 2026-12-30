import { z } from "zod";
import type { TargetRef, RecordQuery } from "./adapters/types";
import { ApiError } from "./errors";

export function targetFromUrl(url: URL): TargetRef & { database?: string } {
  const name = url.searchParams.get("table") ?? url.searchParams.get("name");
  if (!name || name.length > 256) throw new ApiError(400, "A table or collection name is required.");
  return {
    name,
    schema: url.searchParams.get("schema") || undefined,
    database: url.searchParams.get("database") || undefined,
  };
}

export const filterSchema = z.object({
  column: z.string().min(1).max(256),
  op: z.enum(["eq", "neq", "contains", "startsWith", "endsWith", "gt", "gte", "lt", "lte", "isNull", "notNull"]),
  value: z.string().max(2000).optional(),
});
export const sortSchema = z.object({ column: z.string().min(1).max(256), dir: z.enum(["asc", "desc"]) });

export function recordQueryFromUrl(url: URL): RecordQuery {
  const parse = <T>(key: string, schema: z.ZodType<T>, fallback: T): T => {
    const raw = url.searchParams.get(key);
    if (!raw) return fallback;
    try {
      const r = schema.safeParse(JSON.parse(raw));
      if (r.success) return r.data;
    } catch {}
    throw new ApiError(400, `Invalid "${key}" parameter.`);
  };
  return {
    page: Math.max(1, Number(url.searchParams.get("page")) || 1),
    pageSize: Math.min(500, Math.max(1, Number(url.searchParams.get("pageSize")) || 50)),
    sort: parse("sort", z.array(sortSchema).max(5), []),
    filters: parse("filters", z.array(filterSchema).max(20), []),
    match: url.searchParams.get("match") === "any" ? "any" : "all",
    search: url.searchParams.get("search")?.slice(0, 200) || undefined,
  };
}

export const refSchema = z.object({
  name: z.string().min(1).max(256),
  schema: z.string().max(256).optional(),
  database: z.string().max(256).optional(),
});

export function opLabel(provider: string, op: string, ref: TargetRef, cols: string[] = []) {
  const t = provider === "mongodb" ? ref.name : ref.schema ? `${ref.schema}.${ref.name}` : ref.name;
  return provider === "mongodb"
    ? JSON.stringify({ collection: t, operation: op, fields: cols.slice(0, 30) })
    : `${op} ${op === "INSERT" ? "INTO" : op === "DELETE" ? "FROM" : ""} ${t}${cols.length ? ` (${cols.slice(0, 30).join(", ")})` : ""}`.replace(/\s+/g, " ");
}
