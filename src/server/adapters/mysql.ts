import mysql, { type Pool, type PoolConnection } from "mysql2/promise";
import { SqlBase, type RunResult, type Runner, type TxOptions } from "./sql-base";
import type { ColumnInfo, ConnConfig, ObjectInfo, SchemaGraph, Structure, TargetRef, TestResult } from "./types";
import { pickKind } from "../serialize";
import { ApiError } from "../errors";

const TYPE_NAMES: Record<number, string> = {
  0: "decimal", 1: "tinyint", 2: "smallint", 3: "int", 4: "float", 5: "double", 7: "timestamp", 8: "bigint", 9: "mediumint",
  10: "date", 11: "time", 12: "datetime", 13: "year", 16: "bit", 245: "json", 246: "decimal", 247: "enum", 248: "set",
  249: "tinyblob", 250: "mediumblob", 251: "longblob", 252: "blob", 253: "varchar", 254: "char", 255: "geometry",
};

type Q = Pick<Pool | PoolConnection, "query">;

export class MySqlAdapter extends SqlBase {
  readonly likeOp = "LIKE";
  protected readonly wrapForLimit = false;
  protected readonly returningSupported = false;
  private pool: Pool;
  private isMaria = false;

  constructor(
    cfg: ConnConfig,
    readonly provider: "mysql" | "mariadb",
  ) {
    super(cfg);
    this.pool = mysql.createPool({
      host: cfg.pinnedIp ?? cfg.host,
      port: cfg.port,
      user: cfg.username,
      password: cfg.password,
      database: cfg.database || undefined,
      ssl: (cfg.ssl === "disable" ? undefined : { rejectUnauthorized: cfg.ssl === "verify", servername: /^[\d.:]+$/.test(cfg.host) ? undefined : cfg.host }) as mysql.SslOptions | undefined,
      connectionLimit: 4,
      connectTimeout: 8000,
      dateStrings: true,
      supportBigNumbers: true,
      bigNumberStrings: true,
      multipleStatements: false,
      waitForConnections: true,
      maxIdle: 2,
      idleTimeout: 30_000,
    });
  }

