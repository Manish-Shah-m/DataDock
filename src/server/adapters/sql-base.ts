import { ApiError } from "../errors";
import { escapeLike, toJsonSafe } from "../serialize";
import { analyzeSql } from "./sqlsafety";
import type {
  ColumnInfo, ColumnKind, ConnConfig, DatabaseAdapter, ExecOptions, Filter, IndexInfo, ObjectInfo, Provider,
  QueryResult, RecordQuery, RecordsResult, RowKey, SchemaGraph, Structure, TargetRef, TestResult,
} from "./types";

export interface RunResult {
  fields: { name: string; type: string; kind: ColumnKind }[];
  rows: unknown[];
  affected: number | null;
  command?: string;
  insertId?: number | string | bigint;
}
export type Runner = (sql: string, params?: unknown[], asArray?: boolean) => Promise<RunResult>;
export interface TxOptions {
  readOnly: boolean;
  timeoutMs: number;
  /** Always roll back at the end (read mode and dry runs). */
  rollback?: boolean;
}

/** Shared relational logic. Providers implement quoting, metadata queries and transactions. */
export abstract class SqlBase implements DatabaseAdapter {
  abstract readonly provider: Provider;
  protected structCache = new Map<string, { at: number; value: Structure }>();
  constructor(protected cfg: ConnConfig) {}

  abstract quote(id: string): string;
  abstract ph(i: number): string;
  abstract castText(qcol: string): string;
  abstract readonly likeOp: string;
  protected abstract readonly wrapForLimit: boolean;
  protected abstract run: Runner;
  protected abstract tx<T>(fn: (run: Runner) => Promise<T>, o: TxOptions): Promise<T>;
  protected abstract tableSql(ref: TargetRef): string;
  protected abstract fetchStructure(ref: TargetRef): Promise<Structure>;
  abstract testConnection(): Promise<TestResult>;
  abstract listDatabases(): Promise<string[]>;
  abstract listSchemas(): Promise<string[]>;
  abstract listObjects(): Promise<ObjectInfo[]>;
  abstract getSchemaGraph(): Promise<SchemaGraph>;
  abstract getStatistics(ref?: TargetRef): Promise<Record<string, string | number | null>>;
  abstract fingerprint(): Promise<string>;
  abstract disconnect(): Promise<void>;
  protected abstract returningSupported: boolean;

  async ping(): Promise<number> {
    const t = Date.now();
    await this.run("SELECT 1");
    return Date.now() - t;
  }

  invalidate() {
    this.structCache.clear();
  }

  async getStructure(ref: TargetRef): Promise<Structure> {
    const key = `${ref.schema ?? ""}.${ref.name}`;
    const hit = this.structCache.get(key);
    if (hit && Date.now() - hit.at < 20_000) return hit.value;
    const value = await this.fetchStructure(ref);
    if (value.columns.length === 0) throw new ApiError(404, `"${ref.name}" was not found in the connected database.`, "It may have been dropped or renamed. Refresh the Explorer.");
    this.structCache.set(key, { at: Date.now(), value });
    return value;
  }

  async getIndexes(ref: TargetRef) {
    return (await this.getStructure(ref)).indexes;
  }
  async getRelationships() {
    return (await this.getSchemaGraph()).relationships;
  }

  protected buildWhere(st: Structure, q: Pick<RecordQuery, "filters" | "match" | "search">, params: unknown[]): string {
    const cols = new Map(st.columns.map((c) => [c.name, c]));
    const conds: string[] = [];
    for (const f of q.filters) {
      const col = cols.get(f.column);
      if (!col) throw new ApiError(400, `Unknown column "${f.column}".`);
      conds.push(this.condition(col, f, params));
    }
    let where = conds.join(q.match === "any" ? " OR " : " AND ");
    if (conds.length > 1 && q.match === "any") where = `(${where})`;
    const search = q.search?.trim();
    if (search) {
      const ors: string[] = [];
      for (const c of st.columns.filter((c) => c.kind !== "binary").slice(0, 40)) {
        params.push(`%${escapeLike(search)}%`);
        ors.push(`${this.castText(this.quote(c.name))} ${this.likeOp} ${this.ph(params.length)}`);
      }
      if (ors.length) where = where ? `${where} AND (${ors.join(" OR ")})` : `(${ors.join(" OR ")})`;
    }
    return where ? ` WHERE ${where}` : "";
  }

