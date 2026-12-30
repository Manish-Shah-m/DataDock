import { ApiError, explainDbError } from "@/server/errors";
import { api } from "@/server/http";
import { getAdapter, loadConnection, recordHealth } from "@/server/connections";
import { targetFromUrl } from "@/server/helpers";

/** Live metadata from the connected database. Nothing here is hardcoded or cached across users. */
export const GET = api(async ({ user, params, url }) => {
  const { row } = await loadConnection(params.id, user.id, "viewer");
  const database = url.searchParams.get("database") || undefined;
  const kind = url.searchParams.get("kind") ?? "objects";
  try {
    const adapter = await getAdapter(row, database);
    switch (kind) {
      case "databases":
        return { databases: await adapter.listDatabases(), current: row.databaseName };
      case "objects": {
        const [objects, schemas] = await Promise.all([adapter.listObjects(), adapter.listSchemas()]);
        return { objects, schemas };
      }
      case "structure":
        return { structure: await adapter.getStructure(targetFromUrl(url)) };
      case "graph":
        return { graph: await adapter.getSchemaGraph() };
      case "stats":
        return { stats: await adapter.getStatistics() };
      default:
        throw new ApiError(400, "Unknown metadata kind.");
    }
  } catch (e) {
    if (e instanceof ApiError) throw e;
    const ex = explainDbError(e);
    void recordHealth(row.id, { ok: false, error: ex.message }).catch(() => {});
    throw new ApiError(502, ex.message, ex.hint, ex.code);
  }
});