  quote(id: string) {
    return "`" + id.replace(/`/g, "``") + "`";
  }
  ph() {
    return "?";
  }
  castText(c: string) {
    return `CAST(${c} AS CHAR)`;
  }
  protected tableSql(ref: TargetRef) {
    const db = ref.database || this.cfg.database;
    if (!db) throw new ApiError(400, "Select a database first.");
    return `${this.quote(db)}.${this.quote(ref.name)}`;
  }

  private mk(client: Q, timeoutMs = 60_000): Runner {
    return async (sql, params = [], asArray = false) => {
      const safe = params.map((p) => (p !== null && typeof p === "object" && !(p instanceof Date) ? JSON.stringify(p) : p));
      const [rows, fields] = (await client.query({ sql, values: safe, rowsAsArray: asArray, timeout: timeoutMs } as never)) as unknown as [unknown, { name: string; columnType?: number }[] | undefined];
      if (Array.isArray(rows)) {
        const f = (fields ?? []).map((x) => {
          const type = TYPE_NAMES[x.columnType ?? -1] ?? "unknown";
          return { name: x.name, type, kind: type === "tinyint" ? pickKind("tinyint") : pickKind(type) };
        });
        return { fields: f, rows, affected: null } as RunResult;
      }
      const h = rows as { affectedRows?: number; insertId?: number | string | bigint };
      return { fields: [], rows: [], affected: h.affectedRows ?? 0, insertId: h.insertId } as RunResult;
    };
  }
  protected run: Runner = (sql, params, asArray) => this.mk(this.pool)(sql, params, asArray);

  protected async tx<T>(fn: (run: Runner) => Promise<T>, o: TxOptions): Promise<T> {
    const conn = await this.pool.getConnection();
    try {
      try {
        if (this.isMaria) await conn.query(`SET SESSION max_statement_time = ${Math.max(1, Math.ceil(o.timeoutMs / 1000))}`);
        else await conn.query(`SET SESSION MAX_EXECUTION_TIME = ${Math.floor(o.timeoutMs)}`);
      } catch {
        /* older servers: fall back to the client-side timeout below */
      }
      await conn.query(o.readOnly ? "START TRANSACTION READ ONLY" : "START TRANSACTION");
      const out = await fn(this.mk(conn, o.timeoutMs));
      await conn.query(o.rollback ? "ROLLBACK" : "COMMIT");
      return out;
    } catch (e) {
      try {
        await conn.query("ROLLBACK");
      } catch {}
      throw e;
    } finally {
      conn.release();
    }
  }

  async testConnection(): Promise<TestResult> {
    const t = Date.now();
    const v = await this.run("SELECT VERSION() AS v, DATABASE() AS db, CURRENT_USER() AS usr");
    const latencyMs = Date.now() - t;
    const row = v.rows[0] as { v: string; db: string | null; usr: string };
    this.isMaria = /mariadb/i.test(row.v);
    let canWrite: boolean | null = null;
    try {
      const g = await this.run("SHOW GRANTS");
      const text = (g.rows as Record<string, string>[]).map((r) => Object.values(r)[0]).join("\n");
      canWrite = /ALL PRIVILEGES|INSERT|UPDATE|DELETE/i.test(text);
    } catch {}
    return {
      ok: true,
      latencyMs,
      serverVersion: `${this.isMaria ? "MariaDB" : "MySQL"} ${row.v}`,
      database: row.db ?? this.cfg.database,
      details: { user: row.usr },
      permissions: { canRead: true, canWrite },
    };
  }

  async ping() {
    const t = Date.now();
    const v = await this.run("SELECT VERSION() AS v");
    this.isMaria = /mariadb/i.test((v.rows[0] as { v: string }).v);
    return Date.now() - t;
  }

  async listDatabases() {
    const r = await this.run(
      `SELECT SCHEMA_NAME AS name FROM information_schema.SCHEMATA WHERE SCHEMA_NAME NOT IN ('information_schema','mysql','performance_schema','sys') ORDER BY 1`,
    );
    return (r.rows as { name: string }[]).map((x) => x.name);
  }
  async listSchemas() {
    return this.cfg.database ? [this.cfg.database] : [];
  }
  async listObjects(): Promise<ObjectInfo[]> {
    if (!this.cfg.database) return [];
    const r = await this.run(
      `SELECT TABLE_NAME AS name, TABLE_TYPE AS ttype, TABLE_ROWS AS est, (DATA_LENGTH + INDEX_LENGTH) AS size FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? ORDER BY 1`,
      [this.cfg.database],
    );
    return (r.rows as Record<string, string | null>[]).map((x) => ({
      name: String(x.name),
      type: x.ttype === "VIEW" ? "view" : "table",
      rowEstimate: x.est === null ? null : Number(x.est),
      sizeBytes: x.size === null ? null : Number(x.size),
    }));
  }

  protected async fetchStructure(ref: TargetRef): Promise<Structure> {
    const db = ref.database || this.cfg.database;
    const empty: Structure = { ref, type: "table", columns: [], primaryKey: [], foreignKeys: [], indexes: [], constraints: [], stats: {}, editable: false };
    const t = await this.run(
      `SELECT TABLE_TYPE AS ttype, ENGINE AS engine, TABLE_ROWS AS est, DATA_LENGTH AS dlen, INDEX_LENGTH AS ilen, AUTO_INCREMENT AS ai, CREATE_TIME AS ct, UPDATE_TIME AS ut, TABLE_COLLATION AS coll
       FROM information_schema.TABLES WHERE TABLE_SCHEMA=? AND TABLE_NAME=?`,
      [db, ref.name],
    );
    const tr = t.rows[0] as Record<string, string | null> | undefined;
    if (!tr) return empty;
    const type: ObjectInfo["type"] = tr.ttype === "VIEW" ? "view" : "table";
    const cols = await this.run(
      `SELECT COLUMN_NAME AS name, COLUMN_TYPE AS col_type, DATA_TYPE AS data_type, IS_NULLABLE AS nullable, COLUMN_DEFAULT AS def, COLUMN_KEY AS ckey,
              EXTRA AS extra, CHARACTER_MAXIMUM_LENGTH AS maxlen, COLUMN_COMMENT AS comment
       FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=? AND TABLE_NAME=? ORDER BY ORDINAL_POSITION`,
      [db, ref.name],
    );
    const columns: ColumnInfo[] = (cols.rows as Record<string, string | null>[]).map((c) => {
      const colType = String(c.col_type);
      const extra = String(c.extra ?? "");
      const isEnum = String(c.data_type) === "enum";
      const generated = /auto_increment|GENERATED/i.test(extra);
      const nullable = c.nullable === "YES";
      const def = c.def !== null && c.def !== undefined ? String(c.def) : generated ? extra : null;
      const kind = /^tinyint\(1\)/i.test(colType) ? "boolean" : isEnum ? "enum" : pickKind(colType);
      return {
        name: String(c.name),
        dataType: colType,
        kind,
        nullable,
        default: def,
        isPrimary: c.ckey === "PRI",
        isGenerated: generated,
        required: !nullable && def === null,
        maxLength: c.maxlen ? Number(c.maxlen) : null,
        enumValues: isEnum ? [...colType.matchAll(/'((?:[^']|'')*)'/g)].map((m) => m[1].replace(/''/g, "'")) : undefined,
        comment: c.comment ? String(c.comment) : null,
      };
    });
    const idxRes = await this.run(
      `SELECT INDEX_NAME AS name, NON_UNIQUE AS nu, INDEX_TYPE AS method, COLUMN_NAME AS col FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=? AND TABLE_NAME=? ORDER BY INDEX_NAME, SEQ_IN_INDEX`,
      [db, ref.name],
    );
    const indexes = this.indexesFromRows(
      (idxRes.rows as Record<string, string>[]).map((r) => ({ name: r.name, col: r.col, unique: String(r.nu) === "0", primary: r.name === "PRIMARY", method: r.method })),
    );
    const primaryKey = indexes.find((i) => i.primary)?.columns ?? [];
    const fkRes = await this.run(
      `SELECT k.CONSTRAINT_NAME AS name, k.COLUMN_NAME AS col, k.REFERENCED_TABLE_SCHEMA AS rs, k.REFERENCED_TABLE_NAME AS rt, k.REFERENCED_COLUMN_NAME AS rc,
              r.DELETE_RULE AS del, r.UPDATE_RULE AS upd
       FROM information_schema.KEY_COLUMN_USAGE k JOIN information_schema.REFERENTIAL_CONSTRAINTS r ON r.CONSTRAINT_SCHEMA=k.CONSTRAINT_SCHEMA AND r.CONSTRAINT_NAME=k.CONSTRAINT_NAME AND r.TABLE_NAME=k.TABLE_NAME
       WHERE k.TABLE_SCHEMA=? AND k.TABLE_NAME=? AND k.REFERENCED_TABLE_NAME IS NOT NULL ORDER BY k.CONSTRAINT_NAME, k.ORDINAL_POSITION`,
      [db, ref.name],
    );
    const fkMap = new Map<string, Structure["foreignKeys"][number]>();
    for (const r of fkRes.rows as Record<string, string>[]) {
      const f = fkMap.get(r.name) ?? { name: r.name, columns: [], refSchema: r.rs, refTable: r.rt, refColumns: [], onDelete: r.del, onUpdate: r.upd };
      f.columns.push(r.col);
      f.refColumns.push(r.rc);
      fkMap.set(r.name, f);
    }
    const cons = await this.run(`SELECT CONSTRAINT_NAME AS name, CONSTRAINT_TYPE AS type FROM information_schema.TABLE_CONSTRAINTS WHERE TABLE_SCHEMA=? AND TABLE_NAME=? ORDER BY 2,1`, [db, ref.name]);
    return {
      ref: { ...ref, database: db },
      type,
      columns,
      primaryKey,
      foreignKeys: [...fkMap.values()],
      indexes,
      constraints: (cons.rows as { name: string; type: string }[]).map((c) => ({ name: c.name, type: c.type })),
      stats: {
        engine: tr.engine,
        rowEstimate: tr.est === null ? null : Number(tr.est),
        dataSizeBytes: tr.dlen === null ? null : Number(tr.dlen),
        indexSizeBytes: tr.ilen === null ? null : Number(tr.ilen),
        autoIncrement: tr.ai === null ? null : Number(tr.ai),
        createdAt: tr.ct,
        updatedAt: tr.ut,
        collation: tr.coll,
      },
      editable: type === "table" && primaryKey.length > 0,
      editableReason: type === "view" ? "Views are read-only in the data editor." : primaryKey.length === 0 ? "This table has no primary key, so rows cannot be edited safely. Add a primary key in the Schema Designer." : undefined,
    };
  }

