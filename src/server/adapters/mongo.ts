import { BSON, MongoClient, ObjectId, type Collection, type Db, type Document } from "mongodb";
import { ApiError } from "../errors";
import { analyzeMongoSpec } from "./mongo-safety";
import type {
  ColumnInfo, ColumnKind, ConnConfig, DatabaseAdapter, ExecOptions, Filter, MongoSpec, ObjectInfo, QueryResult,
  RecordQuery, RecordsResult, ResultColumn, RowKey, SchemaGraph, Structure, TargetRef, TestResult,
} from "./types";

const { EJSON } = BSON;

function bsonType(v: unknown): string {
  if (v === null || v === undefined) return "null";
  if (typeof v === "string") return "string";
  if (typeof v === "boolean") return "bool";
  if (typeof v === "number") return Number.isInteger(v) ? "int" : "double";
  if (typeof v === "bigint") return "long";
  if (v instanceof Date) return "date";
  if (v instanceof ObjectId) return "objectId";
  if (Array.isArray(v)) return "array";
  const t = (v as { _bsontype?: string })._bsontype;
  if (t) return t === "Long" ? "long" : t === "Decimal128" ? "decimal" : t === "Binary" ? "binData" : t === "Int32" ? "int" : t === "Double" ? "double" : t.toLowerCase();
  return "object";
}
function kindOf(types: string[]): ColumnKind {
  const t = types.filter((x) => x !== "null");
  if (t.length !== 1) return t.every((x) => ["int", "long", "double", "decimal"].includes(x)) && t.length ? "number" : t.length === 0 ? "unknown" : "unknown";
  return ({ string: "text", bool: "boolean", int: "integer", long: "integer", double: "number", decimal: "number", date: "datetime", objectId: "objectid", array: "array", object: "json", binData: "binary" } as Record<string, ColumnKind>)[t[0]] ?? "unknown";
}
const ser = (v: unknown) => EJSON.serialize(v as never, { relaxed: true }) as unknown;
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function variants(v: string, kind?: ColumnKind): unknown[] {
  const out: unknown[] = [v];
  if (v.trim() !== "" && !Number.isNaN(Number(v))) out.push(Number(v));
  if (v === "true") out.push(true);
  if (v === "false") out.push(false);
  if (/^[a-f0-9]{24}$/i.test(v)) out.push(new ObjectId(v));
  if (kind === "datetime" || kind === "date") {
    const d = new Date(v);
    if (!Number.isNaN(d.getTime())) out.push(d);
  }
  return out;
}

export class MongoAdapter implements DatabaseAdapter {
  readonly provider = "mongodb" as const;
  private client: MongoClient;
  private dbName: string;
  private structCache = new Map<string, { at: number; value: Structure }>();

  constructor(private cfg: ConnConfig) {
    if (!cfg.uri) throw new Error("MongoDB connection is missing its URI");
    this.client = new MongoClient(cfg.uri, {
      serverSelectionTimeoutMS: 8000,
      connectTimeoutMS: 8000,
      socketTimeoutMS: 45_000,
      maxPoolSize: 5,
      appName: "DataDock",
    });
    this.dbName = cfg.database || "test";
  }

  private db(): Db {
    return this.client.db(this.dbName);
  }

  async testConnection(): Promise<TestResult> {
    const t = Date.now();
    await this.client.connect();
    await this.db().command({ ping: 1 });
    const latencyMs = Date.now() - t;
    let version = "unknown";
    try {
      version = (await this.db().admin().command({ buildInfo: 1 })).version;
    } catch {}
    let canWrite: boolean | null = null;
    let note: string | undefined;
    try {
      const st = await this.db().command({ connectionStatus: 1 });
      const roles: { role: string }[] = st.authInfo?.authenticatedUserRoles ?? [];
      if (roles.length === 0) {
        canWrite = true;
        note = "No authenticated roles reported (server may have auth disabled).";
      } else canWrite = roles.some((r) => /readWrite|dbOwner|root|dbAdmin|userAdmin|restore|__system/i.test(r.role));
    } catch {}
    const topology = await this.db().command({ hello: 1 }).catch(() => ({}) as Document);
    return {
      ok: true,
      latencyMs,
      serverVersion: `MongoDB ${version}`,
      database: this.dbName,
      details: { replicaSet: topology.setName ?? null, topology: topology.setName ? "replica set" : topology.msg === "isdbgrid" ? "sharded" : "standalone" },
      permissions: { canRead: true, canWrite, note },
    };
  }

