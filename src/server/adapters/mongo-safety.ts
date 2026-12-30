import { MONGO_OPS, MONGO_WRITE_OPS, type MongoSpec } from "./types";

/** Pure validation of MongoDB operation specs (shared by Query Studio, the data editor and the AI assistant). */

const ALWAYS_FORBIDDEN = new Set(["$where", "$function", "$accumulator"]);
const WRITE_STAGES = new Set(["$out", "$merge"]);

function scan(value: unknown, found: Set<string>, depth = 0) {
  if (depth > 40 || value === null || typeof value !== "object") return;
  if (Array.isArray(value)) {
    for (const v of value) scan(v, found, depth + 1);
    return;
  }
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (k.startsWith("$")) found.add(k);
    scan(v, found, depth + 1);
  }
}

export interface MongoAnalysis {
  write: boolean;
  destructive: boolean;
  operation: string;
  error?: string;
}

export function analyzeMongoSpec(spec: MongoSpec): MongoAnalysis {
  const op = spec.operation;
  if (!MONGO_OPS.includes(op)) return { write: false, destructive: false, operation: String(op), error: `Unsupported operation "${op}".` };
  if (!spec.collection || !/^[A-Za-z0-9_.\-]{1,120}$/.test(spec.collection) || spec.collection.startsWith("system."))
    return { write: false, destructive: false, operation: op, error: "Choose a valid collection name." };
  const found = new Set<string>();
  for (const part of [spec.filter, spec.projection, spec.sort, spec.pipeline, spec.document, spec.documents, spec.update]) scan(part, found);
  for (const f of found)
    if (ALWAYS_FORBIDDEN.has(f)) return { write: false, destructive: false, operation: op, error: `${f} runs JavaScript on the server and is not allowed in DataDock.` };
  let write = MONGO_WRITE_OPS.includes(op);
  if (op === "aggregate") {
    if (!Array.isArray(spec.pipeline) || spec.pipeline.length === 0) return { write, destructive: false, operation: op, error: "An aggregation pipeline must be a non-empty array of stages." };
    for (const stage of spec.pipeline) {
      const keys = stage && typeof stage === "object" ? Object.keys(stage as object) : [];
      if (keys.length !== 1 || !keys[0].startsWith("$")) return { write, destructive: false, operation: op, error: "Each pipeline stage must be an object with exactly one $stage key." };
      if (WRITE_STAGES.has(keys[0])) write = true;
    }
  }
  if (op === "insertOne" && (spec.document === undefined || typeof spec.document !== "object")) return { write, destructive: false, operation: op, error: "insertOne needs a document object." };
  if (op === "insertMany" && (!Array.isArray(spec.documents) || spec.documents.length === 0)) return { write, destructive: false, operation: op, error: "insertMany needs a non-empty array of documents." };
  if ((op === "updateOne" || op === "updateMany") && (spec.update === undefined || spec.update === null || typeof spec.update !== "object"))
    return { write, destructive: false, operation: op, error: "Updates need an update document such as {\"$set\": {...}}." };
  if (op === "distinct" && !spec.field) return { write, destructive: false, operation: op, error: "distinct needs a field name." };
  const emptyFilter = !spec.filter || (typeof spec.filter === "object" && Object.keys(spec.filter as object).length === 0);
  const destructive = write && (op.startsWith("delete") || op === "updateMany" || (op.startsWith("update") && emptyFilter) || (op === "aggregate"));
  return { write, destructive, operation: op };
}