  private condition(col: ColumnInfo, f: Filter, params: unknown[]): string {
    const qc = this.quote(col.name);
    const val = f.value ?? "";
    const textual = col.kind === "json" || col.kind === "array" || col.kind === "unknown";
    const lhs = textual ? this.castText(qc) : qc;
    const bind = (v: unknown) => {
      params.push(v);
      return this.ph(params.length);
    };
    switch (f.op) {
      case "isNull": return `${qc} IS NULL`;
      case "notNull": return `${qc} IS NOT NULL`;
      case "eq": return `${lhs} = ${bind(val)}`;
      case "neq": return `${lhs} <> ${bind(val)}`;
      case "gt": return `${lhs} > ${bind(val)}`;
      case "gte": return `${lhs} >= ${bind(val)}`;
      case "lt": return `${lhs} < ${bind(val)}`;
      case "lte": return `${lhs} <= ${bind(val)}`;
      case "contains": return `${this.castText(qc)} ${this.likeOp} ${bind(`%${escapeLike(val)}%`)}`;
      case "startsWith": return `${this.castText(qc)} ${this.likeOp} ${bind(`${escapeLike(val)}%`)}`;
      case "endsWith": return `${this.castText(qc)} ${this.likeOp} ${bind(`%${escapeLike(val)}`)}`;
    }
  }

  async getRecords(ref: TargetRef, q: RecordQuery): Promise<RecordsResult> {
    const st = await this.getStructure(ref);
    const params: unknown[] = [];
    const where = this.buildWhere(st, q, params);
    const names = new Set(st.columns.map((c) => c.name));
    const sorts = (q.sort.length ? q.sort : st.primaryKey.map((c) => ({ column: c, dir: "asc" as const })))
      .filter((s) => names.has(s.column))
      .map((s) => `${this.quote(s.column)} ${s.dir === "desc" ? "DESC" : "ASC"}`);
    const order = sorts.length ? ` ORDER BY ${sorts.join(", ")}` : "";
    const pageSize = Math.min(Math.max(q.pageSize, 1), 500);
    const offset = Math.max(q.page - 1, 0) * pageSize;
    const from = this.tableSql(ref);
    const res = await this.run(`SELECT * FROM ${from}${where}${order} LIMIT ${pageSize} OFFSET ${offset}`, params);
    const rows = (res.rows as Record<string, unknown>[]).map((r) => toJsonSafe(r) as Record<string, unknown>);

    let total = 0;
    let totalExact = true;
    const estimate = Number(st.stats.rowEstimate ?? 0);
    if (!where && estimate > 1_000_000) {
      total = estimate;
      totalExact = false;
    } else {
      const cnt = await this.run(`SELECT COUNT(*) AS n FROM ${from}${where}`, params);
      total = Number((cnt.rows[0] as Record<string, unknown>)?.n ?? 0);
    }
    const keys = rows.map((r) => (st.primaryKey.length ? Object.fromEntries(st.primaryKey.map((k) => [k, r[k]])) : null));
    return { columns: st.columns, rows, keys, foreignKeys: st.foreignKeys, total, totalExact, primaryKey: st.primaryKey, editable: st.editable, editableReason: st.editableReason };
  }

  protected coerce(col: ColumnInfo, v: unknown): unknown {
    if (v === undefined) return null;
    if (v === null) return null;
    if (v === "" && col.kind !== "text" && col.kind !== "enum") return null;
    if (col.kind === "json") return typeof v === "string" ? v : JSON.stringify(v);
    if (col.kind === "array" && this.provider !== "postgres") return JSON.stringify(v);
    if (typeof v === "object" && !Array.isArray(v)) return JSON.stringify(v);
    return v;
  }

  private requireEditable(st: Structure) {
    if (!st.editable) throw new ApiError(400, st.editableReason ?? "This object cannot be edited.");
  }

  private keyWhere(st: Structure, key: RowKey, params: unknown[]): string {
    if (!st.primaryKey.length) throw new ApiError(400, "This table has no primary key, so individual rows cannot be addressed safely.");
    return st.primaryKey
      .map((k) => {
        if (!(k in key)) throw new ApiError(400, `Row key is missing primary key column "${k}".`);
        if (key[k] === null) return `${this.quote(k)} IS NULL`;
        params.push(key[k]);
        return `${this.quote(k)} = ${this.ph(params.length)}`;
      })
      .join(" AND ");
  }

  async insertRecord(ref: TargetRef, values: Record<string, unknown>) {
    const st = await this.getStructure(ref);
    this.requireEditable(st);
    const cols = st.columns.filter((c) => c.name in values && values[c.name] !== undefined);
    const unknown = Object.keys(values).filter((k) => !st.columns.some((c) => c.name === k));
    if (unknown.length) throw new ApiError(400, `Unknown column(s): ${unknown.join(", ")}.`);
    const params: unknown[] = [];
    const from = this.tableSql(ref);
    let sql: string;
    if (cols.length === 0) sql = this.provider === "postgres" ? `INSERT INTO ${from} DEFAULT VALUES` : `INSERT INTO ${from} () VALUES ()`;
    else {
      const ph = cols.map((c) => {
        params.push(this.coerce(c, values[c.name]));
        return this.ph(params.length);
      });
      sql = `INSERT INTO ${from} (${cols.map((c) => this.quote(c.name)).join(", ")}) VALUES (${ph.join(", ")})`;
    }
    if (this.returningSupported && st.primaryKey.length) sql += ` RETURNING ${st.primaryKey.map((k) => this.quote(k)).join(", ")}`;
    const res = await this.run(sql, params);
    this.invalidateRows();
    const first = res.rows[0] as Record<string, unknown> | undefined;
    const key =
      first
        ? (toJsonSafe(first) as RowKey)
        : st.primaryKey.length === 1 && st.columns.find((c) => c.name === st.primaryKey[0])?.isGenerated && res.insertId !== undefined
          ? { [st.primaryKey[0]]: res.insertId }
          : null;
    return { affected: res.affected ?? 1, key };
  }

