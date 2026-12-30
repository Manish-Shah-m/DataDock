import { eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { connections } from "@/db/schema";
import { logActivity } from "@/server/audit";
import { encryptJson } from "@/server/crypto";
import { ApiError, explainDbError } from "@/server/errors";
import { api, body } from "@/server/http";
import { assertMongoUriAllowed, parseMongoUri } from "@/server/netguard";
import { buildMongoUri, configFromNormalized, evictConnection, getSecret, loadConnection, publicConnection, testNormalized } from "@/server/connections";
import { stopAllFor } from "@/server/realtime";

export const GET = api(async ({ user, params }) => {
  const { row, role } = await loadConnection(params.id, user.id, "viewer");
  return { connection: publicConnection(row), role };
});

const patch = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  readOnly: z.boolean().optional(),
  rotate: z.object({ username: z.string().max(128).optional(), password: z.string().max(512).optional(), uri: z.string().max(2000).optional() }).optional(),
});

export const PATCH = api(async ({ req, user, params, ip }) => {
  const { row } = await loadConnection(params.id, user.id, "admin");
  const b = await body(req, patch);
  const set: Partial<typeof connections.$inferInsert> = {};
  if (b.name) set.name = b.name;
  if (b.readOnly !== undefined) set.readOnly = b.readOnly;
  if (b.rotate) {
    const old = getSecret(row);
    let secret = { ...old };
    let username = row.username;
    if (row.provider === "mongodb") {
      let uri = b.rotate.uri;
      if (!uri) {
        const p = parseMongoUri(old.uri ?? "");
        username = b.rotate.username ?? p.username;
        const rest = (old.uri ?? "").replace(/^(mongodb(?:\+srv)?):\/\/(?:[^@/]*@)?/, "");
        uri = `${p.scheme}://${username ? `${encodeURIComponent(username)}:${encodeURIComponent(b.rotate.password ?? p.password)}@` : ""}${rest}`;
      }
      const p = parseMongoUri(uri);
      await assertMongoUriAllowed(p);
      username = p.username;
      secret = { password: p.password, uri };
    } else {
      if (b.rotate.username) username = b.rotate.username;
      if (b.rotate.password !== undefined) secret = { password: b.rotate.password };
    }
    // Verify the new credentials work before replacing the old ones.
    try {
      const cfg = configFromNormalized({ provider: row.provider, host: row.host, port: row.port, databaseName: row.databaseName, username, ssl: row.ssl, secret });
      void cfg;
      await testNormalized({ provider: row.provider, host: row.host, port: row.port, databaseName: row.databaseName, username, ssl: row.ssl, secret });
    } catch (e) {
      const ex = explainDbError(e, [secret.password, secret.uri]);
      throw new ApiError(400, `New credentials were not saved: ${ex.message}`, ex.hint);
    }
    set.secretEnc = encryptJson(secret, row.id);
    set.username = username;
    set.credentialsRotatedAt = new Date();
    evictConnection(row.id);
    stopAllFor(row.id);
  }
  if (Object.keys(set).length === 0) throw new ApiError(400, "Nothing to update.");
  const [updated] = await db.update(connections).set(set).where(eq(connections.id, row.id)).returning();
  await logActivity({
    workspaceId: row.workspaceId, userId: user.id, action: b.rotate ? "connection.rotate_credentials" : "connection.update", target: row.name,
    meta: { ...(b.readOnly !== undefined ? { readOnly: b.readOnly } : {}), ...(b.name ? { name: b.name } : {}) }, ip,
  });
  return { connection: publicConnection(updated) };
});

export const DELETE = api(async ({ user, params, ip }) => {
  const { row } = await loadConnection(params.id, user.id, "admin");
  evictConnection(row.id);
  stopAllFor(row.id);
  await db.delete(connections).where(eq(connections.id, row.id));
  await logActivity({ workspaceId: row.workspaceId, userId: user.id, action: "connection.delete", target: row.name, ip });
  return { ok: true };
});