  async ping() {
    const t = Date.now();
    await this.db().command({ ping: 1 });
    return Date.now() - t;
  }

  async listDatabases() {
    try {
      const r = await this.client.db().admin().listDatabases({ nameOnly: true, authorizedDatabases: true });
      const names = r.databases.map((d) => d.name).filter((n) => !["admin", "local", "config"].includes(n));
      if (!names.includes(this.dbName)) names.unshift(this.dbName);
      return names.sort();
    } catch {
      return [this.dbName];
    }
  }
  async listSchemas() {
    return [];
  }

  async listObjects(): Promise<ObjectInfo[]> {
    const cols = await this.db().listCollections({}, { nameOnly: false }).toArray();
    const items = cols.filter((c) => !c.name.startsWith("system.")).sort((a, b) => a.name.localeCompare(b.name));
    const counts = await Promise.allSettled(items.slice(0, 150).map((c) => (c.type === "view" ? Promise.resolve(null) : this.db().collection(c.name).estimatedDocumentCount())));
    return items.map((c, i) => ({
      name: c.name,
      type: c.type === "view" ? ("view" as const) : ("collection" as const),
      rowEstimate: i < 150 && counts[i].status === "fulfilled" ? (counts[i] as PromiseFulfilledResult<number | null>).value : null,
    }));
  }

  private async sampleFields(coll: Collection, n: number) {
    const docs = await coll.find({}, { limit: n, maxTimeMS: 8000 }).toArray();
    const fields = new Map<string, { types: Set<string>; count: number }>();
    for (const d of docs)
      for (const [k, v] of Object.entries(d)) {
        const e = fields.get(k) ?? { types: new Set<string>(), count: 0 };
        e.types.add(bsonType(v));
        e.count++;
        fields.set(k, e);
      }
    return { docs: docs.length, fields };
  }

  async getStructure(ref: TargetRef): Promise<Structure> {
    const hit = this.structCache.get(ref.name);
    if (hit && Date.now() - hit.at < 20_000) return hit.value;
    const colls = await this.db().listCollections({ name: ref.name }).toArray();
    if (colls.length === 0) throw new ApiError(404, `Collection "${ref.name}" was not found.`, "It may have been dropped. Refresh the Explorer.");
    const isView = colls[0].type === "view";
    const coll = this.db().collection(ref.name);
    const { docs, fields } = await this.sampleFields(coll, 100);
    const columns: ColumnInfo[] = [...fields.entries()]
      .sort((a, b) => (a[0] === "_id" ? -1 : b[0] === "_id" ? 1 : b[1].count - a[1].count))
      .map(([name, e]) => {
        const types = [...e.types];
        return {
          name,
          dataType: types.join(" | "),
          kind: kindOf(types),
          nullable: name !== "_id",
          default: null,
          isPrimary: name === "_id",
          isGenerated: name === "_id",
          required: false,
          presence: docs ? e.count / docs : 0,
        };
      });
    if (!columns.some((c) => c.name === "_id")) columns.unshift({ name: "_id", dataType: "objectId", kind: "objectid", nullable: false, default: null, isPrimary: true, isGenerated: true, required: false });
    const idx = isView ? [] : await coll.indexes().catch(() => []);
    let stats: Record<string, string | number | null> = {};
    try {
      const s = await this.db().command({ collStats: ref.name });
      stats = { documents: s.count ?? null, dataSizeBytes: s.size ?? null, storageSizeBytes: s.storageSize ?? null, avgDocBytes: s.avgObjSize ?? null, indexes: s.nindexes ?? null, indexSizeBytes: s.totalIndexSize ?? null, rowEstimate: s.count ?? null };
    } catch {
      const c = isView ? null : await coll.estimatedDocumentCount().catch(() => null);
      stats = { documents: c, rowEstimate: c };
    }
    const value: Structure = {
      ref: { ...ref, database: this.dbName },
      type: isView ? "view" : "collection",
      columns,
      primaryKey: ["_id"],
      foreignKeys: [],
      indexes: idx.map((i) => ({ name: String(i.name), columns: Object.keys(i.key ?? {}), unique: !!i.unique || i.name === "_id_", primary: i.name === "_id_", method: "btree", definition: JSON.stringify(i.key) })),
      constraints: [],
      stats: { ...stats, sampledDocuments: docs },
      editable: !isView,
      editableReason: isView ? "Views are read-only." : undefined,
      sampled: true,
    };
    this.structCache.set(ref.name, { at: Date.now(), value });
    return value;
  }

