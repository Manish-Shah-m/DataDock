import { Pool, types as pgTypes, type PoolClient } from "pg";
import { SqlBase, type RunResult, type Runner, type TxOptions } from "./sql-base";
import type { ColumnInfo, ConnConfig, ObjectInfo, SchemaGraph, Structure, TargetRef, TestResult } from "./types";
import { pickKind } from "../serialize";

const OID_NAMES: Record<number, string> = {
  16: "bool", 17: "bytea", 20: "int8", 21: "int2", 23: "int4", 25: "text", 114: "json", 700: "float4", 701: "float8",
  1042: "char", 1043: "varchar", 1082: "date", 1083: "time", 1114: "timestamp", 1184: "timestamptz", 1186: "interval",
  1700: "numeric", 2950: "uuid", 3802: "jsonb", 1007: "int4[]", 1009: "text[]", 1015: "varchar[]", 1016: "int8[]",
};
const RAW_STRING_OIDS = new Set([20, 1082, 1083, 1114, 1184, 1266, 1700]);

const SYSTEM_SCHEMAS = `('pg_catalog','information_schema')`;

export class PgAdapter extends SqlBase {
  readonly provider = "postgres" as const;
  readonly likeOp = "ILIKE";
  protected readonly wrapForLimit = true;
  protected readonly returningSupported = true;
  private pool: Pool;

  constructor(cfg: ConnConfig) {
    super(cfg);
    const ssl =
      cfg.ssl === "disable"
        ? false
        : { rejectUnauthorized: cfg.ssl === "verify", servername: cfg.host.match(/^[\d.:]+$/) ? undefined : cfg.host };
    this.pool = new Pool({
      host: cfg.pinnedIp ?? cfg.host,
      port: cfg.port,
      database: cfg.database || "postgres",
      user: cfg.username,
      password: cfg.password,
      ssl,
      max: 4,
      connectionTimeoutMillis: 8000,
      idleTimeoutMillis: 30_000,
      statement_timeout: 30_000,
      application_name: "DataDock",
      types: {
        getTypeParser: ((oid: number, fmt?: "text" | "binary") =>
          RAW_STRING_OIDS.has(oid) ? (v: string) => v : pgTypes.getTypeParser(oid, fmt as "text")) as typeof pgTypes.getTypeParser,
      },
    });
    this.pool.on("error", () => {});
  }

  quote(id: string) {
    return `"${id.replace(/"/g, '""')}"`;
  }
  ph(i: number) {
    return `$${i}`;
  }
  castText(c: string) {
    return `${c}::text`;
  }
  protected tableSql(ref: TargetRef) {
    return `${this.quote(ref.schema || "public")}.${this.quote(ref.name)}`;
  }

  private mk(client: Pick<Pool | PoolClient, "query">): Runner {
    return async (sql, params = [], asArray = false) => {
      const cfg = asArray ? { text: sql, values: params as unknown[], rowMode: "array" as const } : { text: sql, values: params as unknown[] };
      const r = (await client.query(cfg as never)) as unknown;
      const res = (Array.isArray(r) ? r[r.length - 1] : r) as { fields?: { name: string; dataTypeID: number }[]; rows: unknown[]; rowCount: number | null; command: string };
      const fields = (res.fields ?? []).map((f) => {
        const type = OID_NAMES[f.dataTypeID] ?? `oid:${f.dataTypeID}`;
        return { name: f.name, type, kind: pickKind(type) };
      });
      return { fields, rows: res.rows, affected: res.rowCount ?? null, command: res.command } as RunResult;
    };
  }
  protected run: Runner = (sql, params, asArray) => this.mk(this.pool)(sql, params, asArray);

