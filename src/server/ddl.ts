import { z } from "zod";
import type { Provider } from "./adapters/types";
import { ApiError } from "./errors";

/** Generates DDL from validated, structured input. Identifiers are quoted and types come from an allowlist. */

const IDENT = /^[A-Za-z_][A-Za-z0-9_]{0,62}$/;
const ident = z.string().regex(IDENT, "Use letters, digits and underscores; start with a letter or underscore (max 63 chars).");
const anyIdent = z.string().min(1).max(128);

const PG_TYPES = ["integer", "bigint", "smallint", "text", "varchar", "char", "boolean", "numeric", "real", "double precision", "date", "time", "timestamp", "timestamptz", "uuid", "json", "jsonb", "bytea"] as const;
const MY_TYPES = ["int", "bigint", "smallint", "tinyint", "text", "longtext", "varchar", "char", "boolean", "decimal", "float", "double", "date", "time", "datetime", "timestamp", "json", "blob"] as const;
export const TYPE_OPTIONS = { postgres: [...PG_TYPES], mysql: [...MY_TYPES], mariadb: [...MY_TYPES] };

const colType = z.object({
  type: z.string(),
  length: z.coerce.number().int().min(1).max(65535).optional(),
  precision: z.coerce.number().int().min(1).max(65).optional(),
  scale: z.coerce.number().int().min(0).max(30).optional(),
});
const defaultSpec = z
  .object({ kind: z.enum(["none", "null", "string", "number", "boolean", "now", "uuid"]), value: z.union([z.string(), z.number(), z.boolean()]).optional() })
  .default({ kind: "none" });

const column = z.object({
  name: ident,
  type: colType,
  nullable: z.boolean().default(true),
  default: defaultSpec,
  primary: z.boolean().default(false),
  unique: z.boolean().default(false),
  autoIncrement: z.boolean().default(false),
});
type Col = z.infer<typeof column>;

const tref = z.object({ schema: z.string().max(128).optional(), table: anyIdent });

export const ddlOp = z.discriminatedUnion("op", [
  z.object({ op: z.literal("createTable"), schema: z.string().max(128).optional(), table: ident, columns: z.array(column).min(1).max(100) }),
  z.object({ op: z.literal("dropTable") }).extend(tref.shape),
  z.object({ op: z.literal("addColumn"), column }).extend(tref.shape),
  z.object({ op: z.literal("dropColumn"), column: anyIdent }).extend(tref.shape),
  z.object({ op: z.literal("renameColumn"), from: anyIdent, to: ident }).extend(tref.shape),
  z.object({ op: z.literal("alterColumn"), column: anyIdent, type: colType, nullable: z.boolean(), default: defaultSpec }).extend(tref.shape),
  z.object({ op: z.literal("createIndex"), name: ident, columns: z.array(anyIdent).min(1).max(16), unique: z.boolean().default(false) }).extend(tref.shape),
  z.object({ op: z.literal("dropIndex"), name: anyIdent }).extend(tref.shape),
  z.object({ op: z.literal("addUnique"), name: ident, columns: z.array(anyIdent).min(1).max(16) }).extend(tref.shape),
  z.object({ op: z.literal("addForeignKey"), name: ident, columns: z.array(anyIdent).min(1).max(8), refSchema: z.string().max(128).optional(), refTable: anyIdent, refColumns: z.array(anyIdent).min(1).max(8), onDelete: z.enum(["NO ACTION", "CASCADE", "SET NULL", "RESTRICT"]).default("NO ACTION") }).extend(tref.shape),
  z.object({ op: z.literal("dropConstraint"), name: anyIdent, kind: z.enum(["foreignKey", "other"]).default("other") }).extend(tref.shape),
]);
export type DdlOp = z.infer<typeof ddlOp>;