  private coerceValue(st: Structure, name: string, v: unknown): unknown {
    const col = st.columns.find((c) => c.name === name);
    if (v === null || v === undefined) return null;
    if (typeof v === "string" && col) {
      if (col.kind === "datetime" || col.kind === "date") {
        const d = new Date(v);
        return Number.isNaN(d.getTime()) ? v : d;
      }
      if (col.kind === "objectid" && /^[a-f0-9]{24}$/i.test(v)) return new ObjectId(v);
      if ((col.kind === "integer" || col.kind === "number") && v.trim() !== "" && !Number.isNaN(Number(v))) return Number(v);
      if (col.kind === "boolean") return v === "true";
    }
    return v;
  }

  private buildFilter(st: Structure, q: Pick<RecordQuery, "filters" | "match" | "search">): Document {
    const conds: Document[] = q.filters.map((f: Filter) => {
      const col = st.columns.find((c) => c.name === f.column);
      const field = f.column;
      if (!field || field.startsWith("$")) throw new ApiError(400, "Invalid field name.");
      const v = f.value ?? "";
      switch (f.op) {
        case "isNull": return { [field]: null };
        case "notNull": return { [field]: { $ne: null } };
        case "eq": return { [field]: { $in: variants(v, col?.kind) } };
        case "neq": return { [field]: { $nin: variants(v, col?.kind) } };
        case "contains": return { [field]: { $regex: esc(v), $options: "i" } };
        case "startsWith": return { [field]: { $regex: "^" + esc(v), $options: "i" } };
        case "endsWith": return { [field]: { $regex: esc(v) + "$", $options: "i" } };
        default: {
          const num = v.trim() !== "" && !Number.isNaN(Number(v));
          const val = col?.kind === "datetime" || col?.kind === "date" ? new Date(v) : num && col?.kind !== "text" ? Number(v) : v;
          return { [field]: { [`$${f.op}`]: val } };
        }
      }
    });
    const parts: Document[] = [];
    if (conds.length) parts.push(q.match === "any" && conds.length > 1 ? { $or: conds } : conds.length === 1 ? conds[0] : { $and: conds });
    const s = q.search?.trim();
    if (s) {
      const ors: Document[] = st.columns.filter((c) => c.kind === "text" || c.kind === "unknown").slice(0, 30).map((c) => ({ [c.name]: { $regex: esc(s), $options: "i" } }));
      if (/^[a-f0-9]{24}$/i.test(s)) ors.push({ _id: new ObjectId(s) });
      if (ors.length) parts.push({ $or: ors });
    }
    return parts.length === 0 ? {} : parts.length === 1 ? parts[0] : { $and: parts };
  }