  protected invalidateRows() {}

  async updateRecord(ref: TargetRef, key: RowKey, values: Record<string, unknown>) {
    const st = await this.getStructure(ref);
    this.requireEditable(st);
    const entries = Object.entries(values);
    if (!entries.length) throw new ApiError(400, "No changes to save.");
    const params: unknown[] = [];
    const sets = entries.map(([name, v]) => {
      const col = st.columns.find((c) => c.name === name);
      if (!col) throw new ApiError(400, `Unknown column "${name}".`);
      if (col.isGenerated && col.default?.startsWith("GENERATED")) throw new ApiError(400, `Column "${name}" is generated and cannot be edited.`);
      params.push(this.coerce(col, v));
      return `${this.quote(name)} = ${this.ph(params.length)}`;
    });
    const where = this.keyWhere(st, key, params);
    const res = await this.run(`UPDATE ${this.tableSql(ref)} SET ${sets.join(", ")} WHERE ${where}`, params);
    if ((res.affected ?? 0) === 0)
      throw new ApiError(409, "The row was not found — it may have been changed or deleted by someone else.", "Refresh the table and try again.");
    return { affected: res.affected ?? 1 };
  }

  async deleteRecords(ref: TargetRef, keys: RowKey[]) {
    const st = await this.getStructure(ref);
    this.requireEditable(st);
    if (keys.length === 0) return { affected: 0 };
    if (keys.length > 500) throw new ApiError(400, "Delete at most 500 rows at a time.");
    // All-or-nothing: a failure rolls the whole batch back.
    const affected = await this.tx(
      async (run) => {
        let n = 0;
        for (const key of keys) {
          const params: unknown[] = [];
          const where = this.keyWhere(st, key, params);
          const r = await run(`DELETE FROM ${this.tableSql(ref)} WHERE ${where}`, params);
          n += r.affected ?? 0;
        }
        return n;
      },
      { readOnly: false, timeoutMs: 30_000 },
    );
    return { affected };
  }

  async executeQuery(statement: string, o: ExecOptions): Promise<QueryResult> {
    const started = Date.now();
    const clean = statement.trim().replace(/;+\s*$/, "");
    const a = analyzeSql(clean);
    const wrap = this.wrapForLimit && a.klass === "read" && (a.operation === "SELECT" || a.operation === "WITH");
    const sqlText = wrap ? `SELECT * FROM (\n${clean}\n) AS _dd LIMIT ${o.limit + 1}` : clean;
    const rollback = o.mode === "read" || !!o.dryRun;
    const res = await this.tx((run) => run(sqlText, [], true), { readOnly: o.mode === "read", timeoutMs: o.timeoutMs, rollback });
    const isRows = res.fields.length > 0;
    const rows = isRows ? (res.rows as unknown[][]) : [];
    const truncated = rows.length > o.limit;
    const kept = truncated ? rows.slice(0, o.limit) : rows;
    return {
      columns: res.fields,
      rows: kept.map((r) => (r as unknown[]).map((v) => toJsonSafe(v))),
      rowCount: isRows ? kept.length : (res.affected ?? 0),
      truncated,
      affectedRows: isRows ? null : res.affected,
      command: res.command ?? a.operation,
      durationMs: Date.now() - started,
      rolledBack: rollback && o.mode === "write" ? true : undefined,
    };
  }

  async runDdl(statements: string[]) {
    await this.tx(
      async (run) => {
        for (const s of statements) await run(s);
      },
      { readOnly: false, timeoutMs: 60_000 },
    );
    this.invalidate();
  }

  protected indexesFromRows(rows: { name: string; col: string; unique: boolean; primary: boolean; method?: string }[]): IndexInfo[] {
    const map = new Map<string, IndexInfo>();
    for (const r of rows) {
      const e = map.get(r.name) ?? { name: r.name, columns: [], unique: r.unique, primary: r.primary, method: r.method };
      e.columns.push(r.col);
      map.set(r.name, e);
    }
    return [...map.values()];
  }
}