export const mongoDdlOp = z.discriminatedUnion("op", [
  z.object({ op: z.literal("createCollection"), name: z.string().regex(/^[A-Za-z0-9_.\-]{1,120}$/).refine((s) => !s.startsWith("system."), "Reserved prefix") }),
  z.object({ op: z.literal("dropCollection"), name: z.string().regex(/^[A-Za-z0-9_.\-]{1,120}$/) }),
  z.object({ op: z.literal("createIndex"), collection: z.string().regex(/^[A-Za-z0-9_.\-]{1,120}$/), keys: z.record(z.string(), z.union([z.literal(1), z.literal(-1)])), unique: z.boolean().default(false), name: z.string().max(120).optional() }),
  z.object({ op: z.literal("dropIndex"), collection: z.string().regex(/^[A-Za-z0-9_.\-]{1,120}$/), name: z.string().max(120) }),
]);
export type MongoDdlOp = z.infer<typeof mongoDdlOp>;

export function describeDdl(op: DdlOp | MongoDdlOp): { destructive: boolean; summary: string } {
  const destructive = ["dropTable", "dropColumn", "dropIndex", "dropConstraint", "dropCollection", "alterColumn"].includes(op.op);
  return { destructive, summary: op.op };
}

function q(p: Provider, id: string) {
  return p === "postgres" ? `"${id.replace(/"/g, '""')}"` : "`" + id.replace(/`/g, "``") + "`";
}
function tbl(p: Provider, schema: string | undefined, table: string, defaultDb?: string) {
  if (p === "postgres") return `${q(p, schema || "public")}.${q(p, table)}`;
  return defaultDb ? `${q(p, defaultDb)}.${q(p, table)}` : q(p, table);
}

function typeSql(p: Provider, t: z.infer<typeof colType>, c?: { autoIncrement?: boolean }): string {
  const allowed: readonly string[] = p === "postgres" ? PG_TYPES : MY_TYPES;
  const base = t.type.toLowerCase();
  if (!allowed.includes(base)) throw new ApiError(400, `Type "${t.type}" is not supported for this database.`);
  if (base === "varchar" || base === "char") return `${base}(${t.length ?? (base === "char" ? 1 : 255)})`;
  if (base === "numeric" || base === "decimal") return `${base}(${t.precision ?? 10},${t.scale ?? 0})`;
  void c;
  return base;
}

function defaultSql(p: Provider, d: z.infer<typeof defaultSpec>): string | null {
  switch (d.kind) {
    case "none": return null;
    case "null": return "NULL";
    case "boolean": return d.value === true || d.value === "true" ? "TRUE" : "FALSE";
    case "number": {
      const n = Number(d.value);
      if (!Number.isFinite(n)) throw new ApiError(400, "Default value must be a number.");
      return String(n);
    }
    case "string": {
      const s = String(d.value ?? "");
      return `'${s.replace(/'/g, "''").replace(/\\/g, p === "postgres" ? "\\" : "\\\\")}'`;
    }
    case "now": return p === "postgres" ? "now()" : "CURRENT_TIMESTAMP";
    case "uuid": return p === "postgres" ? "gen_random_uuid()" : "(UUID())";
  }
}

function colDef(p: Provider, c: Col): string {
  let type = typeSql(p, c.type);
  const parts: string[] = [];
  if (c.autoIncrement) {
    if (p === "postgres") {
      if (!["integer", "bigint", "smallint"].includes(type)) throw new ApiError(400, "Auto-increment needs an integer column.");
      parts.push(q(p, c.name), type, "GENERATED BY DEFAULT AS IDENTITY");
      if (!c.nullable || c.primary) parts.push("NOT NULL");
      return parts.join(" ");
    }
    if (!["int", "bigint", "smallint", "tinyint"].includes(type)) throw new ApiError(400, "Auto-increment needs an integer column.");
    parts.push(q(p, c.name), type, "NOT NULL AUTO_INCREMENT");
    return parts.join(" ");
  }
  parts.push(q(p, c.name), type);
  if (!c.nullable || c.primary) parts.push("NOT NULL");
  const d = defaultSql(p, c.default);
  if (d !== null) parts.push("DEFAULT", d);
  if (c.unique && !c.primary) parts.push("UNIQUE");
  return parts.join(" ");
}

export function buildDdl(p: Provider, op: DdlOp, defaultDb?: string): string[] {
  if (p === "mongodb") throw new ApiError(400, "Relational DDL does not apply to MongoDB.");
  switch (op.op) {
    case "createTable": {
      const names = new Set<string>();
      for (const c of op.columns) {
        if (names.has(c.name)) throw new ApiError(400, `Duplicate column name "${c.name}".`);
        names.add(c.name);
      }
      const pk = op.columns.filter((c) => c.primary).map((c) => q(p, c.name));
      const defs = op.columns.map((c) => colDef(p, c));
      if (pk.length) defs.push(`PRIMARY KEY (${pk.join(", ")})`);
      return [`CREATE TABLE ${tbl(p, op.schema, op.table, defaultDb)} (\n  ${defs.join(",\n  ")}\n)`];
    }
    case "dropTable":
      return [`DROP TABLE ${tbl(p, op.schema, op.table, defaultDb)}`];
    case "addColumn":
      return [`ALTER TABLE ${tbl(p, op.schema, op.table, defaultDb)} ADD COLUMN ${colDef(p, op.column)}`];
    case "dropColumn":
      return [`ALTER TABLE ${tbl(p, op.schema, op.table, defaultDb)} DROP COLUMN ${q(p, op.column)}`];
    case "renameColumn":
      return [`ALTER TABLE ${tbl(p, op.schema, op.table, defaultDb)} RENAME COLUMN ${q(p, op.from)} TO ${q(p, op.to)}`];
    case "alterColumn": {
      const t = tbl(p, op.schema, op.table, defaultDb);
      const type = typeSql(p, op.type);
      const d = defaultSql(p, op.default);
      if (p === "postgres") {
        const col = q(p, op.column);
        return [
          `ALTER TABLE ${t} ALTER COLUMN ${col} TYPE ${type} USING ${col}::${type}`,
          `ALTER TABLE ${t} ALTER COLUMN ${col} ${op.nullable ? "DROP NOT NULL" : "SET NOT NULL"}`,
          d === null ? `ALTER TABLE ${t} ALTER COLUMN ${col} DROP DEFAULT` : `ALTER TABLE ${t} ALTER COLUMN ${col} SET DEFAULT ${d}`,
        ];
      }
      return [`ALTER TABLE ${t} MODIFY COLUMN ${q(p, op.column)} ${type} ${op.nullable ? "NULL" : "NOT NULL"}${d !== null ? " DEFAULT " + d : ""}`];
    }
    case "createIndex":
      return [`CREATE ${op.unique ? "UNIQUE " : ""}INDEX ${q(p, op.name)} ON ${tbl(p, op.schema, op.table, defaultDb)} (${op.columns.map((c) => q(p, c)).join(", ")})`];
    case "dropIndex":
      return p === "postgres"
        ? [`DROP INDEX ${q(p, op.schema || "public")}.${q(p, op.name)}`]
        : [`DROP INDEX ${q(p, op.name)} ON ${tbl(p, op.schema, op.table, defaultDb)}`];
    case "addUnique":
      return [`ALTER TABLE ${tbl(p, op.schema, op.table, defaultDb)} ADD CONSTRAINT ${q(p, op.name)} UNIQUE (${op.columns.map((c) => q(p, c)).join(", ")})`];
    case "addForeignKey":
      return [
        `ALTER TABLE ${tbl(p, op.schema, op.table, defaultDb)} ADD CONSTRAINT ${q(p, op.name)} FOREIGN KEY (${op.columns.map((c) => q(p, c)).join(", ")}) REFERENCES ${tbl(p, op.refSchema ?? op.schema, op.refTable, defaultDb)} (${op.refColumns.map((c) => q(p, c)).join(", ")}) ON DELETE ${op.onDelete}`,
      ];
    case "dropConstraint":
      if (p === "postgres") return [`ALTER TABLE ${tbl(p, op.schema, op.table, defaultDb)} DROP CONSTRAINT ${q(p, op.name)}`];
      return [`ALTER TABLE ${tbl(p, op.schema, op.table, defaultDb)} DROP ${op.kind === "foreignKey" ? "FOREIGN KEY" : "CONSTRAINT"} ${q(p, op.name)}`];
  }
}