  async getRecords(ref: TargetRef, q: RecordQuery): Promise<RecordsResult> {
    const st = await this.getStructure(ref);
    const coll = this.db().collection(ref.name);
    const filter = this.buildFilter(st, q);
    const pageSize = Math.min(Math.max(q.pageSize, 1), 500);
    const sort: Record<string, 1 | -1> = {};
    for (const s of q.sort) sort[s.column] = s.dir === "desc" ? -1 : 1;
    if (!Object.keys(sort).length) sort._id = 1;
    const docs = await coll.find(filter, { sort, skip: Math.max(q.page - 1, 0) * pageSize, limit: pageSize, maxTimeMS: 20_000 }).toArray();
    const hasFilter = Object.keys(filter).length > 0;
    let total: number;
    let totalExact = true;
    if (!hasFilter) {
      total = await coll.estimatedDocumentCount();
      if (total < 100_000 && st.type !== "view") total = await coll.countDocuments({}, { maxTimeMS: 10_000 });
      else totalExact = false;
    } else total = await coll.countDocuments(filter, { maxTimeMS: 15_000, limit: 1_000_000 });
    const rows = docs.map((d) => ser(d) as Record<string, unknown>);
    const extra = new Set<string>();
    for (const r of rows) for (const k of Object.keys(r)) if (!st.columns.some((c) => c.name === k)) extra.add(k);
    const columns = [...st.columns, ...[...extra].map((name): ColumnInfo => ({ name, dataType: "mixed", kind: "unknown", nullable: true, default: null, isPrimary: false, isGenerated: false, required: false }))];
    const keys = docs.map((d) => ({ _id: EJSON.serialize(d._id as never, { relaxed: false }) }));
    return { columns, rows, keys, total, totalExact, primaryKey: ["_id"], editable: st.editable, editableReason: st.editableReason };
  }

