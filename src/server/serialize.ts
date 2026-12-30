/** Convert driver values (Date, bigint, Buffer, ...) into JSON-safe values for the browser. */
export function toJsonSafe(v: unknown, depth = 0): unknown {
  if (v === null || v === undefined) return null;
  if (typeof v === "bigint") return v.toString();
  if (typeof v === "number") return Number.isFinite(v) ? v : String(v);
  if (typeof v === "string" || typeof v === "boolean") return v;
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v.toISOString();
  if (Buffer.isBuffer(v) || v instanceof Uint8Array) {
    const b = Buffer.from(v);
    return `\\x${b.subarray(0, 48).toString("hex")}${b.length > 48 ? `… (${b.length} bytes)` : ""}`;
  }
  if (depth > 12) return "[nested too deep]";
  if (Array.isArray(v)) return v.map((x) => toJsonSafe(x, depth + 1));
  if (typeof v === "object") {
    const o: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(v as Record<string, unknown>)) o[k] = toJsonSafe(val, depth + 1);
    return o;
  }
  return String(v);
}

export function escapeLike(s: string): string {
  return s.replace(/[\\%_]/g, (m) => "\\" + m);
}

export function pickKind(dataType: string): import("./adapters/types").ColumnKind {
  const t = dataType.toLowerCase();
  if (/\[\]$|^array/.test(t)) return "array";
  if (/^(tinyint\(1\)|bool)/.test(t)) return "boolean";
  if (/^(smallint|integer|int|bigint|tinyint|mediumint|serial|bigserial|smallserial|int2|int4|int8|year)/.test(t)) return "integer";
  if (/^(numeric|decimal|real|double|float|money|number)/.test(t)) return "number";
  if (/^(timestamp|datetime)/.test(t)) return "datetime";
  if (/^date/.test(t)) return "date";
  if (/^time/.test(t)) return "time";
  if (/^(json|jsonb)/.test(t)) return "json";
  if (/^uuid/.test(t)) return "uuid";
  if (/^(bytea|blob|binary|varbinary|longblob|mediumblob|tinyblob)/.test(t)) return "binary";
  if (/^enum/.test(t)) return "enum";
  if (/^(char|varchar|text|character|citext|tinytext|mediumtext|longtext|name|set|string)/.test(t)) return "text";
  return "unknown";
}
