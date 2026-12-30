import { z } from "zod";
import { logQuery } from "@/server/audit";
import { ApiError, explainDbError } from "@/server/errors";
import { api, body } from "@/server/http";
import { assertWritable, getAdapter, loadConnection } from "@/server/connections";
import { opLabel, refSchema } from "@/server/helpers";
import { publishChange } from "@/server/realtime";
import type { ColumnInfo } from "@/server/adapters/types";

const schema = z.object({
  ref: refSchema,
  rows: z.array(z.record(z.string(), z.unknown())).min(1).max(1000),
  /** validateOnly runs the full validation pass without writing anything. */
  validateOnly: z.boolean().default(false),
  confirm: z.boolean().optional(),
});

function validateRow(row: Record<string, unknown>, cols: ColumnInfo[]): string | null {
  for (const k of Object.keys(row)) if (!cols.some((c) => c.name === k)) return `Unknown column "${k}"`;
  for (const c of cols) {
    const v = row[c.name];
    const empty = v === undefined || v === null || v === "";
    if (empty) {
      if (c.required && !c.isGenerated) return `"${c.name}" is required`;
      continue;
    }
    const s = String(v);
    if (c.kind === "integer" && !/^-?\d+$/.test(s)) return `"${c.name}" must be a whole number (got "${s.slice(0, 30)}")`;
    if (c.kind === "number" && Number.isNaN(Number(s))) return `"${c.name}" must be a number (got "${s.slice(0, 30)}")`;
    if (c.kind === "boolean" && !/^(true|false|1|0|t|f|yes|no)$/i.test(s)) return `"${c.name}" must be true or false`;
    if ((c.kind === "date" || c.kind === "datetime") && Number.isNaN(Date.parse(s))) return `"${c.name}" is not a valid date (got "${s.slice(0, 30)}")`;
    if (c.kind === "json" && typeof v === "string") {
      try { JSON.parse(v); } catch { return `"${c.name}" is not valid JSON`; }
    }
    if (c.kind === "enum" && c.enumValues && !c.enumValues.includes(s)) return `"${c.name}" must be one of: ${c.enumValues.join(", ")}`;
    if (c.maxLength && c.kind === "text" && s.length > c.maxLength) return `"${c.name}" is longer than ${c.maxLength} characters`;
  }
  return null;
}

function normalize(row: Record<string, unknown>, cols: ColumnInfo[]) {
  const out: Record<string, unknown> = {};
  for (const c of cols) {
    const v = row[c.name];
    if (v === undefined || v === "") continue;
    if (c.kind === "boolean" && typeof v === "string") out[c.name] = /^(true|1|t|yes)$/i.test(v);
    else if (c.kind === "json" && typeof v === "string") out[c.name] = JSON.parse(v);
    else out[c.name] = v;
  }
  return out;
}

/** Imports one batch (≤1000 rows). The client streams larger files in several batches. */
export const POST = api(
  async ({ req, user, params }) => {
    const b = await body(req, schema);
    const { row, role } = await loadConnection(params.id, user.id, b.validateOnly ? "viewer" : "editor");
    if (!b.validateOnly) {
      assertWritable(row, role);
      if (!b.confirm) throw new ApiError(400, "Import must be confirmed.");
    }
    const adapter = await getAdapter(row, b.ref.database);
    const st = await adapter.getStructure(b.ref);
    if (!st.editable && !b.validateOnly) throw new ApiError(400, st.editableReason ?? "This object cannot be imported into.");
    const errors: { index: number; error: string }[] = [];
    const valid: { index: number; values: Record<string, unknown> }[] = [];
    b.rows.forEach((r, index) => {
      const e = row.provider === "mongodb" ? null : validateRow(r, st.columns);
      if (e) errors.push({ index, error: e });
      else valid.push({ index, values: row.provider === "mongodb" ? r : normalize(r, st.columns) });
    });
    if (b.validateOnly) return { validated: b.rows.length, errors, inserted: 0 };
    const started = Date.now();
    let inserted = 0;
    for (const v of valid) {
      try {
        await adapter.insertRecord(b.ref, v.values);
        inserted++;
      } catch (e) {
        errors.push({ index: v.index, error: e instanceof ApiError ? e.message : explainDbError(e).message });
      }
    }
    await logQuery({
      workspaceId: row.workspaceId, connectionId: row.id, userId: user.id, operation: "IMPORT", source: "editor",
      language: row.provider === "mongodb" ? "mongo" : "sql", statement: opLabel(row.provider, "INSERT", b.ref, st.columns.map((c) => c.name)) + ` ×${b.rows.length}`,
      database: b.ref.database ?? row.databaseName, status: errors.length && !inserted ? "error" : "success", durationMs: Date.now() - started, rowCount: inserted,
      error: errors.length ? `${errors.length} row(s) failed` : null,
    });
    if (inserted) publishChange(row.id, "datadock", { operation: "IMPORT", table: b.ref.name });
    return { validated: b.rows.length, inserted, errors: errors.sort((x, y) => x.index - y.index).slice(0, 200), failed: errors.length };
  },
  { rate: { key: "import", limit: 120, windowMs: 60_000 } },
);