  async getStatistics(ref?: TargetRef): Promise<Record<string, string | number | null>> {
    if (ref) return (await this.getStructure(ref)).stats;
    const r = await this.run(`SELECT COALESCE(SUM(DATA_LENGTH+INDEX_LENGTH),0) AS size, COUNT(*) AS tables FROM information_schema.TABLES WHERE TABLE_SCHEMA=?`, [this.cfg.database]);
    const x = r.rows[0] as { size: string; tables: string };
    return { databaseSizeBytes: Number(x.size), tables: Number(x.tables) };
  }

  async getSchemaGraph(): Promise<SchemaGraph> {
    const db = this.cfg.database;
    const cols = await this.run(
      `SELECT c.TABLE_NAME AS tbl, t.TABLE_TYPE AS ttype, c.COLUMN_NAME AS col, c.COLUMN_TYPE AS type, c.IS_NULLABLE AS nullable, c.COLUMN_KEY AS ckey
       FROM information_schema.COLUMNS c JOIN information_schema.TABLES t ON t.TABLE_SCHEMA=c.TABLE_SCHEMA AND t.TABLE_NAME=c.TABLE_NAME
       WHERE c.TABLE_SCHEMA=? ORDER BY c.TABLE_NAME, c.ORDINAL_POSITION LIMIT 4000`,
      [db],
    );
    const fks = await this.run(
      `SELECT CONSTRAINT_NAME AS name, TABLE_NAME AS t, COLUMN_NAME AS col, REFERENCED_TABLE_NAME AS rt, REFERENCED_COLUMN_NAME AS rc
       FROM information_schema.KEY_COLUMN_USAGE WHERE TABLE_SCHEMA=? AND REFERENCED_TABLE_NAME IS NOT NULL ORDER BY CONSTRAINT_NAME, ORDINAL_POSITION`,
      [db],
    );
    const fkMap = new Map<string, SchemaGraph["relationships"][number]>();
    const fkCols = new Set<string>();
    for (const r of fks.rows as Record<string, string>[]) {
      const k = `${r.t}:${r.name}`;
      const e = fkMap.get(k) ?? { name: r.name, from: r.t, fromColumns: [], to: r.rt, toColumns: [] };
      e.fromColumns.push(r.col);
      e.toColumns.push(r.rc);
      fkMap.set(k, e);
      fkCols.add(`${r.t}.${r.col}`);
    }
    const map = new Map<string, SchemaGraph["tables"][number]>();
    for (const r of cols.rows as Record<string, string>[]) {
      let t = map.get(r.tbl);
      if (!t) {
        t = { id: r.tbl, name: r.tbl, type: r.ttype === "VIEW" ? "view" : "table", columns: [] };
        map.set(r.tbl, t);
      }
      t.columns.push({ name: r.col, type: r.type, pk: r.ckey === "PRI", fk: fkCols.has(`${r.tbl}.${r.col}`), nullable: r.nullable === "YES" });
    }
    return { tables: [...map.values()], relationships: [...fkMap.values()], inferred: false };
  }

  async fingerprint() {
    const r = await this.run(`SHOW GLOBAL STATUS WHERE Variable_name IN ('Com_insert','Com_update','Com_delete','Com_replace')`);
    return String((r.rows as { Value: string }[]).reduce((a, x) => a + Number(x.Value), 0));
  }

  async disconnect() {
    await this.pool.end().catch(() => {});
  }
}
