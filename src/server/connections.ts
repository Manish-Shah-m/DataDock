import { eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { connections } from "@/db/schema";
import { createAdapter } from "./adapters";
import type { ConnConfig, DatabaseAdapter, Provider, SslMode, TestResult } from "./adapters/types";
import { getRole, roleAtLeast, type Role } from "./auth";
import { decryptJson } from "./crypto";
import { ApiError } from "./errors";
import { parseMongoUri } from "./netguard";

export type ConnectionRow = typeof connections.$inferSelect;

const DEFAULT_PORTS: Record<Provider, number> = { postgres: 5432, mysql: 3306, mariadb: 3306, mongodb: 27017 };

export const connectionInput = z.object({
  provider: z.enum(["postgres", "mysql", "mariadb", "mongodb"]),
  name: z.string().trim().max(80).optional(),
  mode: z.enum(["fields", "uri"]).default("fields"),
  host: z.string().trim().max(255).optional(),
  port: z.coerce.number().int().min(1).max(65535).optional(),
  database: z.string().trim().max(128).optional(),
  username: z.string().max(128).optional(),
  password: z.string().max(512).optional(),
  ssl: z.enum(["disable", "require", "verify"]).default("disable"),
  uri: z.string().trim().max(2000).optional(),
  authSource: z.string().trim().max(64).optional(),
});
export type ConnectionInput = z.infer<typeof connectionInput>;

export interface Normalized {
  provider: Provider;
  host: string;
  port: number;
  databaseName: string;
  username: string;
  ssl: SslMode;
  secret: { password: string; uri?: string };
}

export function buildMongoUri(i: { host: string; port: number; username: string; password: string; database: string; ssl: SslMode; authSource?: string }) {
  const auth = i.username ? `${encodeURIComponent(i.username)}:${encodeURIComponent(i.password)}@` : "";
  const q: string[] = [];
  if (i.username) q.push(`authSource=${encodeURIComponent(i.authSource || i.database || "admin")}`);
  if (i.ssl !== "disable") q.push("tls=true");
  if (i.ssl === "require") q.push("tlsAllowInvalidCertificates=true");
  const host = i.host.includes(":") && !i.host.startsWith("[") ? `[${i.host}]` : i.host;
  return `mongodb://${auth}${host}:${i.port}/${encodeURIComponent(i.database)}${q.length ? "?" + q.join("&") : ""}`;
}

/** Turn any supported form/URI input into the canonical stored representation. */
export function normalizeInput(i: ConnectionInput): Normalized {
  if (i.provider === "mongodb") {
    let uri = i.uri;
    if (i.mode === "fields" || !uri) {
      if (!i.host) throw new ApiError(400, "Host is required.");
      uri = buildMongoUri({ host: i.host, port: i.port ?? 27017, username: i.username ?? "", password: i.password ?? "", database: i.database ?? "", ssl: i.ssl, authSource: i.authSource });
    }
    const p = parseMongoUri(uri);
    return {
      provider: "mongodb",
      host: p.hosts[0].host,
      port: p.hosts[0].port,
      databaseName: p.database || i.database || "",
      username: p.username,
      ssl: p.scheme === "mongodb+srv" || /tls=true|ssl=true/i.test(p.options) ? "verify" : "disable",
      secret: { password: p.password, uri },
    };
  }
  if (i.mode === "uri") {
    if (!i.uri) throw new ApiError(400, "Connection URI is required.");
    let u: URL;
    try {
      u = new URL(i.uri);
    } catch {
      throw new ApiError(400, "That connection URI could not be parsed.", "Expected something like postgresql://user:password@host:5432/dbname");
    }
    const okSchemes = i.provider === "postgres" ? ["postgres:", "postgresql:"] : ["mysql:", "mariadb:"];
    if (!okSchemes.includes(u.protocol)) throw new ApiError(400, `The URI scheme must be ${okSchemes.map((s) => s + "//").join(" or ")} for this provider.`);
    const sslParam = (u.searchParams.get("sslmode") ?? u.searchParams.get("ssl") ?? "").toLowerCase();
    const ssl: SslMode = ["verify-full", "verify-ca"].includes(sslParam) ? "verify" : ["require", "true", "1", "prefer"].includes(sslParam) ? "require" : i.ssl;
    return {
      provider: i.provider,
      host: u.hostname.replace(/^\[|\]$/g, ""),
      port: Number(u.port) || DEFAULT_PORTS[i.provider],
      databaseName: decodeURIComponent(u.pathname.replace(/^\//, "")),
      username: decodeURIComponent(u.username),
      ssl,
      secret: { password: decodeURIComponent(u.password) },
    };
  }
  if (!i.host) throw new ApiError(400, "Host is required.");
  if (!i.username) throw new ApiError(400, "Username is required.");
  return {
    provider: i.provider,
    host: i.host,
    port: i.port ?? DEFAULT_PORTS[i.provider],
    databaseName: i.database ?? "",
    username: i.username,
    ssl: i.ssl,
    secret: { password: i.password ?? "" },
  };
}

export function configFromNormalized(n: Normalized): ConnConfig {
  return { provider: n.provider, host: n.host, port: n.port, database: n.databaseName, username: n.username, password: n.secret.password, ssl: n.ssl, uri: n.secret.uri };
}

export async function testNormalized(n: Normalized): Promise<TestResult> {
  const adapter = await createAdapter(configFromNormalized(n));
  try {
    return await adapter.testConnection();
  } finally {
    await adapter.disconnect();
  }
}

export function publicConnection(row: ConnectionRow) {
  // The encrypted secret never leaves the server.
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { secretEnc, ...rest } = row;
  return rest;
}
export type PublicConnection = ReturnType<typeof publicConnection>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Ownership check on every request: the caller must be a member of the connection's workspace with a sufficient role. */
export async function loadConnection(id: string, userId: string, min: Role = "viewer") {
  if (!UUID.test(id)) throw new ApiError(404, "Connection not found.");
  const [row] = await db.select().from(connections).where(eq(connections.id, id)).limit(1);
  if (!row) throw new ApiError(404, "Connection not found.");
  const role = await getRole(row.workspaceId, userId);
  if (!role) throw new ApiError(404, "Connection not found.");
  if (!roleAtLeast(role, min)) throw new ApiError(403, `This action requires the ${min} role in this workspace.`, "Ask a workspace admin to change your role.", "forbidden");
  return { row, role };
}

export function assertWritable(row: ConnectionRow, role: Role) {
  if (!roleAtLeast(role, "editor")) throw new ApiError(403, "Your role in this workspace is read-only.", "Ask a workspace admin for the editor role.", "forbidden");
  if (row.readOnly)
    throw new ApiError(403, "This connection is in read-only mode.", "A workspace admin can enable write access in Connections → Access mode.", "read_only_connection");
}

/* ───── adapter cache ───── */
interface Cached {
  adapter: DatabaseAdapter;
  used: number;
}
const cache = new Map<string, Cached>();
const g = globalThis as typeof globalThis & { __ddSweep?: NodeJS.Timeout };
if (!g.__ddSweep) {
  g.__ddSweep = setInterval(() => {
    const now = Date.now();
    for (const [k, v] of cache) if (now - v.used > 5 * 60_000) {
      cache.delete(k);
      void v.adapter.disconnect();
    }
  }, 60_000);
  g.__ddSweep.unref?.();
}

export function evictConnection(id: string) {
  for (const [k, v] of cache) if (k.startsWith(id + "|")) {
    cache.delete(k);
    void v.adapter.disconnect();
  }
}

export async function getAdapter(row: ConnectionRow, database?: string | null): Promise<DatabaseAdapter> {
  const dbName = database && database !== row.databaseName ? database : row.databaseName;
  const key = `${row.id}|${dbName}|${row.credentialsRotatedAt.getTime()}`;
  const hit = cache.get(key);
  if (hit) {
    hit.used = Date.now();
    return hit.adapter;
  }
  if (dbName !== row.databaseName) {
    const base = await getAdapter(row);
    const dbs = await base.listDatabases();
    if (!dbs.includes(dbName)) throw new ApiError(400, `Unknown database "${dbName}" for this connection.`);
  }
  const secret = decryptJson<{ password: string; uri?: string }>(row.secretEnc, row.id);
  let uri = secret.uri;
  if (row.provider === "mongodb" && uri && dbName !== row.databaseName) {
    const p = parseMongoUri(uri);
    uri = uri.replace(/^(mongodb(?:\+srv)?:\/\/[^/]+)\/[^?]*/, `$1/${encodeURIComponent(dbName)}`);
    void p;
  }
  const adapter = await createAdapter({
    provider: row.provider,
    host: row.host,
    port: row.port,
    database: dbName,
    username: row.username,
    password: secret.password,
    ssl: row.ssl,
    uri,
  });
  cache.set(key, { adapter, used: Date.now() });
  return adapter;
}

export function getSecret(row: ConnectionRow) {
  return decryptJson<{ password: string; uri?: string }>(row.secretEnc, row.id);
}

export async function recordHealth(id: string, h: { ok: boolean; latencyMs?: number | null; error?: string | null; version?: string | null }) {
  await db
    .update(connections)
    .set({
      lastStatus: h.ok ? "connected" : "error",
      lastLatencyMs: h.latencyMs ?? null,
      lastCheckedAt: new Date(),
      lastError: h.ok ? null : (h.error ?? "Unknown error").slice(0, 400),
      ...(h.version ? { serverVersion: h.version } : {}),
    })
    .where(eq(connections.id, id));
}
