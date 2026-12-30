import type { ColumnInfo } from "@/lib/types";

/** Unwrap MongoDB Extended JSON wrappers for display and editing. */
export function unwrap(v: unknown): unknown {
  if (v && typeof v === "object" && !Array.isArray(v)) {
    const o = v as Record<string, unknown>;
    const keys = Object.keys(o);
    if (keys.length === 1) {
      if ("$oid" in o) return o.$oid;
      if ("$date" in o) return typeof o.$date === "object" ? unwrap(o.$date) : o.$date;
      if ("$numberLong" in o) return o.$numberLong;
      if ("$numberInt" in o) return o.$numberInt;
      if ("$numberDecimal" in o) return o.$numberDecimal;
      if ("$numberDouble" in o) return o.$numberDouble;
    }
  }
  return v;
}

export function isComplex(v: unknown): boolean {
  const u = unwrap(v);
  return u !== null && typeof u === "object";
}

export function cellText(v: unknown): string {
  const u = unwrap(v);
  if (u === null || u === undefined) return "";
  if (typeof u === "object") return JSON.stringify(u);
  return String(u);
}

export function previewText(v: unknown, max = 120): string {
  const t = cellText(v);
  return t.length > max ? t.slice(0, max) + "…" : t;
}

export const COMPLEX_KINDS = new Set(["json", "array"]);

export function needsJsonEditor(col: ColumnInfo, v: unknown): boolean {
  return COMPLEX_KINDS.has(col.kind) || (col.kind === "unknown" && isComplex(v));
}

export interface ParseResult {
  ok: boolean;
  value?: unknown;
  error?: string;
}

/** Convert user input into a value appropriate for the column type. Validates before anything is sent. */
export function parseInput(col: ColumnInfo, raw: string | boolean | null, opts: { isMongo: boolean }): ParseResult {
  if (raw === null) return col.nullable || opts.isMongo ? { ok: true, value: null } : { ok: false, error: `${col.name} cannot be NULL` };
  if (typeof raw === "boolean") return { ok: true, value: raw };
  const s = raw;
  if (s === "" && col.kind !== "text" && col.kind !== "enum" && col.kind !== "unknown") {
    if (col.nullable || opts.isMongo) return { ok: true, value: null };
    return { ok: false, error: `${col.name} is required` };
  }
  switch (col.kind) {
    case "integer":
      if (!/^-?\d+$/.test(s.trim())) return { ok: false, error: `${col.name} must be a whole number` };
      return { ok: true, value: opts.isMongo ? Number(s) : s.trim() };
    case "number":
      if (s.trim() === "" || Number.isNaN(Number(s))) return { ok: false, error: `${col.name} must be a number` };
      return { ok: true, value: opts.isMongo ? Number(s) : s.trim() };
    case "boolean":
      if (!/^(true|false)$/i.test(s)) return { ok: false, error: `${col.name} must be true or false` };
      return { ok: true, value: s.toLowerCase() === "true" };
    case "json":
    case "array":
      try {
        const parsed = JSON.parse(s);
        if (col.kind === "array" && !Array.isArray(parsed)) return { ok: false, error: `${col.name} must be a JSON array` };
        return { ok: true, value: parsed };
      } catch {
        return { ok: false, error: `${col.name} is not valid JSON` };
      }
    case "date":
    case "datetime":
      if (Number.isNaN(Date.parse(s))) return { ok: false, error: `${col.name} is not a valid date` };
      return { ok: true, value: s };
    case "enum":
      if (col.enumValues && s !== "" && !col.enumValues.includes(s)) return { ok: false, error: `${col.name} must be one of ${col.enumValues.join(", ")}` };
      return { ok: true, value: s === "" ? null : s };
    case "unknown":
      if (opts.isMongo) {
        try {
          return { ok: true, value: JSON.parse(s) };
        } catch {
          return { ok: true, value: s };
        }
      }
      return { ok: true, value: s };
    default:
      if (col.maxLength && s.length > col.maxLength) return { ok: false, error: `${col.name} is longer than ${col.maxLength} characters` };
      return { ok: true, value: s };
  }
}