  protected async tx<T>(fn: (run: Runner) => Promise<T>, o: TxOptions): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query(o.readOnly ? "BEGIN READ ONLY" : "BEGIN");
      await client.query(`SET LOCAL statement_timeout = ${Math.floor(o.timeoutMs)}`);
      const out = await fn(this.mk(client));
      await client.query(o.rollback ? "ROLLBACK" : "COMMIT");
      return out;
    } catch (e) {
      try {
        await client.query("ROLLBACK");
      } catch {}
      throw e;
    } finally {
      client.release();
    }
  }

  async testConnection(): Promise<TestResult> {
    const t = Date.now();
    const v = await this.run("SELECT version() AS v, current_database() AS db, current_user AS usr");
    const latencyMs = Date.now() - t;
    const row = v.rows[0] as { v: string; db: string; usr: string };
    const w = await this.run(
      `SELECT EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE c.relkind='r' AND n.nspname NOT IN ${SYSTEM_SCHEMAS} AND has_table_privilege(c.oid,'INSERT')) AS w,
              EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE c.relkind='r' AND n.nspname NOT IN ${SYSTEM_SCHEMAS}) AS has_tables,
              has_database_privilege(current_user, current_database(), 'CONNECT') AS r`,
    );
    const p = w.rows[0] as { w: boolean; has_tables: boolean; r: boolean };
    return {
      ok: true,
      latencyMs,
      serverVersion: row.v.split(" on ")[0],
      database: row.db,
      details: { user: row.usr },
      permissions: { canRead: p.r, canWrite: p.has_tables ? p.w : null, note: p.has_tables ? undefined : "No user tables found to check write privileges against." },
    };
  }

  async listDatabases() {
    const r = await this.run(`SELECT datname FROM pg_database WHERE NOT datistemplate AND has_database_privilege(datname,'CONNECT') ORDER BY 1`);
    return (r.rows as { datname: string }[]).map((x) => x.datname);
  }
  async listSchemas() {
    const r = await this.run(
      `SELECT schema_name FROM information_schema.schemata WHERE schema_name NOT IN ${SYSTEM_SCHEMAS} AND schema_name NOT LIKE 'pg\\_toast%' AND schema_name NOT LIKE 'pg\\_temp%' ORDER BY 1`,
    );
    return (r.rows as { schema_name: string }[]).map((x) => x.schema_name);
  }
  async listObjects(): Promise<ObjectInfo[]> {
    const r = await this.run(
      `SELECT n.nspname AS schema, c.relname AS name, c.relkind AS kind, c.reltuples::bigint AS est, pg_total_relation_size(c.oid) AS size
       FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
       WHERE c.relkind IN ('r','v','m','p','f') AND n.nspname NOT IN ${SYSTEM_SCHEMAS} AND n.nspname NOT LIKE 'pg\\_toast%' AND n.nspname NOT LIKE 'pg\\_temp%'
         AND NOT c.relispartition
       ORDER BY 1,2`,
    );
    return (r.rows as Record<string, string>[]).map((x) => ({
      schema: x.schema,
      name: x.name,
      type: x.kind === "v" ? "view" : x.kind === "m" ? "materialized" : x.kind === "f" ? "foreign" : "table",
      rowEstimate: Number(x.est) >= 0 ? Number(x.est) : null,
      sizeBytes: Number(x.size),
    }));
  }

  protected async fetchStructure(ref: TargetRef): Promise<Structure> {
    const schema = ref.schema || "public";
    const rel = `(quote_ident($1)||'.'||quote_ident($2))::regclass`;
    const kindRow = await this.run(
      `SELECT c.relkind, c.reltuples::bigint AS est FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=$1 AND c.relname=$2`,
      [schema, ref.name],
    );
    const kr = kindRow.rows[0] as { relkind: string; est: string } | undefined;
    if (!kr) return { ref, type: "table", columns: [], primaryKey: [], foreignKeys: [], indexes: [], constraints: [], stats: {}, editable: false };
    const type: ObjectInfo["type"] = kr.relkind === "v" ? "view" : kr.relkind === "m" ? "materialized" : kr.relkind === "f" ? "foreign" : "table";

    const cols = await this.run(
      `SELECT a.attname AS name, format_type(a.atttypid,a.atttypmod) AS data_type, t.typname AS udt, t.typtype AS typtype, t.typcategory AS typcat,
              NOT a.attnotnull AS nullable, pg_get_expr(d.adbin,d.adrelid) AS def, a.attidentity AS ident, a.attgenerated AS gen,
              col_description(a.attrelid,a.attnum) AS comment
       FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_type t ON t.oid=a.atttypid
       LEFT JOIN pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum
       WHERE n.nspname=$1 AND c.relname=$2 AND a.attnum>0 AND NOT a.attisdropped ORDER BY a.attnum`,
      [schema, ref.name],
    );
    const pk = await this.run(
      `SELECT a.attname AS name FROM pg_index i JOIN pg_attribute a ON a.attrelid=i.indrelid AND a.attnum=ANY(i.indkey)
       WHERE i.indrelid=${rel} AND i.indisprimary ORDER BY array_position(i.indkey::int2[], a.attnum)`,
      [schema, ref.name],
    );
    const primaryKey = (pk.rows as { name: string }[]).map((r) => r.name);
    const enums = new Map<string, string[]>();
    const enumTypes = [...new Set((cols.rows as { udt: string; typtype: string }[]).filter((c) => c.typtype === "e").map((c) => c.udt))];
    for (const t of enumTypes) {
      const e = await this.run(`SELECT e.enumlabel AS l FROM pg_enum e JOIN pg_type t ON t.oid=e.enumtypid WHERE t.typname=$1 ORDER BY e.enumsortorder`, [t]);
      enums.set(t, (e.rows as { l: string }[]).map((x) => x.l));
    }
    const columns: ColumnInfo[] = (cols.rows as Record<string, string | boolean>[]).map((c) => {
      const dataType = String(c.data_type);
      const isEnum = c.typtype === "e";
      const identity = c.ident === "a" ? "GENERATED ALWAYS AS IDENTITY" : c.ident === "d" ? "GENERATED BY DEFAULT AS IDENTITY" : null;
      const generated = c.gen === "s" ? `GENERATED ALWAYS AS (${c.def})` : null;
      const def = generated ?? identity ?? (c.def as string | null);
      const isGenerated = !!identity || !!generated || String(c.def ?? "").startsWith("nextval(");
      const kind = isEnum ? "enum" : c.typcat === "A" ? "array" : pickKind(dataType);
      const lenMatch = /\((\d+)\)/.exec(dataType);
      return {
        name: String(c.name),
        dataType,
        kind,
        nullable: Boolean(c.nullable),
        default: def ? String(def) : null,
        isPrimary: primaryKey.includes(String(c.name)),
        isGenerated,
        required: !c.nullable && !def,
        maxLength: lenMatch && kind === "text" ? Number(lenMatch[1]) : null,
        enumValues: isEnum ? enums.get(String(c.udt)) : undefined,
        comment: (c.comment as string | null) ?? null,
      };
    });

    const fks = await this.run(
      `SELECT c.conname AS name,
         (SELECT array_agg(att.attname::text ORDER BY u.ord) FROM unnest(c.conkey) WITH ORDINALITY u(attnum,ord) JOIN pg_attribute att ON att.attrelid=c.conrelid AND att.attnum=u.attnum) AS cols,
         rn.nspname AS ref_schema, rc.relname AS ref_table,
         (SELECT array_agg(att.attname::text ORDER BY u.ord) FROM unnest(c.confkey) WITH ORDINALITY u(attnum,ord) JOIN pg_attribute att ON att.attrelid=c.confrelid AND att.attnum=u.attnum) AS ref_cols,
         c.confdeltype AS del, c.confupdtype AS upd
       FROM pg_constraint c JOIN pg_class rc ON rc.oid=c.confrelid JOIN pg_namespace rn ON rn.oid=rc.relnamespace
       WHERE c.contype='f' AND c.conrelid=${rel}`,
      [schema, ref.name],
    );
    const rule = (x: string) => ({ a: "NO ACTION", r: "RESTRICT", c: "CASCADE", n: "SET NULL", d: "SET DEFAULT" })[x] ?? x;
    const idx = await this.run(
      `SELECT i.relname AS name, ix.indisunique AS uniq, ix.indisprimary AS prim, am.amname AS method, pg_get_indexdef(ix.indexrelid) AS def,
         (SELECT array_agg(a.attname::text ORDER BY k.ord) FROM unnest(ix.indkey::int2[]) WITH ORDINALITY k(attnum,ord) JOIN pg_attribute a ON a.attrelid=ix.indrelid AND a.attnum=k.attnum) AS cols
       FROM pg_index ix JOIN pg_class i ON i.oid=ix.indexrelid JOIN pg_am am ON am.oid=i.relam WHERE ix.indrelid=${rel} ORDER BY i.relname`,
      [schema, ref.name],
    );
    const cons = await this.run(`SELECT conname AS name, contype AS type, pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conrelid=${rel} ORDER BY contype, conname`, [schema, ref.name]);
    const ctype = (t: string) => ({ p: "PRIMARY KEY", f: "FOREIGN KEY", u: "UNIQUE", c: "CHECK", x: "EXCLUDE", t: "TRIGGER" })[t] ?? t;
    const stats = await this.getStatistics(ref).catch(() => ({}));
    const editable = (type === "table") && primaryKey.length > 0;
    return {
      ref: { ...ref, schema },
      type,
      columns,
      primaryKey,
      foreignKeys: (fks.rows as Record<string, unknown>[]).map((f) => ({
        name: String(f.name), columns: f.cols as string[], refSchema: String(f.ref_schema), refTable: String(f.ref_table), refColumns: f.ref_cols as string[],
        onDelete: rule(String(f.del)), onUpdate: rule(String(f.upd)),
      })),
      indexes: (idx.rows as Record<string, unknown>[]).map((i) => ({
        name: String(i.name), columns: (i.cols as string[]) ?? [], unique: Boolean(i.uniq), primary: Boolean(i.prim), method: String(i.method), definition: String(i.def),
      })),
      constraints: (cons.rows as { name: string; type: string; def: string }[]).map((c) => ({ name: c.name, type: ctype(c.type), definition: c.def })),
      stats: { ...stats, rowEstimate: Number(kr.est) >= 0 ? Number(kr.est) : null },
      editable,
      editableReason: type !== "table" ? `${type === "view" ? "Views" : "This object type"} are read-only in the data editor.` : primaryKey.length === 0 ? "This table has no primary key, so rows cannot be edited safely. Add a primary key in the Schema Designer." : undefined,
    };
  }

  async getStatistics(ref?: TargetRef): Promise<Record<string, string | number | null>> {
    if (ref) {
      const schema = ref.schema || "public";
      const r = await this.run(
        `SELECT pg_total_relation_size(c.oid) AS total_size, pg_relation_size(c.oid) AS table_size, pg_indexes_size(c.oid) AS index_size,
                s.n_live_tup, s.n_dead_tup, s.seq_scan, s.idx_scan, s.last_vacuum, s.last_autovacuum, s.last_analyze, s.last_autoanalyze
         FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace LEFT JOIN pg_stat_user_tables s ON s.relid=c.oid
         WHERE n.nspname=$1 AND c.relname=$2`,
        [schema, ref.name],
      );
      const x = (r.rows[0] ?? {}) as Record<string, string | number | null>;
      return { totalSizeBytes: Number(x.total_size ?? 0), tableSizeBytes: Number(x.table_size ?? 0), indexSizeBytes: Number(x.index_size ?? 0), liveRows: x.n_live_tup === null ? null : Number(x.n_live_tup), deadRows: x.n_dead_tup === null ? null : Number(x.n_dead_tup), seqScans: x.seq_scan === null ? null : Number(x.seq_scan), indexScans: x.idx_scan === null ? null : Number(x.idx_scan), lastVacuum: (x.last_autovacuum ?? x.last_vacuum) as string | null, lastAnalyze: (x.last_autoanalyze ?? x.last_analyze) as string | null };
    }
    const r = await this.run(`SELECT pg_database_size(current_database()) AS size, (SELECT count(*) FROM pg_stat_activity WHERE datname=current_database()) AS conns`);
    const x = r.rows[0] as { size: string; conns: string };
    return { databaseSizeBytes: Number(x.size), activeConnections: Number(x.conns) };
  }

  async getSchemaGraph(): Promise<SchemaGraph> {
    const cols = await this.run(
      `SELECT n.nspname AS schema, c.relname AS tbl, c.relkind AS kind, a.attname AS col, format_type(a.atttypid,a.atttypmod) AS type, NOT a.attnotnull AS nullable,
              COALESCE((SELECT true FROM pg_index i WHERE i.indrelid=c.oid AND i.indisprimary AND a.attnum=ANY(i.indkey)),false) AS pk
       FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_attribute a ON a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped
       WHERE c.relkind IN ('r','p','v','m','f') AND NOT c.relispartition AND n.nspname NOT IN ${SYSTEM_SCHEMAS} AND n.nspname NOT LIKE 'pg\\_toast%' AND n.nspname NOT LIKE 'pg\\_temp%'
       ORDER BY 1,2,a.attnum LIMIT 4000`,
    );
    const fks = await this.run(
      `SELECT c.conname AS name, ns.nspname AS s, cl.relname AS t,
         (SELECT array_agg(att.attname::text ORDER BY u.ord) FROM unnest(c.conkey) WITH ORDINALITY u(attnum,ord) JOIN pg_attribute att ON att.attrelid=c.conrelid AND att.attnum=u.attnum) AS cols,
         rn.nspname AS rs, rc.relname AS rt,
         (SELECT array_agg(att.attname::text ORDER BY u.ord) FROM unnest(c.confkey) WITH ORDINALITY u(attnum,ord) JOIN pg_attribute att ON att.attrelid=c.confrelid AND att.attnum=u.attnum) AS rcols
       FROM pg_constraint c JOIN pg_class cl ON cl.oid=c.conrelid JOIN pg_namespace ns ON ns.oid=cl.relnamespace
       JOIN pg_class rc ON rc.oid=c.confrelid JOIN pg_namespace rn ON rn.oid=rc.relnamespace
       WHERE c.contype='f' AND ns.nspname NOT IN ${SYSTEM_SCHEMAS}`,
    );
    const fkCols = new Set<string>();
    const relationships = (fks.rows as Record<string, unknown>[]).map((f) => {
      const from = `${f.s}.${f.t}`;
      for (const c of f.cols as string[]) fkCols.add(`${from}.${c}`);
      return { name: String(f.name), from, fromColumns: f.cols as string[], to: `${f.rs}.${f.rt}`, toColumns: f.rcols as string[] };
    });
    const map = new Map<string, SchemaGraph["tables"][number]>();
    for (const r of cols.rows as Record<string, unknown>[]) {
      const id = `${r.schema}.${r.tbl}`;
      let t = map.get(id);
      if (!t) {
        t = { id, schema: String(r.schema), name: String(r.tbl), type: r.kind === "v" ? "view" : r.kind === "m" ? "materialized" : r.kind === "f" ? "foreign" : "table", columns: [] };
        map.set(id, t);
      }
      t.columns.push({ name: String(r.col), type: String(r.type), pk: Boolean(r.pk), fk: fkCols.has(`${id}.${r.col}`), nullable: Boolean(r.nullable) });
    }
    return { tables: [...map.values()], relationships, inferred: false };
  }

  async fingerprint() {
    // The next transaction id advances whenever any transaction writes; unlike pg_stat counters it is not delayed by stats flushing.
    const r = await this.run(`SELECT txid_snapshot_xmax(txid_current_snapshot())::text AS f`);
    return (r.rows[0] as { f: string }).f;
  }

  async disconnect() {
    await this.pool.end().catch(() => {});
  }
}