  private parseKey(key: RowKey) {
    if (!("_id" in key)) throw new ApiError(400, "Row key is missing _id.");
    return { _id: (EJSON.deserialize({ _id: key._id } as never) as Document)._id };
  }
  private prepare(st: Structure, values: Record<string, unknown>) {
    const de = EJSON.deserialize(values as never) as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(de)) {
      if (k.startsWith("$") || k.includes("\0")) throw new ApiError(400, `Invalid field name "${k}".`);
      out[k] = this.coerceValue(st, k, v);
    }
    return out;
  }

  async insertRecord(ref: TargetRef, values: Record<string, unknown>) {
    // Inserting into a collection that does not exist yet creates it (MongoDB semantics).
    const st = await this.getStructure(ref).catch((e) => {
      if (e instanceof ApiError && e.status === 404) return { columns: [], editable: true } as unknown as Structure;
      throw e;
    });
    if (!st.editable) throw new ApiError(400, st.editableReason ?? "Not editable.");
    const doc = this.prepare(st, values);
    const r = await this.db().collection(ref.name).insertOne(doc);
    this.structCache.delete(ref.name);
    return { affected: 1, key: { _id: EJSON.serialize(r.insertedId as never, { relaxed: false }) } as RowKey };
  }

  async updateRecord(ref: TargetRef, key: RowKey, values: Record<string, unknown>, unset: string[] = []) {
    const st = await this.getStructure(ref);
    if (!st.editable) throw new ApiError(400, st.editableReason ?? "Not editable.");
    const set = this.prepare(st, values);
    delete set._id;
    const update: Document = {};
    if (Object.keys(set).length) update.$set = set;
    const un = unset.filter((u) => u !== "_id" && !u.startsWith("$"));
    if (un.length) update.$unset = Object.fromEntries(un.map((u) => [u, ""]));
    if (!Object.keys(update).length) throw new ApiError(400, "No changes to save.");
    const r = await this.db().collection(ref.name).updateOne(this.parseKey(key), update);
    if (r.matchedCount === 0) throw new ApiError(409, "The document was not found — it may have been changed or deleted.", "Refresh the collection and try again.");
    this.structCache.delete(ref.name);
    return { affected: r.modifiedCount };
  }

  async deleteRecords(ref: TargetRef, keys: RowKey[]) {
    const st = await this.getStructure(ref);
    if (!st.editable) throw new ApiError(400, st.editableReason ?? "Not editable.");
    if (keys.length > 500) throw new ApiError(400, "Delete at most 500 documents at a time.");
    if (keys.length === 0) return { affected: 0 };
    const ids = keys.map((k) => this.parseKey(k)._id);
    const r = await this.db().collection(ref.name).deleteMany({ _id: { $in: ids } });
    this.structCache.delete(ref.name);
    return { affected: r.deletedCount };
  }

  async executeQuery(statement: string, o: ExecOptions): Promise<QueryResult> {
    let spec: MongoSpec;
    try {
      spec = JSON.parse(statement) as MongoSpec;
    } catch {
      throw new ApiError(400, "The MongoDB operation must be valid JSON.");
    }
    const a = analyzeMongoSpec(spec);
    if (a.error) throw new ApiError(400, a.error);
    if (a.write && o.mode !== "write") throw new ApiError(403, "This operation writes data and cannot run in read-only mode.");
    const started = Date.now();
    const coll = this.db().collection(spec.collection);
    const maxTimeMS = o.timeoutMs;
    const filter = spec.filter ? (EJSON.deserialize(spec.filter as never) as Document) : {};
    const mk = (docs: Document[], extra: Partial<QueryResult> = {}): QueryResult => {
      const truncated = docs.length > o.limit;
      const kept = truncated ? docs.slice(0, o.limit) : docs;
      const sample = kept.slice(0, 500).map((d) => ser(d) as Record<string, unknown>);
      const names: string[] = [];
      for (const d of sample) for (const k of Object.keys(d)) if (!names.includes(k)) names.push(k);
      const columns: ResultColumn[] = names.map((name) => {
        const first = kept.find((d) => d[name] !== undefined && d[name] !== null);
        const t = bsonType(first?.[name]);
        return { name, type: t, kind: kindOf([t]) };
      });
      const all = kept.map((d) => ser(d) as Record<string, unknown>);
      return {
        columns,
        rows: all.map((r) => names.map((n) => (r[n] === undefined ? null : r[n]))),
        rowCount: kept.length,
        truncated,
        affectedRows: null,
        command: spec.operation,
        durationMs: Date.now() - started,
        ...extra,
      };
    };
    const single = (name: string, value: unknown, affected: number | null = null): QueryResult => ({
      columns: [{ name, type: bsonType(value), kind: kindOf([bsonType(value)]) }],
      rows: [[ser(value)]],
      rowCount: 1,
      truncated: false,
      affectedRows: affected,
      command: spec.operation,
      durationMs: Date.now() - started,
    });
    const limit = Math.min(spec.limit && spec.limit > 0 ? spec.limit : o.limit, o.limit + 1);
    switch (spec.operation) {
      case "find": {
        const docs = await coll
          .find(filter, {
            projection: spec.projection ? (EJSON.deserialize(spec.projection as never) as Document) : undefined,
            sort: spec.sort ? (spec.sort as Document) : undefined,
            skip: spec.skip && spec.skip > 0 ? spec.skip : undefined,
            limit: Math.min(limit, o.limit + 1),
            maxTimeMS,
          })
          .toArray();
        return mk(docs);
      }
      case "aggregate": {
        const pipeline = EJSON.deserialize(spec.pipeline as never) as Document[];
        const hasWriteStage = pipeline.some((s) => "$out" in s || "$merge" in s);
        const docs = await coll.aggregate(hasWriteStage ? pipeline : [...pipeline, { $limit: o.limit + 1 }], { maxTimeMS, allowDiskUse: false }).toArray();
        return hasWriteStage ? single("result", "Pipeline executed", null) : mk(docs);
      }
      case "countDocuments":
        return single("count", await coll.countDocuments(filter, { maxTimeMS }));
      case "distinct": {
        const vals = await coll.distinct(spec.field!, filter, { maxTimeMS });
        const q = mk(vals.slice(0, o.limit + 1).map((v) => ({ value: v })));
        return q;
      }
      case "insertOne": {
        const r = await coll.insertOne(EJSON.deserialize(spec.document as never) as Document);
        return single("insertedId", r.insertedId, 1);
      }
      case "insertMany": {
        const r = await coll.insertMany(EJSON.deserialize(spec.documents as never) as Document[]);
        return single("insertedCount", r.insertedCount, r.insertedCount);
      }
      case "updateOne":
      case "updateMany": {
        const upd = EJSON.deserialize(spec.update as never) as Document;
        const r = spec.operation === "updateOne" ? await coll.updateOne(filter, upd) : await coll.updateMany(filter, upd);
        return { ...single("modifiedCount", r.modifiedCount, r.modifiedCount), rowCount: r.modifiedCount };
      }
      case "deleteOne":
      case "deleteMany": {
        const r = spec.operation === "deleteOne" ? await coll.deleteOne(filter) : await coll.deleteMany(filter);
        return { ...single("deletedCount", r.deletedCount, r.deletedCount), rowCount: r.deletedCount };
      }
    }
  }

  async getIndexes(ref: TargetRef) {
    return (await this.getStructure(ref)).indexes;
  }
  async getRelationships() {
    return [];
  }

  async getSchemaGraph(): Promise<SchemaGraph> {
    const objs = (await this.listObjects()).filter((o) => o.type === "collection").slice(0, 40);
    const tables = await Promise.all(
      objs.map(async (o) => {
        const { fields } = await this.sampleFields(this.db().collection(o.name), 25).catch(() => ({ fields: new Map<string, { types: Set<string>; count: number }>() }));
        return {
          id: o.name,
          name: o.name,
          type: "collection" as const,
          columns: [...fields.entries()].slice(0, 30).map(([name, e]) => ({ name, type: [...e.types].join(" | "), pk: name === "_id", fk: false, nullable: name !== "_id" })),
        };
      }),
    );
    return { tables, relationships: [], inferred: true };
  }

  async getStatistics(ref?: TargetRef) {
    if (ref) return (await this.getStructure(ref)).stats;
    const s = await this.db().command({ dbStats: 1 });
    return { collections: s.collections ?? null, documents: s.objects ?? null, dataSizeBytes: s.dataSize ?? null, storageSizeBytes: s.storageSize ?? null, indexes: s.indexes ?? null, indexSizeBytes: s.indexSize ?? null };
  }

  async fingerprint() {
    try {
      const s = await this.client.db("admin").command({ serverStatus: 1, opcounters: 1 });
      const o = s.opcounters;
      return String(o.insert + o.update + o.delete);
    } catch {
      const s = await this.db().command({ dbStats: 1 });
      return `${s.objects}:${s.dataSize}`;
    }
  }

  async watch(onChange: () => void) {
    try {
      const stream = this.db().watch([], { maxAwaitTimeMS: 1000 });
      await stream.tryNext();
      stream.on("change", () => onChange());
      stream.on("error", () => {});
      return async () => {
        await stream.close().catch(() => {});
      };
    } catch {
      return null;
    }
  }

  async runDdl() {
    throw new ApiError(400, "DDL statements are not applicable to MongoDB.");
  }

  invalidate() {
    this.structCache.clear();
  }

  /** MongoDB-specific structural operations, used by the Schema Designer. */
  async createCollection(name: string) {
    await this.db().createCollection(name);
    this.invalidate();
  }
  async dropCollection(name: string) {
    await this.db().collection(name).drop();
    this.invalidate();
  }
  async createIndex(coll: string, keys: Record<string, 1 | -1>, o: { unique?: boolean; name?: string }) {
    await this.db().collection(coll).createIndex(keys, { unique: o.unique, name: o.name });
    this.invalidate();
  }
  async dropIndex(coll: string, name: string) {
    await this.db().collection(coll).dropIndex(name);
    this.invalidate();
  }

  async disconnect() {
    await this.client.close().catch(() => {});
  }
}
